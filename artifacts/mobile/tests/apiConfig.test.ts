import { afterEach, describe, expect, it, vi } from "vitest";
import { demoAccountsEnabled, getMobileApiConfig, shouldUseApi } from "@/services/apiConfig";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("API settings", () => {
  it("turns API mode on only with both the switch and a server address", () => {
    vi.stubEnv("EXPO_PUBLIC_USE_API", "true");
    vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", "");
    expect(shouldUseApi()).toBe(false);
    vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", "https://api.example.test/api/");
    expect(getMobileApiConfig()).toMatchObject({ useApi: true, baseUrl: "https://api.example.test/api" });
    vi.stubEnv("EXPO_PUBLIC_USE_API", "false");
    expect(shouldUseApi()).toBe(false);
  });
});

describe("demo accounts", () => {
  it("are off in a release build and on in development", () => {
    vi.stubGlobal("__DEV__", false);
    expect(demoAccountsEnabled()).toBe(false);
    vi.stubGlobal("__DEV__", true);
    expect(demoAccountsEnabled()).toBe(true);
  });

  it("follow EXPO_PUBLIC_ALLOW_DEMO_USERS when it is set", () => {
    vi.stubGlobal("__DEV__", false);
    vi.stubEnv("EXPO_PUBLIC_ALLOW_DEMO_USERS", "true");
    expect(demoAccountsEnabled()).toBe(true);
    vi.stubGlobal("__DEV__", true);
    vi.stubEnv("EXPO_PUBLIC_ALLOW_DEMO_USERS", "false");
    expect(demoAccountsEnabled()).toBe(false);
  });
});
