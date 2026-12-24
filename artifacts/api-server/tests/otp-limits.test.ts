import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { onLoopback } from "./loopback";

/**
 * Limits on checking PIN-reset codes. TRUST_PROXY lets X-Forwarded-For set
 * the address of each request.
 */
let app: Server;
beforeAll(async () => {
  vi.stubEnv("TRUST_PROXY", "1");
  app = onLoopback((await import("../src/app")).default);
});
afterAll(() => {
  vi.unstubAllEnvs();
});

const verify = (from: string, badgeNumber: string, code = "000000") =>
  request(app).post("/api/auth/otp/verify").set("X-Forwarded-For", from).send({ badgeNumber, code });

describe("PIN-reset code checks", () => {
  it("counts a badge the same however it is typed", async () => {
    const from = "198.51.100.50";
    const issued = await request(app).post("/api/auth/otp/request").set("X-Forwarded-For", from).send({ badgeNumber: "SV-042" });
    expect(issued.body.result).toBe("sent");
    // The request itself used one of the five.
    const statuses: number[] = [];
    for (const badge of ["sv-042", "Sv-042", " SV-042", "SV-042 ", "sV-042"]) statuses.push((await verify(from, badge)).status);
    expect(statuses.slice(0, 4)).toEqual([200, 200, 200, 200]);
    expect(statuses[4]).toBe(429);
  });

  it("bounds made-up badges from one address and leaves no audit warning for them", async () => {
    const from = "198.51.100.60";
    const statuses: number[] = [];
    for (let i = 0; i < 25; i += 1) statuses.push((await verify(from, `ZQ-${i}`)).status);
    expect(statuses.slice(0, 20).every((s) => s === 200)).toBe(true);
    expect(statuses.slice(20)).toEqual([429, 429, 429, 429, 429]);

    await new Promise((resolve) => setTimeout(resolve, 100));
    const admin = await request(app).post("/api/auth/login").set("X-Forwarded-For", "198.51.100.61").send({ badgeNumber: "ADMIN-001", pin: "1234" });
    const trail = await request(app).get("/api/audit-logs?limit=200").set("Authorization", `Bearer ${admin.body.token}`);
    expect(trail.status).toBe(200);
    expect(JSON.stringify(trail.body)).not.toContain("ZQ-");
  });
});
