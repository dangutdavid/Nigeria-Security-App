import type { AgencyType } from "@/context/AuthContext";
import { mobileApiFetch } from "@/services/apiClient";
import { shouldUseApi } from "@/services/apiConfig";
import {
  listAuditEvents as listLocalAuditEvents,
  type AuditEvent,
  type AuditEventType,
  type AuditSeverity,
} from "@/services/auditLogService";
import type { PageResult } from "@/utils/paging";

/**
 * API-first audit trail access for the admin screen: reads the persisted
 * backend trail (GET /audit-logs, admin token required) and falls back to the
 * local AsyncStorage log in local/offline mode.
 */

interface ServerAuditEvent {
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

// Backend event categories → closest mobile audit type (used for icons).
const TYPE_MAP: Record<string, AuditEventType> = {
  auth: "auth.login",
  report: "report.status_changed",
  agency: "agency.updated",
  evidence: "report.submitted",
  referral: "report.reassigned",
  user: "user.updated",
};

function toAuditEvent(server: ServerAuditEvent): AuditEvent {
  return {
    id: server.id,
    type: TYPE_MAP[server.type] ?? "notification.created",
    title: server.title,
    detail: server.detail,
    createdAt: server.createdAt,
    severity: server.severity,
    actor: {
      id: server.actorUserId ?? undefined,
      name: server.actorUserId ? "Agency user" : "System",
      agency: (server.actorAgency ?? undefined) as AgencyType | undefined,
    },
    agency: (server.actorAgency ?? undefined) as AgencyType | undefined,
    targetId: server.targetId ?? undefined,
    reportReference: server.reportReference ?? undefined,
    metadata: server.metadata as AuditEvent["metadata"],
  };
}

export interface AuditListFilter {
  agency?: AgencyType | "all";
  type?: AuditEventType | "all";
  severity?: AuditSeverity | "all";
  query?: string;
}

function matchesQuery(events: AuditEvent[], query: string | undefined): AuditEvent[] {
  const q = query?.trim().toLowerCase();
  if (!q) return events;
  return events.filter((e) => `${e.title} ${e.detail} ${e.reportReference ?? ""} ${e.targetId ?? ""}`.toLowerCase().includes(q));
}

function auditPath(filter: AuditListFilter | undefined, extra: Record<string, string | undefined> = {}) {
  const params = new URLSearchParams();
  if (filter?.severity && filter.severity !== "all") params.set("severity", filter.severity);
  if (filter?.agency && filter.agency !== "all") params.set("agency", filter.agency);
  for (const [key, value] of Object.entries(extra)) if (value) params.set(key, value);
  const qs = params.toString();
  return `/audit-logs${qs ? `?${qs}` : ""}`;
}

/** Events per page of the admin audit screen. */
export const AUDIT_PAGE_SIZE = 100;

/**
 * One page of the audit trail, newest first; pass the previous page's
 * nextCursor for the next one. The first page falls back to the device's own
 * log when the server cannot be asked (one complete page); a later page that
 * fails comes back as a failure, so the screen can offer Try Again.
 */
export async function listAuditEventsPage(filter?: AuditListFilter, cursor?: string): Promise<PageResult<AuditEvent>> {
  const api = await mobileApiFetch<{ auditLogs?: ServerAuditEvent[]; nextCursor?: string | null }>({
    method: "GET",
    path: auditPath(filter, { cursor, limit: String(AUDIT_PAGE_SIZE) }),
    requireAuth: true,
  });

  if (api.ok && api.data.auditLogs) {
    return { ok: true, items: matchesQuery(api.data.auditLogs.map(toAuditEvent), filter?.query), nextCursor: api.data.nextCursor ?? undefined };
  }
  if (cursor) return { ok: false, error: api.ok ? "The server sent an unexpected answer." : api.error };

  if (!api.ok && shouldUseApi()) {
    console.warn(`[auditRepository] fell back to local audit log: ${api.error}`);
  }
  return { ok: true, items: await listLocalAuditEvents(filter) };
}
