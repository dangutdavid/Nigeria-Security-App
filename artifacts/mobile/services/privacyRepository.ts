import { mobileApiFetch } from "@/services/apiClient";
import { shouldUseApi } from "@/services/apiConfig";
import type { CitizenIncidentReceipt } from "@/services/citizenIncidentApi";

/** Citizen data-subject requests (server: routes/privacy.ts). */
export async function exportMyReport(reference: string, clientId: string) {
  return mobileApiFetch<Record<string, unknown>>({ method: "POST", path: "/privacy/citizen-reports/export", body: { reference, clientId }, timeoutMs: 15000 });
}

export async function requestMyReportErasure(reference: string, clientId: string, reason?: string) {
  return mobileApiFetch<{ requestId: string; status: string; respondWithinDays: number }>({
    method: "POST",
    path: "/privacy/citizen-reports/erasure-request",
    body: { reference, clientId, ...(reason ? { reason } : {}) },
  });
}

// ---------------------------------------------------------------------------
// Administrator: erase a citizen's personal data from a report.
// ---------------------------------------------------------------------------

/** What the server puts in place of an erased report's description. */
export const ERASED_DESCRIPTION = "[Removed under data-protection request or retention policy]";

/** "cir-pol-2026-bpd198 " → "CIR-POL-2026-BPD198"; null when it cannot be a report reference. */
export function normalizeReportReference(value: string): string | null {
  const reference = value.trim().toUpperCase();
  return /^CIR-[A-Z0-9]{2,}(-[A-Z0-9]+)*$/.test(reference) && reference.length <= 64 ? reference : null;
}

export type AdminPrivacyProblem = "unavailable" | "offline" | "not_found" | "forbidden" | "signed_out" | "rate_limited" | "invalid" | "failed";

export type AdminPrivacyResult<T> = ({ ok: true } & T) | { ok: false; problem: AdminPrivacyProblem; message: string };

const PROBLEM_MESSAGES: Record<AdminPrivacyProblem, string> = {
  unavailable: "Erasing a citizen's data needs the server. This copy of the app is running without one.",
  offline: "The app could not reach the server. Check your connection and try again.",
  not_found: "No report has that reference. Check it and try again.",
  forbidden: "Your account is not allowed to erase citizen data. Ask an administrator.",
  signed_out: "Your session has ended. Sign in again, then try again.",
  rate_limited: "Too many attempts. Wait a few minutes, then try again.",
  invalid: "Give a reason of at least 3 characters.",
  failed: "The server could not do this just now. Try again later.",
};

function problem(status: number | undefined): { ok: false; problem: AdminPrivacyProblem; message: string } {
  const kind: AdminPrivacyProblem =
    status === undefined ? "offline"
    : status === 404 ? "not_found"
    : status === 403 ? "forbidden"
    : status === 401 ? "signed_out"
    : status === 429 ? "rate_limited"
    : status === 400 ? "invalid"
    : "failed";
  return { ok: false, problem: kind, message: PROBLEM_MESSAGES[kind] };
}

const unavailable = { ok: false as const, problem: "unavailable" as const, message: PROBLEM_MESSAGES.unavailable };

/** The report as staff see it, to show what an erasure would remove. */
export async function lookUpReportForErasure(reference: string): Promise<AdminPrivacyResult<{ report: CitizenIncidentReceipt; alreadyErased: boolean }>> {
  if (!shouldUseApi()) return unavailable;
  const api = await mobileApiFetch<{ report?: CitizenIncidentReceipt }>({
    method: "GET",
    path: `/reports/${encodeURIComponent(reference)}`,
    requireAuth: true,
  });
  if (!api.ok) return problem(api.status);
  if (!api.data.report) return problem(404);
  return { ok: true, report: api.data.report, alreadyErased: api.data.report.description === ERASED_DESCRIPTION };
}

/** Erase the personal data of a report. Cannot be undone. */
export async function eraseCitizenReportData(reference: string, reason: string): Promise<AdminPrivacyResult<{ evidenceDeleted: number }>> {
  if (!shouldUseApi()) return unavailable;
  if (reason.trim().length < 3) return { ok: false, problem: "invalid", message: PROBLEM_MESSAGES.invalid };
  const api = await mobileApiFetch<{ ok?: boolean; evidenceDeleted?: number }>({
    method: "POST",
    path: `/admin/privacy/citizen-reports/${encodeURIComponent(reference)}/erase`,
    body: { reason: reason.trim().slice(0, 300) },
    requireAuth: true,
    timeoutMs: 30000,
  });
  if (!api.ok) return problem(api.status);
  return { ok: true, evidenceDeleted: api.data.evidenceDeleted ?? 0 };
}

export interface ErasureRequest {
  /** The audit event that recorded the request. */
  id: string;
  reference: string;
  requestId?: string;
  reason?: string;
  requestedAt: string;
}

interface PrivacyAuditEvent {
  id: string;
  title: string;
  detail: string;
  reportReference?: string | null;
  createdAt: string;
}

/**
 * Citizens' erasure requests still waiting for an administrator: every
 * "Erasure requested" event in the audit trail whose report has not been
 * erased since. Oldest first, as they are answered in turn.
 */
export async function listPendingErasureRequests(): Promise<AdminPrivacyResult<{ requests: ErasureRequest[] }>> {
  if (!shouldUseApi()) return unavailable;
  const api = await mobileApiFetch<{ auditLogs?: PrivacyAuditEvent[] }>({
    method: "GET",
    path: "/audit-logs?type=privacy&limit=1000",
    requireAuth: true,
  });
  if (!api.ok) return problem(api.status);
  return { ok: true, requests: pendingErasureRequests(api.data.auditLogs ?? []) };
}

/** Pure part of listPendingErasureRequests (exported for tests). */
export function pendingErasureRequests(events: PrivacyAuditEvent[]): ErasureRequest[] {
  const erasedAt = new Map<string, number>();
  for (const event of events) {
    if (event.title !== "Personal data erased" || !event.reportReference) continue;
    const at = Date.parse(event.createdAt);
    erasedAt.set(event.reportReference, Math.max(erasedAt.get(event.reportReference) ?? 0, at));
  }
  const byReference = new Map<string, ErasureRequest>();
  for (const event of events) {
    if (event.title !== "Erasure requested" || !event.reportReference) continue;
    if ((erasedAt.get(event.reportReference) ?? -1) >= Date.parse(event.createdAt)) continue;
    const match = event.detail.match(/\(request ([0-9a-f-]{36})\)(?::\s*(.*))?$/is);
    const request: ErasureRequest = {
      id: event.id,
      reference: event.reportReference,
      requestId: match?.[1],
      reason: match?.[2]?.trim() || undefined,
      requestedAt: event.createdAt,
    };
    // One row per report: the earliest request still waiting sets the deadline.
    const earlier = byReference.get(request.reference);
    if (!earlier || Date.parse(request.requestedAt) < Date.parse(earlier.requestedAt)) byReference.set(request.reference, request);
  }
  return [...byReference.values()].sort((a, b) => Date.parse(a.requestedAt) - Date.parse(b.requestedAt));
}
