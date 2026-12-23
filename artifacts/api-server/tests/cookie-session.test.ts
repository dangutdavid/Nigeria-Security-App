import { describe, expect, it } from "vitest";
import request from "supertest";
import { app } from "./helpers";

const BROWSER = { "X-Session": "cookie" };
const signIn = () => request(app).post("/api/auth/login").set(BROWSER).send({ badgeNumber: "FO-001", pin: "1234" });
const cookieOf = (res: request.Response) => String(res.headers["set-cookie"]?.[0] ?? "");

describe("browser cookie sessions", () => {
  it("keeps the token out of the response body and in a script-proof cookie", async () => {
    const res = await signIn();
    expect(res.status).toBe(200);
    expect(res.body.token).toBe("cookie");
    const cookie = cookieOf(res);
    expect(cookie).toMatch(/^nsa_session=.+/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\/api/i);
  });

  it("accepts the cookie only together with the browser header", async () => {
    const cookie = cookieOf(await signIn()).split(";")[0];
    const withHeader = await request(app).get("/api/auth/me").set(BROWSER).set("Cookie", cookie);
    expect(withHeader.status).toBe(200);
    expect(withHeader.body.user.badgeNumber).toBe("FO-001");
    // What another site can make a browser send: the cookie, but no header.
    const crossSite = await request(app).get("/api/auth/me").set("Cookie", cookie);
    expect(crossSite.status).toBe(401);
  });

  it("rotates the cookie on refresh and ends it on sign-out", async () => {
    const first = cookieOf(await signIn()).split(";")[0];
    const refreshed = await request(app).post("/api/auth/refresh").set(BROWSER).set("Cookie", first);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.token).toBe("cookie");
    const second = cookieOf(refreshed).split(";")[0];
    expect(second).not.toBe(first);
    expect((await request(app).get("/api/auth/me").set(BROWSER).set("Cookie", first)).status).toBe(401);

    const out = await request(app).post("/api/auth/logout").set(BROWSER).set("Cookie", second);
    expect(cookieOf(out)).toMatch(/^nsa_session=;/);
    expect((await request(app).get("/api/auth/me").set(BROWSER).set("Cookie", second)).status).toBe(401);
  });

  it("still returns a bearer token to clients that do not ask for a cookie", async () => {
    const res = await request(app).post("/api/auth/login").send({ badgeNumber: "FO-001", pin: "1234" });
    expect(res.body.token).not.toBe("cookie");
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect((await request(app).get("/api/auth/me").set("Authorization", `Bearer ${res.body.token}`)).status).toBe(200);
  });
});
