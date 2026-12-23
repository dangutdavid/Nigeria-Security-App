import { afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { onLoopback } from "./loopback";

/**
 * In production builds, demo credentials must not exist (roadmap E1): the
 * fixed-PIN seed users and the dynamic {PREFIX}-001/PIN-1234 backdoor are
 * disabled unless an operator explicitly opts in with ALLOW_DEMO_USERS=true.
 */
describe("demo credentials are gated out of production", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function freshApp(env: Record<string, string>) {
    vi.resetModules();
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    const mod = await import("../src/app");
    return onLoopback(mod.default);
  }

  const prodEnv = { NODE_ENV: "production", AUTH_SECRET: "test-production-secret-abcdef123456" };

  it("rejects a documented demo login in production", async () => {
    const app = await freshApp(prodEnv);
    const res = await request(app).post("/api/auth/login").send({ badgeNumber: "FO-001", pin: "1234" });
    expect(res.status).toBe(401);
  });

  it("rejects the dynamic {PREFIX}-001/demo-PIN backdoor in production", async () => {
    const app = await freshApp(prodEnv);
    const res = await request(app)
      .post("/api/auth/login")
      .send({ badgeNumber: "DSS-001", pin: "1234", agency: "dss" });
    expect(res.status).toBe(401);
  });

  it("allows demo login when an operator explicitly opts in", async () => {
    const app = await freshApp({ ...prodEnv, ALLOW_DEMO_USERS: "true" });
    const res = await request(app).post("/api/auth/login").send({ badgeNumber: "FO-001", pin: "1234" });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
  });

  it("answers a reset request the same way whether or not the badge exists", async () => {
    const app = await freshApp({ ...prodEnv, ALLOW_DEMO_USERS: "true" });
    const known = await request(app).post("/api/auth/otp/request").send({ badgeNumber: "FO-001" });
    const unknown = await request(app).post("/api/auth/otp/request").send({ badgeNumber: "NOPE-404" });
    const wrongEmail = await request(app).post("/api/auth/otp/request").send({ badgeNumber: "FO-001", email: "guess@example.org" });
    for (const res of [known, unknown, wrongEmail]) {
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ result: "sent" });
    }
  });

  it("asks for a six-digit PIN that is not a repeat or a run", async () => {
    const { newPinProblem } = await (async () => {
      await freshApp(prodEnv);
      return import("../src/lib/auth");
    })();
    for (const weak of ["1234", "111111", "123456", "987654", "12345a"]) expect(newPinProblem(weak)).toBeTruthy();
    for (const fine of ["482716", "90517364"]) expect(newPinProblem(fine)).toBeNull();
  });

  it("still allows demo login outside production (dev/test default)", async () => {
    const app = await freshApp({ NODE_ENV: "test" });
    const res = await request(app).post("/api/auth/login").send({ badgeNumber: "FO-001", pin: "1234" });
    expect(res.status).toBe(200);
  });

  describe("first administrator", () => {
    const dbMode = Boolean(process.env.DATABASE_URL);
    const bootstrap = { BOOTSTRAP_ADMIN_BADGE: "root-001", BOOTSTRAP_ADMIN_PIN: "73915528" };
    const login = (app: ReturnType<typeof onLoopback>, pin: string) =>
      request(app).post("/api/auth/login").send({ badgeNumber: "ROOT-001", pin });

    it.skipIf(!dbMode)("is created when no administrator exists, so someone can sign in", async () => {
      const { authUsers, getDb, runAsSystem } = await import("@workspace/db");
      const { inArray } = await import("drizzle-orm");
      const admins = inArray(authUsers.role, ["admin", "super_admin"]);
      const setAdmins = (isActive: boolean) =>
        runAsSystem(() => getDb()!.update(authUsers).set({ isActive }).where(admins));
      await setAdmins(false);
      try {
        const app = await freshApp({ ...prodEnv, ...bootstrap });
        expect((await login(app, bootstrap.BOOTSTRAP_ADMIN_PIN)).status).toBe(401); // not created yet
        await (await import("../src/lib/auth")).initAuth();
        const res = await login(app, bootstrap.BOOTSTRAP_ADMIN_PIN);
        expect(res.status).toBe(200);
        expect(res.body.role ?? res.body.user?.role).toBe("super_admin");
        expect((await login(app, "00000000")).status).toBe(401);
      } finally {
        await setAdmins(true);
        const { eq } = await import("drizzle-orm");
        await runAsSystem(() => getDb()!.update(authUsers).set({ isActive: false }).where(eq(authUsers.badgeNumber, "ROOT-001")));
      }
    });

    it.skipIf(!dbMode)("is not created with a demo badge, which could never sign in", async () => {
      const { authUsers, getDb, runAsSystem } = await import("@workspace/db");
      const { inArray } = await import("drizzle-orm");
      const admins = inArray(authUsers.role, ["admin", "super_admin"]);
      const activeAdmins = () =>
        runAsSystem(() => getDb()!.select({ badge: authUsers.badgeNumber, isActive: authUsers.isActive }).from(authUsers).where(admins));
      const before = await activeAdmins();
      const app = await freshApp({ ...prodEnv, BOOTSTRAP_ADMIN_BADGE: "ADMIN-001", BOOTSTRAP_ADMIN_PIN: "73915528" });
      await (await import("../src/lib/auth")).initAuth();
      expect(await activeAdmins()).toEqual(before);
      const res = await request(app).post("/api/auth/login").send({ badgeNumber: "ADMIN-001", pin: "73915528" });
      expect(res.status).toBe(401);
    });

    it("is not created when an administrator already exists, or the PIN is too short", async () => {
      const withAdmins = await freshApp({ ...prodEnv, ...bootstrap, ALLOW_DEMO_USERS: "true" });
      await (await import("../src/lib/auth")).initAuth();
      expect((await login(withAdmins, bootstrap.BOOTSTRAP_ADMIN_PIN)).status).not.toBe(200);

      const shortPin = await freshApp({ ...prodEnv, ...bootstrap, BOOTSTRAP_ADMIN_PIN: "1234" });
      await (await import("../src/lib/auth")).initAuth();
      expect((await login(shortPin, "1234")).status).not.toBe(200);
    });
  });
});
