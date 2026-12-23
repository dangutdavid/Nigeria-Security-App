import { timingSafeEqual } from "node:crypto";
import { Router, type IRouter } from "express";
import { metricsRegistry } from "../lib/metrics";

const router: IRouter = Router();

/**
 * Prometheus scrape endpoint. When METRICS_TOKEN is set, requires
 * `Authorization: Bearer <token>` — set it in any deployment where /api is
 * internet-facing so route names and traffic volumes aren't public. Without
 * the env var the endpoint is open in development and absent in production.
 */
router.get("/metrics", async (req, res) => {
  const token = process.env["METRICS_TOKEN"];
  if (!token && process.env.NODE_ENV === "production") {
    res.status(404).json({ error: "Not found." });
    return;
  }
  if (token) {
    const given = Buffer.from(req.header("authorization") ?? "");
    const expected = Buffer.from(`Bearer ${token}`);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      res.status(401).json({ error: "Metrics authentication required." });
      return;
    }
  }
  res.setHeader("Content-Type", metricsRegistry.contentType);
  res.send(await metricsRegistry.metrics());
});

export default router;
