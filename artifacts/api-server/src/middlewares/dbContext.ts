import type { NextFunction, Request, Response } from "express";
import { isDbConfigured, withDbContext, type DbRole } from "@workspace/db";
import { getAuth } from "./authMiddleware";
import { logger } from "../lib/logger";

// The assistant keeps nothing in the database and its replies take seconds:
// holding a connection for it would let chat traffic starve everything else.
// File uploads take a connection only once their body has arrived (see
// dbContextAfterBody), so a slow sender cannot hold one while it trickles
// bytes. Express matches routes without regard to case, so these tests do too.
const SKIP_PATHS = [/^\/api\/assistant(\/|$)/i];
const UPLOAD_PATHS = [
  /^\/api\/reports\/[^/]+\/evidence\/[^/]+\/content\/?$/i,
  /^\/api\/agency-records\/[^/]+\/[^/]+\/files\/[^/]+\/?$/i,
];

function isUpload(req: Request): boolean {
  return req.method === "PUT" && UPLOAD_PATHS.some((pattern) => pattern.test(req.path));
}

/** Longest a request may keep its connection, as a backstop against leaks. */
function leaseLimitMs(): number {
  const value = Number(process.env.DATABASE_REQUEST_LEASE_MS);
  return Number.isFinite(value) && value > 0 ? value : 120_000;
}

/**
 * Free this request's database connection now, before the response ends.
 * Used by handlers that stream a long response after their last query.
 * Any query the request makes afterwards is refused.
 */
export function releaseRequestDb(res: Response): void {
  const release = res.locals["releaseDb"] as (() => void) | undefined;
  release?.();
}

function bind(req: Request, res: Response, next: NextFunction): void {
  const auth = getAuth(req);
  const context = auth
    ? { role: auth.role as DbRole, agency: auth.agency, userId: auth.sub }
    : { role: "anonymous" as const };

  // Listen for the end of the response before waiting for a connection. If the
  // client hangs up while we wait, 'close' has already fired by the time the
  // connection arrives, so we also check whether the response is already over;
  // otherwise the connection would never be given back.
  let done = false;
  let finish: () => void = () => {
    done = true;
  };
  const onEnd = () => finish();
  res.once("finish", onEnd);
  res.once("close", onEnd);
  res.locals["releaseDb"] = onEnd;

  withDbContext(
    context,
    () =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          logger.warn({ path: req.path }, "Request kept its database connection too long; releasing it");
          resolve();
        }, leaseLimitMs());
        timer.unref();
        finish = () => {
          clearTimeout(timer);
          resolve();
        };
        if (done || res.writableEnded || res.destroyed || req.socket?.destroyed) {
          finish();
          return;
        }
        next();
      }),
  ).catch((err) => {
    logger.error({ err }, "Failed to establish database security context");
    if (!res.headersSent && !res.destroyed) res.status(503).json({ error: "Service temporarily unavailable." });
  });
}

/**
 * Bind every request to a database connection that carries the caller's
 * identity, so Postgres row-level security (migration 0004) scopes every query
 * to what this caller may see. Runs after attachAuth: identity comes ONLY from
 * the server-verified token, never from client-supplied headers.
 *
 * The connection is held until the response finishes, then its settings are
 * wiped before it returns to the pool (see withDbContext).
 */
export function dbContext(req: Request, res: Response, next: NextFunction): void {
  if (!isDbConfigured() || SKIP_PATHS.some((pattern) => pattern.test(req.path)) || isUpload(req)) {
    next();
    return;
  }
  bind(req, res, next);
}

/**
 * The same binding for upload routes, mounted after their body parser so the
 * connection is taken only once the whole body has been received.
 */
export function dbContextAfterBody(req: Request, res: Response, next: NextFunction): void {
  if (!isDbConfigured() || res.locals["releaseDb"]) {
    next();
    return;
  }
  bind(req, res, next);
}
