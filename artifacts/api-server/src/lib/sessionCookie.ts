import type { Request, Response } from "express";
import { TOKEN_TTL_MS } from "./auth";

/**
 * Browser sessions. A page's scripts can read anything the page stores, so a
 * token kept in browser storage is one injected script away from being stolen.
 * A browser client therefore asks for a cookie session by sending
 * `X-Session: cookie`: the token travels in an HttpOnly cookie that scripts
 * cannot read, and the response body carries only the marker "cookie".
 *
 * The cookie counts only on requests that carry the same header. Another site
 * can make a browser send cookies, but cannot add a header without this
 * server's CORS approval, so it cannot act for a signed-in user (CSRF).
 * Phone apps keep using `Authorization: Bearer`, stored in the device keystore.
 */
const COOKIE = "nsa_session";
export const COOKIE_SESSION_MARKER = "cookie";

export function wantsCookieSession(req: Request): boolean {
  return req.header("x-session") === COOKIE_SESSION_MARKER;
}

export const cookieOptions = () => ({
  httpOnly: true,
  secure: process.env["NODE_ENV"] === "production",
  sameSite: "strict" as const,
  path: "/api",
});

/** A cookie's value, honoured only on a request that asks for a cookie session. */
export function cookieFromRequest(req: Request, cookie: string): string | null {
  if (!wantsCookieSession(req)) return null;
  for (const part of (req.header("cookie") ?? "").split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === cookie) return value.join("=") || null;
  }
  return null;
}

/** The session token a request presents: bearer header first, else the cookie. */
export function tokenFromRequest(req: Request): string | null {
  const header = req.header("authorization");
  if (header?.startsWith("Bearer ")) return header.slice("Bearer ".length).trim() || null;
  return cookieFromRequest(req, COOKIE);
}

/**
 * What to put in a response body as `token`. For a browser session the real
 * token goes into the cookie and the body gets the marker.
 */
export function issueSession(req: Request, res: Response, token: string): string {
  if (!wantsCookieSession(req)) return token;
  res.cookie(COOKIE, token, { ...cookieOptions(), maxAge: TOKEN_TTL_MS });
  return COOKIE_SESSION_MARKER;
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(COOKIE, cookieOptions());
}
