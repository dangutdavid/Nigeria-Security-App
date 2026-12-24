import { Router, type IRouter, type Response } from "express";
import {
  AdminUserCreateSchema,
  AdminUserResetPinSchema,
  AdminUserUpdateSchema,
} from "@workspace/api-zod";
import {
  newPinProblem,
  userRepository,
  type AdminUserFilter,
  type AuthClaims,
  type Role,
  type SessionState,
} from "../lib/auth";
import { runAsSystem } from "@workspace/db";
import { notificationStore } from "../lib/notificationStore";
import { recordAuditEvent } from "../lib/auditStore";
import { requireCapability } from "../middlewares/authMiddleware";
import { logger } from "../lib/logger";

const router: IRouter = Router();

const ROLES: Role[] = ["citizen", "officer", "supervisor", "commander", "admin", "super_admin"];

function fail(res: Response, error: unknown) {
  logger.error({ err: error }, "Admin user request failed");
  res.status(500).json({ error: "Internal error processing the user request." });
}

/** Write operations require the DB-backed repository. */
function requireDbRepo(res: Response): boolean {
  if (userRepository.kind !== "db") {
    res.status(501).json({
      error: "User management requires the database (set DATABASE_URL). The demo repository is read-only.",
    });
    return false;
  }
  return true;
}

/**
 * An administrator manages accounts up to their own rank: only a super
 * administrator may touch, or hand out, the super administrator role. Without
 * this, any administrator could promote themselves.
 */
function outranks(actor: AuthClaims, role: Role | undefined): boolean {
  return role === "super_admin" && actor.role !== "super_admin";
}

/** The target's current role, or sends 403/404 and returns null. */
async function manageableTarget(actor: AuthClaims, userId: string, res: Response): Promise<SessionState | null> {
  const target = await userRepository.sessionState(userId);
  if (!target) {
    res.status(404).json({ error: `No user found for ${userId}` });
    return null;
  }
  if (outranks(actor, target.role)) {
    res.status(403).json({ error: "Only a super administrator can change a super administrator's account." });
    return null;
  }
  return target;
}

function audit(actor: AuthClaims, title: string, detail: string, targetId: string): void {
  recordAuditEvent({
    type: "admin",
    title,
    detail: `${actor.name} (${actor.badgeNumber}) ${detail}`,
    actorUserId: actor.sub,
    actorAgency: actor.agency,
    targetId,
    severity: "warning",
  });
}

/**
 * Stop pushing to the devices of an account whose access changed: alerts of
 * its old agency or role, and PIN-reset codes, must not reach a phone the
 * account no longer controls. The app registers again at the next sign-in.
 */
async function forgetDevices(userId: string): Promise<void> {
  // PRIVILEGE BOUNDARY: device rows are visible only to their owner; the
  // administrator was authorised for this account above.
  await runAsSystem(() => notificationStore.deletePushTokens({ userId }));
}

function isUniqueViolation(error: unknown): boolean {
  // Drizzle wraps the pg error (code 23505) as the `cause` of a query error.
  for (let cur: unknown = error; cur && typeof cur === "object"; cur = (cur as { cause?: unknown }).cause) {
    if ((cur as { code?: string }).code === "23505") return true;
  }
  return false;
}

// GET /api/admin/users — list users (admin only). Never returns PIN hashes.
router.get("/admin/users", async (req, res) => {
  if (!requireCapability(req, res, "user:manage")) return;
  const q = req.query as Record<string, unknown>;
  const filter: AdminUserFilter = {};
  if (typeof q.agency === "string" && q.agency) filter.agency = q.agency;
  if (typeof q.role === "string" && ROLES.includes(q.role as Role)) filter.role = q.role as Role;
  if (typeof q.status === "string") {
    if (q.status === "active") filter.isActive = true;
    else if (q.status === "inactive" || q.status === "suspended") filter.isActive = false;
  }
  try {
    res.json({ users: await userRepository.listUsers(filter) });
  } catch (error) {
    fail(res, error);
  }
});

// GET /api/agency/officers — the active staff of one agency, for choosing who
// a case is assigned to. Supervisors and commanders see their own agency only;
// administrators name the agency with ?agency=. Only what a picker needs is
// returned: no contact details, login times or account state.
router.get("/agency/officers", async (req, res) => {
  const requested = typeof req.query.agency === "string" ? req.query.agency.trim().toLowerCase() : "";
  const auth = requireCapability(req, res, "report:assign", { agency: requested || undefined });
  if (!auth) return;
  const agency = requested || auth.agency.toLowerCase();
  try {
    // PRIVILEGE BOUNDARY: account rows are readable only by administrators and
    // their owner; the caller was authorised for this agency just above.
    const users = await runAsSystem(() => userRepository.listUsers({ agency, isActive: true }));
    const officers = users
      .filter((u) => u.agency.toLowerCase() === agency && u.role !== "citizen" && u.role !== "super_admin")
      .map((u) => ({ id: u.id, name: u.displayName, badgeNumber: u.badgeNumber, role: u.role }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json({ officers });
  } catch (error) {
    fail(res, error);
  }
});

// POST /api/admin/users — create a user (admin only).
router.post("/admin/users", async (req, res) => {
  const auth = requireCapability(req, res, "user:manage");
  if (!auth) return;
  const result = AdminUserCreateSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: "Validation failed", issues: result.error.flatten() });
    return;
  }
  if (outranks(auth, result.data.role)) {
    res.status(403).json({ error: "Only a super administrator can create a super administrator." });
    return;
  }
  const pinProblem = newPinProblem(result.data.pin);
  if (pinProblem) {
    res.status(400).json({ error: pinProblem });
    return;
  }
  if (!requireDbRepo(res)) return;
  try {
    const user = await userRepository.createUser(result.data);
    audit(auth, "User created", `created ${user.badgeNumber} as ${user.role} in ${user.agency}`, user.id);
    res.status(201).json({ user });
  } catch (error) {
    if (isUniqueViolation(error)) {
      res.status(409).json({ error: `Badge number ${result.data.badgeNumber.toUpperCase()} is already in use.` });
      return;
    }
    fail(res, error);
  }
});

// PATCH /api/admin/users/:userId — update safe fields (admin only).
router.patch("/admin/users/:userId", async (req, res) => {
  const auth = requireCapability(req, res, "user:manage");
  if (!auth) return;
  const result = AdminUserUpdateSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: "Validation failed", issues: result.error.flatten() });
    return;
  }
  if (!requireDbRepo(res)) return;
  // A form may send these unchanged; what is refused is a different value.
  const patch = result.data;
  if (
    req.params.userId === auth.sub &&
    ((patch.role !== undefined && patch.role !== auth.role) ||
      (patch.agency !== undefined && patch.agency !== auth.agency) ||
      patch.isActive === false)
  ) {
    res.status(400).json({ error: "You cannot change your own role, agency or status." });
    return;
  }
  if (outranks(auth, result.data.role)) {
    res.status(403).json({ error: "Only a super administrator can grant the super administrator role." });
    return;
  }
  try {
    const before = await manageableTarget(auth, req.params.userId, res);
    if (!before) return;
    const user = await userRepository.updateUser(req.params.userId, result.data);
    if (!user) {
      res.status(404).json({ error: `No user found for ${req.params.userId}` });
      return;
    }
    // Role, agency and status are recorded with their old and new values (they
    // are not personal details); other fields by name only.
    const changes = Object.keys(result.data).map((field) => {
      const access = field === "role" || field === "agency" || field === "isActive";
      const from = before[field as "role" | "agency" | "isActive"];
      const to = (result.data as Record<string, unknown>)[field];
      return access ? `${field} ${String(from)} -> ${String(to)}` : field;
    });
    audit(auth, "User updated", `changed ${changes.join(", ")} for ${user.badgeNumber}`, user.id);
    const accessChanged =
      (patch.role !== undefined && patch.role !== before.role) ||
      (patch.agency !== undefined && patch.agency.toLowerCase() !== before.agency.toLowerCase()) ||
      patch.isActive === false;
    if (accessChanged) await forgetDevices(user.id);
    res.json({ user });
  } catch (error) {
    fail(res, error);
  }
});

// DELETE /api/admin/users/:userId — deactivate (soft delete), never a hard delete.
router.delete("/admin/users/:userId", async (req, res) => {
  const auth = requireCapability(req, res, "user:manage");
  if (!auth) return;
  if (req.params.userId === auth.sub) {
    res.status(400).json({ error: "You cannot deactivate your own account." });
    return;
  }
  if (!requireDbRepo(res)) return;
  try {
    if (!(await manageableTarget(auth, req.params.userId, res))) return;
    const user = await userRepository.setActive(req.params.userId, false);
    if (!user) {
      res.status(404).json({ error: `No user found for ${req.params.userId}` });
      return;
    }
    audit(auth, "User suspended", `suspended ${user.badgeNumber}`, user.id);
    await forgetDevices(user.id);
    res.json({ ok: true, user });
  } catch (error) {
    fail(res, error);
  }
});

// POST /api/admin/users/:userId/reset-pin — hash and store a new PIN (admin only).
router.post("/admin/users/:userId/reset-pin", async (req, res) => {
  const auth = requireCapability(req, res, "user:manage");
  if (!auth) return;
  const result = AdminUserResetPinSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: "Validation failed", issues: result.error.flatten() });
    return;
  }
  const pinProblem = newPinProblem(result.data.pin);
  if (pinProblem) {
    res.status(400).json({ error: pinProblem });
    return;
  }
  if (!requireDbRepo(res)) return;
  try {
    const target = await manageableTarget(auth, req.params.userId, res);
    if (!target) return;
    const ok = await userRepository.resetPin(req.params.userId, result.data.pin);
    if (!ok) {
      res.status(404).json({ error: `No user found for ${req.params.userId}` });
      return;
    }
    audit(auth, "PIN reset by administrator", `reset the PIN of ${target.badgeNumber}`, req.params.userId);
    await forgetDevices(req.params.userId);
    res.json({ ok: true });
  } catch (error) {
    fail(res, error);
  }
});

export default router;
