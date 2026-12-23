import { ephemeralDelete, ephemeralGet, ephemeralSet } from "./ephemeralStore";
import { envInt } from "./rateLimit";

/**
 * Lockout after repeated wrong PINs, counted two ways:
 *
 *  - Per badge and address: LOCKOUT_THRESHOLD (10) failures lock that address
 *    out of that badge for LOCKOUT_MINUTES. Someone guessing from one place
 *    locks only themselves, so they cannot keep an officer out of the app.
 *  - Per badge, all addresses together: LOCKOUT_GLOBAL_THRESHOLD (50) failures
 *    in the window lock the badge for everyone. This bounds an attacker who
 *    spreads guesses across many addresses.
 *
 * Applied to unknown badges too, so a lock never reveals whether an account
 * exists. Shared across instances via Redis.
 */
const threshold = () => envInt("LOCKOUT_THRESHOLD", 10);
const globalThreshold = () => Math.max(envInt("LOCKOUT_GLOBAL_THRESHOLD", 50), threshold());
const lockMs = () => envInt("LOCKOUT_MINUTES", 15) * 60 * 1000;

const key = (badge: string) => badge.trim().toUpperCase();
const scoped = (badge: string, source: string) => `${key(badge)}@${source}`;

export async function isLockedOut(badge: string, source = "unknown"): Promise<boolean> {
  return (
    (await ephemeralGet(`lock:${scoped(badge, source)}`)) !== null || (await ephemeralGet(`lock:${key(badge)}`)) !== null
  );
}

async function countFailure(id: string, limit: number): Promise<boolean> {
  const count = Number((await ephemeralGet(`authfail:${id}`)) ?? 0) + 1;
  if (count >= limit) {
    await ephemeralSet(`lock:${id}`, "1", lockMs());
    await ephemeralDelete(`authfail:${id}`);
    return true;
  }
  await ephemeralSet(`authfail:${id}`, String(count), lockMs());
  return false;
}

/** Record a failed attempt; returns true if this failure triggered a lock. */
export async function recordLoginFailure(badge: string, source = "unknown"): Promise<boolean> {
  const everywhere = await countFailure(key(badge), globalThreshold());
  const here = await countFailure(scoped(badge, source), threshold());
  return everywhere || here;
}

/** A correct PIN clears this address's count. The badge-wide count runs out on its own. */
export async function clearLoginFailures(badge: string, source = "unknown"): Promise<void> {
  await ephemeralDelete(`authfail:${scoped(badge, source)}`);
}

export function lockoutMinutes(): number {
  return Math.round(lockMs() / 60000);
}
