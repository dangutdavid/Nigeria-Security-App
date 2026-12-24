import { Router, type IRouter, type Request, type Response } from "express";
import { runAsSystem } from "@workspace/db";
import {
  NotificationFilterSchema,
  PushTokenSchema,
} from "@workspace/api-zod";
import { notificationStore, type NotificationFilterInput, type NotificationRecord } from "../lib/notificationStore";
import { logger } from "../lib/logger";
import { isAdminRole } from "../lib/auth";
import { getAuth, requireAuth } from "../middlewares/authMiddleware";
import { referenceLookupLimiter } from "./citizen-reports";
import type { NextFunction } from "express";

const router: IRouter = Router();

function fail(res: Response, error: unknown) {
  logger.error({ err: error }, "Notification request failed");
  res.status(500).json({ error: "Internal error processing the notification request." });
}

/**
 * Authorize a notification filter and return the effective (scoped) filter, or
 * null if a 401/403 response was already sent.
 *
 * - Citizen-safe public path: a lookup by `reportReference` (citizen audience)
 *   needs no token, so the citizen track/notification flow keeps working.
 * - Otherwise auth is required: admins may query anything; agency users are
 *   limited to their own agency and cannot request admin notifications.
 */
function authorizeNotificationFilter(
  req: Request,
  res: Response,
  filter: NotificationFilterInput,
): NotificationFilterInput | null {
  if (filter.reportReference && (!filter.audience || filter.audience === "citizen")) {
    return { ...filter, audience: "citizen" };
  }
  const auth = requireAuth(req, res);
  if (!auth) return null;
  if (isAdminRole(auth.role)) return filter;
  if (filter.audience === "admin" || filter.agency === "admin") {
    res.status(403).json({ error: "Administrator access required." });
    return null;
  }
  if (filter.agency && filter.agency.toLowerCase() !== auth.agency.toLowerCase()) {
    res.status(403).json({ error: "You can only access your own agency's notifications." });
    return null;
  }
  // The scope is built here, not left to the database alone: naming only an
  // audience must not match every agency's or every citizen's notifications.
  const reportReference = filter.reportReference;
  if (filter.agency || filter.audience === "agency") {
    return { audience: "agency", agency: auth.agency.toLowerCase(), reportReference };
  }
  if (filter.audience === "citizen") {
    res.status(403).json({ error: "Citizen notifications are looked up by report reference." });
    return null;
  }
  // "Mine" means the signed-in user, whatever id the app holds for them.
  if (filter.userId || filter.audience === "user") return { userId: auth.sub, reportReference };
  return filter;
}

/** Whether a staff caller may see this one notification (same scope as above). */
function canSee(auth: { role: string; agency: string; sub: string }, n: NotificationRecord): boolean {
  if (isAdminRole(auth.role as never)) return true;
  if (n.audience === "agency" && n.agency?.toLowerCase() === auth.agency.toLowerCase()) return true;
  return Boolean(n.userId) && n.userId === auth.sub;
}

/** Optional paging for the list: at most `limit` (default 200), older than `before`. */
function pageFromQuery(query: Record<string, unknown>): { limit: number; before?: string } {
  const asked = Number(query.limit);
  const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, 500) : 200;
  const before = typeof query.before === "string" && !Number.isNaN(Date.parse(query.before)) ? new Date(query.before).toISOString() : undefined;
  return { limit, before };
}

/** Lookups without a session are by report reference: count them as guesses. */
function limitPublicLookups(req: Request, res: Response, next: NextFunction) {
  if (getAuth(req)) next();
  else void referenceLookupLimiter(req, res, next);
}

function filterFromQuery(query: Record<string, unknown>): NotificationFilterInput {
  const get = (key: string): string | undefined => {
    const value = query[key];
    return typeof value === "string" && value.length > 0 ? value : undefined;
  };
  const audience = get("audience");
  return {
    userId: get("userId"),
    agency: get("agency"),
    audience:
      audience === "citizen" || audience === "agency" || audience === "admin" || audience === "user"
        ? audience
        : undefined,
    reportReference: get("reportReference"),
  };
}

// List notifications — citizen-by-reference is public; agency/admin require auth + scope.
router.get("/notifications", limitPublicLookups, async (req, res) => {
  const filter = authorizeNotificationFilter(req, res, filterFromQuery(req.query as Record<string, unknown>));
  if (!filter) return;
  try {
    const page = pageFromQuery(req.query as Record<string, unknown>);
    const notifications = await notificationStore.list(filter, page);
    // Pass nextBefore as ?before= to read the next, older page.
    res.json({
      notifications,
      nextBefore: notifications.length === page.limit ? notifications[notifications.length - 1]?.createdAt : undefined,
    });
  } catch (error) {
    fail(res, error);
  }
});

// Unread count — same scoping as list.
router.post("/notifications/unread-count", limitPublicLookups, async (req, res) => {
  const result = NotificationFilterSchema.safeParse(req.body ?? {});
  if (!result.success) {
    res.status(400).json({ error: "Validation failed", issues: result.error.flatten() });
    return;
  }
  const filter = authorizeNotificationFilter(req, res, result.data);
  if (!filter) return;
  try {
    res.json({ count: await notificationStore.unreadCount(filter) });
  } catch (error) {
    fail(res, error);
  }
});

// Mark all matching notifications read — same scoping as list.
router.patch("/notifications/read-all", limitPublicLookups, async (req, res) => {
  const result = NotificationFilterSchema.safeParse(req.body ?? {});
  if (!result.success) {
    res.status(400).json({ error: "Validation failed", issues: result.error.flatten() });
    return;
  }
  const filter = authorizeNotificationFilter(req, res, result.data);
  if (!filter) return;
  try {
    res.json({ ok: true, updated: await notificationStore.markAllRead(filter) });
  } catch (error) {
    fail(res, error);
  }
});

// Mark a single notification read — requires an authenticated user.
router.patch("/notifications/:id/read", async (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  try {
    const existing = await notificationStore.get(req.params.id);
    const found = existing && canSee(auth, existing) ? await notificationStore.markRead(req.params.id) : false;
    if (!found) {
      res.status(404).json({ error: `No notification found for ${req.params.id}` });
      return;
    }
    res.json({ ok: true });
  } catch (error) {
    fail(res, error);
  }
});

// Register a push token — requires auth; associate with the authenticated user/agency.
router.post("/push-tokens", async (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const result = PushTokenSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: "Validation failed", issues: result.error.flatten() });
    return;
  }
  try {
    // PRIVILEGE BOUNDARY: a device belongs to whoever signed in on it last.
    // When another officer signs in on a shared phone, the token's row still
    // names the previous owner, which row-level security would not let this
    // caller update. Owner and agency come only from the verified session.
    const record = await runAsSystem(() =>
      notificationStore.savePushToken({
        ...result.data,
        userId: auth.sub,
        agency: auth.agency,
      }),
    );
    res.status(201).json({ ok: true, token: record.token });
  } catch (error) {
    fail(res, error);
  }
});

// Unregister this device (on sign-out): only the caller's own token.
router.delete("/push-tokens", async (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const token = (req.body as { token?: unknown } | undefined)?.token;
  if (typeof token !== "string" || token.length === 0 || token.length > 512) {
    res.status(400).json({ error: "A push token is required." });
    return;
  }
  try {
    const removed = await notificationStore.deletePushTokens({ userId: auth.sub, tokens: [token] });
    res.json({ ok: true, removed });
  } catch (error) {
    fail(res, error);
  }
});

export default router;
