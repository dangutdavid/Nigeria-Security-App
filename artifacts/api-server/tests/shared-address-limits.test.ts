import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { runAsSystem } from "@workspace/db";
import { onLoopback } from "./loopback";
import { mfaStore } from "../src/lib/mfaStore";
import { base32Decode, currentStep, hotp } from "../src/lib/totp";

/**
 * Many officers share one public address (a station, a carrier's NAT). The
 * sign-in and two-step limits must hold back guessing and junk from that
 * address without holding back the officers who sign in correctly there.
 *
 * TRUST_PROXY lets X-Forwarded-For set the address of each request.
 */
let app: Server;
beforeAll(async () => {
  vi.stubEnv("TRUST_PROXY", "1");
  vi.stubEnv("STOLEN_VEHICLE_LIST_RATE_MAX", "5");
  app = onLoopback((await import("../src/app")).default);
});

const touched = new Set<string>();
afterAll(async () => {
  for (const id of touched) await runAsSystem(() => mfaStore.clear(id));
  vi.unstubAllEnvs();
});

function signIn(from: string, badgeNumber: string, pin: string, headers: Record<string, string> = {}) {
  return request(app).post("/api/auth/login").set("X-Forwarded-For", from).set(headers).send({ badgeNumber, pin });
}

describe("limits on an address many officers share", () => {
  it("lets any number of correct sign-ins through from one address", async () => {
    const station = "198.51.100.10";
    for (let i = 0; i < 24; i += 1) {
      const res = await signIn(station, i % 2 ? "FO-001" : "NPF-001", "1234");
      expect(res.status, `sign-in ${i + 1}`).toBe(200);
    }
  }, 30_000);

  it("stops junk from one address without keeping out an officer whose device signed in before", async () => {
    const station = "198.51.100.20";
    const device = await signIn(station, "SV-042", "1234");
    expect(device.status).toBe(200);
    const deviceToken = device.body.deviceToken as string;

    let refused = 0;
    for (let i = 0; i < 70; i += 1) {
      const res = await signIn(station, `ZZ-${i}`, "0000");
      if (res.status === 429) refused += 1;
      else expect(res.status).toBe(401);
    }
    expect(refused).toBeGreaterThan(0);
    // A stranger at that address is held back, the known device is not,
    // and other addresses are untouched.
    expect((await signIn(station, "CMD-007", "1234")).status).toBe(429);
    expect((await signIn(station, "SV-042", "1234", { "X-Device-Token": deviceToken })).status).toBe(200);
    expect((await signIn("198.51.100.21", "CMD-007", "1234")).status).toBe(200);
  }, 30_000);

  it("counts second-step attempts per account, so junk challenges do not use up the address", async () => {
    const station = "198.51.100.30";
    const first = await signIn("198.51.100.31", "CMD-007", "1234");
    expect(first.status).toBe(200);
    touched.add(first.body.user.id);
    const auth = { Authorization: `Bearer ${first.body.token}` };
    const setup = await request(app).post("/api/auth/mfa/totp/setup").set(auth);
    const secret = setup.body.secret as string;
    const code = (offset = 0) => hotp(base32Decode(secret), currentStep() + offset);
    expect((await request(app).post("/api/auth/mfa/totp/confirm").set(auth).send({ code: code() })).status).toBe(200);

    // Junk from the station runs into its limit.
    const junk = { challengeToken: "x".repeat(40), method: "totp", code: "123456" };
    const statuses: number[] = [];
    for (let i = 0; i < 25; i += 1) {
      statuses.push((await request(app).post("/api/auth/mfa/verify").set("X-Forwarded-For", station).send(junk)).status);
    }
    expect(statuses).toContain(429);
    for (let i = 0; i < 6; i += 1) {
      await request(app).post("/api/auth/mfa/sms/send").set("X-Forwarded-For", station).send({ challengeToken: junk.challengeToken });
    }

    // The officer at the same address still completes the second step.
    const second = await signIn(station, "CMD-007", "1234");
    expect(second.body.mfaRequired).toBe(true);
    const ok = await request(app)
      .post("/api/auth/mfa/verify")
      .set("X-Forwarded-For", station)
      .send({ challengeToken: second.body.challengeToken, method: "totp", code: code(1) });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toBeTruthy();
  }, 30_000);

  it("gives signed-in staff their own stolen-vehicle list allowance", async () => {
    const station = "198.51.100.40";
    const list = (headers: Record<string, string> = {}) =>
      request(app).get("/api/stolen-vehicles").set("X-Forwarded-For", station).set(headers);
    for (let i = 0; i < 5; i += 1) expect((await list()).status).toBe(200);
    expect((await list()).status).toBe(429);
    const officer = await signIn("198.51.100.41", "NPF-001", "1234");
    expect((await list({ Authorization: `Bearer ${officer.body.token}` })).status).toBe(200);
  });
});
