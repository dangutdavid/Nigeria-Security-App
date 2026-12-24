import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { getMobileApiConfig, shouldUseApi } from "@/services/apiConfig";
import { clearAuthToken, getAuthToken, reloadAuthToken, saveAuthToken } from "@/services/authToken";

export type ApiMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface ApiRequestOptions<TBody = unknown> {
  method?: ApiMethod;
  path: string;
  body?: TBody;
  headers?: Record<string, string>;
  timeoutMs?: number;
  requireAuth?: boolean;
  /**
   * Browser only: let the server read or set the session cookie on a request
   * made without a stored session (sign-in, second step, a retried sign-out).
   */
  withSessionCookie?: boolean;
}

export interface ApiSuccess<T> {
  ok: true;
  data: T;
  status: number;
  fromApi: true;
}

export interface ApiFallback {
  ok: false;
  status?: number;
  error: string;
  shouldFallback: true;
}

export type ApiResult<T> = ApiSuccess<T> | ApiFallback;
export type AuthTokenGetter = () => Promise<string | null> | string | null;

let authTokenGetter: AuthTokenGetter | null = null;

export function setMobileAuthTokenGetter(getter: AuthTokenGetter | null) {
  authTokenGetter = getter;
}

// Bearer token persistence is delegated to services/authToken.ts, which prefers
// expo-secure-store (device keychain/keystore) and falls back to AsyncStorage.
export { saveAuthToken, getAuthToken, clearAuthToken, hasAuthToken } from "@/services/authToken";
// Known-device tokens live there too: one per badge, kept across sign-outs.
export { getDeviceToken, saveDeviceToken } from "@/services/authToken";

/**
 * Told when the server refuses the session a request carried (401): the
 * session has ended (expired, revoked, account or agency switched off), and
 * the app must ask the user to sign in again. AuthContext listens.
 */
let sessionEndedListener: (() => void) | null = null;

export function setSessionEndedListener(listener: (() => void) | null) {
  sessionEndedListener = listener;
}

/** Set when a sign-out could not reach the server; see authRepository.retryPendingLogout. */
export const LOGOUT_PENDING_KEY = "@security_logout_pending";

/** Store (or clear) the bearer token for the next launch. */
export async function setMobileApiToken(token: string | null): Promise<void> {
  if (token) {
    await saveAuthToken(token);
    // A new session replaces whatever an unfinished sign-out left behind;
    // retrying that sign-out now would end the new session instead.
    await AsyncStorage.removeItem(LOGOUT_PENDING_KEY).catch(() => undefined);
  } else await clearAuthToken();
}

/** Read the bearer token (lazily restored from secure storage on first use). */
export async function getMobileApiToken(): Promise<string | null> {
  return getAuthToken();
}

/**
 * In a browser the session lives in a cookie that scripts cannot read (the
 * stored "token" is only the marker "cookie"), so nothing an injected script
 * can reach is worth stealing. Every such request says so with X-Session,
 * which the server requires before it will honour the cookie. Phone apps send
 * the token itself, kept in the device keystore.
 *
 * Browsers only send the cookie to the page's own address, so this applies
 * when the API is served from the same origin as the page (as deployed). A
 * page that talks to an API elsewhere (local development) uses a token.
 */
const COOKIE_SESSION_MARKER = "cookie";

function cookieSession(): boolean {
  if (Platform.OS !== "web" || typeof window === "undefined") return false;
  const base = getMobileApiConfig().baseUrl ?? "";
  return base.startsWith("/") || base.startsWith(`${window.location.origin}/`);
}

/**
 * Headers that identify the session, for requests made outside mobileApiFetch.
 * The cookie is offered only by a request that belongs to a session, so after
 * sign-out the app's requests are anonymous even if the cookie could not be
 * cleared (the sign-out call failed).
 */
export function sessionHeaders(token: string | null, withSessionCookie = false): Record<string, string> {
  const cookie = cookieSession() && (withSessionCookie || token === COOKIE_SESSION_MARKER);
  return {
    ...(cookie ? { "X-Session": COOKIE_SESSION_MARKER } : {}),
    ...(token && token !== COOKIE_SESSION_MARKER ? { Authorization: `Bearer ${token}` } : {}),
  };
}

/** Spread into fetch() options beside sessionHeaders, so a browser sends its session cookie. */
export function sessionFetchOptions(): { credentials?: RequestCredentials } {
  return cookieSession() ? { credentials: "same-origin" } : {};
}

export async function mobileApiFetch<TResponse, TBody = unknown>(
  options: ApiRequestOptions<TBody>,
  retried = false,
): Promise<ApiResult<TResponse>> {
  const config = getMobileApiConfig();
  if (!shouldUseApi() || !config.baseUrl) {
    return { ok: false, error: "API mode is disabled or missing EXPO_PUBLIC_API_BASE_URL.", shouldFallback: true };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? config.timeoutMs);

  try {
    let token: string | null = null;
    if (options.requireAuth) {
      token = await getMobileApiToken();
      if (!token && authTokenGetter) token = (await authTokenGetter()) ?? null;
    }
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...options.headers,
      ...sessionHeaders(token, options.withSessionCookie),
    };

    let body: string | undefined;
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body);
    }
    const response = await fetch(`${config.baseUrl}${normalizePath(options.path)}`, {
      method: options.method ?? "GET",
      headers,
      body,
      ...sessionFetchOptions(),
      signal: controller.signal,
    });

    const text = await response.text();
    const data = text ? JSON.parse(text) : null;

    if (response.status === 401 && options.requireAuth && token) {
      // Another tab may have replaced the token this one still held: try once
      // more with the stored one before calling the session over.
      const stored = await reloadAuthToken();
      if (stored && stored !== token && !retried) {
        clearTimeout(timeout);
        return mobileApiFetch<TResponse, TBody>(options, true);
      }
      sessionEndedListener?.();
    }

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: errorMessageFromResponse(response.status, data),
        shouldFallback: true,
      };
    }

    return { ok: true, data: data as TResponse, status: response.status, fromApi: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "API request failed.",
      shouldFallback: true,
    };
  } finally {
    clearTimeout(timeout);
  }
}

function normalizePath(path: string) {
  return path.startsWith("/") ? path : `/${path}`;
}

function errorMessageFromResponse(status: number, data: unknown) {
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    const message = record.error ?? record.message ?? record.detail;
    if (typeof message === "string") return message;
  }
  return `API request failed with status ${status}.`;
}
