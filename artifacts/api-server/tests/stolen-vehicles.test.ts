import { describe, expect, it } from "vitest";
import request from "supertest";
import { runAsSystem } from "@workspace/db";
import { runRetention } from "../src/jobs/retention";
import { app, loginAs } from "./helpers";

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const uid = () => `theft-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

type Vehicle = Record<string, unknown> & { id: string };

async function list(token?: string, ids: string[] = []) {
  const req = request(app).get(`/api/stolen-vehicles${ids.length ? `?ids=${ids.join(",")}` : ""}`);
  const res = await (token ? req.set(bearer(token)) : req);
  expect(res.status).toBe(200);
  return res.body.vehicles as Vehicle[];
}

function report(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    plate: "abc-123-xy",
    make: "Toyota",
    model: "Corolla",
    color: "Silver",
    year: "2015",
    description: "Dent on the left door",
    location: "Wuse Market, Abuja",
    latitude: 9.06,
    longitude: 7.47,
    reporterName: "Ngozi A.",
    contactPhone: "08030000000",
    ...extra,
  };
}

describe("stolen vehicle registry", () => {
  it("keeps a citizen's report from the public until police confirm it", async () => {
    const frsc = await loginAs("FO-001");
    const police = await loginAs("NPF-001");
    const id = uid();

    const filed = await request(app).post("/api/stolen-vehicles").send(report(id));
    expect(filed.status).toBe(201);
    expect(filed.body.vehicle).toMatchObject({ id, plate: "ABC-123-XY", status: "active", verified: false });
    expect(filed.body.vehicle).not.toHaveProperty("contactPhone");

    // Not public yet; the reporter's own device can still follow it by id.
    expect((await list()).some((v) => v.id === id)).toBe(false);
    expect((await list(undefined, [id])).find((v) => v.id === id)).toMatchObject({ verified: false });

    // Every agency's staff see it at once, but only police see the reporter.
    const forFrsc = (await list(frsc)).find((v) => v.id === id);
    expect(forFrsc).toMatchObject({ verified: false });
    expect(forFrsc).not.toHaveProperty("contactPhone");
    expect(forFrsc).not.toHaveProperty("reporterName");
    expect((await list(police)).find((v) => v.id === id)).toMatchObject({ reporterName: "Ngozi A.", contactPhone: "08030000000" });

    // Other agencies cannot confirm; police can.
    const refused = await request(app).patch(`/api/stolen-vehicles/${id}`).set(bearer(frsc)).send({ verified: true });
    expect(refused.status).toBe(403);
    const confirmed = await request(app).patch(`/api/stolen-vehicles/${id}`).set(bearer(police)).send({ verified: true });
    expect(confirmed.status).toBe(200);

    const publicCopy = (await list()).find((v) => v.id === id);
    expect(publicCopy).toMatchObject({ plate: "ABC-123-XY", verified: true });
    expect(publicCopy).not.toHaveProperty("contactPhone");
    expect(publicCopy).not.toHaveProperty("reporterName");

    // Recovered: gone from the public list, still reported to the reporter and to staff.
    await request(app).patch(`/api/stolen-vehicles/${id}`).set(bearer(police)).send({ status: "recovered" }).expect(200);
    expect((await list()).some((v) => v.id === id)).toBe(false);
    expect((await list(undefined, [id])).find((v) => v.id === id)).toMatchObject({ status: "recovered" });
    expect((await list(frsc)).find((v) => v.id === id)).toMatchObject({ status: "recovered" });
  });

  it("a police report is confirmed from the start; another agency's is not", async () => {
    const police = await loginAs("NPF-001");
    const frsc = await loginAs("FO-001");
    const byPolice = uid();
    const byFrsc = uid();
    await request(app).post("/api/stolen-vehicles").set(bearer(police)).send(report(byPolice)).expect(201);
    await request(app).post("/api/stolen-vehicles").set(bearer(frsc)).send(report(byFrsc)).expect(201);
    const open = await list();
    expect(open.some((v) => v.id === byPolice)).toBe(true);
    expect(open.some((v) => v.id === byFrsc)).toBe(false);
  });

  it("cannot be overwritten or confirmed by whoever files it", async () => {
    const police = await loginAs("NPF-001");
    const id = uid();
    await request(app).post("/api/stolen-vehicles").send(report(id)).expect(201);

    // Same id again, with different details and a forged confirmation.
    const again = await request(app)
      .post("/api/stolen-vehicles")
      .send(report(id, { plate: "ZZZ-999-ZZ", verified: true, status: "recovered" }));
    expect(again.status).toBe(201);
    expect(again.body.vehicle).toMatchObject({ plate: "ABC-123-XY", verified: false, status: "active" });
    expect((await list(police)).find((v) => v.id === id)).toMatchObject({ plate: "ABC-123-XY", verified: false });

    const anon = await request(app).patch(`/api/stolen-vehicles/${id}`).send({ verified: true });
    expect(anon.status).toBe(401);
  });

  it("rejects malformed reports and unknown ids", async () => {
    const police = await loginAs("NPF-001");
    expect((await request(app).post("/api/stolen-vehicles").send(report("not-an-id"))).status).toBe(400);
    expect((await request(app).post("/api/stolen-vehicles").send(report(uid(), { plate: "" }))).status).toBe(400);
    expect((await request(app).post("/api/stolen-vehicles").send(report(uid(), { latitude: 500 }))).status).toBe(400);
    const missing = await request(app).patch(`/api/stolen-vehicles/${uid()}`).set(bearer(police)).send({ status: "recovered" });
    expect(missing.status).toBe(404);
    const empty = await request(app).patch(`/api/stolen-vehicles/${uid()}`).set(bearer(police)).send({});
    expect(empty.status).toBe(400);
  });

  it("forgets who reported a vehicle a year after the report is closed, and keeps it for open ones", async () => {
    const police = await loginAs("NPF-001");
    const [closedId, openId] = [uid(), uid()];
    await request(app).post("/api/stolen-vehicles").send(report(closedId)).expect(201);
    await request(app).post("/api/stolen-vehicles").send(report(openId)).expect(201);
    await request(app).patch(`/api/stolen-vehicles/${closedId}`).set(bearer(police)).send({ status: "recovered" }).expect(200);

    const twoYearsLater = new Date(Date.now() + 2 * 365 * 86_400_000);
    const result = await runAsSystem(() => runRetention(twoYearsLater));
    expect(result.stolenVehicleContactsCleared).toBeGreaterThanOrEqual(1);

    const seen = await list(police);
    const closed = seen.find((v) => v.id === closedId);
    expect(closed).toMatchObject({ plate: "ABC-123-XY", status: "recovered" });
    expect(closed?.reporterName ?? null).toBeNull();
    expect(closed?.contactPhone ?? null).toBeNull();
    expect(seen.find((v) => v.id === openId)).toMatchObject({ reporterName: "Ngozi A.", contactPhone: "08030000000" });
  });
});
