import type {
  AgencyType,
  LoginResult,
  OtpResult,
  OtpVerifyResult,
  User,
} from "@/context/AuthContext";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  LOGOUT_PENDING_KEY,
  getDeviceToken,
  getMobileApiToken,
  hasAuthToken,
  mobileApiFetch,
  saveDeviceToken,
  setMobileApiToken,
} from "@/services/apiClient";
import { shouldUseApi } from "@/services/apiConfig";

export interface AuthRepositoryLocalAdapter {
  login?: (badgeNumber: string, pin: string, agency?: AgencyType) => Promise<LoginResult>;
  logout?: () => Promise<void>;
  getCurrentUser?: () => User | null | Promise<User | null>;
  requestOtp?: (badgeNumber: string, email: string) => Promise<{ result: OtpResult; code?: string }>;
  verifyOtp?: (badgeNumber: string, code: string) => Promise<OtpVerifyResult>;
  resetPin?: (badgeNumber: string, newPin: string) => Promise<boolean>;
}

interface LoginResponse {
  user?: User;
  token?: string;
  /** Second factor enrolled: no session yet — complete with /auth/mfa/verify. */
  mfaRequired?: boolean;
  challengeToken?: string;
  methods?: MfaMethod[];
  smsMaskedPhone?: string | null;
  /** Role requires 2FA but none is set up: the session can only enrol. */
  mfaEnrollmentRequired?: boolean;
  /** Proof for the next sign-in that this device already knows the badge. */
  deviceToken?: string;
}

export type MfaMethod = "totp" | "sms" | "recovery";

/**
 * Result of the backend login attempt.
 *  - "ok"          the server authorized the credentials (token persisted).
 *  - "rejected"    the server explicitly denied them (401 invalid / 403 inactive).
 *  - "refused"     the server answered but did not check them: too many attempts
 *                  (429: the badge is locked or the address is rate-limited) or
 *                  any other error. `message` is the server's own explanation.
 *  - "unreachable" API mode is off, or no answer came (offline, timed out):
 *                  the only case where the caller may fall back to offline
 *                  local auth.
 *
 * The distinction matters for the login authority rule (roadmap E1): in API
 * mode a "rejected" outcome MUST fail the login; the client may not grant
 * access on local credentials the server has refused. Only "unreachable"
 * (genuine offline) permits the local fallback.
 */
export type ApiSessionOutcome =
  | { status: "ok"; user?: User; token: string; enrollmentRequired?: boolean }
  | { status: "mfa_required"; challengeToken: string; methods: MfaMethod[]; smsMaskedPhone: string | null }
  | { status: "rejected"; reason: "invalid" | "inactive" }
  | { status: "refused"; reason: "locked" | "error"; message: string }
  | { status: "unreachable" };

/**
 * Send the badge and PIN, as a device the badge already knows where it is one.
 * The server keeps a known device out of the lockouts that strangers' wrong
 * PINs cause, and hands over a fresh token whenever the PIN is right (also
 * when a second step follows). The token is kept per badge and is not cleared
 * at sign-out. A browser stores none: see services/authToken.ts.
 */
async function postLogin(badgeNumber: string, pin: string, agency?: AgencyType, timeoutMs?: number) {
  const deviceToken = await getDeviceToken(badgeNumber);
  const api = await mobileApiFetch<LoginResponse, { badgeNumber: string; pin: string; agency?: AgencyType }>({
    method: "POST",
    path: "/auth/login",
    body: { badgeNumber, pin, agency },
    headers: deviceToken ? { "X-Device-Token": deviceToken } : undefined,
    withSessionCookie: true,
    timeoutMs,
  });
  if (api.ok && api.data.deviceToken) await saveDeviceToken(badgeNumber, api.data.deviceToken);
  return api;
}

export async function establishApiSession(
  badgeNumber: string,
  pin: string,
  agency?: AgencyType,
  options: { timeoutMs?: number } = {},
): Promise<ApiSessionOutcome> {
  if (!shouldUseApi()) return { status: "unreachable" };
  // Short timeout so a slow/unreachable backend never blocks offline login.
  const api = await postLogin(badgeNumber, pin, agency, options.timeoutMs ?? 4000);
  if (api.ok && api.data.mfaRequired && api.data.challengeToken) {
    return {
      status: "mfa_required",
      challengeToken: api.data.challengeToken,
      methods: api.data.methods ?? [],
      smsMaskedPhone: api.data.smsMaskedPhone ?? null,
    };
  }
  if (api.ok && api.data.token) {
    await setMobileApiToken(api.data.token);
    return { status: "ok", user: api.data.user, token: api.data.token, enrollmentRequired: Boolean(api.data.mfaEnrollmentRequired) };
  }
  // An HTTP auth verdict (401/403) is the server exercising its authority.
  if (api.status === 401) return { status: "rejected", reason: "invalid" };
  if (api.status === 403) return { status: "rejected", reason: "inactive" };
  // No status => transport failure / timeout => genuinely offline.
  if (api.ok || api.status === undefined) return { status: "unreachable" };
  return { status: "refused", reason: api.status === 429 ? "locked" : "error", message: api.error };
}

/**
 * What the server says about the stored session:
 *  - "valid"   it accepted it (and may have replaced the token).
 *  - "ended"   it refused it (401/403); the token has been cleared.
 *  - "unknown" no answer (offline, timed out): ask again later.
 *  - "none"    there is no session to ask about (API mode off, no token).
 */
export type SessionCheck = "valid" | "ended" | "unknown" | "none";

let validating: Promise<SessionCheck> | null = null;

/**
 * Callers that overlap share one check. A check may rotate the token, which
 * revokes the previous one, so two running at once would leave one of them,
 * and any request it then allowed, holding a revoked token.
 */
export function validateApiSession(): Promise<SessionCheck> {
  validating ??= runValidateApiSession().finally(() => {
    validating = null;
  });
  return validating;
}

const checkSession = () =>
  mobileApiFetch<{ user?: User; mfaEnrollmentRequired?: boolean }>({
    method: "GET",
    path: "/auth/me",
    requireAuth: true,
    timeoutMs: 4000,
  });

// What the last accepted check said about two-step setup (undefined: not known).
let enrolOnly: boolean | undefined;

/**
 * Whether the server, at the last check it accepted, called the session one
 * that may only set up two-step verification. Undefined when it has not said.
 */
export function sessionNeedsMfaSetup(): boolean | undefined {
  return enrolOnly;
}

async function runValidateApiSession(): Promise<SessionCheck> {
  enrolOnly = undefined;
  if (!shouldUseApi()) return "none";
  const token = await getMobileApiToken();
  if (!token) return "none";
  const api = await checkSession();
  if (api.ok) {
    // A server that does not send the field leaves the saved state in charge.
    const flag = api.data?.mfaEnrollmentRequired;
    enrolOnly = typeof flag === "boolean" ? flag : undefined;
    // Rotate the token once it is past half its life, so an active user is
    // never forced to sign in again when it lapses. Rotating more often only
    // adds chances to lose the new token on the way back.
    if (!tokenPastHalfLife(token)) return "valid";
    const refreshed = await mobileApiFetch<{ token?: string }>({
      method: "POST",
      path: "/auth/refresh",
      requireAuth: true,
      timeoutMs: 4000,
    });
    if (refreshed.ok && refreshed.data.token) {
      await setMobileApiToken(refreshed.data.token);
      return "valid";
    }
    if (refreshed.status === 401) {
      await setMobileApiToken(null);
      return "ended";
    }
    if (refreshed.status !== undefined) return "valid";
    // No answer: the server may have replaced the token all the same, which
    // ends the one kept here. Ask again with it.
    const again = await checkSession();
    if (again.ok) return "valid";
    if (again.status === 401 || again.status === 403) {
      await setMobileApiToken(null);
      return "ended";
    }
    return "unknown";
  }
  if (api.status === 401 || api.status === 403) {
    await setMobileApiToken(null);
    return "ended";
  }
  return "unknown";
}

/**
 * Whether a bearer token has used up half its life (or its age cannot be
 * read: a browser's cookie session, a token in another format), so that it
 * is worth replacing.
 */
export function tokenPastHalfLife(token: string, now = Date.now()): boolean {
  try {
    const payload = token.split(".")[0].replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, "="))) as { iat?: unknown; exp?: unknown };
    if (typeof claims.iat !== "number" || typeof claims.exp !== "number") return true;
    return now >= claims.iat + (claims.exp - claims.iat) / 2;
  } catch {
    return true;
  }
}

/**
 * Clear the persisted backend session. If the server could not be told (no
 * network), the sign-out is remembered and retried: a browser cannot delete
 * its own session cookie, only the server can.
 */
export async function clearApiSession(): Promise<void> {
  if (shouldUseApi() && (await hasAuthToken())) {
    const api = await mobileApiFetch<{ ok: boolean }>({ method: "POST", path: "/auth/logout", requireAuth: true, timeoutMs: 4000 });
    if (!api.ok && api.status === undefined) await AsyncStorage.setItem(LOGOUT_PENDING_KEY, "1").catch(() => undefined);
  }
  await setMobileApiToken(null);
}

/** Finish a sign-out the server never heard about. Call when the app starts. */
export async function retryPendingLogout(): Promise<void> {
  if (!shouldUseApi() || !(await AsyncStorage.getItem(LOGOUT_PENDING_KEY).catch(() => null))) return;
  const api = await mobileApiFetch<{ ok: boolean }>({ method: "POST", path: "/auth/logout", withSessionCookie: true, timeoutMs: 4000 });
  if (api.ok || api.status !== undefined) await AsyncStorage.removeItem(LOGOUT_PENDING_KEY).catch(() => undefined);
}

export function createAuthRepository(local: AuthRepositoryLocalAdapter = {}) {
  return {
    login: (badgeNumber: string, pin: string, agency?: AgencyType) => login(badgeNumber, pin, agency, local),
    logout: () => logout(local),
    getCurrentUser: () => getCurrentUser(local),
    requestOtp: (badgeNumber: string, email: string) => requestOtp(badgeNumber, email, local),
    verifyOtp: (badgeNumber: string, code: string) => verifyOtp(badgeNumber, code, local),
    resetPin: (badgeNumber: string, newPin: string) => resetPin(badgeNumber, newPin, local),
  };
}

export async function login(
  badgeNumber: string,
  pin: string,
  agency?: AgencyType,
  local: AuthRepositoryLocalAdapter = {},
): Promise<LoginResult> {
  const api = await postLogin(badgeNumber, pin, agency);

  if (api.ok && api.data.user) {
    await setMobileApiToken(api.data.token ?? null);
    return "ok";
  }

  return local.login ? local.login(badgeNumber, pin, agency) : "invalid";
}

export async function logout(local: AuthRepositoryLocalAdapter = {}): Promise<void> {
  await mobileApiFetch<{ ok: boolean }>({ method: "POST", path: "/auth/logout", requireAuth: true });
  await setMobileApiToken(null);
  await local.logout?.();
}

export async function getCurrentUser(local: AuthRepositoryLocalAdapter = {}): Promise<User | null> {
  const api = await mobileApiFetch<{ user?: User }>({ method: "GET", path: "/auth/me", requireAuth: true });
  if (api.ok) return api.data.user ?? null;
  return local.getCurrentUser ? local.getCurrentUser() : null;
}

export async function requestOtp(
  badgeNumber: string,
  email: string,
  local: AuthRepositoryLocalAdapter = {},
): Promise<{ result: OtpResult; code?: string }> {
  const api = await mobileApiFetch<{ result?: OtpResult; code?: string }, { badgeNumber: string; email: string }>({
    method: "POST",
    path: "/auth/otp/request",
    body: { badgeNumber, email },
  });

  if (api.ok && api.data.result) return { result: api.data.result, code: api.data.code };
  // Only with no answer from the server may the device answer instead.
  if (!api.ok && api.status !== undefined) return { result: api.status === 429 ? "busy" : "failed" };
  return local.requestOtp ? local.requestOtp(badgeNumber, email) : { result: "failed" };
}

// Proof that this device entered the code: the server asks for it when the
// new PIN is set. Kept in memory only, for the moment between the two screens.
let pinResetToken: string | undefined;

export async function verifyOtp(
  badgeNumber: string,
  code: string,
  local: AuthRepositoryLocalAdapter = {},
): Promise<OtpVerifyResult> {
  const api = await mobileApiFetch<{ result?: OtpVerifyResult; resetToken?: string }, { badgeNumber: string; code: string }>({
    method: "POST",
    path: "/auth/otp/verify",
    body: { badgeNumber, code },
  });

  if (api.ok && api.data.result) {
    pinResetToken = api.data.resetToken;
    return api.data.result;
  }
  if (!api.ok && api.status !== undefined) return api.status === 429 ? "busy" : "failed";
  return local.verifyOtp ? local.verifyOtp(badgeNumber, code) : "failed";
}

/**
 * "ok": the PIN is set. "refused": the code no longer allows a reset (start
 * over). "failed": the server did not do it this time (no answer, too many
 * attempts, an error); the code still holds, so the user can try again.
 */
export type PinResetResult = "ok" | "refused" | "failed";

export async function resetPin(
  badgeNumber: string,
  newPin: string,
  local: AuthRepositoryLocalAdapter = {},
): Promise<PinResetResult> {
  const resetToken = pinResetToken;
  const api = await mobileApiFetch<{ ok?: boolean }, { badgeNumber: string; newPin: string; resetToken: string }>({
    method: "POST",
    path: "/auth/pin/reset",
    body: { badgeNumber, newPin, resetToken: resetToken ?? "" },
  });

  // The proof is spent once the server has used it (or said it no longer holds).
  if (api.ok || api.status === 403) pinResetToken = undefined;
  if (api.ok) return api.data.ok ? "ok" : "refused";
  if (api.status === 403) return "refused";
  if (api.status !== undefined || resetToken) return "failed";
  // No answer and no code from the server: a reset on the device (demo accounts).
  if (!local.resetPin) return "failed";
  return (await local.resetPin(badgeNumber, newPin)) ? "ok" : "refused";
}

/**
 * Change the signed-in user's PIN on the server. "unavailable" means the
 * server keeps no PIN for this account (demo accounts); "failed" covers
 * everything else (offline, signed out, server error).
 */
export async function changePin(
  currentPin: string,
  newPin: string,
): Promise<"ok" | "incorrect" | "locked" | "unavailable" | "failed"> {
  const api = await mobileApiFetch<{ ok?: boolean; token?: string }, { currentPin: string; newPin: string }>({
    method: "POST",
    path: "/auth/pin/change",
    requireAuth: true,
    body: { currentPin, newPin },
  });
  if (api.ok) {
    // A PIN change ends every earlier session, this one included; the server
    // hands this device the token it goes on with.
    if (api.data.token) await setMobileApiToken(api.data.token);
    return "ok";
  }
  if (api.status === 422) return "incorrect";
  if (api.status === 429) return "locked";
  if (api.status === 409) return "unavailable";
  return "failed";
}
