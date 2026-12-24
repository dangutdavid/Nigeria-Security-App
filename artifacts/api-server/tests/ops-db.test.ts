import { describe, expect, it } from "vitest";
import request from "supertest";
import { sql } from "drizzle-orm";
import { auditEvents, getDb, runAsSystem, tenants, withDbContext } from "@workspace/db";
import { app, loginAs, submitReport } from "./helpers";

/**
 * Duty sessions, referrals and the row-level security behind them, against a
 * real Postgres. Database-mode only (pnpm test:db).
 */
const dbMode = Boolean(process.env.DATABASE_URL);
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

describe.skipIf(!dbMode)("operational routes in Postgres", () => {
  it("lets an officer refer a report to another agency", async () => {
    const { reference } = await submitReport();
    const officer = await loginAs("FO-001");
    const res = await request(app)
      .post("/api/referrals")
      .set(bearer(officer))
      .send({ reportReference: reference, toAgency: "police", reason: "Suspected theft" });
    expect(res.status).toBe(201);
    const listed = await request(app).get("/api/referrals").set(bearer(officer));
    expect(listed.status).toBe(200);
    expect((listed.body.referrals.sent as Array<{ id: string }>).map((r) => r.id)).toContain(res.body.referral.id);
  });

  it("refuses a referral to an agency that does not exist, and leaves no case copy", async () => {
    const { reference } = await submitReport();
    const officer = await loginAs("FO-001");
    const res = await request(app)
      .post("/api/referrals")
      .set(bearer(officer))
      .send({ reportReference: reference, toAgency: "zz-no-such-agency", reason: "Test" });
    expect(res.status).toBe(400);
    const cases = await runAsSystem(() => getDb()!.execute(sql`select 1 from cases where reference = ${reference}`));
    expect(cases.rows).toHaveLength(0);
  });

  it("lets staff of an agency added later see and create their own tenant", async () => {
    const created = await withDbContext({ role: "officer", agency: "lastma-test", userId: "u-lastma" }, async () => {
      await getDb()!
        .insert(tenants)
        .values({ agencyType: "custom", name: "LASTMA", shortName: "lastma-test", primaryColor: "#000000" })
        .onConflictDoNothing({ target: tenants.shortName });
      return getDb()!.select({ id: tenants.id }).from(tenants).where(sql`${tenants.shortName} = 'lastma-test'`);
    });
    expect(created).toHaveLength(1);
  });

  it("starts a new shift even when an old session was never ended", async () => {
    const officer = await loginAs("FO-001");
    const first = await request(app).post("/api/duty-sessions/start").set(bearer(officer)).send({});
    expect(first.status).toBe(201);
    const second = await request(app).post("/api/duty-sessions/start").set(bearer(officer)).send({});
    expect(second.status).toBe(201);
    expect(second.body.dutySession.id).not.toBe(first.body.dutySession.id);

    const ended = await request(app).patch(`/api/duty-sessions/${second.body.dutySession.id}/end`).set(bearer(officer)).send({});
    expect(ended.status).toBe(200);
    // An ended session cannot be ended again (its end time stays as it was).
    const again = await request(app).patch(`/api/duty-sessions/${first.body.dutySession.id}/end`).set(bearer(officer)).send({});
    expect(again.status).toBe(409);
    expect((await request(app).patch("/api/duty-sessions/not-a-uuid/end").set(bearer(officer)).send({})).status).toBe(404);
    expect(
      (await request(app).patch("/api/referrals/not-a-uuid/status").set(bearer(officer)).send({ status: "acknowledged" })).status,
    ).toBe(404);
  });

  it("lets only the retention job delete audit rows", async () => {
    const [row] = await runAsSystem(() =>
      getDb()!
        .insert(auditEvents)
        .values({ type: "system", title: "retention probe", detail: "ops-db test", createdAt: new Date("2001-01-01") })
        .returning({ id: auditEvents.id }),
    );
    const byAdmin = await withDbContext({ role: "admin", agency: "admin", userId: "u-admin" }, () =>
      getDb()!.delete(auditEvents).where(sql`${auditEvents.id} = ${row!.id}`).returning({ id: auditEvents.id }),
    ).catch(() => []);
    expect(byAdmin).toHaveLength(0);
    const bySystem = await runAsSystem(() =>
      getDb()!.delete(auditEvents).where(sql`${auditEvents.id} = ${row!.id}`).returning({ id: auditEvents.id }),
    );
    expect(bySystem).toHaveLength(1);
  });
});
