import { describe, expect, it } from "vitest";
import type { Request, Response } from "express";
import { dailyBudget } from "../src/lib/dailyBudget";

function spend(budget: ReturnType<typeof dailyBudget>): Promise<number> {
  return new Promise((resolve) => {
    const res = {
      setHeader: () => undefined,
      status: (code: number) => ({ json: () => resolve(code) }),
    } as unknown as Response;
    budget({} as Request, res, () => resolve(200));
  });
}

describe("daily budget", () => {
  it("allows calls up to the limit, then refuses the rest of the day", async () => {
    const budget = dailyBudget({ max: 2, name: `test-${Date.now()}` });
    expect(await spend(budget)).toBe(200);
    expect(await spend(budget)).toBe(200);
    expect(await spend(budget)).toBe(503);
    expect(await spend(budget)).toBe(503);
  });

  it("counts each named budget separately", async () => {
    const first = dailyBudget({ max: 1, name: `test-a-${Date.now()}` });
    const second = dailyBudget({ max: 1, name: `test-b-${Date.now()}` });
    expect(await spend(first)).toBe(200);
    expect(await spend(second)).toBe(200);
    expect(await spend(first)).toBe(503);
  });
});
