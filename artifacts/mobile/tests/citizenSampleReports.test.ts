import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  demo: vi.fn(() => false),
  storage: new Map<string, string>(),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => mocks.storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void mocks.storage.set(key, value),
  },
}));
vi.mock("@/services/apiConfig", () => ({ demoAccountsEnabled: mocks.demo }));
vi.mock("@/services/auditLogService", () => ({ createAuditEvent: vi.fn(async () => {}) }));
vi.mock("@/services/notificationService", () => ({
  createNotification: vi.fn(async () => {}),
  priorityFromEmergency: vi.fn(() => "normal"),
}));

import { listCitizenIncidentReportsByAgency } from "@/services/citizenIncidentApi";

describe("bundled sample citizen reports", () => {
  beforeEach(() => mocks.storage.clear());

  it("are never listed where sample data is off (a release build)", async () => {
    mocks.demo.mockReturnValue(false);
    expect(await listCitizenIncidentReportsByAgency("frsc")).toEqual([]);
    expect(await listCitizenIncidentReportsByAgency("police")).toEqual([]);
  });

  it("are listed in the demonstration build", async () => {
    mocks.demo.mockReturnValue(true);
    const ids = (await listCitizenIncidentReportsByAgency("frsc")).map((r) => r.reference);
    expect(ids).toContain("CIR-FRS001");
  });
});
