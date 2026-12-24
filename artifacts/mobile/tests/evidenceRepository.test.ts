import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock("@/services/apiClient", () => ({ mobileApiFetch: mocks.apiFetch }));
vi.mock("@/services/apiConfig", () => ({
  shouldUseApi: () => true,
  getMobileApiConfig: () => ({ useApi: true, baseUrl: "https://api.test", timeoutMs: 10000 }),
}));

import { uploadReportPhoto } from "@/services/evidenceRepository";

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
