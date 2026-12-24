import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/apiClient", () => ({ mobileApiFetch: vi.fn() }));

import { mobileApiFetch } from "@/services/apiClient";
import { fetchRecords, mergeRemote, pushDelete, pushRecord } from "@/services/agencyRecordRepository";

type Rec = { id: string; title: string };
const rec = (id: string, title: string): Rec => ({ id, title });
const remote = (id: string, title: string, deleted = false) => ({ id, payload: deleted ? ({} as Rec) : rec(id, title), deleted });
const none = new Set<string>();

describe("mergeRemote", () => {
  it("takes the server copy, adds records only the server has, and keeps local-only ones", () => {
    const local = [rec("a", "old"), rec("seed", "local only")];
    const merged = mergeRemote(local, [remote("a", "new"), remote("b", "from a colleague")], none);
    expect(merged).toEqual([rec("b", "from a colleague"), rec("a", "new"), rec("seed", "local only")]);
  });

  it("removes records deleted on the server and never adds them", () => {
    const merged = mergeRemote([rec("a", "x"), rec("b", "y")], [remote("a", "", true), remote("c", "", true)], none);
    expect(merged).toEqual([rec("b", "y")]);
  });

  it("leaves a record with an upload still waiting untouched", () => {
    const local = [rec("a", "my unsent edit")];
    expect(mergeRemote(local, [remote("a", "server copy")], new Set(["a"]))).toEqual(local);
    expect(mergeRemote(local, [remote("a", "", true)], new Set(["a"]))).toEqual(local);
  });

  it("leaves out a server record the screens could not show", () => {
    const repair = (payload: unknown) => ((payload as Rec).title ? (payload as Rec) : null);
    const merged = mergeRemote([rec("a", "mine")], [remote("a", ""), remote("b", "fine")], none, repair);
    expect(merged).toEqual([rec("b", "fine"), rec("a", "mine")]);
  });

  it("does not bring back a record whose local deletion is still waiting", () => {
    expect(mergeRemote<Rec>([], [remote("a", "server copy")], new Set(["a"]))).toEqual([]);
  });
});

describe("push and fetch", () => {
  const api = vi.mocked(mobileApiFetch);
  beforeEach(() => api.mockReset());
  const refuse = (status?: number) => ({ ok: false as const, status, error: "x", shouldFallback: true as const });

  it("sends the record under its own id and reports success with the server's version", async () => {
    api.mockResolvedValue({ ok: true, data: { record: { updatedAt: "v2" } }, status: 200, fromApi: true });
    expect(await pushRecord("incident", rec("INC-1", "t"))).toEqual({ status: "done", updatedAt: "v2" });
    expect(api).toHaveBeenCalledWith(expect.objectContaining({
      method: "PUT", path: "/agency-records/incident/INC-1", requireAuth: true, body: { payload: rec("INC-1", "t") },
    }));
  });

  it("names the version the change was made on, and reports a newer copy on the server", async () => {
    api.mockResolvedValue({ ok: false, status: 409, error: "changed", shouldFallback: true });
    expect(await pushRecord("incident", rec("INC-1", "t"), "v1")).toEqual({ status: "conflict" });
    expect(api).toHaveBeenCalledWith(expect.objectContaining({ body: { payload: rec("INC-1", "t"), baseUpdatedAt: "v1" } }));
  });

  it("retries when offline, signed out, rate limited or the server fails", async () => {
    for (const status of [undefined, 401, 429, 500, 503]) {
      api.mockResolvedValue(refuse(status));
      expect(await pushRecord("incident", rec("a", "t")), String(status)).toEqual({ status: "retry" });
    }
  });

  it("reports a refusal the server would repeat, with its reason, instead of calling it done", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const status of [400, 403, 413]) {
      api.mockResolvedValue(refuse(status));
      expect(await pushDelete("incident", "a"), String(status)).toEqual({ status: "refused", reason: "x" });
    }
  });

  it("returns null when the list cannot be fetched, so nothing is merged", async () => {
    api.mockResolvedValue(refuse(500));
    expect(await fetchRecords("inspection")).toBeNull();
    api.mockResolvedValue({ ok: true, data: { records: [] }, status: 200, fromApi: true });
    expect(await fetchRecords("inspection")).toEqual([]);
  });
});
