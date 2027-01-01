import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { app, loginAs } from "./helpers";

const bearer = async (badge: string, agency?: string) => ({ Authorization: `Bearer ${await loginAs(badge, "1234", agency)}` });
const ids = (body: { guides: Array<{ id: string }> }) => body.guides.map((guide) => guide.id);

describe("user guides for each group of users", () => {
  let dir = "";
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "guides-"));
    for (const id of ["citizen", "frsc", "npf", "admin"]) writeFileSync(path.join(dir, `safety-security-guide-${id}.pdf`), `%PDF-1.4 ${id}`);
    process.env["GUIDES_DIR"] = dir;
  });
  afterAll(() => {
    delete process.env["GUIDES_DIR"];
    rmSync(dir, { recursive: true, force: true });
  });

  it("offers each group its own guide and the public one only", async () => {
    expect(ids((await request(app).get("/api/guides")).body)).toEqual(["citizen"]);
    expect(ids((await request(app).get("/api/guides").set(await bearer("FO-001", "frsc"))).body)).toEqual(["citizen", "frsc"]);
    expect(ids((await request(app).get("/api/guides").set(await bearer("NPF-001", "police"))).body)).toEqual(["citizen", "npf"]);
    expect(ids((await request(app).get("/api/guides").set(await bearer("ADMIN-001"))).body)).toEqual(["citizen", "frsc", "npf", "admin"]);
  });

  it("anyone downloads the public guide", async () => {
    const link = await request(app).get("/api/guides/citizen/link");
    expect(link.body.path).toBe("/guides/citizen/pdf");
    const pdf = await request(app).get(`/api${link.body.path}`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toContain("application/pdf");
  });

  it("a staff guide needs a signed link from staff of that agency", async () => {
    expect((await request(app).get("/api/guides/frsc/link")).status).toBe(401);
    expect((await request(app).get("/api/guides/frsc/pdf")).status).toBe(403);
    expect((await request(app).get("/api/guides/npf/link").set(await bearer("FO-001", "frsc"))).status).toBe(403);
    expect((await request(app).get("/api/guides/admin/link").set(await bearer("SV-042", "frsc"))).status).toBe(403);

    const link = await request(app).get("/api/guides/frsc/link").set(await bearer("FO-001", "frsc"));
    expect(link.status).toBe(200);
    const pdf = await request(app).get(`/api${link.body.path}`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers["cache-control"]).toContain("no-store");

    // The signature covers the guide: it does not open another one.
    const other = String(link.body.path).replace("/guides/frsc/", "/guides/admin/");
    expect((await request(app).get(`/api${other}`)).status).toBe(403);
    const expired = String(link.body.path).replace(/exp=\d+/, "exp=1000");
    expect((await request(app).get(`/api${expired}`)).status).toBe(403);
  });

  it("administrators download every guide", async () => {
    const link = await request(app).get("/api/guides/admin/link").set(await bearer("ADMIN-001"));
    expect((await request(app).get(`/api${link.body.path}`)).status).toBe(200);
  });

  it("says so when the server has no guides", async () => {
    delete process.env["GUIDES_DIR"];
    try {
      expect((await request(app).get("/api/guides")).body.guides[0].available).toBe(false);
      expect((await request(app).get("/api/guides/citizen/link")).status).toBe(404);
    } finally {
      process.env["GUIDES_DIR"] = dir;
    }
  });
});
