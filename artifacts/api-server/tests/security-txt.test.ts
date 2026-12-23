import { afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { onLoopback } from "./loopback";

async function freshApp(env: Record<string, string>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return onLoopback((await import("../src/app")).default);
}

describe("security.txt", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("publishes the operator's contact with an expiry in the future", async () => {
    const app = await freshApp({ SECURITY_CONTACT: "mailto:security@example.org" });
    const res = await request(app).get("/.well-known/security.txt");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/plain");
    expect(res.text).toContain("Contact: mailto:security@example.org\n");
    const expires = /Expires: (\S+)/.exec(res.text)?.[1] ?? "";
    expect(new Date(expires).getTime()).toBeGreaterThan(Date.now());
  });

  it("is absent without a usable contact", async () => {
    for (const value of ["", "CHANGE_ME", "mailto:a@b.c\nPolicy: https://evil.example"]) {
      const app = await freshApp({ SECURITY_CONTACT: value });
      expect((await request(app).get("/.well-known/security.txt")).status).toBe(404);
    }
  });
});
