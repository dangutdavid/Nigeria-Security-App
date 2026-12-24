import { beforeEach, describe, expect, it, vi } from "vitest";

// What the client keeps in storage, and what a second browser tab may have
// written there since.
const store = vi.hoisted(() => ({ memory: null as string | null, saved: null as string | null }));
vi.mock("@/services/authToken", () => ({
  getAuthToken: vi.fn(async () => store.memory),
  reloadAuthToken: vi.fn(async () => {
    store.memory = store.saved;
    return store.saved;
  }),
  saveAuthToken: vi.fn(async () => {}),
  clearAuthToken: vi.fn(async () => {}),
  hasAuthToken: vi.fn(async () => Boolean(store.memory)),
  getDeviceToken: vi.fn(async () => null),
  saveDeviceToken: vi.fn(async () => {}),
}));
vi.mock("@/services/apiConfig", () => ({
  shouldUseApi: () => true,
  getMobileApiConfig: () => ({ useApi: true, baseUrl: "http://api.test/api", timeoutMs: 1000 }),
}));
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));

import { mobileApiFetch, setSessionEndedListener } from "@/services/apiClient";

const fetchMock = vi.fn();
const ended = vi.fn();

function respond(status: number, body: unknown = {}) {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) };
}
const sentToken = (call: number) => (fetchMock.mock.calls[call][1].headers as Record<string, string>).Authorization;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  setSessionEndedListener(ended);
  store.memory = "token-a";
  store.saved = "token-a";
});

describe("mobileApiFetch when the server refuses the session", () => {
  it("reports the session as ended when a signed-in request gets 401", async () => {
    fetchMock.mockResolvedValue(respond(401, { error: "Authentication required." }));
    const result = await mobileApiFetch({ path: "/agency-records/crime_report", requireAuth: true });
    expect(result).toMatchObject({ ok: false, status: 401 });
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it("says nothing for a request that carried no session", async () => {
    store.memory = null;
    store.saved = null;
    fetchMock.mockResolvedValue(respond(401));
    await mobileApiFetch({ path: "/notifications", requireAuth: true });
    await mobileApiFetch({ path: "/auth/login", method: "POST", body: {} });
    expect(ended).not.toHaveBeenCalled();
  });

  it("says nothing for other refusals or when the server cannot be reached", async () => {
    fetchMock.mockResolvedValueOnce(respond(403)).mockRejectedValueOnce(new Error("Network request failed"));
    await mobileApiFetch({ path: "/agencies", requireAuth: true });
    await mobileApiFetch({ path: "/agencies", requireAuth: true });
    expect(ended).not.toHaveBeenCalled();
  });

  it("tries once more with the token another tab saved before giving up", async () => {
    store.saved = "token-b";
    fetchMock.mockResolvedValueOnce(respond(401)).mockResolvedValueOnce(respond(200, { ok: true }));
    const result = await mobileApiFetch({ path: "/auth/me", requireAuth: true });
    expect(result.ok).toBe(true);
    expect(sentToken(0)).toBe("Bearer token-a");
    expect(sentToken(1)).toBe("Bearer token-b");
    expect(ended).not.toHaveBeenCalled();
  });
});
