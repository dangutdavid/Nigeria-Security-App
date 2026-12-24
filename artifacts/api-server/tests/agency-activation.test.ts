import { afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { app, loginAs, submitReport } from "./helpers";

/**
 * The platform launches with FRSC and the Police. Other agencies are switched
 * off until an admin activates them: their staff cannot sign in, and citizen
 * reports meant for them go to an active agency instead of into a void.
 */
async function setActive(agency: string, isActive: boolean) {
  const admin = await loginAs("ADMIN-001");
  const res = await request(app).patch(`/api/agencies/${agency}`).set("Authorization", `Bearer ${admin}`).send({ isActive });
  expect(res.status).toBe(200);
}

const login = (badgeNumber: string) => request(app).post("/api/auth/login").send({ badgeNumber, pin: "1234" });

async function routedAgency(suggestedAgency: string, incidentType: string) {
  const res = await request(app).post("/api/citizen-reports").send({
    incidentType,
    description: "Routing check for a switched-off agency",
    location: "Test Junction, Jos",
    emergencyLevel: "low",
    suggestedAgency,
  });
  expect(res.status).toBe(201);
  return res.body.routedAgency as string;
}

describe("agency activation", () => {
  afterAll(async () => {
    await setActive("vio", false);
  });

  it("starts with only FRSC, the Police and administration active", async () => {
    const res = await request(app).get("/api/agencies");
    const ids = (res.body.agencies ?? res.body).map((a: { id: string }) => a.id);
    expect(ids).toEqual(expect.arrayContaining(["frsc", "police", "admin"]));
    expect(ids).not.toContain("vio");
    expect(ids).not.toContain("civil_defence");
  });

  it("refuses sign-in for a switched-off agency without counting it as a bad PIN", async () => {
    for (const badge of ["VIO-001", "NSCDC-001"]) {
      const res = await login(badge);
      expect(res.status, badge).toBe(403);
      expect(res.body.code).toBe("agency_inactive");
      expect(res.body.token).toBeUndefined();
    }
    await loginAs("FO-001");
    await loginAs("NPF-001");
  });

  it("sends a switched-off agency's citizen reports to the agency standing in for it", async () => {
    expect(await routedAgency("vio", "vehicle_issue")).toBe("frsc");
    expect(await routedAgency("civil_defence", "fire_rescue")).toBe("police");
    expect((await submitReport()).report).toBeTruthy(); // FRSC reports are untouched

    const police = await loginAs("NPF-001");
    const list = await request(app).get("/api/agencies/police/reports").set("Authorization", `Bearer ${police}`);
    expect(list.body.reports.some((r: { incidentType: string }) => r.incidentType === "fire_rescue")).toBe(true);
  });

  it("works normally once an admin switches the agency on", async () => {
    await setActive("vio", true);
    expect((await login("VIO-001")).status).toBe(200);
    expect(await routedAgency("vio", "vehicle_issue")).toBe("vio");
  });

  it("ends an open session when its agency is switched off", async () => {
    await setActive("vio", true);
    const token = (await login("VIO-001")).body.token as string;
    await setActive("vio", false);
    const refreshed = await request(app).post("/api/auth/refresh").set("Authorization", `Bearer ${token}`);
    expect(refreshed.status).toBe(401);
    expect(refreshed.body.code).toBe("agency_inactive");
    // The token was revoked, so it no longer opens anything.
    expect((await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`)).status).toBe(401);
  });

  it("stops an open session at once when its agency is switched off, without a refresh", async () => {
    await setActive("vio", true);
    const token = (await login("VIO-001")).body.token as string;
    const before = await request(app).get("/api/agencies/vio/reports").set("Authorization", `Bearer ${token}`);
    expect(before.status).toBe(200);
    await setActive("vio", false);
    expect((await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`)).status).toBe(401);
    expect((await request(app).get("/api/agencies/vio/reports").set("Authorization", `Bearer ${token}`)).status).toBe(401);
  });

  it("never lets the administration agency be switched off", async () => {
    const admin = await loginAs("ADMIN-001");
    const res = await request(app).patch("/api/agencies/admin").set("Authorization", `Bearer ${admin}`).send({ isActive: false });
    expect(res.status).toBe(400);
  });
});
