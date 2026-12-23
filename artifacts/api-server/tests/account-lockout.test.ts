import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import { app } from "./helpers";

describe("lockout after repeated wrong PINs", () => {
  it("locks a badge after 10 consecutive failures, even for the correct PIN", async () => {
    for (let i = 0; i < 10; i += 1) {
      const res = await request(app).post("/api/auth/login").send({ badgeNumber: "NPF-042", pin: "0000" });
      expect(res.status).toBe(401);
    }
    const locked = await request(app).post("/api/auth/login").send({ badgeNumber: "NPF-042", pin: "1234" });
    expect(locked.status).toBe(429);
    expect(locked.body.code).toBe("account_locked");
    expect(locked.headers["retry-after"]).toBeTruthy();
  });

  it("locks only the address that guessed, until guesses from everywhere pass the badge-wide limit", async () => {
    const { clearLoginFailures, isLockedOut, recordLoginFailure } = await import("../src/lib/accountLockout");
    vi.stubEnv("LOCKOUT_THRESHOLD", "3");
    vi.stubEnv("LOCKOUT_GLOBAL_THRESHOLD", "7");
    for (let i = 0; i < 3; i += 1) await recordLoginFailure("LOCK-T1", "203.0.113.9");
    expect(await isLockedOut("LOCK-T1", "203.0.113.9")).toBe(true);
    // The officer, somewhere else, is not kept out by a stranger's guesses.
    expect(await isLockedOut("LOCK-T1", "198.51.100.4")).toBe(false);
    // A correct PIN from the officer does not wipe the badge-wide count.
    await clearLoginFailures("LOCK-T1", "198.51.100.4");
    for (let i = 0; i < 4; i += 1) await recordLoginFailure("LOCK-T1", `203.0.113.${20 + i}`);
    expect(await isLockedOut("LOCK-T1", "198.51.100.4")).toBe(true);
    vi.unstubAllEnvs();
  });

  it("locks unknown badges the same way (no account enumeration)", async () => {
    // Lower threshold so this test stays under the separate per-IP login limit.
    vi.stubEnv("LOCKOUT_THRESHOLD", "3");
    for (let i = 0; i < 3; i += 1) {
      await request(app).post("/api/auth/login").send({ badgeNumber: "NOPE-404", pin: "0000" });
    }
    const res = await request(app).post("/api/auth/login").send({ badgeNumber: "NOPE-404", pin: "0000" });
    expect(res.body.code).toBe("account_locked");
    vi.unstubAllEnvs();
  });
});
