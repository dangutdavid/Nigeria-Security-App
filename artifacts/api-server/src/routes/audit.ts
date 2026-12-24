import { Router, type IRouter, type Response } from "express";
import { auditCursor, auditStore, parseAuditCursor, type AuditSeverity } from "../lib/auditStore";
import { requireCapability } from "../middlewares/authMiddleware";
import { logger } from "../lib/logger";

const router: IRouter = Router();

function fail(res: Response, error: unknown) {
  logger.error({ err: error }, "Audit request failed");
  res.status(500).json({ error: "Internal error processing the audit request." });
}

const SEVERITIES = new Set(["info", "warning", "critical"]);

function isoOrUndefined(value: string | undefined): string | undefined {
  return value && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : undefined;
}

function parseFilter(req: { query: Record<string, unknown> }) {
  const { type, severity, agency, limit, from, to, cursor } = req.query as Record<string, string | undefined>;
  return {
    type: type || undefined,
    severity: severity && SEVERITIES.has(severity) ? (severity as AuditSeverity) : undefined,
    agency: agency || undefined,
    from: isoOrUndefined(from),
    to: isoOrUndefined(to),
    after: parseAuditCursor(cursor),
    limit: limit ? Math.min(Math.max(Number(limit) || 0, 1), 1000) : undefined,
  };
}

/**
 * A spreadsheet runs a cell that starts with =, +, -, @, tab or carriage
 * return as a formula; such values (a plate typed by anyone, for instance)
 * are prefixed with a quote so they open as text.
 */
function csvCell(value: unknown): string {
  const text = String(value ?? "");
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** Most rows one export will hold; narrow the range for more. */
const EXPORT_MAX_ROWS = 100_000;

// PART 1 — Query audit events (admin only).
router.get("/audit-logs", async (req, res) => {
  if (!requireCapability(req, res, "audit:read")) return;
  try {
    const filter = parseFilter(req);
    const auditLogs = await auditStore.list(filter);
    const limit = filter.limit ?? 200;
    // Pass nextCursor as ?cursor= for the next, older page.
    const last = auditLogs[auditLogs.length - 1];
    res.json({ auditLogs, nextCursor: auditLogs.length === limit && last ? auditCursor(last) : undefined });
  } catch (error) {
    fail(res, error);
  }
});

// PART 2 — CSV export (admin only).
router.get("/audit-logs/export", async (req, res) => {
  if (!requireCapability(req, res, "audit:read")) return;
  try {
    // Every event in the chosen range (from/to), read page by page, not just
    // the newest thousand; the file says when it had to stop.
    const filter = parseFilter(req);
    const header = "id,createdAt,type,severity,title,detail,actorUserId,actorAgency,targetId,reportReference";
    const lines = [header];
    let after = filter.after;
    let count = 0;
    for (;;) {
      const page = await auditStore.list({ ...filter, after, limit: 1000 });
      for (const r of page) {
        lines.push(
          [r.id, r.createdAt, r.type, r.severity, r.title, r.detail, r.actorUserId, r.actorAgency, r.targetId, r.reportReference]
            .map(csvCell)
            .join(","),
        );
      }
      count += page.length;
      const last = page[page.length - 1];
      if (page.length < 1000 || !last) break;
      after = { createdAt: last.createdAt, id: last.id };
      if (count >= EXPORT_MAX_ROWS) {
        lines.push(csvCell(`Export stopped after ${count} rows; continue with cursor=${auditCursor(last)}`));
        break;
      }
    }
    const csv = lines.join("\n");
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="audit-logs.csv"');
    res.send(csv);
  } catch (error) {
    fail(res, error);
  }
});

export default router;
