import { chmod } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import request from "supertest";
import { app, loginAs, submitReport } from "./helpers";

/**
 * Phase 2.5 (roadmap): evidence attach is bound to the report's submitter.
 * Unauthenticated attaches must present the report's clientId; strangers
 * cannot attach files to other people's reports.
 */
describe("evidence attach is bound to the submitter", () => {
  it("rejects an anonymous attach with no clientId", async () => {
    const { reference } = await submitReport({ clientId: "owner-client-id-123" });
    const res = await request(app)
      .post(`/api/reports/${reference}/evidence`)
      .send({ kind: "photo", uri: "file:///intruder.jpg" });
    expect(res.status).toBe(403);
  });

  it("rejects an anonymous attach with the wrong clientId", async () => {
    const { reference } = await submitReport({ clientId: "owner-client-id-456" });
    const res = await request(app)
      .post(`/api/reports/${reference}/evidence`)
      .send({ kind: "photo", uri: "file:///intruder.jpg", clientId: "stranger-client-id" });
    expect(res.status).toBe(403);
  });

  it("accepts the submitter's matching clientId for metadata and binary", async () => {
    const clientId = "owner-client-id-789";
    const { reference } = await submitReport({ clientId });

    const meta = await request(app)
      .post(`/api/reports/${reference}/evidence`)
      .send({ kind: "photo", uri: "file:///owner.jpg", clientId });
    expect(meta.status).toBe(201);

    const upload = await request(app)
      .put(`/api/reports/${reference}/evidence/${meta.body.id}/content`)
      .set("Content-Type", "image/jpeg")
      .set("x-report-client-id", clientId)
      .send(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("OWNER-PHOTO-BYTES")]));
    expect(upload.status).toBe(200);
  });

  it("rejects an anonymous binary upload without the clientId header", async () => {
    const clientId = "owner-client-id-abc";
    const { reference } = await submitReport({ clientId });
    const meta = await request(app)
      .post(`/api/reports/${reference}/evidence`)
      .send({ kind: "photo", uri: "file:///owner.jpg", clientId });
    expect(meta.status).toBe(201);

    const upload = await request(app)
      .put(`/api/reports/${reference}/evidence/${meta.body.id}/content`)
      .set("Content-Type", "image/jpeg")
      .send(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("SNEAKY-BYTES")]));
    // In-memory mode answers 403 (submitter check). With Postgres RLS the
    // report is invisible to an anonymous caller who presents no clientId, so
    // the server can't even confirm it exists: 404. Both deny the upload.
    expect([403, 404]).toContain(upload.status);
  });

  it("caps how many attachments one report can hold", async () => {
    const clientId = "owner-client-id-cap";
    const { reference } = await submitReport({ clientId });
    const attach = () => request(app).post(`/api/reports/${reference}/evidence`).send({ kind: "photo", uri: "file:///p.jpg", clientId });
    for (let n = 0; n < 20; n += 1) expect((await attach()).status).toBe(201);
    expect((await attach()).status).toBe(409);
  });

  it("rejects anonymous attaches to reports submitted without a clientId", async () => {
    const { reference } = await submitReport();
    const res = await request(app)
      .post(`/api/reports/${reference}/evidence`)
      .send({ kind: "photo", uri: "file:///anon.jpg", clientId: "made-up-client-id" });
    expect(res.status).toBe(403);
  });

  it("lets an authenticated user attach without a clientId (officer working the case)", async () => {
    const { reference } = await submitReport({ clientId: "owner-client-id-def" });
    const token = await loginAs("FO-001");
    const res = await request(app)
      .post(`/api/reports/${reference}/evidence`)
      .set("Authorization", `Bearer ${token}`)
      .send({ kind: "statement", uri: "file:///officer-note.pdf" });
    expect(res.status).toBe(201);
  });

  it("answers an error instead of crashing when a stored file cannot be read", async () => {
    const clientId = "owner-client-id-unreadable";
    const { reference } = await submitReport({ clientId });
    const meta = await request(app)
      .post(`/api/reports/${reference}/evidence`)
      .send({ kind: "photo", uri: "file:///unreadable.jpg", clientId });
    const upload = await request(app)
      .put(`/api/reports/${reference}/evidence/${meta.body.id}/content`)
      .set("Content-Type", "image/jpeg")
      .set("x-report-client-id", clientId)
      .send(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("UNREADABLE-BYTES")]));
    expect(upload.status).toBe(200);
    const file = path.resolve(process.env.EVIDENCE_STORAGE_DIR ?? "./.vitest-evidence", upload.body.reportId, upload.body.id);
    await chmod(file, 0o000);
    try {
      const officer = await loginAs("FO-001");
      const link = await request(app)
        .get(`/api/reports/${reference}/evidence/${meta.body.id}/download-url`)
        .set("Authorization", `Bearer ${officer}`);
      const download = await request(app).get(`/api${link.body.path}`);
      expect(download.status).toBe(502);
      // The server is still up.
      expect((await request(app).get("/api/healthz")).status).toBe(200);
    } finally {
      await chmod(file, 0o644);
    }
  });
});
