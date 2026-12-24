import { describe, expect, it } from "vitest";

import type { Incident } from "@/context/IncidentContext";
import { buildAlerts, unreadAlertCount } from "@/utils/frscAlerts";

const incident = (id: string, extra: Partial<Incident> = {}) =>
  ({
    id,
    status: "submitted",
    severity: "minor",
    title: id,
    dateTime: "2026-01-01T00:00:00.000Z",
    reportedBy: "u1",
    ...extra,
  }) as Incident;

describe("FRSC alerts", () => {
  it("brings an alert back once new cases join a group that was dismissed", () => {
    const before = buildAlerts([incident("A"), incident("B")], "supervisor");
    const dismissed = before.filter((a) => a.type === "escalation").map((a) => a.id);
    expect(unreadAlertCount(before, dismissed, [])).toBe(0);

    const after = buildAlerts([incident("A"), incident("B"), incident("C")], "supervisor");
    expect(unreadAlertCount(after, dismissed, [])).toBe(1);
  });

  it("never claims that everything was synced", () => {
    expect(buildAlerts([], "officer", "u1").some((a) => a.type === "sync")).toBe(false);
  });

  it("counts for the badge only what is unread and not dismissed", () => {
    const alerts = buildAlerts([incident("F", { severity: "fatal", status: "assigned" })], "officer", "u1");
    expect(unreadAlertCount(alerts, [], [])).toBe(1);
    expect(unreadAlertCount(alerts, [], alerts.map((a) => a.id))).toBe(0);
    expect(unreadAlertCount(alerts, alerts.map((a) => a.id), [])).toBe(0);
  });
});
