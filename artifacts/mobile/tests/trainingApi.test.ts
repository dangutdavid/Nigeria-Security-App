import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  platform: { OS: "android" as string },
  config: { baseUrl: "https://api.example.test/api" as string | null },
  useApi: true,
}));

vi.mock("react-native", () => ({ Platform: mocks.platform }));
vi.mock("@/services/apiConfig", () => ({
  getMobileApiConfig: () => ({ baseUrl: mocks.config.baseUrl }),
  shouldUseApi: () => mocks.useApi,
}));
vi.mock("@/services/apiClient", () => ({ mobileApiFetch: vi.fn() }));

import { certificateLink, certificatePdfUrl, listCourses } from "@/services/trainingApi";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  mocks.platform.OS = "android";
  mocks.config.baseUrl = "https://api.example.test/api";
  mocks.useApi = true;
});

describe("e-certificate links", () => {
  it("links to the public check page of the build's web address", () => {
    vi.stubEnv("EXPO_PUBLIC_WEB_ORIGIN", "https://web.example.test/");
    expect(certificateLink("CERT-ABCDEFGHJK")).toBe("https://web.example.test/certificate/CERT-ABCDEFGHJK");
    expect(certificatePdfUrl("CERT-ABCDEFGHJK")).toBe(
      "https://api.example.test/api/training/certificates/CERT-ABCDEFGHJK/pdf?origin=https%3A%2F%2Fweb.example.test",
    );
  });

  it("has no link without a web address, but the PDF still downloads", () => {
    vi.stubEnv("EXPO_PUBLIC_WEB_ORIGIN", "");
    expect(certificateLink("CERT-ABCDEFGHJK")).toBeNull();
    expect(certificatePdfUrl("CERT-ABCDEFGHJK")).toBe("https://api.example.test/api/training/certificates/CERT-ABCDEFGHJK/pdf");
  });

  it("on the web, uses the page's own address and a relative API", () => {
    mocks.platform.OS = "web";
    mocks.config.baseUrl = "/api";
    vi.stubGlobal("window", { location: { origin: "https://site.example.test" } });
    expect(certificatePdfUrl("CERT-ABCDEFGHJK")).toBe(
      "https://site.example.test/api/training/certificates/CERT-ABCDEFGHJK/pdf?origin=https%3A%2F%2Fsite.example.test",
    );
  });

  it("says training needs the server when the app runs without one", async () => {
    mocks.useApi = false;
    expect(await listCourses(false)).toEqual({ ok: false, error: expect.stringContaining("needs a connection") });
  });
});
