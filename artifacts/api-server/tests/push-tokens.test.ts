import { afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { runAsSystem } from "@workspace/db";
import { notificationStore } from "../src/lib/notificationStore";
import { sendPushToTokens } from "../src/lib/pushSender";
import { app, loginAs } from "./helpers";

const dbMode = Boolean(process.env.DATABASE_URL);
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const deviceToken = () => `ExponentPushToken[test-${Math.random().toString(36).slice(2, 12)}]`;
const owners = async (token: string) =>
  (await runAsSystem(() => notificationStore.listPushTokens({}))).filter((t) => t.token === token).map((t) => t.userId);

describe("push device registration", () => {
  it("binds a shared phone to whoever signed in on it last", async () => {
    const token = deviceToken();
    const frsc = await loginAs("FO-001");
    const police = await loginAs("NPF-001");
    expect((await request(app).post("/api/push-tokens").set(bearer(frsc)).send({ token, platform: "android" })).status).toBe(201);
    expect((await request(app).post("/api/push-tokens").set(bearer(police)).send({ token, platform: "android" })).status).toBe(201);
    const policeId = (await request(app).get("/api/auth/me").set(bearer(police))).body.user.id;
    expect(await owners(token)).toEqual([policeId]);
  });

  it("forgets a device on sign-out, and only the caller's own", async () => {
    const token = deviceToken();
    const frsc = await loginAs("FO-001");
    const police = await loginAs("NPF-001");
    await request(app).post("/api/push-tokens").set(bearer(frsc)).send({ token, platform: "ios" }).expect(201);
    const notMine = await request(app).delete("/api/push-tokens").set(bearer(police)).send({ token });
    expect(notMine.body.removed).toBe(0);
    expect(await owners(token)).toHaveLength(1);
    const mine = await request(app).delete("/api/push-tokens").set(bearer(frsc)).send({ token });
    expect(mine.status).toBe(200);
    expect(mine.body.removed).toBe(1);
    expect(await owners(token)).toHaveLength(0);
  });

  it.skipIf(!dbMode)("forgets an account's devices when it is suspended", async () => {
    const admin = await loginAs("ADMIN-001");
    const badgeNumber = `PT-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const created = await request(app)
      .post("/api/admin/users")
      .set(bearer(admin))
      .send({ badgeNumber, displayName: "Push Test", agency: "frsc", role: "officer", pin: "482716" })
      .expect(201);
    const token = deviceToken();
    await request(app).post("/api/push-tokens").set(bearer(await loginAs(badgeNumber, "482716"))).send({ token }).expect(201);
    await request(app).delete(`/api/admin/users/${created.body.user.id}`).set(bearer(admin)).expect(200);
    expect(await owners(token)).toHaveLength(0);
  });
});

describe("Expo delivery", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reports tokens Expo no longer knows so they can be removed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ data: [{ status: "ok" }, { status: "error", details: { error: "DeviceNotRegistered" } }] }),
          { status: 200 },
        ),
      ),
    );
    const gone: string[] = [];
    const delivered = await sendPushToTokens(
      ["ExponentPushToken[alive]", "ExponentPushToken[gone]"],
      { title: "t", body: "b" },
      (tokens) => gone.push(...tokens),
    );
    expect(delivered).toBe(1);
    expect(gone).toEqual(["ExponentPushToken[gone]"]);
  });
});
