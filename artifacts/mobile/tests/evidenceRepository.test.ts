import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock("@/services/apiClient", () => ({ mobileApiFetch: mocks.apiFetch }));
vi.mock("@/services/apiConfig", () => ({
  shouldUseApi: () => true,
  getMobileApiConfig: () => ({ useApi: true, baseUrl: "https://api.test", timeoutMs: 10000 }),
}));

import { listReportPhotos, reportPhotoUrl, uploadReportPhoto } from "@/services/evidenceRepository";

const jpeg = (size: number) => {
  const bytes = new Uint8Array(size);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  return bytes.buffer;
};
const fileAnswer = (buffer: ArrayBuffer) => ({ arrayBuffer: async () => buffer });

describe("uploadReportPhoto", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.apiFetch.mockResolvedValue({ ok: true, status: 201, data: { id: "ev-1" } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("uploads the metadata, then the bytes", async () => {
    fetchMock.mockResolvedValueOnce(fileAnswer(jpeg(100))).mockResolvedValueOnce({ ok: true, status: 200 });
    await expect(uploadReportPhoto("CIR-1", "file:///a.jpg", "client-1")).resolves.toBe(true);
    expect(fetchMock.mock.calls[1][0]).toBe("https://api.test/reports/CIR-1/evidence/ev-1/content");
  });

  it("refuses a file over the server's 15 MB limit before creating any evidence entry", async () => {
    fetchMock.mockResolvedValueOnce(fileAnswer(jpeg(15 * 1024 * 1024 + 1)));
    await expect(uploadReportPhoto("CIR-1", "file:///big.jpg", "client-1")).resolves.toBe(false);
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });

  it("gives up on an upload that never answers", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(fileAnswer(jpeg(100))).mockImplementationOnce(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))),
    );
    const result = uploadReportPhoto("CIR-1", "file:///a.jpg", "client-1");
    await vi.advanceTimersByTimeAsync(60000);
    await expect(result).resolves.toBe(false);
  });
});

describe("listReportPhotos", () => {
  beforeEach(() => vi.clearAllMocks());

  it("lists the photos that have a file on the server, signed in", async () => {
    mocks.apiFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: {
        evidence: [
          { id: "ev-1", kind: "photo", mimeType: "image/jpeg", hasBinary: true },
          { id: "ev-2", kind: "photo", hasBinary: false },
          { id: "ev-3", kind: "document", mimeType: "application/pdf", hasBinary: true },
          { id: "ev-4", kind: "photo", hasBinary: true },
        ],
      },
    });
    await expect(listReportPhotos("CIR-1")).resolves.toEqual({ ok: true, photos: [{ id: "ev-1" }, { id: "ev-4" }] });
    expect(mocks.apiFetch).toHaveBeenCalledWith(expect.objectContaining({ path: "/reports/CIR-1/evidence", requireAuth: true }));
  });

  it("says why when the list cannot be had", async () => {
    mocks.apiFetch.mockResolvedValueOnce({ ok: false, status: 403, error: "You can only view your own agency's reports." });
    await expect(listReportPhotos("CIR-1")).resolves.toEqual({ ok: false, error: "You can only view your own agency's reports." });
    mocks.apiFetch.mockResolvedValueOnce({ ok: false, error: "Network request failed" });
    const offline = await listReportPhotos("CIR-1");
    expect(offline.ok).toBe(false);
    expect(!offline.ok && offline.error).toMatch(/could not reach the server/);
  });
});

describe("reportPhotoUrl", () => {
  beforeEach(() => vi.clearAllMocks());
  const later = () => new Date(Date.now() + 15 * 60000).toISOString();

  it("turns the signed path into a full address and reuses it until it runs out", async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, status: 200, data: { path: "/evidence-files/ev-9?exp=1&sig=abc", expiresAt: later() } });
    const url = await reportPhotoUrl("CIR-9", { id: "ev-9" });
    expect(url).toBe("https://api.test/evidence-files/ev-9?exp=1&sig=abc");
    expect(mocks.apiFetch).toHaveBeenCalledWith(expect.objectContaining({ path: "/reports/CIR-9/evidence/ev-9/download-url", requireAuth: true }));
    await reportPhotoUrl("CIR-9", { id: "ev-9" });
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
    await reportPhotoUrl("CIR-9", { id: "ev-9" }, true);
    expect(mocks.apiFetch).toHaveBeenCalledTimes(2);
  });

  it("is null when no link could be had, and uses a photo at hand as it is", async () => {
    mocks.apiFetch.mockResolvedValueOnce({ ok: false, status: 409, error: "No binary uploaded for this evidence yet." });
    await expect(reportPhotoUrl("CIR-8", { id: "ev-8" })).resolves.toBeNull();
    await expect(reportPhotoUrl("CIR-8", { id: "device-photo", localUri: "file:///p.jpg" })).resolves.toBe("file:///p.jpg");
  });
});
