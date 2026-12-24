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
 *  - "unreachable" API mode is off, or the backend timed out / errored with no
 *                  auth verdict — the caller may fall back to offline local auth.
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
  return { status: "unreachable" };
}

/**
 * On startup, if API mode is on and a token is stored, validate it against
 * /api/auth/me. Clears the token only when the server says it is invalid
 * (401/403); a network error / unreachable backend leaves the token in place so
 * the user is not logged out of local mode unnecessarily.
 */
let validating: Promise<boolean> | null = null;

/**
 * Callers that overlap share one check. Each check rotates the token, which
 * revokes the previous one, so two running at once would leave one of them,
 * and any request it then allowed, holding a revoked token.
 */
export function validateApiSession(): Promise<boolean> {
  validating ??= runValidateApiSession().finally(() => {
    validating = null;
  });
  return validating;
}

async function runValidateApiSession(): Promise<boolean> {
  if (!shouldUseApi()) return false;
  if (!(await hasAuthToken())) return false;
  const api = await mobileApiFetch<{ user?: User }>({
    method: "GET",
    path: "/auth/me",
    requireAuth: true,
    timeoutMs: 4000,
  });
  if (api.ok) {
    // Rotate the token while it is still valid so an active user is never
    // forced to re-login when the 12h TTL lapses. Best-effort — a failed
    // refresh keeps the current (still valid) token.
    const refreshed = await mobileApiFetch<{ token?: string }>({
      method: "POST",
      path: "/auth/refresh",
      requireAuth: true,
      timeoutMs: 4000,
    });
    if (refreshed.ok && refreshed.data.token) {
      await setMobileApiToken(refreshed.data.token);
    }
    return true;
  }
  if (api.status === 401 || api.status === 403) {
    await setMobileApiToken(null);
  }
  return false;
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
  return local.requestOtp ? local.requestOtp(badgeNumber, email) : { result: "not_found" };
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
  return local.verifyOtp ? local.verifyOtp(badgeNumber, code) : "invalid";
}

export async function resetPin(
  badgeNumber: string,
  newPin: string,
  local: AuthRepositoryLocalAdapter = {},
): Promise<boolean> {
  const resetToken = pinResetToken ?? "";
  pinResetToken = undefined;
  const api = await mobileApiFetch<{ ok?: boolean }, { badgeNumber: string; newPin: string; resetToken: string }>({
    method: "POST",
    path: "/auth/pin/reset",
    body: { badgeNumber, newPin, resetToken },
  });

  if (api.ok) return Boolean(api.data.ok);
  return local.resetPin ? local.resetPin(badgeNumber, newPin) : false;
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
