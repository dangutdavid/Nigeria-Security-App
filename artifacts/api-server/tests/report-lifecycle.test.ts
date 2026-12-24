import { describe, expect, it } from "vitest";
import request from "supertest";
import { app, loginAs, submitReport } from "./helpers";

describe("citizen report lifecycle", () => {
  it("counts a new report on its agency's dashboard", async () => {
    const officer = await loginAs("FO-001");
    const metrics = async () =>
      (await request(app).get("/api/agencies/frsc/dashboard").set("Authorization", `Bearer ${officer}`)).body.metrics;
    const before = await metrics();
    await submitReport({ emergencyLevel: "high", latitude: 9.9, longitude: 8.9 });
    const after = await metrics();
    expect(after.total).toBe(before.total + 1);
    expect(after.submitted).toBe(before.submitted + 1);
    expect(after.withCoordinates + after.withoutCoordinates).toBe(after.total);
    const byStatus = ["submitted", "triaged", "assigned", "in_progress", "resolved", "closed", "rejected"];
    expect(byStatus.reduce((sum, status) => sum + after[status], 0)).toBe(after.total);
    expect(after.highPriority).toBe(before.highPriority + 1);
    expect(after.withCoordinates).toBe(before.withCoordinates + 1);
  });

  it("keeps every timeline entry when several are added at the same moment", async () => {
    const { reference } = await submitReport();
    const officer = await loginAs("FO-001");
    const results = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((n) =>
        request(app)
          .post(`/api/reports/${reference}/timeline`)
          .set("Authorization", `Bearer ${officer}`)
          .send({ action: `concurrent note ${n}` }),
      ),
    );
    for (const res of results) expect(res.status).toBe(200);
    const detail = await request(app).get(`/api/reports/${reference}`).set("Authorization", `Bearer ${officer}`);
    const actions = (detail.body.report.timeline as Array<{ action: string }>).map((e) => e.action);
    for (const n of [1, 2, 3, 4, 5, 6]) expect(actions).toContain(`concurrent note ${n}`);
  });

  it("pages an agency's reports with a cursor and filters them by status", async () => {
    const officer = await loginAs("FO-001");
    const { reference } = await submitReport();
    for (let n = 0; n < 3; n += 1) await submitReport();
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 500; page += 1) {
      const res = await request(app)
        .get(`/api/agencies/frsc/reports?limit=2&status=submitted${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)
        .set("Authorization", `Bearer ${officer}`);
      expect(res.status).toBe(200);
      for (const r of res.body.reports as Array<{ reference: string; status: string }>) {
        expect(r.status).toBe("submitted");
        seen.push(r.reference);
      }
      cursor = res.body.nextCursor;
      if (!cursor || seen.includes(reference)) break;
    }
    expect(seen).toContain(reference);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("answers a repeated submission with the same report and notifies once", async () => {
    const clientId = `dup-${Math.random().toString(36).slice(2, 12)}`;
    const body = {
      incidentType: "road_crash",
      description: "Duplicate submission test report",
      location: "Test Junction, Jos",
      emergencyLevel: "low",
      suggestedAgency: "frsc",
      clientId,
    };
    const results = await Promise.all([1, 2, 3, 4].map(() => request(app).post("/api/citizen-reports").send(body)));
    for (const res of results) expect([200, 201]).toContain(res.status);
    expect(new Set(results.map((r) => r.body.reference)).size).toBe(1);
    const again = await request(app).post("/api/citizen-reports").send(body);
    expect(again.status).toBe(200);
    const reference = again.body.reference as string;
    const officer = await loginAs("FO-001");
    const notes = await request(app)
      .get(`/api/notifications?audience=agency&agency=frsc&reportReference=${reference}`)
      .set("Authorization", `Bearer ${officer}`);
    const routed = (notes.body.notifications as Array<{ type: string }>).filter((n) => n.type === "agency_referral_received");
    expect(routed).toHaveLength(1);
  });

  it("moves a report only forward, and refuses stale or repeated changes", async () => {
    const { reference } = await submitReport();
    const officer = await loginAs("FO-001");
    const status = (body: Record<string, unknown>) =>
      request(app).patch(`/api/reports/${reference}/status`).set("Authorization", `Bearer ${officer}`).send(body);
    expect((await status({ status: "in_progress" })).status).toBe(200);
    expect((await status({ status: "in_progress" })).status).toBe(409); // no change
    expect((await status({ status: "triaged" })).status).toBe(409); // backwards
    // A screen that still shows "submitted" is told the report moved on.
    expect((await status({ status: "resolved", expectedStatus: "submitted" })).status).toBe(409);
    expect((await status({ status: "closed", expectedStatus: "in_progress" })).status).toBe(200);
    expect((await status({ status: "submitted" })).status).toBe(409); // closed is final for officers
    const admin = await loginAs("ADMIN-001");
    const reopened = await request(app)
      .patch(`/api/reports/${reference}/status`)
      .set("Authorization", `Bearer ${admin}`)
      .send({ status: "in_progress" });
    expect(reopened.status).toBe(200);
  });

  it("reassigns only to another active agency, in any letter case", async () => {
    const { reference } = await submitReport();
    const admin = await loginAs("ADMIN-001");
    const reassign = (agency: string) =>
      request(app).post(`/api/reports/${reference}/reassign`).set("Authorization", `Bearer ${admin}`).send({ agency });
    expect((await reassign("zz-no-such-agency")).status).toBe(400);
    expect((await reassign("frsc")).status).toBe(409);
    const moved = await reassign("POLICE");
    expect(moved.status).toBe(200);
    expect(moved.body.report.suggestedAgency).toBe("police");
  });

  it("submits, tracks, updates status, reassigns, and appends timeline", async () => {
    const { reference } = await submitReport();
    expect(reference).toMatch(/^CIR-/);

    // Public tracking by reference.
    const tracked = await request(app).get(`/api/citizen-reports/track/${reference}`);
    expect(tracked.status).toBe(200);
    expect(tracked.body.report.status).toBe("submitted");
    expect(tracked.body.currentAgency).toBe("frsc");

    // Owning-agency officer updates the status.
    const officer = await loginAs("FO-001");
    const statusRes = await request(app)
      .patch(`/api/reports/${reference}/status`)
      .set("Authorization", `Bearer ${officer}`)
      .send({ reference, status: "triaged", actorName: "Okafor Emmanuel" });
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.report.status).toBe("triaged");

    // A different agency cannot touch it.
    const police = await loginAs("NPF-001");
    const denied = await request(app)
      .patch(`/api/reports/${reference}/status`)
      .set("Authorization", `Bearer ${police}`)
      .send({ reference, status: "in_progress", actorName: "Insp. Okonkwo" });
    expect(denied.status).toBe(403);

    // Only admins reassign.
    const deniedReassign = await request(app)
      .post(`/api/reports/${reference}/reassign`)
      .set("Authorization", `Bearer ${officer}`)
      .send({ reference, agency: "police", actorName: "Okafor Emmanuel" });
    expect(deniedReassign.status).toBe(403);

    const admin = await loginAs("ADMIN-001");
    const reassigned = await request(app)
      .post(`/api/reports/${reference}/reassign`)
      .set("Authorization", `Bearer ${admin}`)
      .send({ reference, agency: "police", actorName: "Admin Miriam Bello" });
    expect(reassigned.status).toBe(200);
    expect(reassigned.body.report.suggestedAgency).toBe("police");

    // After reassignment the police can append to the timeline; frsc cannot.
    const appended = await request(app)
      .post(`/api/reports/${reference}/timeline`)
      .set("Authorization", `Bearer ${police}`)
      .send({ reference, action: "Patrol dispatched", actorName: "Insp. Okonkwo" });
    expect(appended.status).toBe(200);

    const frscDenied = await request(app)
      .post(`/api/reports/${reference}/timeline`)
      .set("Authorization", `Bearer ${officer}`)
      .send({ reference, action: "Should fail", actorName: "Okafor Emmanuel" });
    expect(frscDenied.status).toBe(403);

    // Citizen tracking reflects the changes.
    const finalTrack = await request(app).get(`/api/citizen-reports/track/${reference}`);
    expect(finalTrack.body.currentAgency).toBe("police");
  });

  it("lets a citizen read their report's notifications with only the reference", async () => {
    const { reference } = await submitReport();
    const officer = await loginAs("FO-001");
    await request(app)
      .patch(`/api/reports/${reference}/status`)
      .set("Authorization", `Bearer ${officer}`)
      .send({ reference, status: "triaged", actorName: "Okafor Emmanuel" })
      .expect(200);

    // No token: the reference alone unlocks that report's citizen notifications.
    const mine = await request(app).get(`/api/notifications?audience=citizen&reportReference=${reference}`);
    expect(mine.status).toBe(200);
    const titles = mine.body.notifications.map((n: { title: string }) => n.title);
    expect(titles).toEqual(expect.arrayContaining(["Report submitted", "Report status updated"]));
    expect(mine.body.notifications.every((n: { audience: string; reportReference: string }) =>
      n.audience === "citizen" && n.reportReference === reference)).toBe(true);

    const count = await request(app).post("/api/notifications/unread-count").send({ audience: "citizen", reportReference: reference });
    expect(count.status).toBe(200);
    expect(count.body.count).toBeGreaterThanOrEqual(2);

    // The same reference lets them mark those notifications read, and only those.
    const wrong = await request(app).patch("/api/notifications/read-all").send({ audience: "citizen", reportReference: "CIR-FRS-2026-NOSUCH" });
    expect(wrong.body.updated).toBe(0);
    const marked = await request(app).patch("/api/notifications/read-all").send({ audience: "citizen", reportReference: reference });
    expect(marked.status).toBe(200);
    expect(marked.body.updated).toBe(count.body.count);
    const after = await request(app).post("/api/notifications/unread-count").send({ audience: "citizen", reportReference: reference });
    expect(after.body.count).toBe(0);

    // A reference nobody was given returns nothing.
    const other = await request(app).get("/api/notifications?audience=citizen&reportReference=CIR-FRS-2026-NOSUCH");
    expect(other.body.notifications).toEqual([]);
  });

  it("dedupes resubmissions carrying the same clientId", async () => {
    const clientId = `test-idempotency-${Math.random().toString(36).slice(2, 10)}`;
    const first = await submitReport({ clientId });
    const second = await submitReport({ clientId });
    expect(second.reference).toBe(first.reference);
    expect(second.report.id).toBe(first.report.id);

    const different = await submitReport({ clientId: `${clientId}-b` });
    expect(different.reference).not.toBe(first.reference);
  });

  it("validates submissions", async () => {
    const res = await request(app)
      .post("/api/citizen-reports")
      .send({ incidentType: "not_a_real_type", description: "x" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Validation failed");
  });
});

describe("report lists", () => {
  it("return the most recent reports up to the limit asked for", async () => {
    await submitReport();
    const newest = await submitReport();
    const officer = await loginAs("FO-001");
    const list = (query: string) => request(app).get(`/api/agencies/frsc/reports${query}`).set("Authorization", `Bearer ${officer}`);
    const one = await list("?limit=1");
    expect(one.status).toBe(200);
    expect(one.body.reports).toHaveLength(1);
    expect(one.body.reports[0].reference).toBe(newest.reference);
    expect((await list("")).body.reports.length).toBeGreaterThanOrEqual(2);
  });
});

describe("evidence", () => {
  it("creates metadata, uploads a binary, and serves signed downloads", async () => {
    // Submit with a clientId — the submitter's proof for the evidence attach.
    const clientId = "test-client-lifecycle-1";
    const { report, reference } = await submitReport({ clientId });

    const meta = await request(app)
      .post(`/api/reports/${reference}/evidence`)
      .send({ kind: "photo", uri: "file:///phone/crash.jpg", fileName: "crash.jpg", clientId });
    expect(meta.status).toBe(201);
    const evidenceId = meta.body.id as string;
    expect(meta.body.reportId).toBe(report.id);

    // Reject unsupported content types.
    const badUpload = await request(app)
      .put(`/api/reports/${reference}/evidence/${evidenceId}/content`)
      .set("Content-Type", "application/x-msdownload")
      .set("x-report-client-id", clientId)
      .send(Buffer.from("MZ..."));
    expect(badUpload.status).toBe(415);

    const put = (type: string, bytes: Buffer) =>
      request(app)
        .put(`/api/reports/${reference}/evidence/${evidenceId}/content`)
        .set("Content-Type", type)
        .set("x-report-client-id", clientId)
        .send(bytes);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("JPEG-TEST-BYTES")]);
    // A file that is not what its type claims (a program labelled as a photo).
    expect((await put("image/jpeg", Buffer.from("MZ-not-a-photo"))).status).toBe(415);

    const upload = await request(app)
      .put(`/api/reports/${reference}/evidence/${evidenceId}/content`)
      .set("Content-Type", "image/jpeg")
      .set("x-report-client-id", clientId)
      .send(jpeg);
    expect(upload.status).toBe(200);
    expect(upload.body.sizeBytes).toBe(jpeg.length);
    expect(upload.body.checksum).toMatch(/^[0-9a-f]{64}$/);

    // Written once: the same file again is a harmless retry, a different
    // file in its place is refused.
    expect((await put("image/jpeg", jpeg)).status).toBe(200);
    expect((await put("image/jpeg", Buffer.concat([jpeg, Buffer.from("-altered")]))).status).toBe(409);

    // An officer of another agency cannot add to this case.
    const police = await loginAs("NPF-001");
    const foreign = await request(app)
      .post(`/api/reports/${reference}/evidence`)
      .set("Authorization", `Bearer ${police}`)
      .send({ kind: "photo", uri: "file:///planted.jpg" });
    expect([403, 404]).toContain(foreign.status);

    // Listing requires agency access.
    const anon = await request(app).get(`/api/reports/${reference}/evidence`);
    expect(anon.status).toBe(401);

    const officer = await loginAs("FO-001");
    const list = await request(app)
      .get(`/api/reports/${reference}/evidence`)
      .set("Authorization", `Bearer ${officer}`);
    expect(list.status).toBe(200);
    expect(list.body.evidence).toHaveLength(1);

    // Signed download link works and rejects tampering.
    const dl = await request(app)
      .get(`/api/reports/${reference}/evidence/${evidenceId}/download-url`)
      .set("Authorization", `Bearer ${officer}`);
    expect(dl.status).toBe(200);
    const download = await request(app).get(`/api${dl.body.path}`);
    expect(download.status).toBe(200);
    expect(Buffer.compare(download.body, jpeg)).toBe(0);
    expect(download.headers["content-disposition"]).toContain('attachment; filename="crash.jpg"');

    const tampered = await request(app).get(`/api${dl.body.path.slice(0, -4)}XXXX`);
    expect(tampered.status).toBe(403);
  });
});
