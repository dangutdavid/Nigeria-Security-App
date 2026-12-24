import type { NextFunction, Request, Response } from "express";
import { isAdminRole, isTokenRevoked, sessionStillValid, verifyToken, type AuthClaims } from "../lib/auth";
import { isAgencyActive } from "../lib/agencyStore";
import { logger } from "../lib/logger";
import { tokenFromRequest } from "../lib/sessionCookie";
import { hasCapability, type Capability } from "../lib/permissions";

export type AuthedRequest = Request & { auth?: AuthClaims };

/**
 * Read the session token (bearer header, or a browser's session cookie — see
 * lib/sessionCookie.ts) and attach verified claims to the
 * request. Non-blocking — unauthenticated requests still pass through so public
 * endpoints keep working. Security decisions use these server-verified claims,
 * never client-supplied agency/role headers. Revoked tokens (logout / refresh
 * rotation) are rejected here, and so are sessions of an agency that has been
 * switched off since they were issued.
 */
export async function attachAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = tokenFromRequest(req);
  if (token) {
    const claims = verifyToken(token);
    try {
      if (claims && !(await isTokenRevoked(claims)) && (await sessionStillValid(claims)) && (await isAgencyActive(claims.agency))) {
        (req as AuthedRequest).auth = claims;
      }
    } catch (err) {
      // Not knowing whether an account still stands is not a reason to let it
      // in, nor to sign the user out: ask the client to try again.
      logger.error({ err }, "Could not check the session against the account");
      res.status(503).json({ error: "Service temporarily unavailable." });
      return;
    }
  }
  next();
}

export function getAuth(req: Request): AuthClaims | undefined {
  return (req as AuthedRequest).auth;
}

/** Returns the claims, or sends 401 and returns null. */
export function requireAuth(req: Request, res: Response): AuthClaims | null {
  const auth = getAuth(req);
  if (!auth) {
    res.status(401).json({ error: "Authentication required." });
    return null;
  }
  return auth;
}

/** Returns claims if admin/super_admin, else sends 403 (or 401) and returns null. */
export function requireAdmin(req: Request, res: Response): AuthClaims | null {
  const auth = requireAuth(req, res);
  if (!auth) return null;
  if (!isAdminRole(auth.role)) {
    res.status(403).json({ error: "Administrator access required." });
    return null;
  }
  return auth;
}

/**
 * Returns claims if the user is an admin or belongs to `agency`, else sends
 * 401/403 and returns null. Agency comparison is case-insensitive.
 */
export function requireAgencyAccess(req: Request, res: Response, agency: string): AuthClaims | null {
  const auth = requireAuth(req, res);
  if (!auth) return null;
  if (isAdminRole(auth.role)) return auth;
  if (auth.agency.toLowerCase() !== agency.trim().toLowerCase()) {
    res.status(403).json({ error: "You can only access your own agency's data." });
    return null;
  }
  return auth;
}

/**
 * Enforce a capability from the permission matrix (lib/permissions.ts). With
 * `agency`, non-admins are additionally confined to their own agency. Sends
 * 401/403 and returns null when denied.
 */
export function requireCapability(
  req: Request,
  res: Response,
  capability: Capability,
  scope: { agency?: string } = {},
): AuthClaims | null {
  const auth = requireAuth(req, res);
  if (!auth) return null;
  if (!hasCapability(auth.role, capability)) {
    res.status(403).json({ error: "You don't have permission to do that.", code: "forbidden", capability });
    return null;
  }
  if (scope.agency !== undefined && !isAdminRole(auth.role) && auth.agency.toLowerCase() !== scope.agency.trim().toLowerCase()) {
    res.status(403).json({ error: "You can only access your own agency's data.", code: "forbidden" });
    return null;
  }
  return auth;
}
