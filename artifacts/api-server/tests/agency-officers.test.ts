import { describe, expect, it } from "vitest";
import request from "supertest";
import { app, loginAs } from "./helpers";

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/** The officer list behind Assign Case. Runs in both modes. */
describe("GET /api/agency/officers", () => {
  it("gives a supervisor the active staff of their own agency, and nothing more about them", async () => {
    const res = await request(app).get("/api/agency/officers").set(bearer(await loginAs("SV-042")));
    expect(res.status).toBe(200);
    const officers = res.body.officers as Array<Record<string, unknown>>;
    expect(officers.map((o) => o.badgeNumber)).toContain("FO-001");
    expect(officers.map((o) => o.badgeNumber)).not.toContain("NPF-001");
    for (const o of officers) expect(Object.keys(o).sort()).toEqual(["badgeNumber", "id", "name", "role"]);
  });

  it("refuses another agency's list to a supervisor, and any list to an officer", async () => {
    const supervisor = await loginAs("SV-042");
    expect((await request(app).get("/api/agency/officers?agency=police").set(bearer(supervisor))).status).toBe(403);
    expect((await request(app).get("/api/agency/officers").set(bearer(await loginAs("FO-001")))).status).toBe(403);
    expect((await request(app).get("/api/agency/officers")).status).toBe(401);
  });

  it("lets an administrator name the agency", async () => {
    const res = await request(app).get("/api/agency/officers?agency=police").set(bearer(await loginAs("ADMIN-001")));
    expect(res.status).toBe(200);
    expect((res.body.officers as Array<{ badgeNumber: string }>).map((o) => o.badgeNumber)).toContain("NPF-001");
  });
});
