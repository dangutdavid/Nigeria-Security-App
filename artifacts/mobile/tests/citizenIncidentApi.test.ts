import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  demo: vi.fn(() => false),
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
  priorityFromEmergency: () => "normal",
}));

import {
  findCitizenIncidentByReference,
  formatCitizenIncidentStatus,
  getCitizenStatusMessage,
  type CitizenIncidentStatus,
} from "@/services/citizenIncidentApi";

describe("device report store", () => {
  beforeEach(() => mocks.storage.clear());

  it("does not find the sample reports where sample data is not allowed", async () => {
    mocks.demo.mockReturnValue(false);
    await expect(findCitizenIncidentByReference("CIR-NSC001")).resolves.toBeNull();
  });

  it("finds the sample reports in the demonstration build", async () => {
    mocks.demo.mockReturnValue(true);
    const found = await findCitizenIncidentByReference("CIR-NSC001");
    expect(found?.reference).toBe("CIR-NSC001");
  });
});

describe("status words", () => {
  it("has a message and a label for a rejected report", () => {
    const rejected = "rejected" as CitizenIncidentStatus;
    expect(getCitizenStatusMessage(rejected)).toBe("Your report was reviewed and could not be actioned.");
    expect(formatCitizenIncidentStatus(rejected)).toBe("Rejected");
  });
});
