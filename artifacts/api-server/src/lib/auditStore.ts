import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, lt, sql, type SQL } from "drizzle-orm";
import { getDb, isDbConfigured, auditEvents } from "@workspace/db";
import { logger } from "./logger";

export type AuditSeverity = "info" | "warning" | "critical";

export interface AuditEventRecord {
  id: string;
  type: string;
  title: string;
  detail: string;
  severity: AuditSeverity;
  actorUserId?: string | null;
  actorAgency?: string | null;
  targetId?: string | null;
  reportReference?: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
}

export interface AuditEventInput {
  type: string;
  title: string;
  detail: string;
  severity?: AuditSeverity;
  actorUserId?: string;
  actorAgency?: string;
  targetId?: string;
  reportReference?: string;
  metadata?: Record<string, unknown>;
}

export interface AuditFilter {
  type?: string;
  severity?: AuditSeverity;
  agency?: string;
  /** Only events performed by this user (data-subject access export). */
  actorUserId?: string;
  /** ISO time: events from this moment on (inclusive). */
  from?: string;
  /** ISO time: events before this moment (exclusive). */
  to?: string;
  /** Paging cursor from a previous page (auditCursor): events after it, newest first. */
  after?: { createdAt: string; id: string };
  limit?: number;
}

/**
 * Persistence boundary for the flat audit trail. DB-backed when DATABASE_URL
 * is set, else in-memory (explicit local-dev fallback — resets on restart).
 */
export interface AuditStore {
  record(input: AuditEventInput): Promise<AuditEventRecord>;
  list(filter?: AuditFilter): Promise<AuditEventRecord[]>;
}

const DEFAULT_LIMIT = 200;

/** The cursor that continues a list after this event. */
export function auditCursor(record: Pick<AuditEventRecord, "createdAt" | "id">): string {
  return `${record.createdAt}_${record.id}`;
}

export function parseAuditCursor(value: unknown): { createdAt: string; id: string } | undefined {
  if (typeof value !== "string") return undefined;
  const match = value.match(/^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)_([0-9a-f-]{36})$/i);
  return match ? { createdAt: match[1]!, id: match[2]!.toLowerCase() } : undefined;
}

class InMemoryAuditStore implements AuditStore {
  private readonly records: AuditEventRecord[] = [];

  async record(input: AuditEventInput): Promise<AuditEventRecord> {
    const record: AuditEventRecord = {
      id: randomUUID(),
      severity: "info",
      ...input,
      createdAt: new Date().toISOString(),
    };
    this.records.unshift(record);
    return record;
  }

  async list(filter?: AuditFilter): Promise<AuditEventRecord[]> {
    return this.records
      .filter(
        (r) =>
          (!filter?.type || r.type === filter.type) &&
          (!filter?.severity || r.severity === filter.severity) &&
          (!filter?.agency || r.actorAgency === filter.agency) &&
          (!filter?.actorUserId || r.actorUserId === filter.actorUserId) &&
          (!filter?.from || r.createdAt >= filter.from) &&
          (!filter?.to || r.createdAt < filter.to),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .filter(
        (r) =>
          !filter?.after ||
          r.createdAt < filter.after.createdAt ||
          (r.createdAt === filter.after.createdAt && r.id < filter.after.id),
      )
      .slice(0, filter?.limit ?? DEFAULT_LIMIT);
  }
}

type AuditRow = typeof auditEvents.$inferSelect;

function rowToRecord(row: AuditRow): AuditEventRecord {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    detail: row.detail,
    severity: row.severity as AuditSeverity,
    actorUserId: row.actorUserId,
    actorAgency: row.actorAgency,
    targetId: row.targetId,
    reportReference: row.reportReference,
    metadata: row.metadata ?? undefined,
    createdAt: row.createdAt.toISOString(),
  };
}

class DbAuditStore implements AuditStore {
  constructor(private readonly db: NonNullable<ReturnType<typeof getDb>>) {}

  async record(input: AuditEventInput): Promise<AuditEventRecord> {
    // Server-generated record: id/timestamp minted here so the insert needs no
    // read-back (RLS lets any context append, but not read other tenants' rows).
    const row = {
      id: randomUUID(),
      createdAt: new Date(),
        type: input.type,
        title: input.title,
        detail: input.detail,
        severity: input.severity ?? "info",
        actorUserId: input.actorUserId,
        actorAgency: input.actorAgency,
        targetId: input.targetId,
        reportReference: input.reportReference,
        metadata: input.metadata,
    } as typeof auditEvents.$inferSelect;
    await this.db.insert(auditEvents).values(row);
    return rowToRecord(row);
  }

  async list(filter?: AuditFilter): Promise<AuditEventRecord[]> {
    const conditions: SQL[] = [];
    if (filter?.type) conditions.push(eq(auditEvents.type, filter.type));
    if (filter?.severity) conditions.push(eq(auditEvents.severity, filter.severity));
    if (filter?.agency) conditions.push(eq(auditEvents.actorAgency, filter.agency));
    if (filter?.actorUserId) conditions.push(eq(auditEvents.actorUserId, filter.actorUserId));
    if (filter?.from) conditions.push(gte(auditEvents.createdAt, new Date(filter.from)));
    if (filter?.to) conditions.push(lt(auditEvents.createdAt, new Date(filter.to)));
    if (filter?.after) {
      // Compare at the millisecond precision the cursor carries.
      const at = sql`date_trunc('milliseconds', ${auditEvents.createdAt})`;
      const cursorAt = sql`${filter.after.createdAt}::timestamptz`;
      conditions.push(sql`(${at} < ${cursorAt} or (${at} = ${cursorAt} and ${auditEvents.id} < ${filter.after.id}::uuid))`);
    }
    const rows = await this.db
      .select()
      .from(auditEvents)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(sql`date_trunc('milliseconds', ${auditEvents.createdAt})`), desc(auditEvents.id))
      .limit(filter?.limit ?? DEFAULT_LIMIT);
    return rows.map(rowToRecord);
  }
}

function createAuditStore(): AuditStore {
  const db = getDb();
  if (db && isDbConfigured()) {
    logger.info("Audit store: PostgreSQL (Drizzle)");
    return new DbAuditStore(db);
  }
  logger.warn("Audit store: in-memory fallback (set DATABASE_URL to enable Postgres)");
  return new InMemoryAuditStore();
}

export const auditStore: AuditStore = createAuditStore();

/**
 * Fire-and-forget audit recording — never lets an audit failure break the
 * user-facing request.
 */
export function recordAuditEvent(input: AuditEventInput): void {
  void auditStore.record(input).catch((err) => {
    logger.warn({ err, type: input.type }, "Failed to record audit event");
  });
}
