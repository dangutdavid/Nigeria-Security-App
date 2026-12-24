import type { Server } from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { runAsSystem } from "@workspace/db";
import { onLoopback } from "./loopback";
import { base32Decode, currentStep, hotp } from "../src/lib/totp";

/**
 * Known-device tokens: a device that has signed in to a badge before keeps
 * signing in while strangers' wrong PINs hold the badge locked.
 *
 * The app trusts one proxy hop here, so X-Forwarded-For lets each request come
 * from its own address, as an attacker's guesses would. Every test uses its
 * own badge, because a lock outlasts the test that caused it.
 */
let app: Server;
beforeAll(async () => {
  vi.stubEnv("TRUST_PROXY", "1");
  app = onLoopback((await import("../src/app")).default);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

let addresses = 0;
/** An address no earlier request came from. */
function newAddress(): string {
  addresses += 1;
  return `203.0.${Math.floor(addresses / 250)}.${(addresses % 250) + 1}`;
}

function signIn(badgeNumber: string, pin: string, from: string, headers: Record<string, string> = {}) {
  return request(app).post("/api/auth/login").set("X-Forwarded-For", from).set(headers).send({ badgeNumber, pin });
}

const withToken = (deviceToken: string) => ({ "X-Device-Token": deviceToken });

/** Sign in with the right PIN from a new address; returns that address and the token it was given. */
async function knownDevice(badgeNumber: string, pin = "1234") {
  const from = newAddress();
  const res = await signIn(badgeNumber, pin, from);
  expect(res.status).toBe(200);
  expect(res.body.deviceToken).toEqual(expect.any(String));
  return { from, deviceToken: res.body.deviceToken as string, sessionToken: res.body.token as string };
}

/** Wrong PINs, each from another address, until the badge is locked for everyone. */
async function lockForEveryone(badgeNumber: string, guesses: number) {
  for (let i = 0; i < guesses; i += 1) await signIn(badgeNumber, "0000", newAddress());
  const stranger = await signIn(badgeNumber, "0000", newAddress());
  expect(stranger.body.code).toBe("account_locked");
}

/** A short lock, so a test does not need fifty requests to reach it. */
function shortLock(guesses = 3) {
  vi.stubEnv("LOCKOUT_THRESHOLD", String(guesses));
  vi.stubEnv("LOCKOUT_GLOBAL_THRESHOLD", String(guesses));
  return guesses;
}

// Generous: against a real database every PIN check costs a full hash.
describe("signing in from a known device", { timeout: 60_000 }, () => {
  it("still works with the correct PIN while wrong PINs from many addresses hold the badge locked", async () => {
    const device = await knownDevice("FO-001");
    await lockForEveryone("FO-001", 50);

    // A device the badge has never seen is kept out, correct PIN or not,
    // and so is the officer's own address without the token.
    const unknown = await signIn("FO-001", "1234", newAddress());
    expect(unknown.status).toBe(429);
    expect(unknown.body.code).toBe("account_locked");
    expect((await signIn("FO-001", "1234", device.from)).status).toBe(429);

    const known = await signIn("FO-001", "1234", device.from, withToken(device.deviceToken));
    expect(known.status).toBe(200);
    expect(known.body.user.badgeNumber).toBe("FO-001");
    const me = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${known.body.token}`);
    expect(me.status).toBe(200);
    // Each sign-in hands over a fresh token; the device keeps the newest.
    expect(known.body.deviceToken).toEqual(expect.any(String));
    expect(known.body.deviceToken).not.toBe(device.deviceToken);

    // A wrong PIN from the known device is still just a wrong PIN.
    const wrong = await signIn("FO-001", "0000", device.from, withToken(known.body.deviceToken));
    expect(wrong.status).toBe(401);
  });

  it("counts wrong PINs against the token alone, and after ten the token is no longer trusted", async () => {
    vi.stubEnv("LOCKOUT_GLOBAL_THRESHOLD", "15");
    const device = await knownDevice("NPF-001");
    for (let i = 0; i < 10; i += 1) {
      const res = await signIn("NPF-001", "0000", device.from, withToken(device.deviceToken));
      expect(res.status).toBe(401);
    }
    // Ten wrong PINs without a token would have locked that address out.
    const sameAddress = await signIn("NPF-001", "1234", device.from);
    expect(sameAddress.status).toBe(200);
    const fresh = sameAddress.body.deviceToken as string;

    // Lock another address in the ordinary way, then try both tokens from it.
    const elsewhere = newAddress();
    for (let i = 0; i < 10; i += 1) await signIn("NPF-001", "0000", elsewhere);
    const usedUp = await signIn("NPF-001", "1234", elsewhere, withToken(device.deviceToken));
    expect(usedUp.status).toBe(429);
    expect(usedUp.body.code).toBe("account_locked");
    expect((await signIn("NPF-001", "1234", elsewhere, withToken(fresh))).status).toBe(200);

    // Twenty wrong PINs in all, ten of them with the token: had those ten
    // counted towards the badge, it would now be locked for everyone (15).
    expect((await signIn("NPF-001", "1234", newAddress())).status).toBe(200);
  });

  it("does not count correct PINs, and a used-up token stays used up", async () => {
    const guesses = shortLock();
    const device = await knownDevice("SV-042");
    await lockForEveryone("SV-042", guesses);
    const attempt = (pin: string) => signIn("SV-042", pin, newAddress(), withToken(device.deviceToken));

    expect((await attempt("0000")).status).toBe(401);
    expect((await attempt("0000")).status).toBe(401);
    // More correct PINs than the allowance: none of them is counted.
    let spare = "";
    for (let i = 0; i < guesses + 1; i += 1) {
      const res = await attempt("1234");
      expect(res.status).toBe(200);
      spare = res.body.deviceToken as string;
    }
    expect((await attempt("0000")).status).toBe(401);
    expect((await attempt("1234")).status).toBe(429);
    expect((await attempt("1234")).status).toBe(429);

    // Guesses sent at the same moment cannot outrun the limit: with a token
    // not yet used, only the allowance is checked against the PIN at all.
    const burst = await Promise.all(
      Array.from({ length: 12 }, () => signIn("SV-042", "0000", newAddress(), withToken(spare))),
    );
    expect(burst.filter((res) => res.status === 401)).toHaveLength(guesses);
    expect(burst.filter((res) => res.body.code === "account_locked")).toHaveLength(12 - guesses);
    expect((await signIn("SV-042", "1234", newAddress(), withToken(spare))).status).toBe(429);
  });

  it("ignores a token issued for another badge, and never takes a session token for a device token", async () => {
    const guesses = shortLock();
    const other = await knownDevice("CMD-007");
    const own = await knownDevice("NPF-CMD");
    await lockForEveryone("NPF-CMD", guesses);

    expect((await signIn("NPF-CMD", "1234", newAddress(), withToken(other.deviceToken))).status).toBe(429);
    expect((await signIn("NPF-CMD", "1234", newAddress(), withToken(own.sessionToken))).status).toBe(429);
    const asSession = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${own.deviceToken}`);
    expect(asSession.status).toBe(401);
    // The badge's own token is what was missing.
    expect((await signIn("NPF-CMD", "1234", newAddress(), withToken(own.deviceToken))).status).toBe(200);
  });

  it("ignores a tampered token", async () => {
    const guesses = shortLock();
    const device = await knownDevice("NPF-042");
    await lockForEveryone("NPF-042", guesses);
    const attempt = (deviceToken: string) => signIn("NPF-042", "1234", newAddress(), withToken(deviceToken));

    const [payload, signature] = device.deviceToken.split(".");
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { exp: number };
    const longer = Buffer.from(JSON.stringify({ ...claims, exp: claims.exp + 1000 })).toString("base64url");
    const flipped = (signature.startsWith("A") ? "B" : "A") + signature.slice(1);
    for (const forged of [`${longer}.${signature}`, `${payload}.${flipped}`, payload, "not-a-token", `${payload}.`]) {
      expect((await attempt(forged)).status).toBe(429);
    }
    expect((await attempt(device.deviceToken)).status).toBe(200);
  });

  it("ignores a token once its ninety days are over", async () => {
    const guesses = shortLock();
    const day = 24 * 60 * 60 * 1000;
    const now = Date.now();
    // Sign in "in the past", so the tokens handed over are that old today.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now - 91 * day);
    const expired = await knownDevice("FO-037", "5678");
    vi.setSystemTime(now - 89 * day);
    const stillGood = await knownDevice("FO-037", "5678");
    vi.useRealTimers();

    await lockForEveryone("FO-037", guesses);
    expect((await signIn("FO-037", "5678", newAddress(), withToken(expired.deviceToken))).status).toBe(429);
    expect((await signIn("FO-037", "5678", newAddress(), withToken(stillGood.deviceToken))).status).toBe(200);
  });

  it("gives a browser session the token as a cookie scripts cannot read, sent only to sign-in", async () => {
    const guesses = shortLock();
    const browser = { "X-Session": "cookie" };
    const from = newAddress();
    const first = await signIn("ADMIN-001", "1234", from, browser);
    expect(first.status).toBe(200);
    expect(first.body.deviceToken).toBeUndefined();
    const cookies = (first.headers["set-cookie"] as unknown as string[]) ?? [];
    const deviceCookie = cookies.find((cookie) => cookie.startsWith("nsa_device=")) ?? "";
    expect(deviceCookie).toMatch(/HttpOnly/i);
    expect(deviceCookie).toMatch(/SameSite=Strict/i);
    expect(deviceCookie).toMatch(/Path=\/api\/auth\/login(;|$)/i);
    expect(deviceCookie).toMatch(/Max-Age=7776000(;|$)/i); // 90 days
    expect(deviceCookie).not.toMatch(/Secure/i);

    await lockForEveryone("ADMIN-001", guesses);
    const cookie = deviceCookie.split(";")[0];
    // Like the session cookie, it counts only beside the header a browser session sends.
    expect((await signIn("ADMIN-001", "1234", newAddress(), { Cookie: cookie })).status).toBe(429);
    const known = await signIn("ADMIN-001", "1234", newAddress(), { ...browser, Cookie: cookie });
    expect(known.status).toBe(200);
    expect(known.body.token).toBe("cookie");
    expect(known.body.deviceToken).toBeUndefined();

    // In production both cookies travel over HTTPS only.
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ALLOW_DEMO_USERS", "true");
    const production = await signIn("ADMIN-001", "1234", newAddress(), { ...browser, Cookie: cookie });
    expect(production.status).toBe(200);
    const productionCookies = (production.headers["set-cookie"] as unknown as string[]) ?? [];
    expect(productionCookies.map((value) => value.split("=")[0]).sort()).toEqual(["nsa_device", "nsa_session"]);
    for (const value of productionCookies) expect(value).toMatch(/; Secure/i);
  });

  it("is issued at the PIN step of a two-step sign-in, and gets a locked badge as far as the second step", async () => {
    const { mfaStore } = await import("../src/lib/mfaStore");
    const guesses = shortLock();
    const first = await knownDevice("FO-022", "5678");
    const userId = (await request(app).get("/api/auth/me").set("Authorization", `Bearer ${first.sessionToken}`)).body.user.id as string;
    try {
      const auth = { Authorization: `Bearer ${first.sessionToken}` };
      const setup = await request(app).post("/api/auth/mfa/totp/setup").set(auth);
      const code = hotp(base32Decode(setup.body.secret as string), currentStep());
      expect((await request(app).post("/api/auth/mfa/totp/confirm").set(auth).send({ code })).status).toBe(200);

      const pinStep = await signIn("FO-022", "5678", newAddress());
      expect(pinStep.body.mfaRequired).toBe(true);
      expect(pinStep.body.token).toBeUndefined();
      expect(pinStep.body.deviceToken).toEqual(expect.any(String));

      await lockForEveryone("FO-022", guesses);
      expect((await signIn("FO-022", "5678", newAddress())).status).toBe(429);
      const known = await signIn("FO-022", "5678", newAddress(), withToken(pinStep.body.deviceToken));
      expect(known.status).toBe(200);
      expect(known.body.mfaRequired).toBe(true);
      expect(known.body.challengeToken).toEqual(expect.any(String));

      // The browser form of the same step: a cookie, nothing in the body.
      const browser = await signIn("FO-022", "5678", newAddress(), { ...withToken(known.body.deviceToken), "X-Session": "cookie" });
      expect(browser.body.mfaRequired).toBe(true);
      expect(browser.body.deviceToken).toBeUndefined();
      expect(String(browser.headers["set-cookie"])).toMatch(/nsa_device=/);
    } finally {
      await runAsSystem(() => mfaStore.clear(userId));
    }
  });

  it("answers a wrong PIN the same way whatever token came with it, for a real badge and a made-up one", async () => {
    const device = await knownDevice("SUPER-001");
    const other = await knownDevice("CMD-007");
    const plain = await signIn("SUPER-001", "0000", newAddress());
    expect(plain.status).toBe(401);
    const answers = [
      await signIn("SUPER-001", "0000", newAddress(), withToken(device.deviceToken)),
      await signIn("SUPER-001", "0000", newAddress(), withToken(other.deviceToken)),
      await signIn("SUPER-001", "0000", newAddress(), withToken("not-a-token")),
      await signIn("SUPER-001", "0000", newAddress(), { "X-Session": "cookie", Cookie: "nsa_device=not-a-token" }),
      await signIn("NOPE-404", "0000", newAddress(), withToken(device.deviceToken)),
      await signIn("NOPE-404", "0000", newAddress()),
    ];
    for (const res of answers) {
      expect(res.status).toBe(plain.status);
      expect(res.body).toEqual(plain.body);
      expect(res.headers["set-cookie"]).toBeUndefined();
      expect(res.headers["retry-after"]).toBeUndefined();
    }
    // A worthless token does not get in the way of a correct PIN either.
    const signedIn = await signIn("SUPER-001", "1234", newAddress(), withToken("not-a-token"));
    expect(signedIn.status).toBe(200);
    expect(Object.keys(signedIn.body).sort()).toEqual(["agency", "capabilities", "deviceToken", "role", "token", "user"]);
  });
});

afterAll(() => {
  app?.close();
});
