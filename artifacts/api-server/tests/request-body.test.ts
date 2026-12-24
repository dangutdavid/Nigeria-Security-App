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
    // validators walk.
    const res = await request(app)
      .post("/api/citizen-reports")
      .send({ description: "x".repeat(200 * 1024) });
    expect(res.status).toBe(413);
    expect(res.body.code).toBe("payload_too_large");
  });

  it("refuses a NUL character in the address, the query or the body with 400", async () => {
    expect((await request(app).get("/api/citizen-reports/track/%00")).status).toBe(400);
    expect((await request(app).get("/api/notifications?reportReference=a%00b")).status).toBe(400);
    const body = await request(app)
      .post("/api/citizen-reports")
      .set("Content-Type", "application/json")
      .send('{"clientId":"a\\u0000b"}');
    expect(body.status).toBe(400);
    // An ordinary unknown reference is still a plain 404.
    expect((await request(app).get("/api/citizen-reports/track/CIR-NONE-0000")).status).toBe(404);
  });
});
