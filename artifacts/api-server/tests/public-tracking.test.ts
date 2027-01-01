import { afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { onLoopback } from "./loopback";

async function freshApp(env: Record<string, string>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return onLoopback((await import("../src/app")).default);
}

const report = {
  incidentType: "road_crash",
  description: "Two cars collided near the junction.",
  location: "Airport Road, Abuja",
  emergencyLevel: "high",
  suggestedAgency: "frsc",
};

async function signIn(app: Parameters<typeof request>[0]) {
  const res = await request(app).post("/api/auth/login").send({ badgeNumber: "FO-001", pin: "1234", agency: "frsc" });
  return res.body.token as string;
}

describe("public report tracking", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("names the agency, not the officer, to whoever holds the reference", async () => {
    const app = await freshApp({});
    const created = await request(app).post("/api/citizen-reports").send(report);
    const reference = created.body.reference as string;
    expect(reference).toMatch(/^CIR-FRS-\d{4}-[A-Z0-9]{8}$/);

    const token = await signIn(app);
    const update = await request(app)
      .patch(`/api/reports/${reference}/status`)
      .set("Authorization", `Bearer ${token}`)
      .send({ status: "triaged", note: "Patrol sent", actorName: "Inspector Okafor" });
    expect(update.status).toBe(200);

    for (const path of [`/api/citizen-reports/track/${reference}`, `/api/citizen-reports/${reference}/timeline`]) {
      const res = await request(app).get(path);
      expect(res.status).toBe(200);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(JSON.stringify(res.body)).not.toContain("Okafor");
      // A note typed with a status change is for staff, not the public.
      expect(JSON.stringify(res.body)).not.toContain("Patrol sent");
      expect(JSON.stringify(res.body)).toContain("The agency marked report Triaged");
    }
  });

  it("keeps staff notes and a rejection reason from the citizen", async () => {
    const app = await freshApp({});
    const created = await request(app).post("/api/citizen-reports").send(report);
    const reference = created.body.reference as string;
    const bearer = { Authorization: `Bearer ${await signIn(app)}` };

    const rejected = await request(app).patch(`/api/reports/${reference}/status`).set(bearer).send({ status: "rejected", expectedStatus: "submitted" });
    expect(rejected.status).toBe(200);
    const noted = await request(app).post(`/api/reports/${reference}/timeline`).set(bearer).send({ action: "Reason for rejecting: duplicate of an earlier report" });
    expect(noted.status).toBe(200);
    const note = (noted.body.report.timeline as Array<{ action: string; internal?: boolean }>).at(-1);
    expect(note).toMatchObject({ action: "Reason for rejecting: duplicate of an earlier report", internal: true });

    // Staff still read the note on the report itself.
    const detail = await request(app).get(`/api/reports/${reference}`).set(bearer);
    expect(JSON.stringify(detail.body)).toContain("duplicate of an earlier report");

    for (const path of [`/api/citizen-reports/track/${reference}`, `/api/citizen-reports/${reference}/timeline`]) {
      const res = await request(app).get(path);
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain("duplicate of an earlier report");
      expect(JSON.stringify(res.body)).toContain("The agency marked report Rejected");
    }

    // A rejected report cannot be rejected again or moved on by an officer.
    const again = await request(app).patch(`/api/reports/${reference}/status`).set(bearer).send({ status: "rejected" });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("The report is already rejected.");
  });

  it("stops repeated guesses at a reference", async () => {
    const app = await freshApp({ REFERENCE_LOOKUP_RATE_MAX: "3" });
    const guess = (n: number) => request(app).get(`/api/citizen-reports/track/CIR-FRS-2026-GUESS00${n}`);
    for (let n = 0; n < 3; n += 1) expect((await guess(n)).status).toBe(404);
    expect((await guess(9)).status).toBe(429);
    // The limit is shared by the other by-reference routes.
    expect((await request(app).get("/api/notifications?reportReference=CIR-FRS-2026-GUESS009")).status).toBe(429);
  });

  it("no longer lets a signed-in user create notifications", async () => {
    const app = await freshApp({});
    const token = await signIn(app);
    const res = await request(app)
      .post("/api/notifications")
      .set("Authorization", `Bearer ${token}`)
      .send({ type: "x", audience: "admin", title: "Reset code", message: "Confirm at ..." });
    expect(res.status).toBe(404);
  });

  it("does not spend the assistant's daily budget on requests that never reach it", async () => {
    const app = await freshApp({ ASSISTANT_DAILY_BUDGET: "1", ASSISTANT_RATE_MAX: "50" });
    const chat = (body: unknown) => request(app).post("/api/assistant/chat").send(body as object);
    for (let n = 0; n < 3; n += 1) expect((await chat({ messages: [] })).status).toBe(400);
    const long = await chat({ messages: Array.from({ length: 4 }, () => ({ role: "user", content: "a".repeat(3500) })) });
    expect(long.status).toBe(400);
    // Still answering "not configured", not "budget exhausted".
    const res = await chat({ messages: [{ role: "user", content: "hello" }] });
    expect(res.body.code).not.toBe("daily_budget_exhausted");
  });

  it("refuses oversized report text", async () => {
    const app = await freshApp({});
    const res = await request(app).post("/api/citizen-reports").send({ ...report, description: "a".repeat(5001) });
    expect(res.status).toBe(400);
  });
});
