import { beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({ useApi: true, demo: false }));
vi.mock("@/services/apiClient", () => ({ mobileApiFetch: vi.fn() }));
vi.mock("@/services/apiConfig", () => ({
  shouldUseApi: () => config.useApi,
  demoAccountsEnabled: () => config.demo,
}));

import { assertAgencySaved } from "@/services/agencyRepository";

beforeEach(() => {
  config.useApi = true;
  config.demo = false;
});

describe("assertAgencySaved", () => {
  it("lets a change the server saved go ahead", () => {
    expect(() => assertAgencySaved({ ok: true })).not.toThrow();
  });

  it("stops a change the server refused, saying why", () => {
    expect(() => assertAgencySaved({ ok: false, status: 403, error: "Forbidden" })).toThrow("not allowed to change this agency");
    expect(() => assertAgencySaved({ ok: false, status: 401, error: "Authentication required." })).toThrow("session has ended");
    expect(() => assertAgencySaved({ ok: false, status: 400, error: "Validation failed" })).toThrow("Validation failed");
  });

  it("stops a change the server never heard about, except in a demo build", () => {
    expect(() => assertAgencySaved({ ok: false, error: "Network request failed" })).toThrow("Could not reach the server");
    config.demo = true;
    expect(() => assertAgencySaved({ ok: false, error: "Network request failed" })).not.toThrow();
    // A demo build still takes the server's refusal.
    expect(() => assertAgencySaved({ ok: false, status: 403, error: "Forbidden" })).toThrow();
  });

  it("has nothing to check without API mode", () => {
    config.useApi = false;
    expect(() => assertAgencySaved({ ok: false, error: "API mode is disabled" })).not.toThrow();
  });
});
