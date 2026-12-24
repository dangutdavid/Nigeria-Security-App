import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { ephemeralDelete, ephemeralGet, ephemeralIncrement, ephemeralSet } from "./ephemeralStore";

/**
 * Short-lived one-time codes for self-service PIN reset. Held in the shared
 * short-lived store, so a code issued by one API instance verifies on another.
 * Only hashes are kept, never the code or the reset token.
 */

const OTP_TTL_MS = 10 * 60 * 1000;
const RESET_GRANT_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;

interface PendingOtp {
  codeHash: string;
  expiresAt: number;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const normalize = (badge: string) => badge.trim().toUpperCase();
const otpKey = (badge: string) => `otp:${normalize(badge)}`;
const grantKey = (badge: string) => `otpgrant:${normalize(badge)}`;

function sameHash(a: string, b: string): boolean {
  return a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export async function issueOtp(badgeNumber: string): Promise<string> {
  const code = randomInt(100000, 1000000).toString();
  const pending: PendingOtp = { codeHash: sha256(code), expiresAt: Date.now() + OTP_TTL_MS };
  await ephemeralSet(otpKey(badgeNumber), JSON.stringify(pending), OTP_TTL_MS);
  await ephemeralDelete(`${otpKey(badgeNumber)}:tries`);
  return code;
}

export type OtpVerification = "ok" | "invalid" | "expired";

/**
 * Check a code. Success returns a single-use reset token: whoever resets the
 * PIN must present it, so knowing the badge number alone is never enough.
 */
export async function verifyOtp(
  badgeNumber: string,
  code: string,
): Promise<{ result: OtpVerification; resetToken?: string; noPendingCode?: true }> {
  const key = otpKey(badgeNumber);
  const stored = await ephemeralGet(key);
  if (!stored) return { result: "invalid", noPendingCode: true };
  const pending = JSON.parse(stored) as PendingOtp;
  const remaining = pending.expiresAt - Date.now();
  if (remaining <= 0) {
    await ephemeralDelete(key);
    return { result: "expired" };
  }
  // Counted in one atomic step, so guesses sent together cannot share a turn.
  if ((await ephemeralIncrement(`${key}:tries`, remaining)) > MAX_ATTEMPTS) {
    await ephemeralDelete(key);
    return { result: "invalid" };
  }
  if (!sameHash(pending.codeHash, sha256(code.trim()))) return { result: "invalid" };
  await ephemeralDelete(key);
  const resetToken = randomBytes(24).toString("base64url");
  await ephemeralSet(grantKey(badgeNumber), sha256(resetToken), RESET_GRANT_TTL_MS);
  return { result: "ok", resetToken };
}

/** Consume the one-shot PIN-reset grant created by a successful verify. */
export async function consumeResetGrant(badgeNumber: string, resetToken: string): Promise<boolean> {
  const key = grantKey(badgeNumber);
  const expected = await ephemeralGet(key);
  if (!expected || !sameHash(expected, sha256(resetToken))) return false;
  await ephemeralDelete(key);
  return true;
}
