import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  useApi: vi.fn(() => true),
  local: vi.fn(async () => [{ id: "local-1", title: "Local", detail: "", severity: "info", createdAt: "2026-12-20T10:00:00.000Z" }]),
}));

vi.mock("@/services/apiClient", () => ({ mobileApiFetch: mocks.apiFetch }));
vi.mock("@/services/apiConfig", () => ({ shouldUseApi: mocks.useApi }));
vi.mock("@/services/auditLogService", () => ({ listAuditEvents: mocks.local }));

import { AUDIT_PAGE_SIZE, listAuditEventsPage } from "@/services/auditRepository";

const serverEvent = (id: string, title = "Signed in") => ({
  id,
  type: "auth",
  title,
  detail: `detail ${id}`,
  severity: "info",
  createdAt: "2026-12-22T10:00:00.000Z",
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.useApi.mockReturnValue(true);
});

describe("audit trail page by page", () => {
  it("reads a page of the server trail with the filters and the next cursor", async () => {
    mocks.apiFetch.mockResolvedValueOnce({ ok: true, status: 200, fromApi: true, data: { auditLogs: [serverEvent("e1")], nextCursor: "next-1" } });
    const page = await listAuditEventsPage({ severity: "warning", agency: "police" });
    expect(page).toMatchObject({ ok: true, nextCursor: "next-1", items: [{ id: "e1", title: "Signed in" }] });
    expect(mocks.apiFetch.mock.calls[0]![0].path).toBe(`/audit-logs?severity=warning&agency=police&limit=${AUDIT_PAGE_SIZE}`);
  });

  it("passes the cursor and keeps only events matching the search", async () => {
    mocks.apiFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      fromApi: true,
      data: { auditLogs: [serverEvent("e2", "Report closed"), serverEvent("e3", "Signed in")] },
    });
    const page = await listAuditEventsPage({ query: "closed" }, "cur-1");
    expect(page).toMatchObject({ ok: true, items: [{ id: "e2" }] });
    expect(page.ok && page.nextCursor).toBeUndefined();
    expect(mocks.apiFetch.mock.calls[0]![0].path).toBe(`/audit-logs?cursor=cur-1&limit=${AUDIT_PAGE_SIZE}`);
  });

  it("falls back to the device log for the first page only", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.apiFetch.mockResolvedValueOnce({ ok: false, error: "Network request failed", shouldFallback: true });
    const page = await listAuditEventsPage();
    expect(page).toMatchObject({ ok: true, items: [{ id: "local-1" }] });
    expect(page.ok && page.nextCursor).toBeUndefined();
  });

  it("reports a later page that fails, so the screen can offer Try Again", async () => {
    mocks.apiFetch.mockResolvedValueOnce({ ok: false, status: 500, error: "Internal error", shouldFallback: true });
    expect(await listAuditEventsPage({}, "cur-2")).toEqual({ ok: false, error: "Internal error" });
    expect(mocks.local).not.toHaveBeenCalled();
  });
});
