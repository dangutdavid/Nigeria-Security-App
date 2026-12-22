import { and, eq, gte, inArray, isNotNull, lt, ne, or } from "drizzle-orm";
import { getDb, isDbConfigured, setScopedLookup, stolenVehicles, type Database } from "@workspace/db";
import { logger } from "./logger";

export const STOLEN_VEHICLE_STATUSES = ["active", "recovered", "false_alarm"] as const;
export type StolenVehicleStatus = (typeof STOLEN_VEHICLE_STATUSES)[number];

export interface StolenVehicle {
  id: string;
  plate: string;
  make: string;
  model: string;
  color: string;
  year: string;
  description: string;
  location: string;
  latitude?: number;
  longitude?: number;
  status: StolenVehicleStatus;
  /** False until police confirm a citizen's report. */
  verified: boolean;
  reporterName?: string;
  contactPhone?: string;
  citizenReportReference?: string;
  reportedAt: string;
  updatedAt: string;
}

export type StolenVehicleInput = Omit<StolenVehicle, "status" | "verified" | "reportedAt" | "updatedAt">;

/** Staff keep seeing a closed report this long, so every device learns it was closed. */
const CLOSED_VISIBLE_MS = 30 * 24 * 60 * 60 * 1000;

export interface StolenVehicleStore {
  /** Files a report. If the id already exists nothing changes and the stored report is returned. */
  create(input: StolenVehicleInput, opts: { verified: boolean; userId?: string }): Promise<StolenVehicle>;
  /**
   * Staff: every active report plus recently closed ones. Public: confirmed
   * active reports, plus the reports whose ids the caller already holds.
   */
  list(view: { staff: boolean; ids?: string[] }): Promise<StolenVehicle[]>;
  update(
    id: string,
    patch: { status?: StolenVehicleStatus; verified?: boolean },
    userId: string,
  ): Promise<StolenVehicle | null>;
  /** Removes the reporter's personal details from reports tied to an erased citizen report. */
  clearPersonalData(citizenReportReference: string): Promise<void>;
  /** Removes the reporter's name and phone from reports closed (recovered or false alarm) before `before`. */
  clearClosedContacts(before: Date): Promise<number>;
}

type Row = typeof stolenVehicles.$inferSelect;

function toVehicle(row: Row): StolenVehicle {
  return {
    id: row.id,
    plate: row.plate,
    make: row.make,
    model: row.model,
    color: row.color,
    year: row.year,
    description: row.description,
    location: row.location,
    latitude: row.latitude ?? undefined,
    longitude: row.longitude ?? undefined,
    status: row.status as StolenVehicleStatus,
    verified: row.verified,
    reporterName: row.reporterName ?? undefined,
    contactPhone: row.contactPhone ?? undefined,
    citizenReportReference: row.citizenReportReference ?? undefined,
    reportedAt: row.reportedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toRow(input: StolenVehicleInput, opts: { verified: boolean; userId?: string }, now: Date): Row {
  return {
    id: input.id,
    plate: input.plate,
    make: input.make,
    model: input.model,
    color: input.color,
    year: input.year,
    description: input.description,
    location: input.location,
    latitude: input.latitude ?? null,
    longitude: input.longitude ?? null,
    status: "active",
    verified: opts.verified,
    reporterName: input.reporterName ?? null,
    contactPhone: input.contactPhone ?? null,
    citizenReportReference: input.citizenReportReference ?? null,
    reportedAt: now,
    updatedBy: opts.userId ?? null,
    updatedAt: now,
  };
}

class InMemoryStolenVehicleStore implements StolenVehicleStore {
  private readonly rows = new Map<string, Row>();

  async create(input: StolenVehicleInput, opts: { verified: boolean; userId?: string }) {
    const existing = this.rows.get(input.id);
    if (existing) return toVehicle(existing);
    const row = toRow(input, opts, new Date());
    this.rows.set(row.id, row);
    return toVehicle(row);
  }

  async list(view: { staff: boolean; ids?: string[] }) {
    const cutoff = Date.now() - CLOSED_VISIBLE_MS;
    const ids = new Set(view.ids ?? []);
    return [...this.rows.values()]
      .filter((r) =>
        view.staff
          ? r.status === "active" || r.updatedAt.getTime() >= cutoff
          : (r.verified && r.status === "active") || ids.has(r.id),
      )
      .map(toVehicle);
  }

  async update(id: string, patch: { status?: StolenVehicleStatus; verified?: boolean }, userId: string) {
    const row = this.rows.get(id);
    if (!row) return null;
    const next = { ...row, ...patch, updatedBy: userId, updatedAt: new Date() };
    this.rows.set(id, next);
    return toVehicle(next);
  }

  async clearPersonalData(citizenReportReference: string) {
    for (const [id, row] of this.rows) {
      if (row.citizenReportReference !== citizenReportReference) continue;
      this.rows.set(id, { ...row, reporterName: null, contactPhone: null, description: "", updatedAt: new Date() });
    }
  }

  async clearClosedContacts(before: Date) {
    let cleared = 0;
    for (const [id, row] of this.rows) {
      if (row.status === "active" || row.updatedAt >= before || (!row.reporterName && !row.contactPhone)) continue;
      this.rows.set(id, { ...row, reporterName: null, contactPhone: null });
      cleared += 1;
    }
    return cleared;
  }
}

class DrizzleStolenVehicleStore implements StolenVehicleStore {
  constructor(private readonly db: Database) {}

  async create(input: StolenVehicleInput, opts: { verified: boolean; userId?: string }) {
    // Row-level security: lets the caller read back the row it is filing.
    await setScopedLookup("stolen_vehicle_ids", input.id);
    await this.db.insert(stolenVehicles).values(toRow(input, opts, new Date())).onConflictDoNothing();
    const [row] = await this.db.select().from(stolenVehicles).where(eq(stolenVehicles.id, input.id)).limit(1);
    if (!row) throw new Error("Stolen vehicle report could not be saved.");
    return toVehicle(row);
  }

  async list(view: { staff: boolean; ids?: string[] }) {
    const ids = view.ids ?? [];
    if (!view.staff && ids.length > 0) await setScopedLookup("stolen_vehicle_ids", ids.join(","));
    const active = eq(stolenVehicles.status, "active");
    const where = view.staff
      ? or(active, gte(stolenVehicles.updatedAt, new Date(Date.now() - CLOSED_VISIBLE_MS)))
      : or(and(active, eq(stolenVehicles.verified, true)), ids.length > 0 ? inArray(stolenVehicles.id, ids) : undefined);
    const rows = await this.db.select().from(stolenVehicles).where(where);
    return rows.map(toVehicle);
  }

  async update(id: string, patch: { status?: StolenVehicleStatus; verified?: boolean }, userId: string) {
    const [row] = await this.db
      .update(stolenVehicles)
      .set({ ...patch, updatedBy: userId, updatedAt: new Date() })
      .where(eq(stolenVehicles.id, id))
      .returning();
    return row ? toVehicle(row) : null;
  }

  async clearPersonalData(citizenReportReference: string) {
    await this.db
      .update(stolenVehicles)
      .set({ reporterName: null, contactPhone: null, description: "", updatedAt: new Date() })
      .where(eq(stolenVehicles.citizenReportReference, citizenReportReference));
  }

  async clearClosedContacts(before: Date) {
    const cleared = await this.db
      .update(stolenVehicles)
      .set({ reporterName: null, contactPhone: null })
      .where(
        and(
          ne(stolenVehicles.status, "active"),
          lt(stolenVehicles.updatedAt, before),
          or(isNotNull(stolenVehicles.reporterName), isNotNull(stolenVehicles.contactPhone)),
        ),
      )
      .returning({ id: stolenVehicles.id });
    return cleared.length;
  }
}

function createStolenVehicleStore(): StolenVehicleStore {
  const db = getDb();
  if (db && isDbConfigured()) return new DrizzleStolenVehicleStore(db);
  logger.warn("Stolen vehicle store: in-memory fallback (set DATABASE_URL to persist the registry)");
  return new InMemoryStolenVehicleStore();
}

export const stolenVehicleStore: StolenVehicleStore = createStolenVehicleStore();
