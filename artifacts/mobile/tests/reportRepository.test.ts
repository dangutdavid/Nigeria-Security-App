import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock the module boundaries so no React Native / Expo code loads. The mocks
// are created once (hoisted) so a freshly loaded repository still uses them.
const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  useApi: vi.fn(() => true),
  storage: new Map<string, string>(),
  uploadPhoto: vi.fn(async () => true),
  rememberKey: vi.fn(async () => {}),
  device: {
    submitCitizenIncidentMock: vi.fn(async () => ({ id: "local-1", reference: "LOCAL-REF" })),
    findCitizenIncidentByReference: vi.fn(async () => ({ id: "local-2", reference: "LOCAL-FOUND" })),
    listCitizenIncidentReports: vi.fn(async () => [{ id: "local-4" }]),
    listCitizenIncidentReportsByAgency: vi.fn(async () => [{ id: "local-3" }]),
    updateCitizenIncidentStatusMock: vi.fn(async () => ({ id: "local-5" })),
    reassignCitizenIncidentAgencyMock: vi.fn(async () => ({ id: "local-6" })),
    appendCitizenIncidentTimelineMock: vi.fn(async () => ({ id: "local-7" })),
  },
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => mocks.storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void mocks.storage.set(key, value),
  },
}));
vi.mock("@/services/apiClient", () => ({ mobileApiFetch: mocks.apiFetch }));
vi.mock("@/services/apiConfig", () => ({ shouldUseApi: mocks.useApi }));
vi.mock("@/services/citizenIncidentApi", () => mocks.device);
vi.mock("@/services/evidenceRepository", () => ({ uploadReportPhoto: mocks.uploadPhoto }));
vi.mock("@/services/myReportKeys", () => ({ rememberReportKey: mocks.rememberKey }));

type Repository = typeof import("@/services/reportRepository");
let repo: Repository;

const { apiFetch, device } = mocks;

const SUBMISSION = {
  clientId: "citizen-0123456789abcdef",
  incidentType: "road_crash",
  description: "Two cars collided at the junction",
  location: "Jos",
  emergencyLevel: "low",
  suggestedAgency: "frsc",
} as Parameters<Repository["keepReportForLater"]>[0];

const accepted = (reference: string) => ({
  ok: true,
  status: 201,
  fromApi: true,
  data: { report: { id: `id-${reference}`, reference } },
});
const offline = { ok: false, error: "Network request failed", shouldFallback: true };
const failed = (status: number, error: string) => ({ ok: false, status, error, shouldFallback: true });

/** The clientId of every report the repository tried to send. */
const sentClientIds = () =>
  apiFetch.mock.calls
    .map(([request]) => request as { path: string; body?: { clientId?: string } })
    .filter((request) => request.path === "/citizen-reports")
    .map((request) => request.body?.clientId);

beforeEach(async () => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  mocks.storage.clear();
  mocks.useApi.mockReturnValue(true);
  mocks.uploadPhoto.mockResolvedValue(true);
  // A fresh copy each time: the waiting list keeps its timer in the module.
  vi.resetModules();
  repo = await import("@/services/reportRepository");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("sending a citizen report to the server", () => {
  it("returns the server's report when the server accepts it", async () => {
    apiFetch.mockResolvedValueOnce(accepted("CIR-API-1"));
    const result = await repo.sendCitizenReport(SUBMISSION);
    expect(result).toMatchObject({ ok: true, report: { reference: "CIR-API-1" } });
    apiFetch.mockResolvedValueOnce(accepted("CIR-API-1"));
    expect((await repo.submitCitizenReport(SUBMISSION)).reference).toBe("CIR-API-1");
    expect(device.submitCitizenIncidentMock).not.toHaveBeenCalled();
  });

  it.each([
    ["offline", offline],
    ["rate limited", failed(429, "Too many reports submitted from this device. Try again later.")],
    ["server error", failed(500, "Internal error processing the report request.")],
    ["an answer with no report in it", { ok: true, status: 200, fromApi: true, data: {} }],
  ])("gives no receipt when the send fails (%s)", async (_name, answer) => {
    apiFetch.mockResolvedValue(answer);
    const result = await repo.sendCitizenReport(SUBMISSION);
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty("report");
    expect(result).toMatchObject({ refused: false });
    // Nothing is made up on the device in the server's place.
    expect(device.submitCitizenIncidentMock).not.toHaveBeenCalled();
    // Callers that queue for themselves (officer sync, theft filing) see a failure.
    await expect(repo.submitCitizenReport(SUBMISSION)).rejects.toThrow();
  });

  it("says so when the server refuses the report as written", async () => {
    apiFetch.mockResolvedValueOnce(failed(400, "Validation failed"));
    expect(await repo.sendCitizenReport(SUBMISSION)).toEqual({ ok: false, refused: true, reason: "Validation failed" });
  });
});

describe("reports waiting to be sent", () => {
  it("keeps a report that could not be sent, without a reference", async () => {
    await repo.keepReportForLater(SUBMISSION);
    const [kept] = await repo.listWaitingReports();
    expect(kept.submission).toEqual(SUBMISSION);
    expect(kept.sent).toBeUndefined();
    expect(JSON.stringify(kept)).not.toContain("reference");
  });

  it("sends it later under the same clientId and takes the server's reference", async () => {
    await repo.keepReportForLater(SUBMISSION);

    apiFetch.mockResolvedValueOnce(offline);
    await repo.sendWaitingReports();
    expect((await repo.listWaitingReports())[0].sent).toBeUndefined();

    // The connection is back: the next minute's attempt goes through.
    apiFetch.mockResolvedValueOnce(accepted("CIR-SERVER-7"));
    await vi.advanceTimersByTimeAsync(60000);

    const [sent] = await repo.listWaitingReports();
    expect(sent.sent?.reference).toBe("CIR-SERVER-7");
    expect(sentClientIds()).toEqual([SUBMISSION.clientId, SUBMISSION.clientId]);
    expect(mocks.rememberKey).toHaveBeenCalledWith("CIR-SERVER-7", SUBMISSION.clientId);

    // Once sent it is left alone.
    await vi.advanceTimersByTimeAsync(180000);
    expect(sentClientIds()).toHaveLength(2);
  });

  it("sends what an earlier visit left waiting as the app starts", async () => {
    await repo.keepReportForLater(SUBMISSION);
    apiFetch.mockResolvedValueOnce(accepted("CIR-START-1"));

    vi.resetModules();
    const restarted: Repository = await import("@/services/reportRepository");
    await restarted.sendWaitingReports(); // joins the pass begun on load

    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect((await restarted.listWaitingReports())[0].sent?.reference).toBe("CIR-START-1");
  });

  it("tells whoever is watching when a report goes", async () => {
    const seen: Array<string | undefined> = [];
    const stop = repo.watchWaitingReports((list) => seen.push(list[0]?.sent?.reference));
    await repo.keepReportForLater(SUBMISSION);
    apiFetch.mockResolvedValueOnce(accepted("CIR-SERVER-8"));
    await repo.sendWaitingReports();
    stop();
    expect(seen.at(-1)).toBe("CIR-SERVER-8");
    expect(seen.slice(0, -1).every((reference) => reference === undefined)).toBe(true);
  });

  it("sends the photo with it, and says so when the photo did not go", async () => {
    const withPhoto = { ...SUBMISSION, photoUri: "file:///cache/photo.jpg" };
    await repo.keepReportForLater(withPhoto);
    apiFetch.mockResolvedValueOnce(accepted("CIR-PHOTO-1"));
    mocks.uploadPhoto.mockResolvedValueOnce(false);
    await repo.sendWaitingReports();

    expect(mocks.uploadPhoto).toHaveBeenCalledWith("CIR-PHOTO-1", withPhoto.photoUri, withPhoto.clientId);
    expect((await repo.listWaitingReports())[0]).toMatchObject({ sent: { reference: "CIR-PHOTO-1" }, photoNotSent: true });

    // The person adds the photo again.
    expect(await repo.sendWaitingPhoto(withPhoto.clientId, "file:///cache/again.jpg")).toBe(true);
    expect(mocks.uploadPhoto).toHaveBeenLastCalledWith("CIR-PHOTO-1", "file:///cache/again.jpg", withPhoto.clientId);
    expect((await repo.listWaitingReports())[0].photoNotSent).toBe(false);
  });

  it("stops trying a report the server refuses, and keeps it to show the person", async () => {
    await repo.keepReportForLater(SUBMISSION);
    apiFetch.mockResolvedValueOnce(failed(400, "Validation failed"));
    await repo.sendWaitingReports();
    await vi.advanceTimersByTimeAsync(180000);

    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect((await repo.listWaitingReports())[0]).toMatchObject({ refusedReason: "Validation failed" });
    expect((await repo.listWaitingReports())[0].sent).toBeUndefined();
  });

  it("holds one copy of a report kept twice, and forgets one that is removed", async () => {
    await repo.keepReportForLater(SUBMISSION);
    await repo.keepReportForLater({ ...SUBMISSION, description: "Changed before leaving" });
    const list = await repo.listWaitingReports();
    expect(list).toHaveLength(1);
    expect(list[0].submission.description).toBe("Changed before leaving");

    await repo.removeWaitingReport(SUBMISSION.clientId);
    expect(await repo.listWaitingReports()).toEqual([]);
  });

  it("does not send a report deleted before its turn", async () => {
    const other = { ...SUBMISSION, clientId: "citizen-other-0000000000" };
    await repo.keepReportForLater(SUBMISSION);
    await repo.keepReportForLater(other);
    // The first send is slow; the person deletes the second report meanwhile.
    apiFetch.mockImplementationOnce(async () => {
      await repo.removeWaitingReport(SUBMISSION.clientId);
      return accepted("CIR-FIRST");
    });
    await repo.sendWaitingReports();
    expect(sentClientIds()).toEqual([other.clientId]);
  });

  it("brings back, as sent, a report deleted while it was on its way", async () => {
    await repo.keepReportForLater(SUBMISSION);
    apiFetch.mockImplementationOnce(async () => {
      await repo.removeWaitingReport(SUBMISSION.clientId);
      return accepted("CIR-WENT");
    });
    await repo.sendWaitingReports();
    const list = await repo.listWaitingReports();
    expect(list).toHaveLength(1);
    expect(list[0].sent?.reference).toBe("CIR-WENT");
  });
});

describe("reports that must reach the server (alert, complaint)", () => {
  it("returns the server's report", async () => {
    apiFetch.mockResolvedValueOnce(accepted("CIR-SOS-1"));
    expect(await repo.submitReportOnline(SUBMISSION)).toMatchObject({ ok: true, report: { reference: "CIR-SOS-1" } });
  });

  it("tells a refusal and a rate limit apart from no connection", async () => {
    apiFetch.mockResolvedValueOnce(failed(400, "Invalid option"));
    expect(await repo.submitReportOnline(SUBMISSION)).toEqual({ ok: false, refused: true, reason: "Invalid option" });
    apiFetch.mockResolvedValueOnce(failed(429, "Too many reports"));
    expect(await repo.submitReportOnline(SUBMISSION)).toEqual({ ok: false, refused: false, reason: "Too many reports" });
    apiFetch.mockResolvedValueOnce(offline);
    expect(await repo.submitReportOnline(SUBMISSION)).toMatchObject({ ok: false, refused: false });
  });

  it("is never kept on the device, even without a server", async () => {
    mocks.useApi.mockReturnValue(false);
    apiFetch.mockResolvedValueOnce(offline);
    expect((await repo.submitReportOnline(SUBMISSION)).ok).toBe(false);
    expect(device.submitCitizenIncidentMock).not.toHaveBeenCalled();
    expect(await repo.listWaitingReports()).toEqual([]);
  });
});

describe("filing a report or keeping it to send later", () => {
  it("returns the server's report when it goes", async () => {
    apiFetch.mockResolvedValueOnce(accepted("CIR-THEFT-1"));
    expect(await repo.fileReportOrKeep(SUBMISSION)).toMatchObject({ status: "sent", report: { reference: "CIR-THEFT-1" } });
    expect(await repo.listWaitingReports()).toEqual([]);
  });

  it("keeps it to send later under the same clientId when it cannot go now", async () => {
    apiFetch.mockResolvedValueOnce(offline);
    expect(await repo.fileReportOrKeep(SUBMISSION)).toEqual({ status: "waiting" });
    const [kept] = await repo.listWaitingReports();
    expect(kept.submission.clientId).toBe(SUBMISSION.clientId);

    apiFetch.mockResolvedValueOnce(accepted("CIR-THEFT-2"));
    await vi.advanceTimersByTimeAsync(60000);
    expect((await repo.listWaitingReports())[0].sent?.reference).toBe("CIR-THEFT-2");
    expect(sentClientIds()).toEqual([SUBMISSION.clientId, SUBMISSION.clientId]);
  });

  it("does not keep a report the server refuses", async () => {
    apiFetch.mockResolvedValueOnce(failed(400, "description: Too big"));
    expect(await repo.fileReportOrKeep(SUBMISSION)).toEqual({ status: "refused", reason: "description: Too big" });
    expect(await repo.listWaitingReports()).toEqual([]);
  });
});

describe("tracking and staff calls with a server", () => {
  it("tracks by reference on the server", async () => {
    apiFetch.mockResolvedValueOnce({ ok: true, status: 200, fromApi: true, data: { report: { id: "api-2", reference: "CIR-API-2" } } });
    expect((await repo.trackCitizenReportByReference("cir-api-2"))?.reference).toBe("CIR-API-2");
  });

  it("says not found only when the server says so", async () => {
    apiFetch.mockResolvedValueOnce(failed(404, "No report found for reference CIR-NOPE"));
    expect(await repo.trackCitizenReportByReference("CIR-NOPE")).toBeNull();

    apiFetch.mockResolvedValueOnce(offline);
    await expect(repo.trackCitizenReportByReference("CIR-API-2")).rejects.toThrow(/could not reach the server/);
    apiFetch.mockResolvedValueOnce(failed(429, "Too many lookups from this device. Try again in a few minutes."));
    await expect(repo.trackCitizenReportByReference("CIR-API-2")).rejects.toThrow(/Too many lookups/);

    expect(device.findCitizenIncidentByReference).not.toHaveBeenCalled();
  });

  it("lists agency reports from the server and never from the device", async () => {
    apiFetch.mockResolvedValueOnce({ ok: true, status: 200, fromApi: true, data: { reports: [{ id: "api-3" }] } });
    expect(await repo.listReportsByAgency("police")).toEqual([{ id: "api-3" }]);

    apiFetch.mockResolvedValue(failed(500, "boom"));
    expect(await repo.listReportsByAgency("police")).toEqual([]);
    expect(await repo.listReports()).toEqual([]);
    expect(await repo.getReportById("CIR-API-2")).toBeNull();
    expect(device.listCitizenIncidentReportsByAgency).not.toHaveBeenCalled();
    expect(device.listCitizenIncidentReports).not.toHaveBeenCalled();
    expect(device.findCitizenIncidentByReference).not.toHaveBeenCalled();
  });

  it("reports a change that did not reach the server as not done", async () => {
    apiFetch.mockResolvedValue(offline);
    expect(await repo.updateReportStatus({ reference: "CIR-1", status: "triaged", actorName: "A" })).toBeNull();
    expect(await repo.reassignReport({ reference: "CIR-1", agency: "police", actorName: "A" })).toBeNull();
    expect(await repo.appendTimelineEntry({ reference: "CIR-1", action: "Note", actorName: "A" })).toBeNull();
    expect(device.updateCitizenIncidentStatusMock).not.toHaveBeenCalled();
    expect(device.reassignCitizenIncidentAgencyMock).not.toHaveBeenCalled();
    expect(device.appendCitizenIncidentTimelineMock).not.toHaveBeenCalled();
  });

  it("returns null metrics when the request fails so callers compute from the list", async () => {
    apiFetch.mockResolvedValueOnce({ ok: false, error: "disabled", shouldFallback: true });
    expect(await repo.getAgencyMetrics("frsc")).toBeNull();
  });
});

describe("demonstration mode (no server)", () => {
  beforeEach(() => {
    mocks.useApi.mockReturnValue(false);
  });

  it("keeps using the device store", async () => {
    expect(await repo.sendCitizenReport(SUBMISSION)).toMatchObject({ ok: true, report: { reference: "LOCAL-REF" } });
    expect((await repo.submitCitizenReport(SUBMISSION)).reference).toBe("LOCAL-REF");
    expect(device.submitCitizenIncidentMock).toHaveBeenCalledWith(SUBMISSION);

    expect((await repo.trackCitizenReportByReference("whatever"))?.reference).toBe("LOCAL-FOUND");
    expect(await repo.listReports()).toEqual([{ id: "local-4" }]);
    expect(await repo.listReportsByAgency("police")).toEqual([{ id: "local-3" }]);
    expect(await repo.updateReportStatus({ reference: "CIR-1", status: "triaged", actorName: "A" })).toEqual({ id: "local-5" });
    expect(await repo.reassignReport({ reference: "CIR-1", agency: "police", actorName: "A" })).toEqual({ id: "local-6" });
    expect(await repo.appendTimelineEntry({ reference: "CIR-1", action: "Note", actorName: "A" })).toEqual({ id: "local-7" });

    await repo.sendWaitingReports();
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe("rejecting a report and adding a staff note", () => {
  const REJECT = { reference: "CIR-R1", expectedStatus: "triaged" as const, actorName: "Officer A", actorAgencyLabel: "FRSC" };

  it("rejects with the status the screen showed, so someone else's change is not overwritten", async () => {
    apiFetch.mockResolvedValueOnce({ ok: true, status: 200, fromApi: true, data: { report: { id: "r1", reference: "CIR-R1", status: "rejected" } } });
    expect(await repo.rejectReport(REJECT)).toMatchObject({ ok: true, report: { status: "rejected" } });
    expect(apiFetch).toHaveBeenCalledWith(expect.objectContaining({
      method: "PATCH",
      path: "/reports/CIR-R1/status",
      body: { status: "rejected", expectedStatus: "triaged" },
      requireAuth: true,
    }));
  });

  it("passes on the server's words and marks a 409 as a report that moved on", async () => {
    apiFetch.mockResolvedValueOnce(failed(409, "The report was updated by someone else."));
    expect(await repo.rejectReport(REJECT)).toEqual({ ok: false, conflict: true, error: "The report was updated by someone else." });
    apiFetch.mockResolvedValueOnce(failed(403, "You can only update your own agency's reports."));
    expect(await repo.rejectReport(REJECT)).toEqual({ ok: false, conflict: false, error: "You can only update your own agency's reports." });
    apiFetch.mockResolvedValueOnce(offline);
    expect(await repo.addReportNote({ reference: "CIR-R1", text: "Called back", actorName: "A" })).toMatchObject({
      ok: false,
      conflict: false,
      error: expect.stringMatching(/could not reach the server/),
    });
  });

  it("saves the note's text to the timeline, and refuses an empty note without asking the server", async () => {
    apiFetch.mockResolvedValueOnce({ ok: true, status: 200, fromApi: true, data: { report: { id: "r1", reference: "CIR-R1" } } });
    expect(await repo.addReportNote({ reference: "CIR-R1", text: "  Called the reporter  ", actorName: "A" })).toMatchObject({ ok: true });
    expect(apiFetch).toHaveBeenCalledWith(expect.objectContaining({ method: "POST", path: "/reports/CIR-R1/timeline", body: { action: "Called the reporter" } }));
    apiFetch.mockClear();
    expect(await repo.addReportNote({ reference: "CIR-R1", text: "   ", actorName: "A" })).toMatchObject({ ok: false, conflict: false });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("uses the device store without a server", async () => {
    mocks.useApi.mockReturnValue(false);
    expect(await repo.rejectReport(REJECT)).toEqual({ ok: true, report: { id: "local-5" } });
    expect(device.updateCitizenIncidentStatusMock).toHaveBeenCalledWith(expect.objectContaining({ reference: "CIR-R1", status: "rejected" }));
    expect(await repo.addReportNote({ reference: "CIR-R1", text: "Note", actorName: "A" })).toEqual({ ok: true, report: { id: "local-7" } });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe("staff report lists page by page", () => {
  it("reads the first page of an agency's list and hands back the next cursor", async () => {
    apiFetch.mockResolvedValueOnce({ ok: true, status: 200, fromApi: true, data: { reports: [{ id: "a" }, { id: "b" }], nextCursor: "c1" } });
    expect(await repo.listReportsPage("frsc")).toEqual({ ok: true, items: [{ id: "a" }, { id: "b" }], nextCursor: "c1" });
    expect(apiFetch.mock.calls[0]![0]).toMatchObject({ method: "GET", path: "/agencies/frsc/reports", requireAuth: true });
  });

  it("asks for the page after the cursor, and every report for admins", async () => {
    apiFetch.mockResolvedValueOnce({ ok: true, status: 200, fromApi: true, data: { reports: [{ id: "c" }] } });
    expect(await repo.listReportsPage("all", { cursor: "2026-12-01T00:00:00.000Z_x" })).toEqual({ ok: true, items: [{ id: "c" }], nextCursor: undefined });
    expect(apiFetch.mock.calls[0]![0].path).toBe("/reports?cursor=2026-12-01T00%3A00%3A00.000Z_x");
  });

  it("reports a failure in words, not an empty list", async () => {
    apiFetch.mockResolvedValueOnce(offline);
    expect(await repo.listReportsPage("police", { cursor: "c1" })).toEqual({ ok: false, error: "The app could not reach the server. Check your connection." });
    apiFetch.mockResolvedValueOnce(failed(500, "Internal error"));
    expect(await repo.listReportsPage("police")).toEqual({ ok: false, error: "Internal error" });
  });

  it("gives the device reports as one complete page in demonstration mode", async () => {
    mocks.useApi.mockReturnValue(false);
    expect(await repo.listReportsPage("police")).toEqual({ ok: true, items: [{ id: "local-3" }] });
    expect(await repo.listReportsPage("all")).toEqual({ ok: true, items: [{ id: "local-4" }] });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
