import { Router, type IRouter } from "express";
import { z } from "zod";
import { AuthLoginSchema } from "@workspace/api-zod";
import {
  changeOwnPin,
  authenticate,
  findUserByBadgeForRecovery,
  resetPinByBadgeForRecovery,
  capabilitiesForRole,
  isTokenRevoked,
  newPinProblem,
  sessionStillValid,
  sessionTooOld,
  revokeToken,
  signToken,
  verifyToken,
} from "../lib/auth";
import { isAgencyActive } from "../lib/agencyStore";
import { recordAuditEvent } from "../lib/auditStore";
import { createChallenge, getMfaStatusForLogin } from "../lib/mfa";
import { clearLoginFailures, isLockedOut, lockoutMinutes, recordLoginFailure } from "../lib/accountLockout";
import { consumeResetGrant, issueOtp, verifyOtp } from "../lib/otpStore";
import { addressGroup, envInt, rateLimit } from "../lib/rateLimit";
import { deliverOtp } from "../lib/pushDispatch";
import { getAuth, requireAuth } from "../middlewares/authMiddleware";
import { clearSessionCookie, issueSession, tokenFromRequest } from "../lib/sessionCookie";
import { claimKnownDevice, issueDeviceToken, presentsDeviceToken, returnDeviceAttempt } from "../lib/deviceToken";
import { logger } from "../lib/logger";

const router: IRouter = Router();

const bodyBadge = (req: { body?: unknown }) =>
  String((req.body as { badgeNumber?: unknown } | undefined)?.badgeNumber ?? "").trim().toUpperCase().slice(0, 40);

// Sign-in limits count failed attempts only, so a station or carrier address
// where many officers sign in at shift change is never held up by successes.
// Per address and badge: guessing one badge from one place.
const loginLimiter = rateLimit({
  name: "login",
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyFor: (req) => `${addressGroup(req.ip)}|${bodyBadge(req)}`,
  countFailuresOnly: true,
  message: "Too many login attempts. Try again in a few minutes.",
});

// Per address across all badges: trying common PINs on many badges. A device
// that has signed in to the badge before is not held by it (its wrong PINs are
// bounded by its own token, deviceToken.ts), so junk from one machine cannot
// keep the officers who share its address out.
const loginAddressLimiter = rateLimit({
  name: "login_address",
  windowMs: 15 * 60 * 1000,
  max: envInt("LOGIN_ADDRESS_RATE_MAX", 60),
  countFailuresOnly: true,
  skip: (req) => presentsDeviceToken(req, bodyBadge(req)),
  message: "Too many login attempts. Try again in a few minutes.",
});

// Changing your own PIN is counted per signed-in user (wrong PINs also count
// towards the account lockout).
const pinChangeLimiter = rateLimit({
  name: "pin_change",
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyFor: (req) => `user:${(req as { auth?: { sub?: string } }).auth?.sub ?? addressGroup(req.ip)}`,
  message: "Too many attempts. Try again in a few minutes.",
});


// Per address and badge, the badge written the way the code store reads it,
// so typing it in other letter case or with spaces does not open new buckets.
const otpLimiter = rateLimit({
  name: "otp",
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyFor: (req) => `${addressGroup(req.ip)}|${bodyBadge(req)}`,
  message: "Too many OTP requests. Try again in a few minutes.",
});

// POST /api/auth/login — badge + PIN login (DB-backed or demo). Returns a bearer
// token + user, and a known-device token for later sign-ins (deviceToken.ts).
// PIN hashes are never returned.
router.post("/auth/login", loginAddressLimiter, loginLimiter, async (req, res) => {
  const result = AuthLoginSchema.safeParse(req.body);
  if (!result.success) {
    res.status(400).json({ error: "Validation failed", issues: result.error.flatten() });
    return;
  }
  // A device that has signed in to this badge before is judged on its own
  // count, so guesses made elsewhere cannot keep its officer out (deviceToken.ts).
  const device = await claimKnownDevice(req, result.data.badgeNumber);
  if (!device && (await isLockedOut(result.data.badgeNumber, req.ip))) {
    res.setHeader("Retry-After", String(lockoutMinutes() * 60));
    res.status(429).json({
      error: `Too many failed attempts. This account is locked for ${lockoutMinutes()} minutes.`,
      code: "account_locked",
    });
    return;
  }
  let outcome: Awaited<ReturnType<typeof authenticate>>;
  try {
    outcome = await authenticate(result.data.badgeNumber, result.data.pin, result.data.agency);
  } catch (error) {
    // The PIN was never checked, so the attempt does not count against the device.
    if (device) await returnDeviceAttempt(device);
    throw error;
  }
  if (!outcome.ok) {
    if (device?.lastAttempt) {
      recordAuditEvent({
        type: "auth",
        title: "Known device no longer trusted",
        detail: `A device known to badge ${result.data.badgeNumber.toUpperCase()} used up its failed sign-ins`,
        severity: "critical",
      });
    } else if (!device && (await recordLoginFailure(result.data.badgeNumber, req.ip))) {
      recordAuditEvent({
        type: "auth",
        title: "Account locked",
        detail: `Badge ${result.data.badgeNumber.toUpperCase()} locked after repeated failed sign-ins`,
        severity: "critical",
      });
    }
    recordAuditEvent({
      type: "auth",
      title: "Login failed",
      detail: `Failed login for badge ${result.data.badgeNumber.toUpperCase()} (${outcome.reason})`,
      severity: "warning",
    });
    if (outcome.reason === "inactive") {
      res.status(403).json({ error: "This account is inactive. Contact an administrator." });
      return;
    }
    res.status(401).json({ error: "Invalid badge number or PIN." });
    return;
  }
  const { user } = outcome;
  if (device) await returnDeviceAttempt(device);
  else await clearLoginFailures(result.data.badgeNumber, req.ip);
  if (!(await isAgencyActive(user.agency))) {
    recordAuditEvent({
      type: "auth",
      title: "Login refused",
      detail: `${user.badgeNumber}: agency ${user.agency} is switched off`,
      actorUserId: user.id,
      actorAgency: user.agency,
      severity: "warning",
    });
    res.status(403).json({ error: "This agency is not active on the platform.", code: "agency_inactive" });
    return;
  }
  recordAuditEvent({
    type: "auth",
    title: "Login",
    detail: `${user.name} (${user.badgeNumber}) signed in`,
    actorUserId: user.id,
    actorAgency: user.agency,
  });
  // Second factor: an enrolled user gets a short-lived challenge, not a session.
  // The PIN was right either way, so the device is known to the badge from here on.
  const mfa = await getMfaStatusForLogin(user.id, user.role);
  if (mfa.enrolled) {
    const { challengeToken, methods } = createChallenge(user, mfa);
    res.json({
      mfaRequired: true,
      challengeToken,
      methods,
      smsMaskedPhone: mfa.smsMaskedPhone,
      ...issueDeviceToken(req, res, result.data.badgeNumber),
    });
    return;
  }
  // Role requires MFA but none enrolled yet: a restricted session that can
  // only enrol (middlewares/mfaScope.ts), so the user is never locked out.
  const enrollmentRequired = mfa.required;
  res.json({
    token: issueSession(req, res, signToken(user, { amr: ["pin"], scope: enrollmentRequired ? "mfa_enroll" : "full" })),
    user,
    agency: user.agency,
    role: user.role,
    capabilities: enrollmentRequired ? [] : capabilitiesForRole(user.role),
    ...(enrollmentRequired ? { mfaEnrollmentRequired: true } : {}),
    ...issueDeviceToken(req, res, result.data.badgeNumber),
  });
});

// POST /api/auth/refresh — rotate a still-valid token: issue a fresh one and
// revoke the old. Expired tokens cannot refresh (client must log in again).
router.post("/auth/refresh", async (req, res) => {
  const raw = tokenFromRequest(req);
  const claims = raw ? verifyToken(raw) : null;
  if (!claims || (await isTokenRevoked(claims)) || !(await sessionStillValid(claims)) || sessionTooOld(claims)) {
    res.status(401).json({ error: "A valid session token is required to refresh." });
    return;
  }
  // A session does not outlive its agency being switched off.
  if (!(await isAgencyActive(claims.agency))) {
    await revokeToken(claims);
    res.status(401).json({ error: "This agency is not active on the platform.", code: "agency_inactive" });
    return;
  }
  const token = signToken({
    id: claims.sub,
    name: claims.name,
    badgeNumber: claims.badgeNumber,
    agency: claims.agency,
    role: claims.role,
  }, { amr: claims.amr, scope: claims.scope, authTime: claims.authTime ?? claims.iat }); // rotation never upgrades or drops MFA state, nor restarts the clock
  await revokeToken(claims);
  res.json({ token: issueSession(req, res, token) });
});

// POST /api/auth/logout — revoke the presented token server-side.
router.post("/auth/logout", async (req, res) => {
  const auth = getAuth(req);
  if (auth) {
    await revokeToken(auth);
    recordAuditEvent({
      type: "auth",
      title: "Logout",
      detail: `${auth.name} (${auth.badgeNumber}) signed out`,
      actorUserId: auth.sub,
      actorAgency: auth.agency,
    });
  }
  clearSessionCookie(res);
  res.json({ ok: true });
});

// GET /api/auth/me — return the authenticated user derived from the bearer token.
router.get("/auth/me", (req, res) => {
  const auth = getAuth(req);
  if (!auth) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }
  res.json({
    user: {
      id: auth.sub,
      name: auth.name,
      badgeNumber: auth.badgeNumber,
      agency: auth.agency,
      role: auth.role,
    },
    agency: auth.agency,
    role: auth.role,
    // An enrol-only session can do nothing but set up two-step verification,
    // so it reports no capabilities and says so, as sign-in did.
    ...(auth.scope === "mfa_enroll"
      ? { capabilities: [], mfaEnrollmentRequired: true }
      : { capabilities: capabilitiesForRole(auth.role) }),
  });
});

// ---- Self-service PIN reset (OTP) -------------------------------------------

const OtpRequestSchema = z.object({
  badgeNumber: z.string().min(3).max(30),
  email: z.string().email().max(160).optional().or(z.literal("")),
});

const OtpVerifySchema = z.object({
  badgeNumber: z.string().min(3).max(30),
  code: z.string().min(4).max(10),
});

const PinResetSchema = z.object({
  badgeNumber: z.string().min(3).max(30),
  resetToken: z.string().min(16).max(128),
  newPin: z.string().max(12),
});

// Asking for codes costs the officer a notification each time and replaces
// the code they may be typing, so it is also counted per address and per badge.
const otpRequestByIp = rateLimit({ name: "otp_request_ip", windowMs: 15 * 60 * 1000, max: 10, message: "Too many OTP requests. Try again in a few minutes." });
const otpRequestByBadge = rateLimit({
  name: "otp_request_badge",
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyFor: (req) => String((req.body as { badgeNumber?: unknown })?.badgeNumber ?? "").trim().toUpperCase().slice(0, 40),
  message: "Too many OTP requests. Try again in a few minutes.",
});

// POST /api/auth/otp/request — issue a one-time code for PIN reset. The code
// is delivered to the *user's own device* (push) and the server log — never to
// the caller-supplied email — so requesting an OTP for someone else's badge
// yields nothing useful. Responses do not reveal whether a badge exists beyond
// the mobile contract's result field.
router.post("/auth/otp/request", otpRequestByIp, otpRequestByBadge, otpLimiter, async (req, res) => {
  const parsed = OtpRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", issues: parsed.error.flatten() });
    return;
  }
  // In production the answer is the same whatever the badge: an outsider must
  // not learn which badge numbers exist, whose email they guessed, or who has
  // a phone registered. The app tells the officer what to do if no code comes.
  const production = process.env.NODE_ENV === "production";
  const user = await findUserByBadgeForRecovery(parsed.data.badgeNumber);
  const emailMismatch = Boolean(user?.email && parsed.data.email && user.email.toLowerCase() !== parsed.data.email.toLowerCase());
  if (!user || emailMismatch) {
    res.json({ result: production ? "sent" : user ? "email_mismatch" : "not_found" });
    return;
  }
  const code = await issueOtp(user.badgeNumber);
  const delivery = deliverOtp(user.id, user.badgeNumber, code).then((delivered) => {
    recordAuditEvent({
      type: "auth",
      title: "PIN reset OTP requested",
      detail: `OTP issued for ${user.badgeNumber} (delivered via ${delivered})`,
      actorUserId: user.id,
      actorAgency: user.agency,
    });
  });
  if (production) {
    // Not awaited: how long delivery takes would give the same facts away.
    delivery.catch((err) => logger.error({ err }, "OTP delivery failed"));
    res.json({ result: "sent" });
    return;
  }
  await delivery;
  // Demo aid: outside production the code is echoed so the flow is testable
  // without push delivery.
  res.json({ result: "sent", code });
});

// POST /api/auth/otp/verify — check the code; success grants a one-shot,
// short-lived PIN reset for that badge.
// Per address across badges, so trying codes for one made-up badge after
// another is bounded too.
const otpVerifyByIp = rateLimit({ name: "otp_verify_ip", windowMs: 15 * 60 * 1000, max: 20, message: "Too many attempts. Try again in a few minutes." });

router.post("/auth/otp/verify", otpVerifyByIp, otpLimiter, async (req, res) => {
  const parsed = OtpVerifySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", issues: parsed.error.flatten() });
    return;
  }
  const { result, resetToken, noPendingCode } = await verifyOtp(parsed.data.badgeNumber, parsed.data.code);
  // Only a wrong code for a code that was really issued is worth a warning:
  // made-up badges must not be able to fill the audit trail.
  if (result !== "ok" && !noPendingCode) {
    recordAuditEvent({
      type: "auth",
      title: "PIN reset OTP rejected",
      detail: `OTP verification for ${parsed.data.badgeNumber.toUpperCase()} failed (${result})`,
      severity: "warning",
    });
  }
  res.json({ result, ...(resetToken ? { resetToken } : {}) });
});

// POST /api/auth/pin/reset — consume the OTP grant and set the new PIN.
const pinResetLimiter = rateLimit({
  name: "pin_reset",
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many attempts. Try again in a few minutes.",
});

router.post("/auth/pin/reset", pinResetLimiter, async (req, res) => {
  const parsed = PinResetSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", issues: parsed.error.flatten() });
    return;
  }
  const pinProblem = newPinProblem(parsed.data.newPin);
  if (pinProblem) {
    res.status(400).json({ ok: false, error: pinProblem });
    return;
  }
  if (!(await consumeResetGrant(parsed.data.badgeNumber, parsed.data.resetToken))) {
    res.status(403).json({ ok: false, error: "OTP verification is required before resetting the PIN." });
    return;
  }
  try {
    const ok = await resetPinByBadgeForRecovery(parsed.data.badgeNumber, parsed.data.newPin);
    recordAuditEvent({
      type: "auth",
      title: ok ? "PIN reset" : "PIN reset failed",
      detail: `Self-service PIN reset for ${parsed.data.badgeNumber.toUpperCase()} ${ok ? "completed" : "failed (demo mode or unknown badge)"}`,
      severity: ok ? "info" : "warning",
    });
    res.json({ ok });
  } catch (error) {
    logger.error({ err: error }, "PIN reset failed");
    res.status(500).json({ ok: false, error: "Internal error resetting the PIN." });
  }
});

// ---- Change your own PIN (signed in) ----------------------------------------

const PinChangeSchema = z.object({
  currentPin: z.string().min(1).max(12),
  newPin: z.string().max(12),
});

// POST /api/auth/pin/change — a signed-in user sets a new PIN after proving the
// current one. A wrong current PIN counts towards the account lockout, so a
// stolen session cannot be used to guess the PIN.
router.post("/auth/pin/change", pinChangeLimiter, async (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  const parsed = PinChangeSchema.safeParse(req.body);
  const changeProblem = parsed.success ? newPinProblem(parsed.data.newPin) : null;
  if (!parsed.success || changeProblem || parsed.data.newPin === parsed.data.currentPin) {
    res.status(400).json({ error: changeProblem ?? "Enter your current PIN and a different new PIN." });
    return;
  }
  try {
    if (await isLockedOut(auth.badgeNumber, req.ip)) {
      res.setHeader("Retry-After", String(lockoutMinutes() * 60));
      res.status(429).json({
        error: `Too many failed attempts. This account is locked for ${lockoutMinutes()} minutes.`,
        code: "account_locked",
      });
      return;
    }
    const outcome = await authenticate(auth.badgeNumber, parsed.data.currentPin, auth.agency);
    if (!outcome.ok) {
      await recordLoginFailure(auth.badgeNumber, req.ip);
      recordAuditEvent({
        type: "auth",
        title: "PIN change refused",
        detail: `Wrong current PIN given for ${auth.badgeNumber}`,
        severity: "warning",
        actorUserId: auth.sub,
        actorAgency: auth.agency,
      });
      // 422, not 401: the session is valid, so the app must not treat this as signed out.
      res.status(422).json({ error: "Your current PIN is incorrect.", code: "incorrect_pin" });
      return;
    }
    if (!(await changeOwnPin(auth, parsed.data.newPin))) {
      res.status(409).json({ error: "PINs cannot be changed for demo accounts.", code: "pin_not_stored" });
      return;
    }
    recordAuditEvent({
      type: "auth",
      title: "PIN changed",
      detail: `${auth.name} (${auth.badgeNumber}) changed their PIN`,
      actorUserId: auth.sub,
      actorAgency: auth.agency,
    });
    // Every older session has just ended, this one included; it goes on with a
    // fresh token that keeps its sign-in state and clock.
    const token = signToken(
      { id: auth.sub, name: auth.name, badgeNumber: auth.badgeNumber, agency: auth.agency, role: auth.role },
      { amr: auth.amr, scope: auth.scope, authTime: auth.authTime ?? auth.iat },
    );
    await revokeToken(auth);
    res.json({ ok: true, token: issueSession(req, res, token) });
  } catch (error) {
    logger.error({ err: error }, "PIN change failed");
    res.status(500).json({ error: "Internal error changing the PIN." });
  }
});

export default router;
