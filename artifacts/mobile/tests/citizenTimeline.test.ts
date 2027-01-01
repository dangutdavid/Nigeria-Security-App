import { describe, expect, it } from "vitest";

import { citizenHistory } from "@/utils/citizenTimeline";

const at = (minute: number) => `2026-12-24T10:${String(minute).padStart(2, "0")}:00.000Z`;

describe("citizenHistory", () => {
  it("puts each known step in plain words, oldest first", () => {
    const history = citizenHistory([
      { id: "c", action: "The agency marked report Closed", by: "Agency", timestamp: at(30) },
      { id: "a", action: "Citizen report submitted", by: "Citizen", timestamp: at(1) },
      { id: "b", action: "The agency marked report Triaged", by: "Agency", timestamp: at(10) },
      { id: "d", action: "The agency reassigned report from FRSC to Police", by: "Agency", timestamp: at(20) },
    ]);
    expect(history.map((item) => item.label)).toEqual(["Report received", "Being reviewed", "Passed to Police", "Closed"]);
  });

  it("never shows a staff note, an officer's name or an unknown entry", () => {
    const history = citizenHistory([
      { id: "a", action: "Insp. Okafor marked report Rejected: duplicate", by: "Insp. Okafor", timestamp: at(1) },
      { id: "b", action: "Reason for rejecting: duplicate", by: "Insp. Okafor", timestamp: at(2), internal: true },
      { id: "c", action: "Called the reporter back", by: "Insp. Okafor", timestamp: at(3) },
      { id: "d", action: "Personal data removed (citizen request)", by: "system", timestamp: at(4) },
    ]);
    expect(history.map((item) => item.label)).toEqual(["Could not be actioned", "Personal details removed"]);
    expect(JSON.stringify(history)).not.toMatch(/Okafor|duplicate|Called/);
  });

  it("is empty without a timeline", () => {
    expect(citizenHistory(undefined)).toEqual([]);
  });
});
