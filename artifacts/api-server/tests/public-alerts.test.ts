import { describe, expect, it } from "vitest";
import request from "supertest";
import { app, loginAs } from "./helpers";

/**
 * Two citizen actions that go through the ordinary report endpoint:
 * a one-tap emergency alert, and a complaint about an officer. The complaint
 * is held by the oversight (admin) desk so the officer's own agency cannot
 * read it.
 */
const submit = (body: Record<string, unknown>) =>
  request(app)
    .post("/api/citizen-reports")
    .send({ location: "Ahmadu Bello Way, Jos", ...body });

const get = (path: string, token: string) => request(app).get(path).set("Authorization", `Bearer ${token}`);

describe("emergency alert", () => {
  it("reaches the Police as a critical report with the sender's position", async () => {
    const res = await submit({
      incidentType: "emergency_alert",
      description: "Emergency alert sent from the app. Callback number: 08030000000",
      latitude: 9.8965,
      longitude: 8.8583,
      emergencyLevel: "critical",
      suggestedAgency: "police",
    });
    expect(res.status).toBe(201);
    expect(res.body.routedAgency).toBe("police");
    const reference = res.body.reference as string;

    const police = await loginAs("NPF-001");
    const list = await get("/api/agencies/police/reports", police);
    const alert = list.body.reports.find((r: { reference: string }) => r.reference === reference);
    expect(alert).toMatchObject({ incidentType: "emergency_alert", emergencyLevel: "critical", latitude: 9.8965 });

    const notes = await get("/api/notifications?agency=police", police);
    const mine = notes.body.notifications.filter((n: { reportReference?: string }) => n.reportReference === reference);
    expect(mine.some((n: { type: string }) => n.type === "nearby_high_priority_alert")).toBe(true);
  });
});

describe("complaint about an officer", () => {
  it("is held by the oversight desk and hidden from the officer's agency", async () => {
    const res = await submit({
      incidentType: "officer_conduct",
      description: "Complaint about an FRSC officer. Asked for money at the checkpoint.",
      emergencyLevel: "medium",
      suggestedAgency: "frsc",
    });
    expect(res.status).toBe(201);
    expect(res.body.routedAgency).toBe("admin");
    const reference = res.body.reference as string;

    // The agency complained about sees nothing: not in its list, not by reference.
    const frsc = await loginAs("CMD-007");
    const frscList = await get("/api/agencies/frsc/reports", frsc);
    expect(frscList.body.reports.map((r: { reference: string }) => r.reference)).not.toContain(reference);
    expect((await get(`/api/reports/${reference}`, frsc)).status).not.toBe(200);
    const frscNotes = await get("/api/notifications?agency=frsc", frsc);
    expect(
      frscNotes.body.notifications.filter((n: { reportReference?: string }) => n.reportReference === reference),
    ).toEqual([]);

    // Administrators see it and are notified.
    const admin = await loginAs("ADMIN-001");
    const all = await get("/api/reports", admin);
    expect(all.body.reports.map((r: { reference: string }) => r.reference)).toContain(reference);
    const adminNotes = await get("/api/notifications?agency=admin", admin);
    expect(
      adminNotes.body.notifications.some((n: { reportReference?: string }) => n.reportReference === reference),
    ).toBe(true);

    // The citizen can still follow the complaint by its reference.
    const track = await request(app).get(`/api/citizen-reports/track/${reference}`);
    expect(track.status).toBe(200);
    expect(track.body.currentAgency).toBe("admin");
  });
});
