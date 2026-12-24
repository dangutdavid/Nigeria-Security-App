import { describe, expect, it } from "vitest";
import request from "supertest";
import { app, loginAs, submitReport } from "./helpers";

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

/**
 * The route builds each staff caller's notification scope itself; the
 * database policy is a second layer, not the only one. Runs in both modes.
 */
describe("notification scope for staff", () => {
  it("never shows another agency's or the citizens' notifications", async () => {
    const { reference } = await submitReport({ suggestedAgency: "police", emergencyLevel: "critical", location: "9 Secret Street" });
    const frsc = await loginAs("FO-001");

    const agency = await request(app).get("/api/notifications?audience=agency").set(bearer(frsc));
    expect(agency.status).toBe(200);
    expect(JSON.stringify(agency.body)).not.toContain(reference);
    for (const n of agency.body.notifications as Array<{ agency?: string }>) expect(n.agency).toBe("frsc");

    expect((await request(app).get("/api/notifications?audience=citizen").set(bearer(frsc))).status).toBe(403);

    // Marking read is confined to the caller's own scope too.
    const police = await loginAs("NPF-001");
    const policeList = await request(app).get(`/api/notifications?audience=agency&agency=police&reportReference=${reference}`).set(bearer(police));
    const policeNote = (policeList.body.notifications as Array<{ id: string; readAt?: string }>)[0];
    expect(policeNote).toBeDefined();
    expect((await request(app).patch(`/api/notifications/${policeNote!.id}/read`).set(bearer(frsc))).status).toBe(404);
    const readAll = await request(app).patch("/api/notifications/read-all").set(bearer(frsc)).send({ audience: "agency" });
    expect(readAll.status).toBe(200);
    const after = await request(app).get(`/api/notifications?audience=agency&agency=police&reportReference=${reference}`).set(bearer(police));
    expect((after.body.notifications as Array<{ readAt?: string }>).every((n) => !n.readAt)).toBe(true);
  });

  it("pages the list with limit and before", async () => {
    const frsc = await loginAs("FO-001");
    await submitReport();
    await submitReport();
    const first = await request(app).get("/api/notifications?agency=frsc&limit=1").set(bearer(frsc));
    expect(first.body.notifications).toHaveLength(1);
    expect(first.body.nextBefore).toBeTruthy();
    const next = await request(app)
      .get(`/api/notifications?agency=frsc&limit=1&before=${encodeURIComponent(first.body.nextBefore)}`)
      .set(bearer(frsc));
    expect(next.body.notifications[0].id).not.toBe(first.body.notifications[0].id);
  });
});
