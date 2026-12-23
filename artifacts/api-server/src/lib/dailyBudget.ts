import type { NextFunction, Request, Response } from "express";
import { ephemeralIncrement } from "./ephemeralStore";
import { logger } from "./logger";

/**
 * Server-wide daily call budget. The per-IP rate limiter bounds a single
 * abuser; this bounds *aggregate* cost across all callers (e.g. a botnet with
 * thousands of IPs) so a public, unauthenticated endpoint that proxies paid LLM
 * calls can't run up an unbounded bill.
 *
 * Counted in the shared short-lived store, so with Redis the limit holds
 * across every API instance; without Redis it is per instance.
 */
export interface DailyBudgetOptions {
  /** Max allowed calls per UTC day. */
  max: number;
  /** Label used in the 503 message and logs. */
  name: string;
}

export function dailyBudget(options: DailyBudgetOptions) {
  return function dailyBudgetMiddleware(_req: Request, res: Response, next: NextFunction): void {
    // UTC calendar day — avoids DST and keeps instances aligned.
    const day = new Date().toISOString().slice(0, 10);
    void ephemeralIncrement(`budget:${options.name}:${day}`, 25 * 60 * 60 * 1000).then((count) => {
      if (count <= options.max) return next();
      logger.warn({ budget: options.name, max: options.max, day }, "Daily budget exhausted");
      res.setHeader("Retry-After", "3600");
      res.status(503).json({
        error: `The ${options.name} has reached today's usage limit. Please try again tomorrow.`,
        code: "daily_budget_exhausted",
      });
    }).catch(next);
  };
}
