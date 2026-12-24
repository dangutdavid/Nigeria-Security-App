import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { lockoutThreshold } from "./accountLockout";
import { signForPurpose, verifyForPurpose } from "./auth";
import { ephemeralDecrement, ephemeralIncrement } from "./ephemeralStore";
import { cookieFromRequest, cookieOptions, wantsCookieSession } from "./sessionCookie";

/**
 * Known-device tokens ("device cookies"; OWASP, "Slow Down Online Guessing
 * Attacks with Device Cookies").
 *
 * Badge numbers are easy to guess, so anyone with enough addresses can keep a
 * badge locked for as long as they like (accountLockout.ts). A device that has
 * signed in to the badge before is therefore judged on its own. After a
 * correct PIN the server hands it a signed token bound to that badge. A later
 * sign-in that presents the token is not refused because of the locks and
 * does not count towards them: its wrong PINs are counted against the token,
 * and at the limit the token is used up for good, so a stolen token buys that
 * many guesses and no more.
 *
 * A token that is malformed, expired, used up, wrongly signed or made for
 * another badge is ignored without a word. The request is then treated exactly
 * like one with no token, so no response says whether a token was any good.
 *
 * The count lives in the ephemeral store until the token would have expired.
 * Without Redis it is held in this process only: a restart forgets it, and a
 * used-up token is trusted again with a fresh count.
 */
const PURPOSE = "known-device-token";
const TTL_MS = 90 * 24 * 60 * 60 * 1000;
const HEADER = "x-device-token";
const COOKIE = "nsa_device";
// Only sign-in reads the token, so a browser sends the cookie nowhere else.
const COOKIE_PATH = "/api/auth/login";

interface DevicePayload {
  t: "device";
  /** Badge the token was issued for. */
  b: string;
  /** Random id: what wrong PINs are counted against. */
  n: string;
  /** Expiry as epoch milliseconds. */
  exp: number;
}

/** A sign-in recognised as coming from a device known to the badge. */
export interface KnownDevice {
  counter: string;
  /** This attempt is the token's last: a wrong PIN now uses it up. */
  lastAttempt: boolean;
}

const normalise = (badge: string) => badge.trim().toUpperCase();

function signDeviceToken(badge: string): string {
  const payload: DevicePayload = { t: "device", b: normalise(badge), n: randomUUID(), exp: Date.now() + TTL_MS };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${encoded}.${signForPurpose(PURPOSE, encoded)}`;
}

function readDeviceToken(token: string, badge: string): DevicePayload | null {
  const [encoded, signature] = token.split(".");
  if (!encoded || !signature || !verifyForPurpose(PURPOSE, encoded, signature)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as DevicePayload;
    if (payload.t !== "device" || typeof payload.n !== "string" || typeof payload.exp !== "number") return null;
    return payload.exp >= Date.now() && payload.b === normalise(badge) ? payload : null;
  } catch {
    return null;
  }
}

/**
 * Whether the request carries a well-signed, unexpired token for this badge.
 * It says nothing about whether the token is used up (claimKnownDevice does),
 * so it may only lift limits that the token's own count already bounds.
 */
export function presentsDeviceToken(req: Request, badge: string): boolean {
  const token = req.header(HEADER) ?? cookieFromRequest(req, COOKIE);
  return Boolean(token && readDeviceToken(token, badge));
}

/**
 * The known device behind a sign-in to this badge, or null when the request
 * is to be treated like any other. Recognising one takes an attempt from the
 * token's allowance before the PIN is looked at, so guesses sent at the same
 * moment cannot outrun the limit. Call returnDeviceAttempt when the PIN turns
 * out right: only wrong PINs are meant to count.
 */
export async function claimKnownDevice(req: Request, badge: string): Promise<KnownDevice | null> {
  const token = req.header(HEADER) ?? cookieFromRequest(req, COOKIE);
  const payload = token ? readDeviceToken(token, badge) : null;
  if (!payload) return null;
  const counter = `devicefail:${payload.n}`;
  // Never reset and kept until the token expires, so a used-up token stays used up.
  const count = await ephemeralIncrement(counter, Math.max(1000, payload.exp - Date.now()));
  return count > lockoutThreshold() ? null : { counter, lastAttempt: count === lockoutThreshold() };
}

/** Give back the attempt claimKnownDevice took: the PIN was right, or was never checked. */
export async function returnDeviceAttempt(device: KnownDevice): Promise<void> {
  await ephemeralDecrement(device.counter);
}

/**
 * Hand the device a fresh token after a correct PIN. A browser session gets it
 * as a cookie that scripts cannot read; any other client gets it to spread
 * into the response body, and presents it in the X-Device-Token header.
 */
export function issueDeviceToken(req: Request, res: Response, badge: string): { deviceToken?: string } {
  const token = signDeviceToken(badge);
  if (!wantsCookieSession(req)) return { deviceToken: token };
  res.cookie(COOKIE, token, { ...cookieOptions(), path: COOKIE_PATH, maxAge: TTL_MS });
  return {};
}
