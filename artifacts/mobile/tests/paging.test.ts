import { describe, expect, it } from "vitest";

import { appendPage } from "@/utils/paging";

describe("appendPage", () => {
  it("adds the new items after the ones already shown", () => {
    expect(appendPage([{ id: "a" }], [{ id: "b" }, { id: "c" }])).toEqual([{ id: "a" }, { id: "b" }, { id: "c" }]);
  });

  it("leaves out items already in the list, and repeats within the page", () => {
    const current = [{ id: "a", v: 1 }, { id: "b", v: 1 }];
    expect(appendPage(current, [{ id: "b", v: 2 }, { id: "c", v: 1 }, { id: "c", v: 2 }])).toEqual([
      { id: "a", v: 1 },
      { id: "b", v: 1 },
      { id: "c", v: 1 },
    ]);
  });

  it("returns the same list when the page adds nothing", () => {
    const current = [{ id: "a" }];
    expect(appendPage(current, [{ id: "a" }])).toBe(current);
    expect(appendPage(current, [])).toBe(current);
  });
});
