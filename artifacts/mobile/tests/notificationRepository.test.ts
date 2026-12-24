import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  useApi: vi.fn(() => true),
  localCitizen: vi.fn(async () => [{ id: "local" }]),
}));

vi.mock("@/services/apiClient", () => ({ mobileApiFetch: mocks.apiFetch }));
vi.mock("@/services/apiConfig", () => ({ shouldUseApi: mocks.useApi }));
vi.mock("@/services/pushNotificationService", () => ({ savePushToken: vi.fn() }));
vi.mock("@/services/notificationService", () => ({
  listCitizenNotifications: mocks.localCitizen,
  getUnreadNotificationCount: vi.fn(),
  listAdminNotifications: vi.fn(),
  listNotificationsForAgency: vi.fn(),
  listNotificationsForUser: vi.fn(),
  markAllNotificationsRead: vi.fn(),
  markNotificationRead: vi.fn(),
}));

import { listCitizenNotificationsForReference } from "@/services/notificationRepository";

describe("listCitizenNotificationsForReference", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.useApi.mockReturnValue(true);
  });

  it("returns the server's notifications for the reference", async () => {
    mocks.apiFetch.mockResolvedValueOnce({ ok: true, status: 200, data: { notifications: [{ id: "n1" }] } });
    await expect(listCitizenNotificationsForReference("CIR-FRS-1")).resolves.toEqual([{ id: "n1" }]);
    expect(mocks.apiFetch.mock.calls[0][0].path).toBe("/notifications?audience=citizen&reportReference=CIR-FRS-1");
  });

  it.each([
    ["offline", { ok: false, error: "Network request failed" }],
    ["rate limited", { ok: false, status: 429, error: "Too many lookups" }],
  ])("returns null, not an empty list, when the server could not be asked (%s)", async (_name, answer) => {
    mocks.apiFetch.mockResolvedValueOnce(answer);
    await expect(listCitizenNotificationsForReference("CIR-FRS-1")).resolves.toBeNull();
    expect(mocks.localCitizen).not.toHaveBeenCalled();
  });

  it("reads the device's copy in the demonstration build", async () => {
    mocks.useApi.mockReturnValue(false);
    await expect(listCitizenNotificationsForReference("CIR-FRS-1")).resolves.toEqual([{ id: "local" }]);
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });
});
