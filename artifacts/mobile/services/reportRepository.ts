import AsyncStorage from "@react-native-async-storage/async-storage";

import {
  appendCitizenIncidentTimelineMock,
  CitizenAgencyRoute,
  CitizenIncidentReceipt,
  CitizenIncidentStatus,
  CitizenIncidentSubmission,
  findCitizenIncidentByReference,
  listCitizenIncidentReports,
  listCitizenIncidentReportsByAgency,
  reassignCitizenIncidentAgencyMock,
  submitCitizenIncidentMock,
  updateCitizenIncidentStatusMock,
} from "@/services/citizenIncidentApi";
import { mobileApiFetch } from "@/services/apiClient";
import { shouldUseApi } from "@/services/apiConfig";
import { uploadReportPhoto } from "@/services/evidenceRepository";
import { rememberReportKey } from "@/services/myReportKeys";
import type { PageResult } from "@/utils/paging";

// The device store (the *Mock functions) stands in for the server only in the
// offline demonstration build, where there is no server at all. A build that
// talks to a server never shows device data in the server's place: a request
// that fails is reported as a failure.

// Dev aid: surface why a backend call failed, but stay quiet in the offline
// demonstration build (where there is no backend to call).
function logFailure(method: string, error: string) {
  if (shouldUseApi()) {
    console.warn(`[reportRepository] ${method} failed: ${error}`);
  }
}

const SERVER_NOT_REACHED = "The app could not reach the server. Check your connection.";

interface StatusUpdateInput {
  reference: string;
  status: CitizenIncidentStatus;
  actorName: string;
  actorAgencyLabel?: string;
}

interface ReassignInput {
  reference: string;
  agency: string;
  actorName: string;
}

interface TimelineInput {
  reference: string;
  action: string;
  actorName: string;
}

export interface AgencyMetrics {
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
 * Server-computed agency dashboard metrics. Returns null when API mode is off or
 * the request fails, so callers fall back to client-side computation from the
 * (already backend-backed) report list.
 */
export async function getAgencyMetrics(
  agency: string,
): Promise<AgencyMetrics | null> {
  const api = await mobileApiFetch<{ metrics?: AgencyMetrics }>({
    method: "GET",
    path: `/agencies/${agency}/dashboard`,
    requireAuth: true,
  });

  if (api.ok && api.data.metrics) return api.data.metrics;
  if (!api.ok) logFailure("getAgencyMetrics", api.error);
  return null;
}

export type SendResult =
  | { ok: true; report: CitizenIncidentReceipt }
  | {
      ok: false;
      /** The server answered and will not take the report as written: sending it again unchanged cannot work. */
      refused: boolean;
      /** Why it did not go, in words for the person. */
      reason: string;
    };

/**
 * Send a citizen report. With a server, success means the server accepted the
 * report and the receipt (with its reference) is the server's. A failure comes
 * back as a failure: no receipt is made up on the device, because the person
 * would walk away believing help had been told.
 */
export async function sendCitizenReport(input: CitizenIncidentSubmission): Promise<SendResult> {
  if (!shouldUseApi()) return { ok: true, report: await submitCitizenIncidentMock(input) };
  return postCitizenReport(input, "sendCitizenReport");
}

async function postCitizenReport(input: CitizenIncidentSubmission, method: string): Promise<SendResult> {
  const api = await mobileApiFetch<{ report?: CitizenIncidentReceipt; case?: CitizenIncidentReceipt; reference?: string }, CitizenIncidentSubmission>({
    method: "POST",
    path: "/citizen-reports",
    body: input,
  });

  if (api.ok) {
    const report = api.data.report ?? api.data.case;
    if (report?.reference) return { ok: true, report };
    logFailure(method, "the answer carried no report");
    return { ok: false, refused: false, reason: SERVER_NOT_REACHED };
  }
  logFailure(method, api.error);
  // Same rule as the stolen-vehicle registry: an expired session, a timeout or
  // a rate limit pass with time; any other 4xx is the server saying no.
  const status = api.status ?? 0;
  const refused = status >= 400 && status < 500 && ![401, 408, 429].includes(status);
  return { ok: false, refused, reason: status ? api.error : SERVER_NOT_REACHED };
}

/**
 * sendCitizenReport for callers that keep their own queue (the officer record
 * sync, the stolen-vehicle filing): resolves with the accepted report and
 * throws when it was not sent, so the caller keeps it queued.
 */
export async function submitCitizenReport(
  input: CitizenIncidentSubmission,
): Promise<CitizenIncidentReceipt> {
  const result = await sendCitizenReport(input);
  if (result.ok) return result.report;
  throw new Error(result.reason);
}

export type FiledCase =
  | { status: "sent"; report: CitizenIncidentReceipt }
  | { status: "waiting" }
  | { status: "refused"; reason: string };

/**
 * Send a report the person has already been told is on its way (the police
 * case behind a stolen-vehicle report). When it cannot go now it is kept and
 * sent later under the same clientId, like a report the person chose to keep.
 */
export async function fileReportOrKeep(submission: KeptSubmission): Promise<FiledCase> {
  const result = await sendCitizenReport(submission).catch(
    (): SendResult => ({ ok: false, refused: false, reason: SERVER_NOT_REACHED }),
  );
  if (result.ok) return { status: "sent", report: result.report };
  if (result.refused) return { status: "refused", reason: result.reason };
  await keepReportForLater(submission).catch(() => undefined);
  return { status: "waiting" };
}

// ── Reports waiting to be sent ──────────────────────────────────────────────
// A citizen who cannot wait for the connection leaves the report on the
// device. It is sent when the app next starts and once a minute while any is
// waiting, under the clientId it was first tried with, so the server never
// holds it twice.

export type KeptSubmission = CitizenIncidentSubmission & { clientId: string };

export interface WaitingReport {
  submission: KeptSubmission;
  savedAt: string;
  /** The server's receipt, once the server has accepted the report. */
  sent?: CitizenIncidentReceipt;
  /** The server will not take the report as written; it is not tried again. */
  refusedReason?: string;
  /** The report went but its photo did not: the person has to add it again. */
  photoNotSent?: boolean;
}

const WAITING_KEY = "@citizen_reports_waiting_v1";
const RETRY_INTERVAL_MS = 60000;

const isWaiting = (item: WaitingReport) => !item.sent && !item.refusedReason;

const waitingListeners = new Set<(list: WaitingReport[]) => void>();
let retryTimer: ReturnType<typeof setInterval> | null = null;
let sending: Promise<void> | null = null;
// Changes run one after another, so two of them cannot overwrite each other.
let lastChange: Promise<unknown> = Promise.resolve();

async function readWaiting(): Promise<WaitingReport[]> {
  const raw = await AsyncStorage.getItem(WAITING_KEY);
  const list: unknown = raw ? JSON.parse(raw) : [];
  return Array.isArray(list) ? (list as WaitingReport[]) : [];
}

export async function listWaitingReports(): Promise<WaitingReport[]> {
  return readWaiting().catch(() => []);
}

function keepTrying(list: WaitingReport[]) {
  const waiting = shouldUseApi() && list.some(isWaiting);
  if (waiting && !retryTimer) {
    retryTimer = setInterval(() => void sendWaitingReports(), RETRY_INTERVAL_MS);
  } else if (!waiting && retryTimer) {
    clearInterval(retryTimer);
    retryTimer = null;
  }
}

function changeWaiting(change: (list: WaitingReport[]) => WaitingReport[]): Promise<void> {
  const done = lastChange.then(async () => {
    const next = change(await readWaiting());
    await AsyncStorage.setItem(WAITING_KEY, JSON.stringify(next));
    keepTrying(next);
    waitingListeners.forEach((listener) => listener(next));
  });
  lastChange = done.catch(() => undefined);
  return done;
}

const changeOne = (clientId: string, change: (item: WaitingReport) => WaitingReport) =>
  changeWaiting((list) => list.map((item) => (item.submission.clientId === clientId ? change(item) : item)));

/** Calls back with the list now and after every change. Returns the function that stops it. */
export function watchWaitingReports(listener: (list: WaitingReport[]) => void): () => void {
  waitingListeners.add(listener);
  void listWaitingReports().then((list) => {
    if (waitingListeners.has(listener)) listener(list);
  });
  return () => {
    waitingListeners.delete(listener);
  };
}

/** Keep a report that could not be sent. Rejects if the device could not store it. */
export function keepReportForLater(submission: KeptSubmission): Promise<void> {
  const kept: WaitingReport = { submission, savedAt: new Date().toISOString() };
  return changeWaiting((list) => [kept, ...list.filter((item) => item.submission.clientId !== submission.clientId)]);
}

export function removeWaitingReport(clientId: string): Promise<void> {
  return changeWaiting((list) => list.filter((item) => item.submission.clientId !== clientId));
}

/**
 * Try every report still waiting. Safe to call at any time: one pass runs at a
 * time, and it never rejects (what could not be sent or recorded stays for the
 * next pass, where the clientId keeps a repeat from becoming a second report).
 */
export function sendWaitingReports(): Promise<void> {
  if (!shouldUseApi()) return Promise.resolve();
  sending ??= sendEachWaiting()
    .catch(() => undefined)
    .finally(() => {
      sending = null;
    });
  return sending;
}

async function sendEachWaiting(): Promise<void> {
  const list = await listWaitingReports();
  for (const item of list.filter(isWaiting)) {
    const { submission } = item;
    const { clientId, photoUri } = submission;
    const isThis = (entry: WaitingReport) => entry.submission.clientId === clientId;
    // Deleted since the pass began: it is not sent.
    if (!(await listWaitingReports()).some(isThis)) continue;
    const result = await sendCitizenReport(submission);
    if (result.ok) {
      const { report } = result;
      // The photo counts as not sent until its upload has gone through, so a
      // crash in between leaves the person asked to add it again, not misled.
      // If it was deleted while on its way it comes back as sent: it did go,
      // and the person must not believe no agency has it.
      await changeWaiting((current) => {
        const sentItem = { ...(current.find(isThis) ?? item), sent: report, photoNotSent: Boolean(photoUri) };
        return current.some(isThis) ? current.map((entry) => (isThis(entry) ? sentItem : entry)) : [sentItem, ...current];
      });
      // Proof that this device filed the report (export, erasure, adding a photo).
      await rememberReportKey(report.reference, clientId).catch(() => undefined);
      if (photoUri) await sendWaitingPhoto(clientId, photoUri);
    } else if (result.refused) {
      await changeOne(clientId, (item) => ({ ...item, refusedReason: result.reason }));
    }
    // Anything else stays waiting for the next pass.
  }
  keepTrying(await listWaitingReports());
}

/** Upload the photo of a report that has been sent. False when it did not go. */
export async function sendWaitingPhoto(clientId: string, photoUri: string): Promise<boolean> {
  const item = (await listWaitingReports()).find((entry) => entry.submission.clientId === clientId);
  if (!item?.sent) return false;
  const uploaded = await uploadReportPhoto(item.sent.reference, photoUri, clientId).catch(() => false);
  if (uploaded) await changeOne(clientId, (entry) => ({ ...entry, photoNotSent: false }));
  return uploaded;
}

/**
 * Submit a report that must reach the server to count: an emergency alert or a
 * complaint about an officer. It is never kept on the device, in any mode, so
 * the caller can tell the person plainly when it was not sent.
 */
export async function submitReportOnline(input: CitizenIncidentSubmission): Promise<SendResult> {
  return postCitizenReport(input, "submitReportOnline");
}

/**
 * Look a report up by its reference. Null means there is no such report.
 * Throws, with words for the person, when the server could not be asked:
 * "could not check" must not read as "your report does not exist".
 */
export async function trackCitizenReportByReference(
  reference: string,
): Promise<CitizenIncidentReceipt | null> {
  if (!shouldUseApi()) return findCitizenIncidentByReference(reference);

  const encoded = encodeURIComponent(reference.trim());
  const api = await mobileApiFetch<{ report?: CitizenIncidentReceipt; case?: CitizenIncidentReceipt }>({
    method: "GET",
    path: `/citizen-reports/track/${encoded}`,
  });

  if (api.ok) return api.data.report ?? api.data.case ?? null;
  if (api.status === 404) return null;
  logFailure("trackCitizenReportByReference", api.error);
  throw new Error(api.status ? api.error : SERVER_NOT_REACHED);
}

// The staff calls below keep their shape for the screens that use them: when
// the server cannot be asked, a list comes back empty and a change comes back
// null (not done). The sample reports of the device store are never offered in
// the server's place.

export async function listReports(): Promise<CitizenIncidentReceipt[]> {
  if (!shouldUseApi()) return listCitizenIncidentReports();

  const api = await mobileApiFetch<{ reports?: CitizenIncidentReceipt[]; cases?: CitizenIncidentReceipt[] }>({
    method: "GET",
    path: "/reports",
    requireAuth: true,
  });

  if (api.ok) return api.data.reports ?? api.data.cases ?? [];
  logFailure("listReports", api.error);
  return [];
}

export async function listReportsByAgency(
  agency: string,
): Promise<CitizenIncidentReceipt[]> {
  if (!shouldUseApi()) return listCitizenIncidentReportsByAgency(agency);

  const api = await mobileApiFetch<{ reports?: CitizenIncidentReceipt[]; cases?: CitizenIncidentReceipt[] }>({
    method: "GET",
    path: `/agencies/${agency}/reports`,
    requireAuth: true,
  });

  if (api.ok) return api.data.reports ?? api.data.cases ?? [];
  logFailure("listReportsByAgency", api.error);
  return [];
}

/**
 * One page of a staff report list: every report (agency "all", admins) or one
 * agency's. Pass the nextCursor of the previous page to read the next one; no
 * nextCursor means the list is complete. The offline demonstration build has
 * no paging: its device reports come back as a single, complete page.
 */
export async function listReportsPage(
  agency: string | "all",
  options: { cursor?: string; limit?: number } = {},
): Promise<PageResult<CitizenIncidentReceipt>> {
  if (!shouldUseApi()) {
    const reports = agency === "all" ? await listCitizenIncidentReports() : await listCitizenIncidentReportsByAgency(agency);
    return { ok: true, items: reports };
  }

  const params = new URLSearchParams();
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.limit) params.set("limit", String(options.limit));
  const qs = params.toString();
  const base = agency === "all" ? "/reports" : `/agencies/${encodeURIComponent(agency)}/reports`;
  const api = await mobileApiFetch<{ reports?: CitizenIncidentReceipt[]; nextCursor?: string | null }>({
    method: "GET",
    path: `${base}${qs ? `?${qs}` : ""}`,
    requireAuth: true,
  });

  if (api.ok) return { ok: true, items: api.data.reports ?? [], nextCursor: api.data.nextCursor ?? undefined };
  logFailure("listReportsPage", api.error);
  return { ok: false, error: api.status ? api.error : SERVER_NOT_REACHED };
}

export async function getReportById(
  idOrReference: string,
): Promise<CitizenIncidentReceipt | null> {
  if (!shouldUseApi()) return findCitizenIncidentByReference(idOrReference);

  const api = await mobileApiFetch<{ report?: CitizenIncidentReceipt; case?: CitizenIncidentReceipt }>({
    method: "GET",
    path: `/reports/${encodeURIComponent(idOrReference)}`,
    requireAuth: true,
  });

  if (api.ok) return api.data.report ?? api.data.case ?? null;
  logFailure("getReportById", api.error);
  return null;
}

export async function updateReportStatus(
  input: StatusUpdateInput,
): Promise<CitizenIncidentReceipt | null> {
  if (!shouldUseApi()) return updateCitizenIncidentStatusMock(input);

  const api = await mobileApiFetch<{ report?: CitizenIncidentReceipt; case?: CitizenIncidentReceipt }, StatusUpdateInput>({
    method: "PATCH",
    path: `/reports/${encodeURIComponent(input.reference)}/status`,
    body: input,
    requireAuth: true,
  });

  if (api.ok) return api.data.report ?? api.data.case ?? null;
  logFailure("updateReportStatus", api.error);
  return null;
}

export async function reassignReport(
  input: ReassignInput,
): Promise<CitizenIncidentReceipt | null> {
  if (!shouldUseApi()) return reassignCitizenIncidentAgencyMock(input);

  const api = await mobileApiFetch<{ report?: CitizenIncidentReceipt; case?: CitizenIncidentReceipt }, ReassignInput>({
    method: "POST",
    path: `/reports/${encodeURIComponent(input.reference)}/reassign`,
    body: input,
    requireAuth: true,
  });

  if (api.ok) return api.data.report ?? api.data.case ?? null;
  logFailure("reassignReport", api.error);
  return null;
}

export async function appendTimelineEntry(
  input: TimelineInput,
): Promise<CitizenIncidentReceipt | null> {
  if (!shouldUseApi()) return appendCitizenIncidentTimelineMock(input);

  const api = await mobileApiFetch<{ report?: CitizenIncidentReceipt; case?: CitizenIncidentReceipt }, TimelineInput>({
    method: "POST",
    path: `/reports/${encodeURIComponent(input.reference)}/timeline`,
    body: input,
    requireAuth: true,
  });

  if (api.ok) return api.data.report ?? api.data.case ?? null;
  logFailure("appendTimelineEntry", api.error);
  return null;
}

// ── Staff changes that say why they failed ─────────────────────────────────
// The report detail screen needs more than "not done": a 409 means the report
// moved on (someone else changed it, or it is already closed), so the screen
// shows the server's words and loads the report again.

export type StaffChangeResult =
  | { ok: true; report: CitizenIncidentReceipt }
  | {
      ok: false;
      /** The report has changed since it was shown: load it again. */
      conflict: boolean;
      /** Why, in words for the person. */
      error: string;
    };

function staffChangeFailure(method: string, api: { status?: number; error: string }): StaffChangeResult {
  logFailure(method, api.error);
  return { ok: false, conflict: api.status === 409, error: api.status ? api.error : SERVER_NOT_REACHED };
}

const NOT_FOUND_ON_DEVICE: StaffChangeResult = { ok: false, conflict: true, error: "This report is no longer on this device." };

/**
 * Reject a report that is still open. `expectedStatus` is the status the
 * screen showed: if someone else changed the report meanwhile the server
 * refuses (409) rather than overwrite what they did.
 */
export async function rejectReport(input: {
  reference: string;
  expectedStatus: CitizenIncidentStatus;
  actorName: string;
  actorAgencyLabel: string;
}): Promise<StaffChangeResult> {
  if (!shouldUseApi()) {
    const report = await updateCitizenIncidentStatusMock({ ...input, status: "rejected" });
    return report ? { ok: true, report } : NOT_FOUND_ON_DEVICE;
  }
  const api = await mobileApiFetch<{ report?: CitizenIncidentReceipt }>({
    method: "PATCH",
    path: `/reports/${encodeURIComponent(input.reference)}/status`,
    body: { status: "rejected", expectedStatus: input.expectedStatus },
    requireAuth: true,
  });
  if (api.ok && api.data.report) return { ok: true, report: api.data.report };
  return staffChangeFailure("rejectReport", api.ok ? { error: "the answer carried no report" } : api);
}

/** Add a staff note to a report's timeline. The citizen does not see it. */
export async function addReportNote(input: {
  reference: string;
  text: string;
  actorName: string;
}): Promise<StaffChangeResult> {
  const action = input.text.trim();
  if (!action) return { ok: false, conflict: false, error: "Write the note first." };
  if (!shouldUseApi()) {
    const report = await appendCitizenIncidentTimelineMock({ reference: input.reference, action, actorName: input.actorName });
    return report ? { ok: true, report } : NOT_FOUND_ON_DEVICE;
  }
  const api = await mobileApiFetch<{ report?: CitizenIncidentReceipt }>({
    method: "POST",
    path: `/reports/${encodeURIComponent(input.reference)}/timeline`,
    body: { action },
    requireAuth: true,
  });
  if (api.ok && api.data.report) return { ok: true, report: api.data.report };
  return staffChangeFailure("addReportNote", api.ok ? { error: "the answer carried no report" } : api);
}

// Reports left waiting by an earlier visit go out as the app starts: this
// module is loaded with the app (the incident and theft contexts use it).
void sendWaitingReports();
