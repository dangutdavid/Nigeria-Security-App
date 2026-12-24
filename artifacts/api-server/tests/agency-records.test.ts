import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import request from "supertest";
import { app, loginAs } from "./helpers";

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const uid = () => `INC-T${Math.random().toString(36).slice(2, 10)}`;

async function listIds(token: string, kind = "incident", query = "") {
  const res = await request(app).get(`/api/agency-records/${kind}${query}`).set(bearer(token));
  expect(res.status).toBe(200);
  return res.body.records as Array<{ id: string; deleted: boolean; payload: Record<string, unknown> }>;
}

describe("agency records (officer-filed records shared across devices)", () => {
  it("shares a record within the agency and hides it from other agencies", async () => {
    const officer = await loginAs("FO-001");
    const supervisor = await loginAs("SV-042");
    const police = await loginAs("NPF-001");
    const admin = await loginAs("ADMIN-001");
    const id = uid();

    const saved = await request(app)
      .put(`/api/agency-records/incident/${id}`)
      .set(bearer(officer))
      .send({ payload: { id, title: "Crash at Kubwa", status: "submitted" } });
    expect(saved.status).toBe(200);
    expect(saved.body.record).toMatchObject({ id, deleted: false });

    // A colleague on another device sees it, and can update it.
    expect((await listIds(supervisor)).find((r) => r.id === id)?.payload["title"]).toBe("Crash at Kubwa");
    await request(app)
      .put(`/api/agency-records/incident/${id}`)
      .set(bearer(supervisor))
      .send({ payload: { id, title: "Crash at Kubwa", status: "assigned" } })
      .expect(200);
    expect((await listIds(officer)).find((r) => r.id === id)?.payload["status"]).toBe("assigned");

    // Another agency neither sees it nor can reach it by asking for FRSC.
    expect((await listIds(police)).some((r) => r.id === id)).toBe(false);
    const cross = await request(app).get("/api/agency-records/incident?agency=frsc").set(bearer(police));
    expect(cross.status).toBe(403);

    // The same id saved by police is a separate, police-owned record.
    await request(app)
      .put(`/api/agency-records/incident/${id}`)
      .set(bearer(police))
      .send({ payload: { id, title: "Police copy" } })
      .expect(200);
    expect((await listIds(officer)).find((r) => r.id === id)?.payload["title"]).toBe("Crash at Kubwa");

    // Kinds are separate lists; admins can read an agency's records.
    expect((await listIds(officer, "crime_report")).some((r) => r.id === id)).toBe(false);
    expect((await listIds(admin, "incident", "?agency=frsc")).some((r) => r.id === id)).toBe(true);
  });

  it("rejects anonymous callers and malformed requests", async () => {
    const officer = await loginAs("FO-001");
    expect((await request(app).get("/api/agency-records/incident")).status).toBe(401);
    expect((await request(app).put("/api/agency-records/incident/X").send({ payload: { id: "X" } })).status).toBe(401);
    expect((await request(app).get("/api/agency-records/unknown").set(bearer(officer))).status).toBe(400);
    const mismatch = await request(app)
      .put("/api/agency-records/incident/A-1")
      .set(bearer(officer))
      .send({ payload: { id: "B-2" } });
    expect(mismatch.status).toBe(400);
  });

  it("lets supervisors and the filing officer delete, and makes deletion final", async () => {
    const officer = await loginAs("FO-001");
    const supervisor = await loginAs("SV-042");
    const put = (token: string, id: string, payload: Record<string, unknown>) =>
      request(app).put(`/api/agency-records/incident/${id}`).set(bearer(token)).send({ payload: { id, ...payload } });

    // Filed by someone else: an officer cannot delete it, a supervisor can.
    const theirs = uid();
    await put(supervisor, theirs, { title: "filed by the supervisor" }).expect(200);
    expect((await request(app).delete(`/api/agency-records/incident/${theirs}`).set(bearer(officer))).status).toBe(403);
    const removed = await request(app).delete(`/api/agency-records/incident/${theirs}`).set(bearer(supervisor));
    expect(removed.status).toBe(200);
    expect(removed.body.record).toMatchObject({ id: theirs, deleted: true, payload: {} });

    // A late save from a device that had not heard about the deletion does not bring it back.
    const late = await put(officer, theirs, { title: "stale edit" });
    expect(late.status).toBe(200);
    expect(late.body.record.deleted).toBe(true);
    expect((await listIds(officer)).find((r) => r.id === theirs)).toMatchObject({ deleted: true, payload: {} });

    // The officer who filed a record may delete their own.
    const mine = uid();
    await put(officer, mine, { title: "filed by the officer" }).expect(200);
    expect((await request(app).delete(`/api/agency-records/incident/${mine}`).set(bearer(officer))).status).toBe(200);
  });

  it("stores a record's photos for the agency and serves them only through signed links", async () => {
    const officer = await loginAs("FO-001");
    const supervisor = await loginAs("SV-042");
    const police = await loginAs("NPF-001");
    const id = uid();
    const photo = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

    const upload = await request(app)
      .put(`/api/agency-records/incident/${id}/files/ev_1`)
      .set(bearer(officer))
      .set("Content-Type", "image/jpeg")
      .send(photo);
    expect(upload.status).toBe(200);
    expect(upload.body.remote).toBe(`incident/${id}/ev_1.jpg`);
    await request(app)
      .put(`/api/agency-records/incident/${id}`)
      .set(bearer(officer))
      .send({ payload: { id, evidence: [{ id: "ev_1", uri: "", remote: upload.body.remote }] } })
      .expect(200);

    // A colleague gets a link, and the link returns the photo without a token.
    const link = await request(app).get(`/api/agency-records/incident/${id}/files/ev_1.jpg/url`).set(bearer(supervisor));
    expect(link.status).toBe(200);
    // Opening evidence leaves an audit entry naming the record and the photo.
    const admin = await loginAs("ADMIN-001");
    const trail = await request(app).get("/api/audit-logs?limit=200").set(bearer(admin));
    expect(JSON.stringify(trail.body)).toContain(`incident ${id}: ev_1.jpg`);
    const download = await request(app).get(`/api${link.body.path}`).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => done(null, Buffer.concat(chunks)));
    });
    expect(download.status).toBe(200);
    expect(download.headers["content-type"]).toBe("image/jpeg");
    expect(Buffer.compare(download.body as Buffer, photo)).toBe(0);

    // No link without signing in; a tampered or expired link is refused.
    expect((await request(app).get(`/api/agency-records/incident/${id}/files/ev_1.jpg/url`)).status).toBe(401);
    expect((await request(app).get(`/api${String(link.body.path).replace(/sig=.{4}/, "sig=0000")}`)).status).toBe(403);
    expect((await request(app).get(`/api${String(link.body.path).replace(/exp=\d+/, "exp=1")}`)).status).toBe(403);

    // Police asking for the same name look in their own (empty) space: no such photo.
    const theirs = await request(app).get(`/api/agency-records/incident/${id}/files/ev_1.jpg/url`).set(bearer(police));
    expect(theirs.status).toBe(404);
    const reach = await request(app).get(`/api/agency-records/incident/${id}/files/ev_1.jpg/url?agency=frsc`).set(bearer(police));
    expect(reach.status).toBe(403);

    // Only photos are accepted.
    const pdf = await request(app)
      .put(`/api/agency-records/incident/${id}/files/ev_2`)
      .set(bearer(officer))
      .set("Content-Type", "application/pdf")
      .send(Buffer.from("%PDF"));
    expect(pdf.status).toBe(415);

    // Removing a photo from the record erases its file; the others stay.
    const second = await request(app)
      .put(`/api/agency-records/incident/${id}/files/ev_3`)
      .set(bearer(officer))
      .set("Content-Type", "image/png")
      .send(photo);
    const secondLink = await request(app).get(`/api/agency-records/incident/${id}/files/ev_3.png/url`).set(bearer(officer));
    const both = [{ id: "ev_1", uri: "", remote: upload.body.remote }, { id: "ev_3", uri: "", remote: second.body.remote }];
    const save = (evidence: unknown[]) =>
      request(app).put(`/api/agency-records/incident/${id}`).set(bearer(officer)).send({ payload: { id, evidence } }).expect(200);
    await save(both);
    await save([both[0]]);
    expect((await request(app).get(`/api${secondLink.body.path}`)).status).toBe(404);
    expect((await request(app).get(`/api${link.body.path}`)).status).toBe(200);

    // Deleting the record erases its photos.
    await request(app).delete(`/api/agency-records/incident/${id}`).set(bearer(supervisor)).expect(200);
    expect((await request(app).get(`/api${link.body.path}`)).status).toBe(404);
  });
});

describe("referrals between agencies", () => {
  const refId = () => `ref-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const referral = (id: string, extra: Record<string, unknown> = {}) => ({
    payload: { id, fromAgency: "frsc", toAgency: "police", recordType: "incident", recordId: "INC-1", status: "pending", notes: [], ...extra },
  });
  const save = (token: string, id: string, extra: Record<string, unknown> = {}) =>
    request(app).put(`/api/agency-records/referral/${id}`).set(bearer(token)).send(referral(id, extra));

  it("reaches the receiving agency, which can answer it", async () => {
    const frsc = await loginAs("FO-001");
    const police = await loginAs("NPF-001");
    const id = refId();

    expect((await save(frsc, id)).status).toBe(200);
    expect((await listIds(police, "referral")).find((r) => r.id === id)?.payload["status"]).toBe("pending");

    // The receiver acknowledges; the sender sees the new status.
    expect((await save(police, id, { status: "acknowledged" })).status).toBe(200);
    expect((await listIds(frsc, "referral")).find((r) => r.id === id)?.payload["status"]).toBe("acknowledged");

    // One referral, not a copy per agency; and the receiver was notified.
    expect((await listIds(police, "referral")).filter((r) => r.id === id)).toHaveLength(1);
    const inbox = await request(app).get("/api/notifications?agency=police").set(bearer(police));
    expect(JSON.stringify(inbox.body)).toContain("FRSC referred a record to your agency.");
  });

  it("cannot be sent in another agency's name, to a switched-off agency, or re-addressed", async () => {
    const frsc = await loginAs("FO-001");
    const police = await loginAs("NPF-001");

    expect((await save(police, refId())).status).toBe(400); // claims to come from FRSC
    expect((await save(frsc, refId(), { toAgency: "vio" })).status).toBe(400); // switched off
    expect((await save(frsc, refId(), { toAgency: "frsc" })).status).toBe(400);
    expect((await save(frsc, refId(), { toAgency: "admin" })).status).toBe(400);

    const id = refId();
    await save(frsc, id).expect(200);
    expect((await save(police, id, { fromAgency: "police", toAgency: "frsc" })).status).toBe(400);
    expect((await save(frsc, id, { toAgency: "admin" })).status).toBe(400);
  });

  it("turns an anonymous photo upload away before reading its body", async () => {
    // Announce a 15 MB photo but send only a few bytes: the answer must come
    // without waiting for the rest.
    const { port } = app.address() as AddressInfo;
    const status = await new Promise<number>((resolve, reject) => {
      const upload = http.request({
        host: "127.0.0.1",
        port,
        method: "PUT",
        path: `/api/agency-records/incident/${uid()}/files/ev_1`,
        headers: { "content-type": "image/jpeg", "content-length": 15 * 1024 * 1024 },
      });
      upload.on("response", (res) => {
        resolve(res.statusCode ?? 0);
        upload.destroy();
      });
      upload.on("error", reject);
      upload.write(Buffer.alloc(10));
    });
    expect(status).toBe(401);
  });

  it("refuses a save based on an older copy, and keeps a save without a base working", async () => {
    const officer = await loginAs("FO-001");
    const id = uid();
    const put = (body: Record<string, unknown>) => request(app).put(`/api/agency-records/incident/${id}`).set(bearer(officer)).send(body);
    const first = await put({ payload: { id, status: "submitted" } });
    expect(first.status).toBe(200);
    const base = first.body.record.updatedAt as string;
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await put({ payload: { id, status: "assigned" }, baseUpdatedAt: base });
    expect(second.status).toBe(200);
    // Another device still holds the first copy.
    const stale = await put({ payload: { id, status: "closed" }, baseUpdatedAt: base });
    expect(stale.status).toBe(409);
    expect(stale.body.record.payload.status).toBe("assigned");
    expect((await put({ payload: { id, status: "closed" } })).status).toBe(200);
  });

  it("does not let an officer's save erase photos of a record filed by someone else", async () => {
    const officer = await loginAs("FO-001");
    const supervisor = await loginAs("SV-042");
    const id = uid();
    const upload = await request(app)
      .put(`/api/agency-records/incident/${id}/files/ev_1`)
      .set(bearer(supervisor))
      .set("Content-Type", "image/jpeg")
      .send(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9]));
    await request(app)
      .put(`/api/agency-records/incident/${id}`)
      .set(bearer(supervisor))
      .send({ payload: { id, evidence: [{ id: "ev_1", uri: "", remote: upload.body.remote }] } })
      .expect(200);
    await request(app).put(`/api/agency-records/incident/${id}`).set(bearer(officer)).send({ payload: { id } }).expect(200);
    const link = await request(app).get(`/api/agency-records/incident/${id}/files/ev_1.jpg/url`).set(bearer(supervisor));
    expect((await request(app).get(`/api${link.body.path}`)).status).toBe(200);
    // Nor replace the photo with other bytes under the same name.
    const swap = await request(app)
      .put(`/api/agency-records/incident/${id}/files/ev_1`)
      .set(bearer(officer))
      .set("Content-Type", "image/jpeg")
      .send(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 7, 7]));
    expect(swap.status).toBe(409);
  });

  it("lets only the sending agency delete a referral", async () => {
    const frsc = await loginAs("FO-001");
    const police = await loginAs("NPF-001");
    const id = `REF-T${Math.random().toString(36).slice(2, 10)}`;
    await request(app)
      .put(`/api/agency-records/referral/${id}`)
      .set(bearer(frsc))
      .send({ payload: { id, fromAgency: "frsc", toAgency: "police", status: "pending" } })
      .expect(200);
    expect((await request(app).delete(`/api/agency-records/referral/${id}`).set(bearer(police))).status).toBe(403);
    const theirs = await listIds(police, "referral");
    expect(theirs.filter((r) => r.id === id)).toHaveLength(1);
    expect(theirs.find((r) => r.id === id)?.deleted).toBe(false);
  });
});
