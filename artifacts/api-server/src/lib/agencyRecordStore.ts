import { and, eq, isNull, or, sql } from "drizzle-orm";
import { agencyRecords, getDb, isDbConfigured, type Database } from "@workspace/db";
import { logger } from "./logger";

/**
 * The kinds of officer-filed record the app shares across an agency's devices.
 * A referral is also shared with the agency it is sent to.
 */
export const AGENCY_RECORD_KINDS = ["incident", "crime_report", "inspection", "referral"] as const;
export type AgencyRecordKind = (typeof AGENCY_RECORD_KINDS)[number];

export interface AgencyRecord {
  id: string;
  payload: Record<string, unknown>;
  updatedAt: string;
  /** Server user id of whoever first saved the record. */
  createdBy: string;
  /** True once deleted; the payload is then empty. Deletion is final. */
  deleted: boolean;
}

export interface AgencyRecordKey {
  agency: string;
  kind: AgencyRecordKind;
  id: string;
}

/** A save based on an older copy than the one stored; carries the current one. */
export class AgencyRecordConflictError extends Error {
  constructor(readonly current: AgencyRecord) {
    super("The record was changed by someone else since this copy was loaded.");
  }
}

export interface AgencyRecordStore {
  /** Every record of this kind the agency owns or has been sent, including deleted markers. */
  list(agency: string, kind: AgencyRecordKind): Promise<AgencyRecord[]>;
  get(key: AgencyRecordKey): Promise<AgencyRecord | null>;
  /** Who owns the record with this id that `agency` owns or has been sent, and who it is shared with. */
  locate(kind: AgencyRecordKind, id: string, agency: string): Promise<{ agency: string; sharedWith: string | null } | null>;
  /**
   * Create or replace. A deleted record is not brought back; the marker is
   * returned. `sharedWith` is set when the record is first saved and never changes.
   * With `baseUpdatedAt`, an existing record is replaced only if it is still
   * the version the caller edited; otherwise AgencyRecordConflictError.
   */
  save(
    key: AgencyRecordKey,
    payload: Record<string, unknown>,
    userId: string,
    sharedWith?: string,
    baseUpdatedAt?: string,
  ): Promise<AgencyRecord>;
  /** Mark deleted and erase the payload (also for a record the server never saw). */
  remove(key: AgencyRecordKey, userId: string): Promise<AgencyRecord>;
}

type Row = {
  id: string;
  payload: Record<string, unknown>;
  sharedWith: string | null;
  createdBy: string;
  updatedAt: Date;
  deletedAt: Date | null;
};

function sameInstant(stored: Date, asked: string): boolean {
  return stored.getTime() === new Date(asked).getTime();
}

function toRecord(row: Row): AgencyRecord {
  return {
    id: row.id,
    payload: row.payload,
    createdBy: row.createdBy,
    updatedAt: row.updatedAt.toISOString(),
    deleted: row.deletedAt !== null,
  };
}

class InMemoryAgencyRecordStore implements AgencyRecordStore {
  private readonly rows = new Map<string, Row & { agency: string; kind: string }>();

  private static mapKey(key: AgencyRecordKey): string {
    return JSON.stringify([key.agency, key.kind, key.id]);
  }

  async list(agency: string, kind: AgencyRecordKind) {
    return [...this.rows.values()]
      .filter((r) => r.kind === kind && (r.agency === agency || r.sharedWith === agency))
      .map(toRecord);
  }

  async locate(kind: AgencyRecordKind, id: string, agency: string) {
    // Live rows before deleted markers, then the caller's own row first.
    const row = [...this.rows.values()]
      .filter((r) => r.kind === kind && r.id === id && (r.agency === agency || r.sharedWith === agency))
      .sort((a, b) => Number(a.deletedAt !== null) - Number(b.deletedAt !== null) || Number(a.agency !== agency) - Number(b.agency !== agency))[0];
    return row ? { agency: row.agency, sharedWith: row.sharedWith } : null;
  }

  async get(key: AgencyRecordKey) {
    const row = this.rows.get(InMemoryAgencyRecordStore.mapKey(key));
    return row ? toRecord(row) : null;
  }

  async save(key: AgencyRecordKey, payload: Record<string, unknown>, userId: string, sharedWith?: string, baseUpdatedAt?: string) {
    const mapKey = InMemoryAgencyRecordStore.mapKey(key);
    const existing = this.rows.get(mapKey);
    if (existing?.deletedAt) return toRecord(existing);
    if (existing && baseUpdatedAt && !sameInstant(existing.updatedAt, baseUpdatedAt)) {
      throw new AgencyRecordConflictError(toRecord(existing));
    }
    const row = {
      ...key,
      payload,
      sharedWith: existing ? existing.sharedWith : sharedWith ?? null,
      createdBy: existing?.createdBy ?? userId,
      updatedAt: new Date(),
      deletedAt: null,
    };
    this.rows.set(mapKey, row);
    return toRecord(row);
  }

  async remove(key: AgencyRecordKey, userId: string) {
    const mapKey = InMemoryAgencyRecordStore.mapKey(key);
    const existing = this.rows.get(mapKey);
    const row = {
      ...key,
      payload: {},
      sharedWith: existing?.sharedWith ?? null,
      createdBy: existing?.createdBy ?? userId,
      updatedAt: new Date(),
      deletedAt: new Date(),
    };
    this.rows.set(mapKey, row);
    return toRecord(row);
  }
}

class DrizzleAgencyRecordStore implements AgencyRecordStore {
  constructor(private readonly db: Database) {}

  private static where(key: AgencyRecordKey) {
    return and(
      eq(agencyRecords.agency, key.agency),
      eq(agencyRecords.kind, key.kind),
      eq(agencyRecords.id, key.id),
    );
  }

  async list(agency: string, kind: AgencyRecordKind) {
    const rows = await this.db
      .select()
      .from(agencyRecords)
      .where(and(eq(agencyRecords.kind, kind), or(eq(agencyRecords.agency, agency), eq(agencyRecords.sharedWith, agency))));
    return rows.map(toRecord);
  }

  async locate(kind: AgencyRecordKind, id: string, agency: string) {
    const [row] = await this.db
      .select({ agency: agencyRecords.agency, sharedWith: agencyRecords.sharedWith })
      .from(agencyRecords)
      .where(and(
        eq(agencyRecords.kind, kind),
        eq(agencyRecords.id, id),
        or(eq(agencyRecords.agency, agency), eq(agencyRecords.sharedWith, agency)),
      ))
      // Live rows before deleted markers, then the caller's own row first.
      .orderBy(sql`${agencyRecords.deletedAt} is not null`, sql`${agencyRecords.agency} <> ${agency}`)
      .limit(1);
    return row ?? null;
  }

  async get(key: AgencyRecordKey) {
    const [row] = await this.db.select().from(agencyRecords).where(DrizzleAgencyRecordStore.where(key)).limit(1);
    return row ? toRecord(row) : null;
  }

  async save(key: AgencyRecordKey, payload: Record<string, unknown>, userId: string, sharedWith?: string, baseUpdatedAt?: string) {
    const now = new Date();
    // An existing record is updated in place: the receiver of a referral may
    // update it, but row-level security lets only the owner insert. The
    // version check is part of the same statement, so two saves of the same
    // version cannot both win.
    const unchanged = baseUpdatedAt
      ? sql`date_trunc('milliseconds', ${agencyRecords.updatedAt}) = ${new Date(baseUpdatedAt).toISOString()}::timestamptz`
      : undefined;
    const [updated] = await this.db
      .update(agencyRecords)
      .set({ payload, updatedBy: userId, updatedAt: now })
      .where(and(DrizzleAgencyRecordStore.where(key), isNull(agencyRecords.deletedAt), unchanged))
      .returning();
    if (updated) return toRecord(updated);
    if (baseUpdatedAt) {
      const current = await this.get(key);
      if (current && !current.deleted) throw new AgencyRecordConflictError(current);
    }
    const [saved] = await this.db
      .insert(agencyRecords)
      .values({ ...key, payload, sharedWith: sharedWith ?? null, createdBy: userId, updatedBy: userId, updatedAt: now })
      .onConflictDoUpdate({
        target: [agencyRecords.agency, agencyRecords.kind, agencyRecords.id],
        set: { payload, updatedBy: userId, updatedAt: now },
        setWhere: isNull(agencyRecords.deletedAt),
      })
      .returning();
    if (saved) return toRecord(saved);
    // Nothing written: the record was deleted earlier. Return that marker.
    const deleted = await this.get(key);
    if (!deleted) throw new Error("Agency record could not be saved.");
    return deleted;
  }

  async remove(key: AgencyRecordKey, userId: string) {
    const now = new Date();
    const tombstone = { payload: {}, updatedBy: userId, updatedAt: now, deletedAt: now };
    const [row] = await this.db
      .insert(agencyRecords)
      .values({ ...key, createdBy: userId, ...tombstone })
      .onConflictDoUpdate({
        target: [agencyRecords.agency, agencyRecords.kind, agencyRecords.id],
        set: tombstone,
      })
      .returning();
    if (!row) throw new Error("Agency record could not be deleted.");
    return toRecord(row);
  }
}

function createAgencyRecordStore(): AgencyRecordStore {
  const db = getDb();
  if (db && isDbConfigured()) return new DrizzleAgencyRecordStore(db);
  logger.warn("Agency record store: in-memory fallback (set DATABASE_URL to persist officer records)");
  return new InMemoryAgencyRecordStore();
}

export const agencyRecordStore: AgencyRecordStore = createAgencyRecordStore();
