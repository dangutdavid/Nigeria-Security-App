import { randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, lt, ne, sql, type SQL } from "drizzle-orm";
import {
  citizenReports,
  getDb,
  isDbConfigured,
  setScopedLookup,
  type Database,
} from "@workspace/db";
import type {
  CitizenAgencyRoute,
  CitizenReportSubmission,
  CitizenReportTimelineEntry,
  ReportStatus,
} from "@workspace/api-zod";
import { logger } from "./logger";

/**
 * Citizen report record returned to the mobile app. Field names mirror the
 * mobile `CitizenIncidentReceipt` model so responses map 1:1 with no transform.
 */
export interface CitizenReportRecord {
  id: string;
  reference: string;
  /** Client-generated idempotency key (present when submitted with one). */
  clientId?: string;
  incidentType: CitizenReportSubmission["incidentType"];
  description: string;
  location: string;
  latitude?: number;
  longitude?: number;
  address?: string;
  state?: string;
  lga?: string;
  locationSource?: "gps" | "manual";
  accuracy?: number;
  photoUri?: string;
  vehicleRegistration?: string;
  emergencyLevel: CitizenReportSubmission["emergencyLevel"];
  /** Agency the report was originally routed to at submission time. */
  suggestedAgency: CitizenAgencyRoute;
  /** Current owning agency after any admin reassignment (may be a custom agency). */
  assignedAgency?: string;
  status: ReportStatus;
  submittedAt: string;
  timeline: CitizenReportTimelineEntry[];
}

export interface AgencyDashboardMetrics {
  total: number;
  submitted: number;
  triaged: number;
  assigned: number;
  in_progress: number;
  resolved: number;
  closed: number;
  rejected: number;
  highPriority: number;
  withCoordinates: number;
  withoutCoordinates: number;
}

/**
 * Persistence boundary for citizen reports. Today it is backed by an in-memory
 * array; swapping to Drizzle later only requires a new implementation of this
 * interface — route handlers do not change.
 */
export interface CitizenReportStore {
  /** `assignedAgency` places the new report with a desk other than the one suggested. */
  /** A retry with a clientId already held returns that report, marked `replayed`. */
  create(input: CitizenReportSubmission, assignedAgency?: string): Promise<CitizenReportRecord & { replayed?: boolean }>;
  findByReference(reference: string): Promise<CitizenReportRecord | undefined>;
  findByIdOrReference(idOrReference: string): Promise<CitizenReportRecord | undefined>;
  /** Newest first in the database; `limit` keeps only the most recent. */
  list(limit?: number, page?: ReportPage): Promise<CitizenReportRecord[]>;
  /** Road reports (crashes, hazards, obstructions, dangerous driving) submitted since `since`. */
  listRoadReportsSince(since: Date): Promise<CitizenReportRecord[]>;
  listByAgency(agency: string, limit?: number, page?: ReportPage): Promise<CitizenReportRecord[]>;
  /** Finished reports (closed, resolved or rejected) submitted before `cutoff`. */
  listFinishedBefore(cutoff: Date): Promise<CitizenReportRecord[]>;
  /** Counts for an agency's dashboard, over all of its reports. */
  dashboardMetrics(agency: string): Promise<AgencyDashboardMetrics>;
  updateStatus(
    idOrReference: string,
    status: ReportStatus,
    note: string | undefined,
    actorName: string | undefined,
    /** Change only while the report still has this status (else undefined). */
    fromStatus?: ReportStatus,
  ): Promise<CitizenReportRecord | undefined>;
  reassign(
    idOrReference: string,
    targetAgency: string,
    actorName: string | undefined,
  ): Promise<CitizenReportRecord | undefined>;
  /** Add a staff note: kept from the citizen's view of the timeline. */
  appendTimeline(
    idOrReference: string,
    action: string,
    actorName: string | undefined,
  ): Promise<CitizenReportRecord | undefined>;
  /**
   * Erasure / retention: strip personal data (free text, precise location,
   * vehicle plate, photo, device id, actor names and notes in the timeline)
   * while keeping the non-identifying facts (type, severity, agency, state/LGA,
   * status, dates) for statistics. Irreversible.
   */
  anonymize(id: string, reason: string): Promise<CitizenReportRecord | undefined>;
}

const FINISHED_STATUSES: ReportStatus[] = ["closed", "resolved", "rejected"];

/** Optional narrowing of a report list: some statuses only, and/or the page after a cursor. */
export interface ReportPage {
  statuses?: ReportStatus[];
  after?: { submittedAt: string; id: string };
}

/** The cursor that continues a list after this report. */
export function reportCursor(report: Pick<CitizenReportRecord, "submittedAt" | "id">): string {
  return `${new Date(report.submittedAt).toISOString()}_${report.id}`;
}

export function parseReportCursor(value: unknown): ReportPage["after"] {
  if (typeof value !== "string") return undefined;
  const match = value.match(/^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)_([0-9a-f-]{36})$/i);
  return match ? { submittedAt: match[1]!, id: match[2]!.toLowerCase() } : undefined;
}

function pageInMemory(reports: CitizenReportRecord[], page: ReportPage = {}): CitizenReportRecord[] {
  const at = (r: CitizenReportRecord) => new Date(r.submittedAt).toISOString();
  const after = page.after;
  return reports
    .filter((r) => !page.statuses?.length || page.statuses.includes(r.status))
    .sort((a, b) => at(b).localeCompare(at(a)) || b.id.localeCompare(a.id))
    .filter((r) => !after || at(r) < after.submittedAt || (at(r) === after.submittedAt && r.id < after.id));
}

export const ANONYMIZED_TEXT = "[Removed under data-protection request or retention policy]";

/** Pure transform shared by both stores. */
export function anonymizedFields(record: Pick<CitizenReportRecord, "timeline">, reason: string) {
  const at = new Date().toISOString();
  return {
    description: ANONYMIZED_TEXT,
    location: "[removed]",
    address: undefined,
    latitude: undefined,
    longitude: undefined,
    accuracy: undefined,
    vehicleRegistration: undefined,
    photoUri: undefined,
    clientId: undefined,
    timeline: [
      ...record.timeline.map(redactedEntry),
      { id: randomUUID(), action: `Personal data removed (${reason})`, by: "system", timestamp: at },
    ] as CitizenReportTimelineEntry[],
  };
}

const AGENCY_LABELS: Record<string, string> = {
  frsc: "FRSC",
  police: "Police",
  vio: "VIO",
  civil_defence: "NSCDC",
  dss: "DSS",
  fire_service: "Fire Service",
  custom: "Agency",
  admin: "Oversight Unit",
};

function agencyLabel(agency: string): string {
  return AGENCY_LABELS[agency] ?? agency.toUpperCase();
}

const STATUS_LABELS: Record<ReportStatus, string> = {
  submitted: "Submitted",
  triaged: "Triaged",
  assigned: "Assigned",
  in_progress: "In Progress",
  resolved: "Resolved",
  closed: "Closed",
  rejected: "Rejected",
};

const STATUS_MESSAGES: Record<ReportStatus, string> = {
  submitted: "Your report has been received and is awaiting triage.",
  triaged: "Your report has been reviewed and prioritised.",
  assigned: "An officer has been assigned to your report.",
  in_progress: "Your report is being actioned by the responding agency.",
  resolved: "Your report has been resolved. Thank you for reporting.",
  closed: "Your report has been closed.",
  rejected: "Your report was reviewed and could not be actioned.",
};

export function citizenStatusMessage(status: ReportStatus): string {
  return STATUS_MESSAGES[status] ?? "Your report is being processed.";
}

/** Report types that describe a danger on the road, used for public road alerts. */
export const ROAD_REPORT_TYPES: string[] = ["road_crash", "road_hazard", "traffic_obstruction", "dangerous_driving"];

/** The agency that currently owns the report (post-reassignment if any). */
export function currentAgency(report: CitizenReportRecord): string {
  return report.assignedAgency ?? report.suggestedAgency;
}

/**
 * Project a record into the response shape the mobile app maps directly onto
 * its `CitizenIncidentReceipt` model. `suggestedAgency` reflects the *current*
 * owning agency so reassignment is visible everywhere (lists, track, detail).
 */
export function toReportPayload(report: CitizenReportRecord) {
  return {
    id: report.id,
    reference: report.reference,
    incidentType: report.incidentType,
    description: report.description,
    location: report.location,
    latitude: report.latitude,
    longitude: report.longitude,
    address: report.address,
    state: report.state,
    lga: report.lga,
    locationSource: report.locationSource,
    accuracy: report.accuracy,
    photoUri: report.photoUri,
    vehicleRegistration: report.vehicleRegistration,
    emergencyLevel: report.emergencyLevel,
    suggestedAgency: currentAgency(report),
    status: report.status,
    submittedAt: report.submittedAt,
    timeline: report.timeline,
  };
}

/**
 * What anyone holding a reference may see: the reporter's own submission and
 * its progress, with the receiving agency named in place of the officer.
 */
export function toPublicReportPayload(report: CitizenReportRecord) {
  return { ...toReportPayload(report), timeline: publicTimeline(report) };
}

export function publicTimeline(report: CitizenReportRecord): CitizenReportTimelineEntry[] {
  // Staff notes are for the agencies only.
  return report.timeline.filter((entry) => !entry.internal).map((entry) => {
    if (entry.by === "Citizen" || entry.by === "system" || !entry.by) return entry;
    // Entries of reports erased before names were stripped on erasure still
    // carry the officer's name in the text; reduce them the same way.
    if (entry.by === "redacted") return redactedEntry(entry);
    return { ...entry, by: "Agency", action: entry.action.split(entry.by).join("The agency") };
  });
}

/**
 * A timeline entry with nothing personal left: the citizen's own submission
 * and system entries are kept, a status change or reassignment keeps only what
 * happened (no officer, no note), and any other entry, such as a free-text
 * note, becomes a plain "Update".
 */
function redactedEntry(entry: CitizenReportTimelineEntry): CitizenReportTimelineEntry {
  // A staff note stays a staff note once erased.
  const base = { id: entry.id, timestamp: entry.timestamp, ...(entry.internal ? { internal: true } : {}) };
  if (entry.by === "Citizen" && entry.action === "Citizen report submitted") return { ...base, action: entry.action, by: "Citizen" };
  if (entry.by === "system") return { ...base, action: entry.action, by: "system" };
  // The labels of STATUS_LABELS.
  const status = entry.action.match(/^.*? marked report (Submitted|Triaged|Assigned|In Progress|Resolved|Closed|Rejected)(?::.*)?$/s);
  if (status) return { ...base, action: `The agency marked report ${status[1]}`, by: "Agency" };
  const moved = entry.action.match(/^.*? reassigned report from ([A-Za-z0-9_ -]{1,40}) to ([A-Za-z0-9_ -]{1,40})$/);
  if (moved) return { ...base, action: `The agency reassigned report from ${moved[1]} to ${moved[2]}`, by: "Agency" };
  return { ...base, action: "Update", by: "Agency" };
}

export function agencyDashboardMetrics(reports: CitizenReportRecord[]): AgencyDashboardMetrics {
  const metrics: AgencyDashboardMetrics = {
    total: reports.length,
    submitted: 0,
    triaged: 0,
    assigned: 0,
    in_progress: 0,
    resolved: 0,
    closed: 0,
    rejected: 0,
    highPriority: 0,
    withCoordinates: 0,
    withoutCoordinates: 0,
  };
  for (const report of reports) {
    metrics[report.status] += 1;
    if (report.emergencyLevel === "high" || report.emergencyLevel === "critical") {
      metrics.highPriority += 1;
    }
    if (hasCoordinates(report)) metrics.withCoordinates += 1;
    else metrics.withoutCoordinates += 1;
  }
  return metrics;
}

function nowIso(): string {
  return new Date().toISOString();
}

// Crockford-style alphabet: no I/L/O/U, so references are unambiguous when a
// citizen reads one over the phone.
const REFERENCE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * Public report reference. Random rather than sequential for two reasons the
 * load test made concrete:
 *  - Concurrency: the old count(*)+1 scheme raced under parallel submits and
 *    500'd on the reference unique index (16% of submits at ~22/s).
 *  - Enumeration: sequential references let anyone walk /track/:reference and
 *    leak total report volume. 8 random chars = ~1e12 combinations per
 *    agency-year, and the by-reference routes are rate-limited per address.
 */
function makeReference(agency: CitizenAgencyRoute): string {
  const prefix = AGENCY_LABELS[agency]?.slice(0, 3).toUpperCase() ?? "CIR";
  const year = new Date().getUTCFullYear();
  const bytes = randomBytes(8);
  let suffix = "";
  for (const b of bytes) suffix += REFERENCE_ALPHABET[b % 32];
  return `CIR-${prefix}-${year}-${suffix}`;
}

function hasCoordinates(input: { latitude?: number; longitude?: number }): boolean {
  return Number.isFinite(input.latitude) && Number.isFinite(input.longitude);
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim());
}

function initialTimeline(submittedAt: string): CitizenReportTimelineEntry[] {
  return [{ id: randomUUID(), action: "Citizen report submitted", by: "Citizen", timestamp: submittedAt }];
}

function statusTimelineEntry(
  report: CitizenReportRecord,
  status: ReportStatus,
  note: string | undefined,
  actorName: string | undefined,
): CitizenReportTimelineEntry {
  const by = actorName ?? agencyLabel(currentAgency(report));
  return {
    id: randomUUID(),
    action: `${by} marked report ${STATUS_LABELS[status]}${note ? `: ${note}` : ""}`,
    by,
    timestamp: nowIso(),
  };
}

function reassignTimelineEntry(
  report: CitizenReportRecord,
  targetAgency: string,
  actorName: string | undefined,
): CitizenReportTimelineEntry {
  const from = agencyLabel(currentAgency(report));
  const by = actorName ?? "Admin";
  return {
    id: randomUUID(),
    action: `${by} reassigned report from ${from} to ${agencyLabel(targetAgency)}`,
    by,
    timestamp: nowIso(),
  };
}

class InMemoryCitizenReportStore implements CitizenReportStore {
  private reports: CitizenReportRecord[] = [];

  async create(input: CitizenReportSubmission, assignedAgency?: string): Promise<CitizenReportRecord & { replayed?: boolean }> {
    // Idempotency: a retry carrying the same clientId returns the original.
    if (input.clientId) {
      const existing = this.reports.find((r) => r.clientId === input.clientId);
      if (existing) return { ...existing, replayed: true };
    }
    const submittedAt = nowIso();
    const record: CitizenReportRecord = {
      id: randomUUID(),
      clientId: input.clientId,
      reference: makeReference(input.suggestedAgency),
      incidentType: input.incidentType,
      description: input.description,
      location: input.location,
      latitude: input.latitude,
      longitude: input.longitude,
      address: input.address ?? input.location,
      state: input.state,
      lga: input.lga,
      locationSource: input.locationSource ?? (hasCoordinates(input) ? "gps" : "manual"),
      accuracy: input.accuracy,
      photoUri: input.photoUri,
      vehicleRegistration: input.vehicleRegistration ?? input.vehicleRegistrationNumber,
      emergencyLevel: input.emergencyLevel,
      suggestedAgency: input.suggestedAgency,
      assignedAgency,
      status: "submitted",
      submittedAt,
      timeline: initialTimeline(submittedAt),
    };
    this.reports.unshift(record);
    return record;
  }

  async findByReference(reference: string): Promise<CitizenReportRecord | undefined> {
    const target = reference.trim().toLowerCase();
    return this.reports.find((report) => report.reference.toLowerCase() === target);
  }

  async findByIdOrReference(idOrReference: string): Promise<CitizenReportRecord | undefined> {
    const target = idOrReference.trim().toLowerCase();
    return this.reports.find(
      (report) => report.id.toLowerCase() === target || report.reference.toLowerCase() === target,
    );
  }

  async list(limit?: number, page?: ReportPage): Promise<CitizenReportRecord[]> {
    const rows = pageInMemory(this.reports, page);
    return limit ? rows.slice(0, limit) : rows;
  }

  async listRoadReportsSince(since: Date): Promise<CitizenReportRecord[]> {
    return this.reports.filter(
      (report) => ROAD_REPORT_TYPES.includes(report.incidentType) && new Date(report.submittedAt) >= since,
    );
  }

  async listByAgency(agency: string, limit?: number, page?: ReportPage): Promise<CitizenReportRecord[]> {
    const target = agency.trim().toLowerCase();
    const matching = pageInMemory(
      this.reports.filter((report) => currentAgency(report).toLowerCase() === target),
      page,
    );
    return limit ? matching.slice(0, limit) : matching;
  }

  async dashboardMetrics(agency: string): Promise<AgencyDashboardMetrics> {
    return agencyDashboardMetrics(await this.listByAgency(agency));
  }

  async listFinishedBefore(cutoff: Date): Promise<CitizenReportRecord[]> {
    return this.reports.filter(
      (report) => FINISHED_STATUSES.includes(report.status) && new Date(report.submittedAt) < cutoff,
    );
  }

  async updateStatus(
    idOrReference: string,
    status: ReportStatus,
    note: string | undefined,
    actorName: string | undefined,
    /** Change only while the report still has this status (else undefined). */
    fromStatus?: ReportStatus,
  ): Promise<CitizenReportRecord | undefined> {
    const report = await this.findByIdOrReference(idOrReference);
    if (!report || (fromStatus && report.status !== fromStatus)) return undefined;
    report.timeline.push(statusTimelineEntry(report, status, note, actorName));
    report.status = status;
    return report;
  }

  async reassign(
    idOrReference: string,
    targetAgency: string,
    actorName: string | undefined,
  ): Promise<CitizenReportRecord | undefined> {
    const report = await this.findByIdOrReference(idOrReference);
    if (!report) return undefined;
    report.timeline.push(reassignTimelineEntry(report, targetAgency, actorName));
    report.assignedAgency = targetAgency;
    return report;
  }

  async appendTimeline(
    idOrReference: string,
    action: string,
    actorName: string | undefined,
  ): Promise<CitizenReportRecord | undefined> {
    const report = await this.findByIdOrReference(idOrReference);
    if (!report) return undefined;
    report.timeline.push({ id: randomUUID(), action, by: actorName ?? "Agency", timestamp: nowIso(), internal: true });
    return report;
  }

  async anonymize(id: string, reason: string): Promise<CitizenReportRecord | undefined> {
    const report = this.reports.find((r) => r.id === id);
    if (!report) return undefined;
    Object.assign(report, anonymizedFields(report, reason));
    return report;
  }
}

function mapRow(row: typeof citizenReports.$inferSelect): CitizenReportRecord {
  return {
    id: row.id,
    reference: row.reference,
    clientId: row.clientId ?? undefined,
    incidentType: row.incidentType as CitizenReportRecord["incidentType"],
    description: row.description,
    location: row.location,
    latitude: row.latitude ?? undefined,
    longitude: row.longitude ?? undefined,
    address: row.address ?? undefined,
    state: row.state ?? undefined,
    lga: row.lga ?? undefined,
    locationSource: (row.locationSource as "gps" | "manual" | null) ?? undefined,
    accuracy: row.accuracy ?? undefined,
    photoUri: row.photoUri ?? undefined,
    vehicleRegistration: row.vehicleRegistration ?? undefined,
    emergencyLevel: row.emergencyLevel as CitizenReportRecord["emergencyLevel"],
    suggestedAgency: row.suggestedAgency as CitizenAgencyRoute,
    assignedAgency: row.assignedAgency ?? undefined,
    status: row.status,
    submittedAt: new Date(row.submittedAt).toISOString(),
    timeline: row.timeline ?? [],
  };
}

// Newest first, at the millisecond precision a cursor carries, id breaking ties.
const SUBMITTED_MS = sql`date_trunc('milliseconds', ${citizenReports.submittedAt})`;
const PAGE_ORDER = [desc(SUBMITTED_MS), desc(citizenReports.id)];

function pageConditions(page: ReportPage = {}): SQL[] {
  const conditions: SQL[] = [];
  if (page.statuses?.length) conditions.push(inArray(citizenReports.status, page.statuses));
  if (page.after) {
    const at = sql`${page.after.submittedAt}::timestamptz`;
    conditions.push(sql`(${SUBMITTED_MS} < ${at} or (${SUBMITTED_MS} = ${at} and ${citizenReports.id} < ${page.after.id}::uuid))`);
  }
  return conditions;
}

class DrizzleCitizenReportStore implements CitizenReportStore {
  constructor(private readonly db: Database) {}

  private async findByClientId(clientId: string): Promise<CitizenReportRecord | undefined> {
    const [existing] = await this.db
      .select()
      .from(citizenReports)
      .where(eq(citizenReports.clientId, clientId))
      .limit(1);
    return existing ? mapRow(existing) : undefined;
  }

  async create(input: CitizenReportSubmission, assignedAgency?: string): Promise<CitizenReportRecord & { replayed?: boolean }> {
    // Idempotency: a retry carrying the same clientId returns the original
    // report instead of creating a duplicate (unique index on client_id).
    if (input.clientId) {
      // RLS: an anonymous submitter may see only the report bearing its own
      // offline clientId.
      await setScopedLookup("client_id", input.clientId);
      const existing = await this.findByClientId(input.clientId);
      if (existing) return { ...existing, replayed: true };
    }
    const submittedAt = new Date();
    // Random references collide with ~1e-9 probability per attempt; the unique
    // index is the arbiter and one retry absorbs the residual case.
    for (let attempt = 0; ; attempt += 1) {
      const reference = makeReference(input.suggestedAgency);
      // RLS: let the (possibly anonymous) submitter read back the one row it is
      // creating — INSERT ... RETURNING is checked against the read policy.
      await setScopedLookup("reference", reference);
      try {
        const [row] = await this.db
          .insert(citizenReports)
          .values({
            reference,
            clientId: input.clientId ?? null,
            incidentType: input.incidentType,
            description: input.description,
            emergencyLevel: input.emergencyLevel,
            suggestedAgency: input.suggestedAgency,
            assignedAgency: assignedAgency ?? null,
            status: "submitted",
            location: input.location,
            latitude: input.latitude ?? null,
            longitude: input.longitude ?? null,
            address: input.address ?? input.location,
            state: input.state ?? null,
            lga: input.lga ?? null,
            locationSource: input.locationSource ?? (hasCoordinates(input) ? "gps" : "manual"),
            accuracy: input.accuracy ?? null,
            vehicleRegistration: input.vehicleRegistration ?? input.vehicleRegistrationNumber ?? null,
            photoUri: input.photoUri ?? null,
            timeline: initialTimeline(submittedAt.toISOString()),
          })
          .returning();
        return mapRow(row);
      } catch (err) {
        const message = err instanceof Error ? `${err.message} ${String((err as { cause?: unknown }).cause ?? "")}` : "";
        // The same clientId sent twice at once: the other request saved it.
        if (input.clientId && message.includes("citizen_reports_client_id_idx")) {
          const saved = await this.findByClientId(input.clientId);
          if (saved) return { ...saved, replayed: true };
        }
        const isReferenceCollision = message.includes("citizen_reports_reference_idx");
        if (!isReferenceCollision || attempt >= 2) throw err;
        logger.warn("Citizen report reference collision — regenerating");
      }
    }
  }

  async findByReference(reference: string): Promise<CitizenReportRecord | undefined> {
    // RLS: a citizen tracking by reference may see only that one report.
    await setScopedLookup("reference", reference.trim());
    const rows = await this.db
      .select()
      .from(citizenReports)
      .where(sql`lower(${citizenReports.reference}) = lower(${reference})`)
      .limit(1);
    return rows[0] ? mapRow(rows[0]) : undefined;
  }

  async findByIdOrReference(idOrReference: string): Promise<CitizenReportRecord | undefined> {
    const byReference = await this.findByReference(idOrReference);
    if (byReference) return byReference;
    if (isUuid(idOrReference)) {
      const rows = await this.db
        .select()
        .from(citizenReports)
        .where(eq(citizenReports.id, idOrReference.trim()))
        .limit(1);
      if (rows[0]) return mapRow(rows[0]);
    }
    return undefined;
  }

  async list(limit?: number, page?: ReportPage): Promise<CitizenReportRecord[]> {
    const query = this.db
      .select()
      .from(citizenReports)
      .where(and(...pageConditions(page)))
      .orderBy(...PAGE_ORDER);
    const rows = await (limit ? query.limit(limit) : query);
    return rows.map(mapRow);
  }

  async listRoadReportsSince(since: Date): Promise<CitizenReportRecord[]> {
    const rows = await this.db
      .select()
      .from(citizenReports)
      .where(and(inArray(citizenReports.incidentType, ROAD_REPORT_TYPES), gte(citizenReports.submittedAt, since)));
    return rows.map(mapRow);
  }

  async listByAgency(agency: string, limit?: number, page?: ReportPage): Promise<CitizenReportRecord[]> {
    const query = this.db
      .select()
      .from(citizenReports)
      .where(
        and(
          sql`lower(coalesce(${citizenReports.assignedAgency}, ${citizenReports.suggestedAgency})) = lower(${agency})`,
          ...pageConditions(page),
        ),
      )
      .orderBy(...PAGE_ORDER);
    const rows = await (limit ? query.limit(limit) : query);
    return rows.map(mapRow);
  }

  async listFinishedBefore(cutoff: Date): Promise<CitizenReportRecord[]> {
    const rows = await this.db
      .select()
      .from(citizenReports)
      .where(and(inArray(citizenReports.status, FINISHED_STATUSES), lt(citizenReports.submittedAt, cutoff)));
    return rows.map(mapRow);
  }

  // Counted by the database: an agency's reports only ever grow, and loading
  // every row to count them would get slower with each one.
  async dashboardMetrics(agency: string): Promise<AgencyDashboardMetrics> {
    const rows = await this.db
      .select({
        status: citizenReports.status,
        total: sql<number>`count(*)::int`,
        highPriority: sql<number>`(count(*) filter (where ${citizenReports.emergencyLevel} in ('high', 'critical')))::int`,
        withCoordinates: sql<number>`(count(*) filter (where ${citizenReports.latitude} is not null and ${citizenReports.longitude} is not null))::int`,
      })
      .from(citizenReports)
      .where(
        sql`lower(coalesce(${citizenReports.assignedAgency}, ${citizenReports.suggestedAgency})) = lower(${agency})`,
      )
      .groupBy(citizenReports.status);
    const metrics = agencyDashboardMetrics([]);
    for (const row of rows) {
      metrics.total += row.total;
      metrics[row.status as ReportStatus] += row.total;
      metrics.highPriority += row.highPriority;
      metrics.withCoordinates += row.withCoordinates;
    }
    metrics.withoutCoordinates = metrics.total - metrics.withCoordinates;
    return metrics;
  }

  /**
   * Add one entry to the timeline in the database itself, so two changes made
   * at the same moment both keep their entry (a read-modify-write of the whole
   * array would let the later write drop the earlier one). An erased report
   * takes no new entries: that would put names back into its history.
   */
  private async appendEntry(
    reportId: string,
    entry: CitizenReportTimelineEntry,
    changes: Partial<typeof citizenReports.$inferInsert> = {},
    fromStatus?: ReportStatus,
  ): Promise<CitizenReportRecord | undefined> {
    const [row] = await this.db
      .update(citizenReports)
      .set({
        ...changes,
        timeline: sql`coalesce(${citizenReports.timeline}, '[]'::jsonb) || ${JSON.stringify([entry])}::jsonb`,
        updatedAt: sql`now()`,
      })
      .where(
        and(
          eq(citizenReports.id, reportId),
          ne(citizenReports.description, ANONYMIZED_TEXT),
          fromStatus ? eq(citizenReports.status, fromStatus) : undefined,
        ),
      )
      .returning();
    return row ? mapRow(row) : undefined;
  }

  async updateStatus(
    idOrReference: string,
    status: ReportStatus,
    note: string | undefined,
    actorName: string | undefined,
    /** Change only while the report still has this status (else undefined). */
    fromStatus?: ReportStatus,
  ): Promise<CitizenReportRecord | undefined> {
    const report = await this.findByIdOrReference(idOrReference);
    if (!report) return undefined;
    return this.appendEntry(report.id, statusTimelineEntry(report, status, note, actorName), { status }, fromStatus);
  }

  async reassign(
    idOrReference: string,
    targetAgency: string,
    actorName: string | undefined,
  ): Promise<CitizenReportRecord | undefined> {
    const report = await this.findByIdOrReference(idOrReference);
    if (!report) return undefined;
    return this.appendEntry(report.id, reassignTimelineEntry(report, targetAgency, actorName), {
      assignedAgency: targetAgency,
    });
  }

  async appendTimeline(
    idOrReference: string,
    action: string,
    actorName: string | undefined,
  ): Promise<CitizenReportRecord | undefined> {
    const report = await this.findByIdOrReference(idOrReference);
    if (!report) return undefined;
    return this.appendEntry(report.id, { id: randomUUID(), action, by: actorName ?? "Agency", timestamp: nowIso(), internal: true });
  }

  async anonymize(id: string, reason: string): Promise<CitizenReportRecord | undefined> {
    // Lock the row while the redacted timeline is built from it, so an entry
    // added at the same moment cannot be lost or written back unredacted.
    return this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(citizenReports).where(eq(citizenReports.id, id)).limit(1).for("update");
      if (!row) return undefined;
      const f = anonymizedFields(mapRow(row), reason);
      await tx
        .update(citizenReports)
        .set({
          description: f.description,
          location: f.location,
          address: null,
          latitude: null,
          longitude: null,
          accuracy: null,
          vehicleRegistration: null,
          photoUri: null,
          clientId: null,
          timeline: f.timeline,
          updatedAt: new Date(),
        })
        .where(eq(citizenReports.id, id));
      return { ...mapRow(row), ...f };
    });
  }
}

function createCitizenReportStore(): CitizenReportStore {
  const db = getDb();
  if (db && isDbConfigured()) {
    logger.info("Citizen report store: PostgreSQL (Drizzle)");
    return new DrizzleCitizenReportStore(db);
  }
  logger.warn(
    "Citizen report store: in-memory fallback (set DATABASE_URL to enable Postgres; in-memory data resets on restart)",
  );
  return new InMemoryCitizenReportStore();
}

// Selected once at startup: DB-backed when DATABASE_URL is set, else in-memory.
export const citizenReportStore: CitizenReportStore = createCitizenReportStore();
