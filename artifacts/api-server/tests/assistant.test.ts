import { afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { app } from "./helpers";
import { onLoopback } from "./loopback";

/**
 * The assistant endpoint is public and proxies paid LLM calls, so it must be
 * rate limited even without authentication. With no provider key configured in
 * tests the handler returns 503 ("not configured"), but the per-IP limiter runs
 * first — so exceeding the window still yields 429 before the handler is hit.
 */
describe("assistant abuse controls", () => {
  const body = { messages: [{ role: "user", content: "How do I report a crash?" }] };

  it("rate-limits a single IP after the per-window maximum (default 15/10min)", async () => {
    let sawLimited = false;
    // One past the default max of 15 within the window.
    for (let i = 0; i < 16; i += 1) {
      const res = await request(app).post("/api/assistant/chat").send(body);
      if (res.status === 429) {
        sawLimited = true;
        expect(res.headers["retry-after"]).toBeTruthy();
        break;
      }
      // Before the limit, requests reach the handler and 503 (unconfigured in tests).
      expect([503, 400, 200]).toContain(res.status);
    }
    expect(sawLimited).toBe(true);
  });
});

describe("assistant daily cap per address", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("stops one address long before the server-wide budget", async () => {
    vi.resetModules();
    vi.stubEnv("TRUST_PROXY", "1");
    vi.stubEnv("ASSISTANT_RATE_MAX", "1000");
    vi.stubEnv("ASSISTANT_DAILY_PER_ADDRESS", "4");
    const capped = onLoopback((await import("../src/app")).default);
    const send = (from: string) =>
      request(capped).post("/api/assistant/chat").set("X-Forwarded-For", from).send({ messages: [{ role: "user", content: "Hi" }] });
    for (let i = 0; i < 4; i += 1) expect((await send("198.51.100.80")).status).not.toBe(429);
    expect((await send("198.51.100.80")).status).toBe(429);
    expect((await send("198.51.100.81")).status).not.toBe(429);

    // A conversation must start and end with the citizen's message.
    for (const messages of [
      [{ role: "assistant", content: "Hello" }, { role: "user", content: "Hi" }],
      [{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello" }],
    ]) {
      const res = await request(capped).post("/api/assistant/chat").set("X-Forwarded-For", "198.51.100.82").send({ messages });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/start and end/);
    }
  });
});
