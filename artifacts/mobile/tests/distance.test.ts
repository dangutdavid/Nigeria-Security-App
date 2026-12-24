import { describe, expect, it } from "vitest";
import { describePosition, formatDistance } from "@/utils/distance";

describe("distance formatting", () => {
  it("writes positions with hemisphere letters", () => {
    expect(describePosition(9.0765, 7.3986)).toBe("9.07650° N, 7.39860° E");
    expect(describePosition(-33.9, -18.4)).toBe("33.90000° S, 18.40000° W");
  });

  it("writes metres under a kilometre and kilometres above", () => {
    expect(formatDistance(0.347)).toBe("350 m");
    expect(formatDistance(2.71)).toBe("2.7 km");
  });
});
