import { describe, expect, it } from "vitest";
import request from "supertest";
import { app, loginAs } from "./helpers";

describe("auth", () => {
  it("logs in a demo user and returns a token with capabilities", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ badgeNumber: "FO-001", pin: "1234" });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.user.badgeNumber).toBe("FO-001");
    expect(res.body.agency).toBe("frsc");
    expect(res.body.capabilities).toContain("report:view_agency");
  });

  it("rejects a wrong PIN", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ badgeNumber: "FO-001", pin: "0000" });
    expect(res.status).toBe(401);
    expect(res.body.error).toBeTruthy();
  });

  it("requires a token on /auth/me", async () => {
    const res = await request(app).get("/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("returns the current user on /auth/me with a valid token", async () => {
    const token = await loginAs("ADMIN-001");
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.user.badgeNumber).toBe("ADMIN-001");
    expect(res.body.role).toBe("admin");
  });

  it("rotates tokens on refresh and revokes the old one", async () => {
    const token = await loginAs("FO-001");
    const refresh = await request(app)
      .post("/api/auth/refresh")
      .set("Authorization", `Bearer ${token}`);
    expect(refresh.status).toBe(200);
    const newToken = refresh.body.token as string;
    expect(newToken).toBeTruthy();
    expect(newToken).not.toBe(token);

    const oldMe = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(oldMe.status).toBe(401);

    const newMe = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${newToken}`);
    expect(newMe.status).toBe(200);
  });

  it("revokes the token on logout", async () => {
    const token = await loginAs("FO-001");
    const logout = await request(app)
      .post("/api/auth/logout")
      .set("Authorization", `Bearer ${token}`);
    expect(logout.status).toBe(200);

    const me = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(me.status).toBe(401);
  });

  it("refuses PIN reset without a verified OTP", async () => {
    const res = await request(app)
      .post("/api/auth/pin/reset")
      .send({ badgeNumber: "FO-001", newPin: "9876", resetToken: "not-a-real-reset-token" });
    expect(res.status).toBe(403);
    expect(res.body.ok).toBe(false);
  });

  it("issues an OTP for a known badge and verifies it", async () => {
    const issued = await request(app)
      .post("/api/auth/otp/request")
      .send({ badgeNumber: "FO-001" });
    expect(issued.status).toBe(200);
    expect(issued.body.result).toBe("sent");
    // Non-production echoes the code for testability.
    expect(issued.body.code).toMatch(/^\d{6}$/);

    const wrong = await request(app)
      .post("/api/auth/otp/verify")
      .send({ badgeNumber: "FO-001", code: "000000" });
    expect(wrong.body.result).toBe("invalid");

    const right = await request(app)
      .post("/api/auth/otp/verify")
      .send({ badgeNumber: "FO-001", code: issued.body.code });
    expect(right.body.result).toBe("ok");

    // Only the holder of the token from that verification can set the PIN:
    // somebody else racing in with just the badge number gets nothing.
    const reset = (resetToken: string) =>
      request(app).post("/api/auth/pin/reset").send({ badgeNumber: "FO-001", newPin: "1234", resetToken }); // the PIN it already has: other tests share this account
    expect((await reset("someone-elses-guess-at-it")).status).toBe(403);
    const mine = await reset(right.body.resetToken);
    expect(mine.status).toBe(200);
    // Single use.
    expect((await reset(right.body.resetToken)).status).toBe(403);
  });

  it("reports not_found for an unknown badge", async () => {
    const res = await request(app)
      .post("/api/auth/otp/request")
      .send({ badgeNumber: "NOPE-404" });
    expect(res.status).toBe(200);
    expect(res.body.result).toBe("not_found");
  });
});

describe("changing your own PIN", () => {
  const dbMode = Boolean(process.env.DATABASE_URL);
  const change = (token: string | null, body: Record<string, string>) => {
    const req = request(app).post("/api/auth/pin/change");
    return (token ? req.set("Authorization", `Bearer ${token}`) : req).send(body);
  };

  it("needs a session, the right current PIN, and a different new PIN", async () => {
    expect((await change(null, { currentPin: "1234", newPin: "5678" })).status).toBe(401);
    const token = await loginAs("NPF-CMD");
    const wrong = await change(token, { currentPin: "0000", newPin: "5678" });
    expect(wrong.status).toBe(422);
    expect(wrong.body.code).toBe("incorrect_pin");
    expect((await change(token, { currentPin: "1234", newPin: "1234" })).status).toBe(400);
    expect((await change(token, { currentPin: "1234", newPin: "12" })).status).toBe(400);
  });

  it.skipIf(dbMode)("reports that demo accounts have no stored PIN to change", async () => {
    const res = await change(await loginAs("NPF-CMD"), { currentPin: "1234", newPin: "5678" });
    expect(res.status).toBe(409);
    expect((await request(app).post("/api/auth/login").send({ badgeNumber: "NPF-CMD", pin: "1234" })).status).toBe(200);
  });

  it.skipIf(!dbMode)("replaces the PIN: the old one stops working and the new one signs in", async () => {
    const admin = await loginAs("ADMIN-001");
    const badgeNumber = `PC-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    await request(app)
      .post("/api/admin/users")
      .set("Authorization", `Bearer ${admin}`)
      .send({ badgeNumber, displayName: "Pin Change Test", agency: "frsc", role: "officer", pin: "4321" })
      .expect(201);
    const token = await loginAs(badgeNumber, "4321");
    expect((await change(token, { currentPin: "4321", newPin: "8765" })).status).toBe(200);
    expect((await request(app).post("/api/auth/login").send({ badgeNumber, pin: "4321" })).status).toBe(401);
    expect((await request(app).post("/api/auth/login").send({ badgeNumber, pin: "8765" })).status).toBe(200);
  });

  it.skipIf(!dbMode)("keeps an officer's contact details and posting, and lets an admin change them", async () => {
    const admin = await loginAs("ADMIN-001");
    const badgeNumber = `CD-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const created = await request(app)
      .post("/api/admin/users")
      .set("Authorization", `Bearer ${admin}`)
      .send({
        badgeNumber, displayName: "Contact Details Test", agency: "frsc", role: "officer", pin: "4321",
        email: "officer@example.org", phone: "0803 000 0000", sector: "North Central Zone", station: "Kubwa Outpost",
      })
      .expect(201);
    expect(created.body.user).toMatchObject({ email: "officer@example.org", phone: "0803 000 0000", sector: "North Central Zone", station: "Kubwa Outpost" });

    // The officer's own session carries the posting.
    const login = await request(app).post("/api/auth/login").send({ badgeNumber, pin: "4321" });
    expect(login.body.user.station).toBe("Kubwa Outpost");

    // A new station replaces the old one; an empty string clears a value.
    const updated = await request(app)
      .patch(`/api/admin/users/${created.body.user.id}`)
      .set("Authorization", `Bearer ${admin}`)
      .send({ station: "Gwagwalada Command", phone: "" })
      .expect(200);
    expect(updated.body.user).toMatchObject({ station: "Gwagwalada Command", phone: null, sector: "North Central Zone" });

    await request(app)
      .post("/api/admin/users")
      .set("Authorization", `Bearer ${admin}`)
      .send({ badgeNumber: `${badgeNumber}X`, displayName: "Bad Email", agency: "frsc", role: "officer", pin: "4321", email: "not-an-email" })
      .expect(400);
  });
});
