import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/apiClient", () => ({ mobileApiFetch: vi.fn() }));
vi.mock("@/services/notificationService", () => ({}));
vi.mock("@/services/pushNotificationService", () => ({ savePushToken: vi.fn(async () => {}) }));

import { mobileApiFetch } from "@/services/apiClient";
import { savePushToken } from "@/services/notificationRepository";
import { savePushToken as saveLocalPushToken } from "@/services/pushNotificationService";

const fetchMock = vi.mocked(mobileApiFetch);

beforeEach(() => vi.clearAllMocks());

describe("savePushToken", () => {
  it("reports success only when the server registered the device", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, status: 201, fromApi: true, data: { ok: true } } as never);
    expect(await savePushToken("ExponentPushToken[a]")).toBe(true);

    fetchMock.mockResolvedValueOnce({ ok: false, status: 401, error: "Authentication required.", shouldFallback: true } as never);
    expect(await savePushToken("ExponentPushToken[a]")).toBe(false);
    expect(saveLocalPushToken).toHaveBeenCalledWith("ExponentPushToken[a]");
  });
});
