import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock the module boundaries so no React Native / Expo code loads.
vi.mock("@/services/apiClient", () => ({
  mobileApiFetch: vi.fn(),
  setMobileApiToken: vi.fn(async () => {}),
  hasAuthToken: vi.fn(async () => false),
  getMobileApiToken: vi.fn(async () => null),
  getDeviceToken: vi.fn(async () => null),
  saveDeviceToken: vi.fn(async () => {}),
}));
vi.mock("@/services/apiConfig", () => ({
  shouldUseApi: vi.fn(() => true),
}));

// A stand-in phone for the storage tests at the end: a keystore, and the
// platform the code believes it runs on.
const phone = vi.hoisted(() => ({ platform: { OS: "android" }, keystore: new Map<string, string>() }));
vi.mock("react-native", () => ({ Platform: phone.platform }));
vi.mock("expo-secure-store", () => ({
  isAvailableAsync: async () => true,
  getItemAsync: async (key: string) => phone.keystore.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void phone.keystore.set(key, value),
  deleteItemAsync: async (key: string) => void phone.keystore.delete(key),
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));

import { getDeviceToken, getMobileApiToken, mobileApiFetch, saveDeviceToken, setMobileApiToken } from "@/services/apiClient";
import { shouldUseApi } from "@/services/apiConfig";
import {
  establishApiSession,
  login,
  requestOtp,
  resetPin,
  sessionNeedsMfaSetup,
  tokenPastHalfLife,
  validateApiSession,
  verifyOtp,
} from "@/services/authRepository";
import * as authToken from "@/services/authToken";

const fetchMock = vi.mocked(mobileApiFetch);
const useApiMock = vi.mocked(shouldUseApi);
const storedDeviceToken = vi.mocked(getDeviceToken);

beforeEach(() => {
  vi.clearAllMocks();
  useApiMock.mockReturnValue(true);
  storedDeviceToken.mockResolvedValue(null);
  phone.platform.OS = "android";
  phone.keystore.clear();
});

describe("establishApiSession — server is the login authority", () => {
  it("returns ok and persists the token when the server authorizes", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      fromApi: true,
      data: { token: "server-token", user: { id: "u1", role: "officer" } },
    } as never);

    const outcome = await establishApiSession("FO-001", "1234", "frsc");
    expect(outcome.status).toBe("ok");
    expect(setMobileApiToken).toHaveBeenCalledWith("server-token");
  });

  it("returns rejected/invalid on a 401 (wrong credentials)", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401, error: "bad", shouldFallback: true } as never);
    const outcome = await establishApiSession("FO-001", "9999", "frsc");
    expect(outcome).toEqual({ status: "rejected", reason: "invalid" });
    expect(setMobileApiToken).not.toHaveBeenCalled();
  });

  it("returns rejected/inactive on a 403 (disabled account)", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 403, error: "inactive", shouldFallback: true } as never);
    const outcome = await establishApiSession("FO-001", "1234", "frsc");
    expect(outcome).toEqual({ status: "rejected", reason: "inactive" });
  });

  it("returns unreachable on a transport failure (no HTTP status)", async () => {
    fetchMock.mockResolvedValue({ ok: false, error: "Network request failed", shouldFallback: true } as never);
    const outcome = await establishApiSession("FO-001", "1234", "frsc");
    expect(outcome.status).toBe("unreachable");
  });

  it("returns refused/locked on a 429, with the server's message, so no device sign-in follows", async () => {
    const message = "Too many failed attempts. This account is locked for 15 minutes.";
    fetchMock.mockResolvedValue({ ok: false, status: 429, error: message, shouldFallback: true } as never);
    const outcome = await establishApiSession("FO-001", "1234", "frsc");
    expect(outcome).toEqual({ status: "refused", reason: "locked", message });
  });

  it("returns refused/error on any other answer that did not check the PIN", async () => {
    for (const status of [400, 500, 503]) {
      fetchMock.mockResolvedValue({ ok: false, status, error: "broken", shouldFallback: true } as never);
      expect(await establishApiSession("FO-001", "1234", "frsc")).toMatchObject({ status: "refused", reason: "error" });
    }
  });

  it("returns mfa_required (and stores no token) when the server asks for a second factor", async () => {
    fetchMock.mockResolvedValue({
      ok: true, status: 200, fromApi: true,
      data: { mfaRequired: true, challengeToken: "challenge.sig", methods: ["totp", "recovery"], smsMaskedPhone: null },
    } as never);
    const outcome = await establishApiSession("SV-042", "1234", "frsc");
    expect(outcome).toEqual({ status: "mfa_required", challengeToken: "challenge.sig", methods: ["totp", "recovery"], smsMaskedPhone: null });
    expect(setMobileApiToken).not.toHaveBeenCalled();
  });

  it("flags an enrol-only session when the role requires 2FA that isn't set up", async () => {
    fetchMock.mockResolvedValue({
      ok: true, status: 200, fromApi: true,
      data: { token: "restricted", user: { id: "u2", role: "supervisor" }, mfaEnrollmentRequired: true },
    } as never);
    const outcome = await establishApiSession("SV-042", "1234", "frsc");
    expect(outcome).toMatchObject({ status: "ok", enrollmentRequired: true });
    expect(setMobileApiToken).toHaveBeenCalledWith("restricted");
  });

  it("returns unreachable when API mode is disabled (never calls the network)", async () => {
    useApiMock.mockReturnValue(false);
    const outcome = await establishApiSession("FO-001", "1234", "frsc");
    expect(outcome.status).toBe("unreachable");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("known-device token at sign-in", () => {
  const signedIn = (data: Record<string, unknown>) => ({ ok: true, status: 200, fromApi: true, data }) as never;

  it("presents the token kept for that badge and keeps the new one the server hands back", async () => {
    storedDeviceToken.mockResolvedValue("device-old");
    fetchMock.mockResolvedValue(signedIn({ token: "server-token", user: { id: "u1" }, deviceToken: "device-new" }));

    await establishApiSession("FO-001", "1234", "frsc");
    expect(storedDeviceToken).toHaveBeenCalledWith("FO-001");
    expect(fetchMock).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/auth/login", headers: { "X-Device-Token": "device-old" } }),
    );
    expect(saveDeviceToken).toHaveBeenCalledWith("FO-001", "device-new");
  });

  it("keeps the token handed over at the PIN step of a two-step sign-in", async () => {
    fetchMock.mockResolvedValue(signedIn({ mfaRequired: true, challengeToken: "challenge.sig", methods: ["totp"], deviceToken: "device-new" }));
    const outcome = await establishApiSession("SV-042", "1234", "frsc");
    expect(outcome.status).toBe("mfa_required");
    expect(saveDeviceToken).toHaveBeenCalledWith("SV-042", "device-new");
  });

  it("sends no token when none is kept, and keeps none when the server sends none or refuses", async () => {
    // What a browser cookie session answers: the token travels in a cookie.
    fetchMock.mockResolvedValue(signedIn({ token: "cookie", user: { id: "u1" } }));
    await establishApiSession("FO-001", "1234", "frsc");
    expect(fetchMock.mock.calls[0][0].headers).toBeUndefined();

    storedDeviceToken.mockResolvedValue("device-old");
    fetchMock.mockResolvedValue({ ok: false, status: 401, error: "bad", shouldFallback: true } as never);
    await establishApiSession("FO-001", "9999", "frsc");
    expect(saveDeviceToken).not.toHaveBeenCalled();
  });

  it("does the same on the repository's own sign-in call", async () => {
    storedDeviceToken.mockResolvedValue("device-old");
    fetchMock.mockResolvedValue(signedIn({ token: "server-token", user: { id: "u1" }, deviceToken: "device-new" }));
    expect(await login("NPF-042", "1234", "police")).toBe("ok");
    expect(fetchMock.mock.calls[0][0].headers).toEqual({ "X-Device-Token": "device-old" });
    expect(saveDeviceToken).toHaveBeenCalledWith("NPF-042", "device-new");
  });
});

describe("known-device token storage", () => {
  it("keeps one token per badge in the keystore, whatever the badge's letter case", async () => {
    await authToken.saveDeviceToken("FO-001", "token-a");
    await authToken.saveDeviceToken("NPF-042", "token-b");
    await authToken.saveDeviceToken(" fo-001 ", "token-a2");
    expect(await authToken.getDeviceToken("FO-001")).toBe("token-a2");
    expect(await authToken.getDeviceToken("npf-042")).toBe("token-b");
    expect(await authToken.getDeviceToken("SV-042")).toBeNull();
    expect([...phone.keystore.keys()]).toEqual(["security_api_device_tokens_v1"]);
  });

  it("survives sign-out", async () => {
    await authToken.saveAuthToken("session");
    await authToken.saveDeviceToken("FO-001", "token-a");
    await authToken.clearAuthToken();
    expect(await authToken.getAuthToken()).toBeNull();
    expect(await authToken.getDeviceToken("FO-001")).toBe("token-a");
  });

  it("keeps only the five badges that signed in most recently", async () => {
    for (let i = 1; i <= 6; i += 1) await authToken.saveDeviceToken(`FO-00${i}`, `token-${i}`);
    // Signing in again counts as recent: FO-002 moves to the back of the queue.
    await authToken.saveDeviceToken("FO-002", "token-2b");
    await authToken.saveDeviceToken("FO-007", "token-7");
    expect(await authToken.getDeviceToken("FO-001")).toBeNull();
    expect(await authToken.getDeviceToken("FO-003")).toBeNull();
    expect(await authToken.getDeviceToken("FO-002")).toBe("token-2b");
    for (const i of [4, 5, 6, 7]) expect(await authToken.getDeviceToken(`FO-00${i}`)).toBe(`token-${i}`);
  });

  it("reads a damaged store as empty instead of failing the sign-in", async () => {
    phone.keystore.set("security_api_device_tokens_v1", "{not json");
    expect(await authToken.getDeviceToken("FO-001")).toBeNull();
    await authToken.saveDeviceToken("FO-001", "token-a");
    expect(await authToken.getDeviceToken("FO-001")).toBe("token-a");
  });

  it("stores and returns nothing in a browser", async () => {
    await authToken.saveDeviceToken("FO-001", "token-a");
    phone.platform.OS = "web";
    expect(await authToken.getDeviceToken("FO-001")).toBeNull();
    await authToken.saveDeviceToken("NPF-042", "token-b");
    phone.platform.OS = "android";
    expect(await authToken.getDeviceToken("NPF-042")).toBeNull();
    expect(await authToken.getDeviceToken("FO-001")).toBe("token-a");
  });
});

describe("validateApiSession — checking the saved session at start-up", () => {
  const HOUR = 60 * 60 * 1000;
  // A token in the server's format: base64url claims, a dot, a signature.
  const tokenIssued = (ageMs: number, lifeMs = 12 * HOUR) => {
    const iat = Date.now() - ageMs;
    const claims = Buffer.from(JSON.stringify({ sub: "u1", iat, exp: iat + lifeMs })).toString("base64url");
    return `${claims}.signature`;
  };
  const answer = (status: number, data: unknown = {}) =>
    (status < 400 ? { ok: true, status, fromApi: true, data } : { ok: false, status, error: "no", shouldFallback: true }) as never;
  const noAnswer = { ok: false, error: "Network request failed", shouldFallback: true } as never;
  const savedToken = vi.mocked(getMobileApiToken);
  const paths = () => fetchMock.mock.calls.map((call) => call[0].path);

  it("calls a session the server refuses ended, and clears its token", async () => {
    savedToken.mockResolvedValue(tokenIssued(HOUR));
    fetchMock.mockResolvedValue(answer(401));
    expect(await validateApiSession()).toBe("ended");
    expect(setMobileApiToken).toHaveBeenCalledWith(null);
  });

  it("keeps the session when the server cannot be reached, to be checked again", async () => {
    savedToken.mockResolvedValue(tokenIssued(HOUR));
    fetchMock.mockResolvedValue(noAnswer);
    expect(await validateApiSession()).toBe("unknown");
    expect(setMobileApiToken).not.toHaveBeenCalled();
  });

  it("has nothing to check without a saved token", async () => {
    savedToken.mockResolvedValue(null);
    expect(await validateApiSession()).toBe("none");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not replace a token that is still young", async () => {
    savedToken.mockResolvedValue(tokenIssued(HOUR));
    fetchMock.mockResolvedValue(answer(200, { user: { id: "u1" } }));
    expect(await validateApiSession()).toBe("valid");
    expect(paths()).toEqual(["/auth/me"]);
  });

  it("passes on what the server says about a session that may only set up two-step verification", async () => {
    savedToken.mockResolvedValue(tokenIssued(HOUR));
    fetchMock.mockResolvedValue(answer(200, { user: { id: "u3" }, capabilities: [], mfaEnrollmentRequired: true }));
    expect(await validateApiSession()).toBe("valid");
    expect(sessionNeedsMfaSetup()).toBe(true);

    fetchMock.mockResolvedValue(answer(200, { user: { id: "u3" }, mfaEnrollmentRequired: false }));
    await validateApiSession();
    expect(sessionNeedsMfaSetup()).toBe(false);

    // Not said: the app keeps what it saved at sign-in.
    fetchMock.mockResolvedValue(answer(200, { user: { id: "u3" } }));
    await validateApiSession();
    expect(sessionNeedsMfaSetup()).toBeUndefined();

    fetchMock.mockResolvedValue(noAnswer);
    await validateApiSession();
    expect(sessionNeedsMfaSetup()).toBeUndefined();
  });

  it("replaces a token past half its life", async () => {
    savedToken.mockResolvedValue(tokenIssued(7 * HOUR));
    fetchMock.mockResolvedValueOnce(answer(200, { user: { id: "u1" } })).mockResolvedValueOnce(answer(200, { token: "fresh" }));
    expect(await validateApiSession()).toBe("valid");
    expect(paths()).toEqual(["/auth/me", "/auth/refresh"]);
    expect(setMobileApiToken).toHaveBeenCalledWith("fresh");
  });

  it("asks again when the replacement got no answer, and ends a session the server had already replaced", async () => {
    savedToken.mockResolvedValue(tokenIssued(7 * HOUR));
    fetchMock
      .mockResolvedValueOnce(answer(200, { user: { id: "u1" } }))
      .mockResolvedValueOnce(noAnswer)
      .mockResolvedValueOnce(answer(401));
    expect(await validateApiSession()).toBe("ended");
    expect(paths()).toEqual(["/auth/me", "/auth/refresh", "/auth/me"]);
    expect(setMobileApiToken).toHaveBeenCalledWith(null);
  });

  it("reads a token's age from its claims; a browser's cookie marker is always replaced", () => {
    expect(tokenPastHalfLife(tokenIssued(HOUR))).toBe(false);
    expect(tokenPastHalfLife(tokenIssued(HOUR, HOUR + 1))).toBe(true);
    expect(tokenPastHalfLife("cookie")).toBe(true);
    expect(tokenPastHalfLife("not.a-token")).toBe(true);
  });
});

describe("PIN recovery when the server answers with an error", () => {
  const refusal = (status: number) => ({ ok: false, status, error: "no", shouldFallback: true }) as never;
  const noAnswer = { ok: false, error: "Network request failed", shouldFallback: true } as never;
  const local = {
    requestOtp: vi.fn(async () => ({ result: "sent" as const, code: "111111" })),
    verifyOtp: vi.fn(async () => "ok" as const),
    resetPin: vi.fn(async () => true),
  };

  it("says a code request was refused for too many attempts or failed, and never asks the device", async () => {
    fetchMock.mockResolvedValueOnce(refusal(429)).mockResolvedValueOnce(refusal(500));
    expect(await requestOtp("FO-001", "", local)).toEqual({ result: "busy" });
    expect(await requestOtp("FO-001", "", local)).toEqual({ result: "failed" });
    expect(local.requestOtp).not.toHaveBeenCalled();
  });

  it("does not call a code incorrect when the server did not check it", async () => {
    fetchMock.mockResolvedValueOnce(refusal(429)).mockResolvedValueOnce(refusal(502));
    expect(await verifyOtp("FO-001", "123456", local)).toBe("busy");
    expect(await verifyOtp("FO-001", "123456", local)).toBe("failed");
    expect(local.verifyOtp).not.toHaveBeenCalled();
  });

  it("asks the device only when the server could not be reached (demo accounts)", async () => {
    fetchMock.mockResolvedValue(noAnswer);
    expect(await requestOtp("FO-001", "", local)).toEqual({ result: "sent", code: "111111" });
    expect(await verifyOtp("FO-001", "111111", local)).toBe("ok");
  });

  it("keeps the server's reset proof when setting the PIN got no answer, so a retry can work", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, fromApi: true, data: { result: "ok", resetToken: "proof-123456789abc" } } as never);
    expect(await verifyOtp("FO-001", "123456", local)).toBe("ok");

    fetchMock.mockResolvedValueOnce(noAnswer).mockResolvedValueOnce({ ok: true, status: 200, fromApi: true, data: { ok: true } } as never);
    expect(await resetPin("FO-001", "48291537", local)).toBe("failed");
    expect(await resetPin("FO-001", "48291537", local)).toBe("ok");
    expect(fetchMock.mock.calls.at(-1)?.[0].body).toMatchObject({ resetToken: "proof-123456789abc" });
    expect(local.resetPin).not.toHaveBeenCalled();

    // Spent now: the next attempt has no proof to send, and the server refuses it.
    fetchMock.mockResolvedValueOnce(refusal(403));
    expect(await resetPin("FO-001", "48291537", local)).toBe("refused");
    expect(fetchMock.mock.calls.at(-1)?.[0].body).toMatchObject({ resetToken: "" });
  });
});
