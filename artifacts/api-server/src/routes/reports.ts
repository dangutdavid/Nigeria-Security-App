import { Router, type IRouter, type Response } from "express";
import {
  ReportReassignSchema,
  ReportStatusUpdateSchema,
  ReportTimelineAppendSchema,
  type ReportStatus,
} from "@workspace/api-zod";
import {
  ANONYMIZED_TEXT,
  citizenReportStore,
  currentAgency,
  parseReportCursor,
  reportCursor,
  toReportPayload,
  type CitizenReportRecord,
  type ReportPage,
} from "../lib/citizenReportStore";
import { agencyStore } from "../lib/agencyStore";
import { notifyReassigned, notifyStatusChanged } from "../lib/notificationStore";
import { recordAuditEvent } from "../lib/auditStore";
import { logger } from "../lib/logger";
import { isAdminRole } from "../lib/auth";
import { requireAuth, requireCapability } from "../middlewares/authMiddleware";

const router: IRouter = Router();

function fail(res: Response, error: unknown) {
  logger.error({ err: error }, "Agency report request failed");
  res.status(500).json({ error: "Internal error processing the report request." });
}

// A list answers with the most recent reports, not the whole table: 500 unless
// the caller asks for another number, and never more than 1000.
function listLimit(query: unknown): number {
  const asked = Number((query as { limit?: unknown }).limit);
  return Number.isInteger(asked) && asked > 0 ? Math.min(asked, 1000) : 500;
}

const STATUSES = new Set<string>(["submitted", "triaged", "assigned", "in_progress", "resolved", "closed", "rejected"]);

/**
 * Optional list paging: ?status=a,b keeps those statuses, ?cursor= (the
 * nextCursor of the previous answer) continues after it. Without them the
 * answer is the newest reports, as before.
 */
function listPage(query: unknown): ReportPage {
  const { status, cursor } = query as { status?: unknown; cursor?: unknown };
  const statuses = typeof status === "string" ? status.split(",").filter((s) => STATUSES.has(s)) : [];
  return { statuses: statuses as ReportStatus[], after: parseReportCursor(cursor) };
}

function listAnswer(reports: CitizenReportRecord[], limit: number) {
  const last = reports[reports.length - 1];
  return { reports: reports.map(toReportPayload), nextCursor: reports.length === limit && last ? reportCursor(last) : undefined };
}

// PART 1 — All reports: admin / super_admin only.
router.get("/reports", async (req, res) => {
  if (!requireCapability(req, res, "report:view_all")) return;
  try {
    const limit = listLimit(req.query);
    res.json(listAnswer(await citizenReportStore.list(limit, listPage(req.query)), limit));
  } catch (error) {
    fail(res, error);
  }
});

// Per-agency report list: admins, or users of that agency only.
router.get("/agencies/:agency/reports", async (req, res) => {
  if (!requireCapability(req, res, "report:view_agency", { agency: req.params.agency })) return;
  try {
    const limit = listLimit(req.query);
    res.json(listAnswer(await citizenReportStore.listByAgency(req.params.agency, limit, listPage(req.query)), limit));
  } catch (error) {
    fail(res, error);
  }
});

// PART 2 — Agency dashboard metrics: admins, or users of that agency only.
router.get("/agencies/:agency/dashboard", async (req, res) => {
  if (!requireCapability(req, res, "agency:dashboard", { agency: req.params.agency })) return;
  try {
    res.json({ agency: req.params.agency, metrics: await citizenReportStore.dashboardMetrics(req.params.agency) });
  } catch (error) {
    fail(res, error);
  }
});

// PART 3 — Report detail: admins, or users of the report's current agency.
router.get("/reports/:id", async (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  try {
    const report = await citizenReportStore.findByIdOrReference(req.params.id);
    if (!report) {
      res.status(404).json({ error: `No report found for ${req.params.id}` });
      return;
    }
    if (!isAdminRole(auth.role) && auth.agency.toLowerCase() !== currentAgency(report).toLowerCase()) {
      res.status(403).json({ error: "You can only view your own agency's reports." });
      return;
    }
    res.json({ report: toReportPayload(report) });
  } catch (error) {
    fail(res, error);
  }
});

/** Progress order; a report only moves forward along it. */
const STATUS_ORDER: ReportStatus[] = ["submitted", "triaged", "assigned", "in_progress", "resolved", "closed"];
const TERMINAL: ReportStatus[] = ["closed", "rejected"];

/**
 * Why this change is refused, or null when allowed. A report moves forward
 * (stages may be skipped) or is rejected while still open; a closed or
 * rejected report is reopened only by an administrator.
 */
function transitionProblem(from: ReportStatus, to: ReportStatus, role: string): string | null {
  if (from === to) return `The report is already ${from}.`;
  if (TERMINAL.includes(from)) return isAdminRole(role as never) ? null : "Only an administrator can reopen a closed or rejected report.";
  if (to === "rejected") return null;
  if (STATUS_ORDER.indexOf(to) < STATUS_ORDER.indexOf(from)) {
    return isAdminRole(role as never) ? null : `A ${from} report cannot go back to ${to}.`;
  }
  return null;
}

// PART 4 — Status update: admins, or agency users of the report's current agency.
router.patch("/reports/:id/status", async (req, res) => {
  const auth = requireCapability(req, res, "report:update_status");
  if (!auth) return;
  const result = ReportStatusUpdateSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: "Validation failed", issues: result.error.flatten() });
    return;
  }
  try {
    const existing = await citizenReportStore.findByIdOrReference(req.params.id);
    if (!existing) {
      res.status(404).json({ error: `No report found for ${req.params.id}` });
      return;
    }
    if (!isAdminRole(auth.role) && auth.agency.toLowerCase() !== currentAgency(existing).toLowerCase()) {
      res.status(403).json({ error: "You can only update your own agency's reports." });
      return;
    }
    if (existing.description === ANONYMIZED_TEXT) {
      res.status(409).json({ error: "This report's personal data was erased; it can no longer change." });
      return;
    }
    // Optional: the status the caller's screen showed. A different one means
    // someone else moved the report meanwhile.
    const expected = (req.body as { expectedStatus?: unknown }).expectedStatus;
    if (typeof expected === "string" && expected !== existing.status) {
      res.status(409).json({ error: "The report was updated by someone else.", report: toReportPayload(existing) });
      return;
    }
    const problem = transitionProblem(existing.status, result.data.status, auth.role);
    if (problem) {
      res.status(409).json({ error: problem, report: toReportPayload(existing) });
      return;
    }
    const report = await citizenReportStore.updateStatus(
      req.params.id,
      result.data.status,
      result.data.note,
      auth.name,
      existing.status,
    );
    if (!report) {
      res.status(409).json({ error: "The report was updated by someone else. Reload it and try again." });
      return;
    }
    await notifyStatusChanged(report, auth.name);
    recordAuditEvent({
      type: "report",
      title: "Report status updated",
      detail: `${report.reference} moved to ${result.data.status}`,
      actorUserId: auth.sub,
      actorAgency: auth.agency,
      reportReference: report.reference,
    });
    res.json({ report: toReportPayload(report) });
  } catch (error) {
    fail(res, error);
  }
});

// PART 5 — Reassignment: admin / super_admin only.
router.post("/reports/:id/reassign", async (req, res) => {
  const adminAuth = requireCapability(req, res, "report:reassign");
  if (!adminAuth) return;
  const result = ReportReassignSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: "Validation failed", issues: result.error.flatten() });
    return;
  }
  const targetAgency = (result.data.agency ?? result.data.targetAgency)?.trim().toLowerCase();
  if (!targetAgency) {
    res.status(400).json({ error: "A target agency is required." });
    return;
  }
  try {
    // Only to an agency that exists and is switched on (or the oversight
    // desk), or nobody could ever see the report again.
    if (targetAgency !== "admin" && !(await agencyStore.findById(targetAgency))?.isActive) {
      res.status(400).json({ error: `No active agency ${targetAgency}.` });
      return;
    }
    const existing = await citizenReportStore.findByIdOrReference(req.params.id);
    if (!existing) {
      res.status(404).json({ error: `No report found for ${req.params.id}` });
      return;
    }
    const fromAgency = currentAgency(existing);
    if (fromAgency.toLowerCase() === targetAgency) {
      res.status(409).json({ error: "The report is already with that agency." });
      return;
    }
    if (existing.description === ANONYMIZED_TEXT) {
      res.status(409).json({ error: "This report's personal data was erased; it can no longer change." });
      return;
    }
    const report = await citizenReportStore.reassign(req.params.id, targetAgency, adminAuth.name);
    if (!report) {
      res.status(404).json({ error: `No report found for ${req.params.id}` });
      return;
    }
    await notifyReassigned(report, fromAgency, adminAuth.name);
    recordAuditEvent({
      type: "report",
      title: "Report reassigned",
      detail: `${report.reference} reassigned from ${fromAgency} to ${targetAgency}${result.data.reason ? `: ${result.data.reason.slice(0, 300)}` : ""}`,
      severity: "warning",
      actorUserId: adminAuth.sub,
      actorAgency: adminAuth.agency,
      reportReference: report.reference,
    });
    res.json({ report: toReportPayload(report) });
  } catch (error) {
    fail(res, error);
  }
});

// PART 6 — Append a staff note to the timeline: admins, or agency users of the
// report's agency. Notes are for staff; the citizen's tracking leaves them out.
router.post("/reports/:id/timeline", async (req, res) => {
  const auth = requireCapability(req, res, "report:update_status");
  if (!auth) return;
  const result = ReportTimelineAppendSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: "Validation failed", issues: result.error.flatten() });
    return;
  }
  try {
    const existing = await citizenReportStore.findByIdOrReference(req.params.id);
    if (!existing) {
      res.status(404).json({ error: `No report found for ${req.params.id}` });
      return;
    }
    if (!isAdminRole(auth.role) && auth.agency.toLowerCase() !== currentAgency(existing).toLowerCase()) {
      res.status(403).json({ error: "You can only update your own agency's reports." });
      return;
    }
    if (existing.description === ANONYMIZED_TEXT) {
      res.status(409).json({ error: "This report's personal data was erased; it can no longer change." });
      return;
    }
    const report = await citizenReportStore.appendTimeline(
      req.params.id,
      result.data.action,
      auth.name,
    );
    if (!report) {
      res.status(404).json({ error: `No report found for ${req.params.id}` });
      return;
    }
    res.json({ report: toReportPayload(report) });
  } catch (error) {
    fail(res, error);
  }
});

export default router;
