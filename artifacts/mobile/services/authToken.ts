import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

/**
 * Bearer-token storage for the backend API session.
 *
 * Prefers expo-secure-store (device keychain/keystore). Falls back to
 * AsyncStorage only when SecureStore is unavailable (e.g. SSR/web or a platform
 * without secure storage). No API keys are ever stored on device — only the
 * short-lived session token issued by the backend after login, and the
 * known-device tokens described further down.
 */

// SecureStore keys must be [A-Za-z0-9._-] (no "@"); use a compatible key.
const TOKEN_KEY = "security_api_auth_token_v1";

let cached: string | null = null;
let loaded = false;
let secureAvailable: boolean | null = null;

async function secureStoreAvailable(): Promise<boolean> {
  if (secureAvailable === null) {
    try {
      secureAvailable = await SecureStore.isAvailableAsync();
    } catch {
      secureAvailable = false;
    }
  }
  return secureAvailable;
}

async function writeItem(key: string, value: string): Promise<void> {
  try {
    if (await secureStoreAvailable()) {
      await SecureStore.setItemAsync(key, value);
      return;
    }
  } catch {
    // fall through to AsyncStorage
  }
  try {
    await AsyncStorage.setItem(key, value);
  } catch {
    // Non-fatal: the value is simply not kept for the next launch.
  }
}

async function readItem(key: string): Promise<string | null> {
  try {
    return (await secureStoreAvailable()) ? await SecureStore.getItemAsync(key) : await AsyncStorage.getItem(key);
  } catch {
    try {
      return await AsyncStorage.getItem(key);
    } catch {
      return null;
    }
  }
}

export async function saveAuthToken(token: string): Promise<void> {
  cached = token;
  loaded = true;
  await writeItem(TOKEN_KEY, token);
}

export async function getAuthToken(): Promise<string | null> {
  if (loaded) return cached;
  cached = await readItem(TOKEN_KEY);
  loaded = true;
  return cached;
}

/**
 * Read the token from storage again, past the copy kept in memory. Another
 * browser tab may have replaced it since this one last looked.
 */
export async function reloadAuthToken(): Promise<string | null> {
  loaded = false;
  return getAuthToken();
}

export async function clearAuthToken(): Promise<void> {
  cached = null;
  loaded = true;
  try {
    if (await secureStoreAvailable()) await SecureStore.deleteItemAsync(TOKEN_KEY);
  } catch {
    // ignore
  }
  // Always clear any AsyncStorage fallback copy too.
  try {
    await AsyncStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore
  }
}

export async function hasAuthToken(): Promise<boolean> {
  return Boolean(await getAuthToken());
}

/**
 * Known-device tokens. After a correct PIN the server hands the device a token
 * for that badge; presenting it at the next sign-in keeps the officer from
 * being locked out by wrong PINs that strangers send for the same badge.
 *
 * Stored like the session token, with two differences. It is kept per badge,
 * because a shared phone may be used by several officers, and only for the
 * badges that signed in most recently. And it deliberately survives sign-out:
 * nothing here is cleared by clearAuthToken. The token opens nothing on its
 * own; the PIN is still needed.
 *
 * A browser keeps none. Where the web app has a cookie session the server
 * sets the token as a cookie that scripts cannot read; elsewhere (local
 * development) it is dropped, since browser storage is open to any script on
 * the page.
 */
const DEVICE_TOKENS_KEY = "security_api_device_tokens_v1";
const MAX_DEVICE_TOKENS = 5;

interface StoredDeviceToken {
  badge: string;
  token: string;
}

const sameBadge = (badgeNumber: string) => badgeNumber.trim().toUpperCase();

/** Oldest first, so the cap drops the badge that signed in longest ago. */
async function readDeviceTokens(): Promise<StoredDeviceToken[]> {
  try {
    const parsed: unknown = JSON.parse((await readItem(DEVICE_TOKENS_KEY)) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is StoredDeviceToken => typeof entry?.badge === "string" && typeof entry?.token === "string",
    );
  } catch {
    return [];
  }
}

export async function getDeviceToken(badgeNumber: string): Promise<string | null> {
  if (Platform.OS === "web") return null;
  const badge = sameBadge(badgeNumber);
  return (await readDeviceTokens()).find((entry) => entry.badge === badge)?.token ?? null;
}

export async function saveDeviceToken(badgeNumber: string, token: string): Promise<void> {
  if (Platform.OS === "web") return;
  const badge = sameBadge(badgeNumber);
  const others = (await readDeviceTokens()).filter((entry) => entry.badge !== badge);
  await writeItem(DEVICE_TOKENS_KEY, JSON.stringify([...others, { badge, token }].slice(-MAX_DEVICE_TOKENS)));
}
