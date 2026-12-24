import { describe, expect, it } from "vitest";
import request from "supertest";
import { app, loginAs } from "./helpers";
import { signToken } from "../src/lib/auth";

const dbMode = Boolean(process.env.DATABASE_URL);
const me = (token: string) => request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
const refresh = (token: string) => request(app).post("/api/auth/refresh").set("Authorization", `Bearer ${token}`);

async function newOfficer(admin: string) {
  const badgeNumber = `SV-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  const created = await request(app)
    .post("/api/admin/users")
    .set("Authorization", `Bearer ${admin}`)
    .send({ badgeNumber, displayName: "Session Test", agency: "frsc", role: "officer", pin: "482716" })
    .expect(201);
  return { badgeNumber, id: created.body.user.id as string, token: await loginAs(badgeNumber, "482716") };
}

describe.skipIf(!dbMode)("a session follows the account it belongs to", () => {
  it("ends when the account is suspended, and cannot be refreshed", async () => {
    const admin = await loginAs("ADMIN-001");
    const officer = await newOfficer(admin);
    expect((await me(officer.token)).status).toBe(200);

    await request(app).delete(`/api/admin/users/${officer.id}`).set("Authorization", `Bearer ${admin}`).expect(200);
    expect((await me(officer.token)).status).toBe(401);
    expect((await refresh(officer.token)).status).toBe(401);
  });

  it("ends when the role changes", async () => {
    const admin = await loginAs("ADMIN-001");
    const officer = await newOfficer(admin);
    await request(app).patch(`/api/admin/users/${officer.id}`).set("Authorization", `Bearer ${admin}`).send({ role: "supervisor" }).expect(200);
    expect((await me(officer.token)).status).toBe(401);
    expect((await me(await loginAs(officer.badgeNumber, "482716"))).body.role).toBe("supervisor");
  });

  it("ends when an administrator resets the PIN", async () => {
    const admin = await loginAs("ADMIN-001");
    const officer = await newOfficer(admin);
    await request(app).post(`/api/admin/users/${officer.id}/reset-pin`).set("Authorization", `Bearer ${admin}`).send({ pin: "905173" }).expect(200);
    expect((await me(officer.token)).status).toBe(401);
    expect((await me(await loginAs(officer.badgeNumber, "905173"))).status).toBe(200);
  });

  it("changing your own PIN ends every other session, newer ones too, and hands this one a fresh token", async () => {
    const admin = await loginAs("ADMIN-001");
    const officer = await newOfficer(admin);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const changer = await loginAs(officer.badgeNumber, "482716");
    await new Promise((resolve) => setTimeout(resolve, 5));
    // Someone else holding a copy refreshes it after the changer signed in.
    const newer = (await refresh(officer.token)).body.token as string;
    expect((await me(newer)).status).toBe(200);
    const changed = await request(app)
      .post("/api/auth/pin/change")
      .set("Authorization", `Bearer ${changer}`)
      .send({ currentPin: "482716", newPin: "660194" })
      .expect(200);
    expect(changed.body.token).toEqual(expect.any(String));
    expect((await me(changed.body.token)).status).toBe(200);
    expect((await me(changer)).status).toBe(401);
    expect((await me(newer)).status).toBe(401);
    expect((await refresh(newer)).status).toBe(401);
  });

  it("does not bring old tokens back when a suspended account is restored or a role is changed back", async () => {
    const admin = await loginAs("ADMIN-001");
    const as = { Authorization: `Bearer ${admin}` };
    const officer = await newOfficer(admin);
    await request(app).delete(`/api/admin/users/${officer.id}`).set(as).expect(200);
    await request(app).patch(`/api/admin/users/${officer.id}`).set(as).send({ isActive: true }).expect(200);
    expect((await me(officer.token)).status).toBe(401);

    const second = await loginAs(officer.badgeNumber, "482716");
    await request(app).patch(`/api/admin/users/${officer.id}`).set(as).send({ role: "supervisor" }).expect(200);
    await request(app).patch(`/api/admin/users/${officer.id}`).set(as).send({ role: "officer" }).expect(200);
    expect((await me(second)).status).toBe(401);

    // Saving the account without changing any of those ends nothing.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const third = await loginAs(officer.badgeNumber, "482716");
    await request(app).patch(`/api/admin/users/${officer.id}`).set(as).send({ isActive: true, role: "officer", agency: "frsc", displayName: "Renamed" }).expect(200);
    expect((await me(third)).status).toBe(200);
  });
});

describe.skipIf(!dbMode)("a token for an account that does not exist", () => {
  it("is refused, even where sample accounts are allowed", async () => {
    for (const role of ["officer", "super_admin"] as const) {
      const forged = signToken({ id: "forged-no-such-user", name: "Nobody", badgeNumber: "ZZ-1", agency: "admin", role });
      expect((await me(forged)).status, role).toBe(401);
    }
  });

  it("is accepted for a sample user made up at sign-in for a custom agency", async () => {
    const res = await request(app).post("/api/auth/login").send({ badgeNumber: "DSS-001", pin: "1234", agency: "dss" });
    expect(res.status).toBe(200);
    expect((await me(res.body.token)).status).toBe(200);
  });
});

describe.skipIf(!dbMode)("administrator rank", () => {
  it("stops an administrator promoting anyone, themselves included, to super administrator", async () => {
    const admin = await loginAs("ADMIN-001");
    const as = (token: string) => ({ Authorization: `Bearer ${token}` });
    const officer = await newOfficer(admin);
    const self = (await me(admin)).body.user.id as string;

    expect((await request(app).patch(`/api/admin/users/${officer.id}`).set(as(admin)).send({ role: "super_admin" })).status).toBe(403);
    expect((await request(app).patch(`/api/admin/users/${self}`).set(as(admin)).send({ role: "super_admin" })).status).toBe(400);
    expect(
      (await request(app).post("/api/admin/users").set(as(admin)).send({ badgeNumber: "SA-TEST-1", displayName: "x", agency: "admin", role: "super_admin", pin: "482716" })).status,
    ).toBe(403);

    const superAdmin = await loginAs("SUPER-001");
    const superId = (await me(superAdmin)).body.user.id as string;
    expect((await request(app).post(`/api/admin/users/${superId}/reset-pin`).set(as(admin)).send({ pin: "482716" })).status).toBe(403);
    expect((await request(app).delete(`/api/admin/users/${superId}`).set(as(admin))).status).toBe(403);
    expect((await me(superAdmin)).status).toBe(200);
  });

  it("records who changed an account", async () => {
    const admin = await loginAs("ADMIN-001");
    const officer = await newOfficer(admin);
    await request(app).post(`/api/admin/users/${officer.id}/reset-pin`).set("Authorization", `Bearer ${admin}`).send({ pin: "905173" }).expect(200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const events = await request(app).get("/api/audit-logs").set("Authorization", `Bearer ${admin}`);
    const titles = JSON.stringify(events.body);
    expect(titles).toContain("User created");
    expect(titles).toContain(`reset the PIN of ${officer.badgeNumber}`);
  });
});

describe("refreshing a session", () => {
  it("does not restart the clock on the original sign-in", async () => {
    const first = await loginAs("FO-001");
    const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8"));
    const second = (await refresh(first)).body.token as string;
    expect(claimsOf(second).authTime).toBe(claimsOf(first).authTime);
    expect(claimsOf(second).iat).toBeGreaterThanOrEqual(claimsOf(first).iat);
  });
});
