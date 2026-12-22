import { describe, expect, it } from "vitest";
import request from "supertest";
import { app } from "./helpers";

/**
 * Body parsing runs before routing and before authentication, so its limits
 * protect every endpoint from anyone on the internet.
 */
describe("request body handling", () => {
  it("rejects a JSON body over the size limit with 413", async () => {
    // The limit also bounds how many array elements one request can make the
    // validators walk, which is the mitigation for GHSA-mrhx-c7xc-m3w5 (zod).
    const res = await request(app)
      .post("/api/citizen-reports")
      .send({ description: "x".repeat(200 * 1024) });
    expect(res.status).toBe(413);
    expect(res.body.code).toBe("payload_too_large");
  });
});
