import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ Platform: { OS: "web" }, Linking: {} }));
vi.mock("@/services/apiClient", () => ({ mobileApiFetch: vi.fn() }));
vi.mock("@/services/apiConfig", () => ({ getMobileApiConfig: () => ({ baseUrl: "" }), shouldUseApi: () => false }));
vi.mock("@/utils/confirm", () => ({ notify: vi.fn() }));

import { guideFor } from "@/services/userGuides";

describe("user guide for each group", () => {
  it("gives each group only its own guide", () => {
    expect(guideFor(null)).toBe("citizen");
    expect(guideFor({ role: "officer", agency: "frsc" })).toBe("frsc");
    expect(guideFor({ role: "commander", agency: "police" })).toBe("npf");
    expect(guideFor({ role: "admin", agency: "admin" })).toBe("admin");
    expect(guideFor({ role: "super_admin", agency: "admin" })).toBe("admin");
  });

  it("offers no staff guide to an agency that has none", () => {
    expect(guideFor({ role: "officer", agency: "vio" })).toBeNull();
  });
});
