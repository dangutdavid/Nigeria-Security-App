import { Router, type IRouter } from "express";
import { runAsSystem } from "@workspace/db";
import { citizenReportStore, type CitizenReportRecord } from "../lib/citizenReportStore";
import { logger } from "../lib/logger";
import { envInt } from "../lib/rateLimit";

/**
 * Public road alerts: where crashes and road hazards were reported in the last
 * 30 days. Only counts per area are published. Positions are rounded to about
 * one kilometre and no report text, reference or reporter detail leaves the
 * server, so a single report cannot be traced to a person.
 */
const router: IRouter = Router();

const WINDOW_DAYS = 30;
const MAX_ALERTS = 100;

export interface RoadAlert {
  id: string;
  latitude: number;
  longitude: number;
  area: string;
  crashes: number;
  hazards: number;
  lastReportedAt: string;
}

export function roadAlerts(reports: CitizenReportRecord[]): RoadAlert[] {
  const cells = new Map<string, RoadAlert>();
  for (const report of reports) {
    if (report.status === "rejected") continue;
    if (typeof report.latitude !== "number" || typeof report.longitude !== "number") continue;
    const latitude = Math.round(report.latitude * 100) / 100;
    const longitude = Math.round(report.longitude * 100) / 100;
    const id = `${latitude.toFixed(2)},${longitude.toFixed(2)}`;
    const alert = cells.get(id) ?? { id, latitude, longitude, area: "", crashes: 0, hazards: 0, lastReportedAt: "" };
    if (report.incidentType === "road_crash") alert.crashes += 1;
    else alert.hazards += 1;
    if (report.submittedAt > alert.lastReportedAt) alert.lastReportedAt = report.submittedAt;
    if (!alert.area) alert.area = [report.lga, report.state].filter(Boolean).join(", ");
    cells.set(id, alert);
  }
  return [...cells.values()]
    .sort((a, b) => b.crashes + b.hazards - (a.crashes + a.hazards) || b.lastReportedAt.localeCompare(a.lastReportedAt))
    .slice(0, MAX_ALERTS);
}

// The answer is the same for everyone, so it is worked out at most once per cache period.
let cache: { at: number; alerts: RoadAlert[] } | null = null;

router.get("/road-alerts", async (_req, res) => {
  try {
    const now = Date.now();
    if (!cache || now - cache.at > envInt("ROAD_ALERTS_CACHE_MS", 5 * 60 * 1000)) {
      const since = new Date(now - WINDOW_DAYS * 86_400_000);
      // PRIVILEGE BOUNDARY: reads reports of every agency as system; only the counts above leave.
      const reports = await runAsSystem(() => citizenReportStore.listRoadReportsSince(since));
      cache = { at: now, alerts: roadAlerts(reports) };
    }
    res.json({ windowDays: WINDOW_DAYS, alerts: cache.alerts });
  } catch (error) {
    logger.error({ err: error }, "Road alerts request failed");
    res.status(500).json({ error: "Internal error loading road alerts." });
  }
});

export default router;
