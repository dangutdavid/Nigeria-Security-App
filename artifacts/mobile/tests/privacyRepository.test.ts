import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), useApi: vi.fn(() => true) }));

vi.mock("@/services/apiClient", () => ({ mobileApiFetch: mocks.apiFetch }));
vi.mock("@/services/apiConfig", () => ({ shouldUseApi: mocks.useApi }));

import {
  ERASED_DESCRIPTION,
  eraseCitizenReportData,
  listPendingErasureRequests,
  lookUpReportForErasure,
  normalizeReportReference,
  pendingErasureRequests,
} from "@/services/privacyRepository";

const ok = (data: unknown) => ({ ok: true, status: 200, fromApi: true, data });
const refused = (status: number) => ({ ok: false, status, error: `status ${status}`, shouldFallback: true });
const offline = { ok: false, error: "Network request failed", shouldFallback: true };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.useApi.mockReturnValue(true);
});

describe("normalizeReportReference", () => {
  it("trims and upper-cases a reference", () => {
    expect(normalizeReportReference("  cir-pol-2026-bpd198 ")).toBe("CIR-POL-2026-BPD198");
    expect(normalizeReportReference("CIR-FRS001")).toBe("CIR-FRS001");
  });

  it("refuses text that cannot be a reference", () => {
    expect(normalizeReportReference("")).toBeNull();
    expect(normalizeReportReference("hello")).toBeNull();
    expect(normalizeReportReference("CIR-POL-2026-BPD198; drop")).toBeNull();
    expect(normalizeReportReference(`CIR-${"A".repeat(70)}`)).toBeNull();
  });
});

describe("looking a report up before erasing it", () => {
  it("returns the report and whether it was erased already", async () => {
    mocks.apiFetch.mockResolvedValueOnce(ok({ report: { id: "r1", reference: "CIR-POL-2026-AAA111", description: "Stolen car" } }));
    expect(await lookUpReportForErasure("CIR-POL-2026-AAA111")).toMatchObject({ ok: true, alreadyErased: false, report: { id: "r1" } });
    expect(mocks.apiFetch.mock.calls[0]![0]).toMatchObject({ method: "GET", path: "/reports/CIR-POL-2026-AAA111", requireAuth: true });

    mocks.apiFetch.mockResolvedValueOnce(ok({ report: { id: "r1", reference: "CIR-POL-2026-AAA111", description: ERASED_DESCRIPTION } }));
    expect(await lookUpReportForErasure("CIR-POL-2026-AAA111")).toMatchObject({ ok: true, alreadyErased: true });
  });

  it("says plainly why it could not", async () => {
    mocks.apiFetch.mockResolvedValueOnce(refused(404));
    expect(await lookUpReportForErasure("CIR-X1")).toMatchObject({ ok: false, problem: "not_found" });
    mocks.apiFetch.mockResolvedValueOnce(refused(403));
    expect(await lookUpReportForErasure("CIR-X1")).toMatchObject({ ok: false, problem: "forbidden" });
    mocks.apiFetch.mockResolvedValueOnce(offline);
    const result = await lookUpReportForErasure("CIR-X1");
    expect(result).toMatchObject({ ok: false, problem: "offline" });
    expect(!result.ok && result.message).toMatch(/could not reach the server/);
  });

  it("needs the server", async () => {
    mocks.useApi.mockReturnValue(false);
    expect(await lookUpReportForErasure("CIR-X1")).toMatchObject({ ok: false, problem: "unavailable" });
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });
});

describe("erasing a citizen's data", () => {
  it("calls the admin endpoint with the reason and returns the files deleted", async () => {
    mocks.apiFetch.mockResolvedValueOnce(ok({ ok: true, evidenceDeleted: 2 }));
    expect(await eraseCitizenReportData("CIR-POL-2026-AAA111", "  Citizen request of 23 Dec  ")).toEqual({ ok: true, evidenceDeleted: 2 });
    expect(mocks.apiFetch.mock.calls[0]![0]).toMatchObject({
      method: "POST",
      path: "/admin/privacy/citizen-reports/CIR-POL-2026-AAA111/erase",
      body: { reason: "Citizen request of 23 Dec" },
      requireAuth: true,
    });
  });

  it("refuses a missing reason without asking the server", async () => {
    expect(await eraseCitizenReportData("CIR-X1", " a ")).toMatchObject({ ok: false, problem: "invalid" });
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });

  it.each([
    [404, "not_found"],
    [403, "forbidden"],
    [401, "signed_out"],
    [429, "rate_limited"],
    [500, "failed"],
  ])("maps status %i to %s", async (status, problem) => {
    mocks.apiFetch.mockResolvedValueOnce(refused(status));
    expect(await eraseCitizenReportData("CIR-X1", "reason")).toMatchObject({ ok: false, problem });
  });

  it("reports when the server could not be reached", async () => {
    mocks.apiFetch.mockResolvedValueOnce(offline);
    expect(await eraseCitizenReportData("CIR-X1", "reason")).toMatchObject({ ok: false, problem: "offline" });
  });
});

describe("citizens' erasure requests still waiting", () => {
  const requested = (id: string, reference: string, createdAt: string, reason = "") => ({
    id,
    title: "Erasure requested",
    detail: `Data subject requested erasure of ${reference} (request 0f8fad5b-d9cb-469f-a165-70867728950e)${reason ? `: ${reason}` : ""}`,
    reportReference: reference,
    createdAt,
  });
  const erased = (reference: string, createdAt: string) => ({
    id: `erased-${reference}`,
    title: "Personal data erased",
    detail: "",
    reportReference: reference,
    createdAt,
  });

  it("keeps requests whose report has not been erased since, oldest first, one per report", () => {
    const pending = pendingErasureRequests([
      requested("e4", "CIR-B", "2026-12-20T10:00:00.000Z", "Sent by mistake"),
      erased("CIR-A", "2026-12-19T10:00:00.000Z"),
      requested("e2", "CIR-A", "2026-12-18T10:00:00.000Z"),
      requested("e3", "CIR-B", "2026-12-17T10:00:00.000Z"),
      { id: "x", title: "Data export", detail: "", reportReference: "CIR-C", createdAt: "2026-12-16T10:00:00.000Z" },
    ]);
    expect(pending).toEqual([
      { id: "e3", reference: "CIR-B", requestId: "0f8fad5b-d9cb-469f-a165-70867728950e", reason: undefined, requestedAt: "2026-12-17T10:00:00.000Z" },
    ]);
  });

  it("keeps a request made after an earlier erasure", () => {
    const pending = pendingErasureRequests([
      requested("e5", "CIR-A", "2026-12-21T10:00:00.000Z", "Again"),
      erased("CIR-A", "2026-12-19T10:00:00.000Z"),
    ]);
    expect(pending).toMatchObject([{ id: "e5", reason: "Again" }]);
  });

  it("reads the privacy events of the audit trail", async () => {
    mocks.apiFetch.mockResolvedValueOnce(ok({ auditLogs: [requested("e1", "CIR-A", "2026-12-18T10:00:00.000Z")] }));
    expect(await listPendingErasureRequests()).toMatchObject({ ok: true, requests: [{ reference: "CIR-A" }] });
    expect(mocks.apiFetch.mock.calls[0]![0]).toMatchObject({ path: "/audit-logs?type=privacy&limit=1000", requireAuth: true });
    mocks.apiFetch.mockResolvedValueOnce(refused(403));
    expect(await listPendingErasureRequests()).toMatchObject({ ok: false, problem: "forbidden" });
  });
});
