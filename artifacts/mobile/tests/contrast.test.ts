import { describe, expect, it } from "vitest";
import { contrastRatio, readableOn } from "@/utils/contrast";

const DARK_CARD = "#1A2636";
const WHITE = "#FFFFFF";

describe("contrastRatio", () => {
  it("matches the WCAG extremes", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 1);
    expect(contrastRatio("#777777", "#777777")).toBeCloseTo(1, 5);
  });
  it("reads short hex and ignores what is not hex", () => {
    expect(contrastRatio("#000", "#fff")).toBeCloseTo(21, 1);
    expect(contrastRatio("red", "#fff")).toBe(0);
  });
});

describe("readableOn", () => {
  it("leaves a colour that already passes untouched", () => {
    expect(readableOn("#0F4C81", WHITE)).toBe("#0F4C81");
  });

  it.each([
    ["#0F4C81", 4.5],
    ["#C0392B", 4.5],
    ["#5B4B8A", 3],
    ["#0B7A3B", 3],
  ])("lightens %s on the dark card until it reaches %s:1", (color, min) => {
    const fixed = readableOn(color, DARK_CARD, min);
    expect(fixed).not.toBe(color);
    expect(contrastRatio(fixed, DARK_CARD)).toBeGreaterThanOrEqual(min);
    // Still tinted, not simply white.
    expect(fixed).not.toBe("#FFFFFF");
  });

  it("darkens a light colour on a light background", () => {
    const fixed = readableOn("#E67E22", "#FFF3E0", 3);
    expect(contrastRatio(fixed, "#FFF3E0")).toBeGreaterThanOrEqual(3);
  });

  it("returns a value that is not hex unchanged", () => {
    expect(readableOn("tomato", DARK_CARD)).toBe("tomato");
  });
});
