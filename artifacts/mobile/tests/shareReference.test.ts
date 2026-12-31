import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  platform: { OS: "android" as string },
  share: vi.fn(async (_content: { message: string }) => ({ action: "sharedAction" })),
  copy: vi.fn(async (_text: string) => true),
  notify: vi.fn(),
}));

vi.mock("react-native", () => ({ Platform: mocks.platform, Share: { share: mocks.share } }));
vi.mock("expo-clipboard", () => ({ setStringAsync: mocks.copy }));
vi.mock("@/utils/confirm", () => ({ notify: mocks.notify }));

import { referenceMessage, shareReference, trackReportLink } from "@/utils/shareReference";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  mocks.platform.OS = "android";
  vi.clearAllMocks();
});

describe("trackReportLink", () => {
  it("has no link on a native build without a web address", () => {
    vi.stubEnv("EXPO_PUBLIC_WEB_ORIGIN", "");
    expect(trackReportLink("CIR-POL-2026-ABC")).toBeNull();
    expect(referenceMessage("CIR-POL-2026-ABC")).toContain("Track Report in the Safety & Security app");
  });

  it("uses the build's web address on a native build", () => {
    vi.stubEnv("EXPO_PUBLIC_WEB_ORIGIN", "https://example.test/");
    expect(trackReportLink("CIR-POL-2026-ABC")).toBe("https://example.test/track-report?ref=CIR-POL-2026-ABC");
  });

  it("uses the page's own address on the web", () => {
    mocks.platform.OS = "web";
    vi.stubGlobal("window", { location: { origin: "https://web.example.test" } });
    expect(trackReportLink("A B")).toBe("https://web.example.test/track-report?ref=A%20B");
  });
});

describe("shareReference", () => {
  it("opens the share sheet with the message", async () => {
    vi.stubEnv("EXPO_PUBLIC_WEB_ORIGIN", "https://example.test");
    await shareReference("CIR-FRSC-2026-XYZ");
    expect(mocks.share).toHaveBeenCalledWith({
      message: "My report reference is CIR-FRSC-2026-XYZ. Check its progress here: https://example.test/track-report?ref=CIR-FRSC-2026-XYZ",
    });
    expect(mocks.copy).not.toHaveBeenCalled();
  });

  it("copies the message and says so when sharing is unavailable", async () => {
    mocks.share.mockRejectedValueOnce(new Error("not supported"));
    await shareReference("CIR-FRSC-2026-XYZ");
    expect(mocks.copy).toHaveBeenCalledWith(expect.stringContaining("CIR-FRSC-2026-XYZ"));
    expect(mocks.notify).toHaveBeenCalledWith("Reference copied", expect.any(String));
  });

  it("does nothing more when the person closes the share sheet", async () => {
    mocks.share.mockRejectedValueOnce(Object.assign(new Error("Share canceled"), { name: "AbortError" }));
    await shareReference("CIR-FRSC-2026-XYZ");
    expect(mocks.copy).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });
});
