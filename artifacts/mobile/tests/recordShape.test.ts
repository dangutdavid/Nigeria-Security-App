import { describe, expect, it } from "vitest";

import { repairRecord } from "@/services/recordShape";

const shape = {
  lists: ["victims", "timeline"],
  texts: ["title"],
  allowed: { status: ["submitted", "closed"] },
} as const;

describe("repairRecord", () => {
  it("fills in the lists and texts an incomplete record from another device lacks", () => {
    expect(repairRecord({ id: "X", status: "submitted" }, shape)).toEqual({
      id: "X",
      status: "submitted",
      victims: [],
      timeline: [],
      title: "",
    });
  });

  it("rejects what the screens cannot show", () => {
    expect(repairRecord({ id: "X" }, shape)).toBeNull();
    expect(repairRecord({ status: "submitted" }, shape)).toBeNull();
    expect(repairRecord(null, shape)).toBeNull();
    expect(repairRecord([], shape)).toBeNull();
  });
});
