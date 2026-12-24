import { describe, expect, it } from "vitest";
import request from "supertest";
import { runAsSystem } from "@workspace/db";
import { auditStore } from "../src/lib/auditStore";
import { app, loginAs } from "./helpers";

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

describe("audit trail access", () => {
  it("reaches an older event by paging, however many events came after it", async () => {
    const marker = `paging-probe-${Math.random().toString(36).slice(2, 10)}`;
    await runAsSystem(() => auditStore.record({ type: "system", title: "Paging probe", detail: marker }));
    for (let n = 0; n < 30; n += 1) {
      await runAsSystem(() => auditStore.record({ type: "system", title: "Filler", detail: `filler ${n}` }));
    }
    const admin = await loginAs("ADMIN-001");
    let cursor: string | undefined;
    let found = false;
    for (let page = 0; page < 200 && !found; page += 1) {
      const res = await request(app)
        .get(`/api/audit-logs?limit=10${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)
        .set(bearer(admin));
      expect(res.status).toBe(200);
      found = JSON.stringify(res.body.auditLogs).includes(marker);
      cursor = res.body.nextCursor;
      if (!cursor) break;
    }
    expect(found).toBe(true);
  });

  it("exports formula-like values as text", async () => {
    const marker = `=cmd|'/Ccalc'!A probe-${Math.random().toString(36).slice(2, 8)}`;
    await runAsSystem(() => auditStore.record({ type: "csv_probe", title: "CSV probe", detail: marker }));
    const admin = await loginAs("ADMIN-001");
    const csv = await request(app).get("/api/audit-logs/export?type=csv_probe").set(bearer(admin));
    expect(csv.status).toBe(200);
    expect(csv.text).toContain(`"'${marker}"`);
    expect(csv.text).not.toContain(`,"${marker}"`);
  });
});
