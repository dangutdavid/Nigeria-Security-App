import type { NextFunction, Request, Response } from "express";

/**
 * Baseline security headers for a JSON API (no helmet dependency needed).
 * The CSP is strict because this server never serves HTML.
 */
export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  // Responses carry session tokens, case data and one-time secrets: nothing
  // here may be kept by a browser or a shared cache. A route that serves a
  // public file sets its own value afterwards.
  res.setHeader("Cache-Control", "no-store");
  if (process.env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasForbiddenKey(value: unknown, depth = 0): boolean {
  if (depth > 10 || value === null || typeof value !== "object") return false;
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasForbiddenKey((value as Record<string, unknown>)[key], depth + 1)) return true;
  }
  return false;
}

/**
 * Defence-in-depth beyond per-route Zod validation: reject JSON bodies that
 * smuggle prototype-pollution keys before any handler touches them.
 */
export function rejectPollutedBodies(req: Request, res: Response, next: NextFunction): void {
  const parsed = req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body);
  if (parsed && hasForbiddenKey(req.body)) {
    res.status(400).json({ error: "Request body contains forbidden keys.", code: "bad_request_body" });
    return;
  }
  // Postgres cannot hold a NUL character in text: a value carrying one would
  // make the database fail the query (a 500 and an error log for anyone who
  // asks). No real value contains it, so refuse it up front, in the address
  // and query as well as in a JSON body (where JSON.stringify writes \u0000).
  if (/%00/i.test(req.url) || (parsed && JSON.stringify(req.body).includes("\\u0000"))) {
    res.status(400).json({ error: "Request contains a NUL character.", code: "bad_request_body" });
    return;
  }
  next();
}
