import { describe, expect, it, vi } from "vitest";

vi.mock("@react-native-async-storage/async-storage", () => ({ default: {} }));
vi.mock("expo-notifications", () => ({}));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

import { daysLeft, parseExpiry, reminderTimes } from "@/services/renewalReminders";

describe("renewal reminders", () => {
  it("reads a typed date and rejects ones that do not exist", () => {
    expect(parseExpiry("5/3/2027")).toBe("2027-03-05");
    expect(parseExpiry("31-12-2027")).toBe("2027-12-31");
    expect(parseExpiry("31/02/2027")).toBeNull();
    expect(parseExpiry("2027-03-05")).toBeNull();
    expect(parseExpiry("soon")).toBeNull();
  });

  it("counts whole days to expiry whatever the time of day", () => {
    const now = new Date(2027, 0, 10, 23, 30);
    expect(daysLeft("2027-01-10", now)).toBe(0);
    expect(daysLeft("2027-01-17", now)).toBe(7);
    expect(daysLeft("2027-01-09", now)).toBe(-1);
  });

  it("schedules only the reminders that are still ahead", () => {
    const far = reminderTimes("2027-06-30", new Date(2027, 0, 1));
    expect(far.map((r) => r.daysBefore)).toEqual([30, 7, 0]);
    expect(far[0].at).toEqual(new Date(2027, 4, 31, 9, 0, 0));

    const near = reminderTimes("2027-06-30", new Date(2027, 5, 20));
    expect(near.map((r) => r.daysBefore)).toEqual([7, 0]);
    expect(reminderTimes("2027-06-30", new Date(2027, 5, 30, 10)).length).toBe(0);
  });
});
