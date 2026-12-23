declare const process: { env: Record<string, string | undefined> };

export interface MobileApiConfig {
  useApi: boolean;
  baseUrl: string | null;
  timeoutMs: number;
}

const DEFAULT_TIMEOUT_MS = 10000;

declare const __DEV__: boolean | undefined;

// Expo only keeps EXPO_PUBLIC_* values in a release build when they are read
// as exactly `process.env.EXPO_PUBLIC_NAME`. A computed name or optional
// chaining (`process?.env`) works in development but yields undefined once
// released.
function envUseApi(): string | undefined {
  return process.env.EXPO_PUBLIC_USE_API;
}
function envBaseUrl(): string | undefined {
  return process.env.EXPO_PUBLIC_API_BASE_URL;
}
function envTimeoutMs(): string | undefined {
  return process.env.EXPO_PUBLIC_API_TIMEOUT_MS;
}
function envAllowDemoUsers(): string | undefined {
  return process.env.EXPO_PUBLIC_ALLOW_DEMO_USERS;
}

function normalizeBaseUrl(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/\/+$/, "");
}

export function getMobileApiConfig(): MobileApiConfig {
  const useApi = envUseApi()?.toLowerCase() === "true";
  const baseUrl = normalizeBaseUrl(envBaseUrl());
  const timeoutCandidate = Number(envTimeoutMs());

  return {
    useApi: useApi && Boolean(baseUrl),
    baseUrl,
    timeoutMs: Number.isFinite(timeoutCandidate) && timeoutCandidate > 0 ? timeoutCandidate : DEFAULT_TIMEOUT_MS,
  };
}

export function shouldUseApi(): boolean {
  return getMobileApiConfig().useApi;
}

/**
 * Whether the built-in demo accounts (fixed PIN) may be used: the demo box on
 * the sign-in screen, signing in without the server, and the on-device PIN
 * reset. Mirrors the server's ALLOW_DEMO_USERS: on in development, off in a
 * release build unless EXPO_PUBLIC_ALLOW_DEMO_USERS=true.
 */
/** Shortest PIN the server accepts: sample accounts keep their 4 digits. */
export function minPinLength(): number {
  return demoAccountsEnabled() ? 4 : 6;
}

/** Why a new PIN would be refused, or null. Mirrors the server's rule. */
export function newPinProblem(pin: string): string | null {
  const min = minPinLength();
  if (!new RegExp(`^\\d{${min},12}$`).test(pin)) return `PIN must be ${min} to 12 digits.`;
  if (min === 4) return null;
  const run = "01234567890123456789";
  const easy = /^(\d)\1+$/.test(pin) || run.includes(pin) || run.includes([...pin].reverse().join(""));
  return easy ? "Choose a PIN that is not a repeated digit or a simple run such as 123456." : null;
}

export function demoAccountsEnabled(): boolean {
  const flag = envAllowDemoUsers();
  if (flag === "true") return true;
  if (flag === "false") return false;
  return typeof __DEV__ !== "undefined" && __DEV__ === true;
}

export function explainApiMode(): string {
  const config = getMobileApiConfig();
  if (!envUseApi()) {
    return "API mode is disabled. Set EXPO_PUBLIC_USE_API=true and EXPO_PUBLIC_API_BASE_URL to enable backend calls.";
  }
  if (!config.baseUrl) {
    return "API mode was requested, but EXPO_PUBLIC_API_BASE_URL is missing. Local AsyncStorage fallback remains active.";
  }
  if (!config.useApi) {
    return "API mode is not active. Local AsyncStorage fallback remains active.";
  }
  return `API mode enabled for ${config.baseUrl}. Local AsyncStorage fallback remains available on request failure.`;
}

// To enable backend API mode later in Expo:
// EXPO_PUBLIC_USE_API=true
// EXPO_PUBLIC_API_BASE_URL=http://YOUR-LAN-IP:8081/api
// Do not hardcode production URLs in the mobile bundle.
