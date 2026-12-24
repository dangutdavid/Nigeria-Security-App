import { createHmac, hkdfSync, randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, lt, or, sql, type SQL } from "drizzle-orm";
import { getDb, isDbConfigured, runAsSystem, authUsers, revokedTokens, type Database } from "@workspace/db";
import { hashPin, verifyPin } from "./password";
import { decryptField, encryptField } from "./fieldCrypto";
import { getRedis } from "./redis";
import { logger } from "./logger";
import { capabilitiesFor } from "./permissions";

export type Role = "citizen" | "officer" | "supervisor" | "commander" | "admin" | "super_admin";

export interface AuthUser {
  id: string;
  name: string;
  badgeNumber: string;
  agency: string;
  role: Role;
  station?: string;
  sector?: string;
  email?: string;
}

export interface AuthClaims {
  sub: string;
  badgeNumber: string;
  agency: string;
  role: Role;
  name: string;
  /** Token id — enables revocation (logout / refresh rotation). */
  jti: string;
  /** Expiry as epoch milliseconds. */
  exp: number;
  /** When this token was issued, epoch milliseconds. */
  iat?: number;
  /** When the user last proved who they are; carried across refreshes. */
  authTime?: number;
  /** Authentication methods used (RFC 8176): e.g. ["pin"], ["pin","otp"]. */
  amr?: string[];
  /**
   * "full" (default) or "mfa_enroll": a session that passed the PIN but whose
   * role requires a second factor not yet enrolled. Such a token can reach only
   * the MFA enrolment endpoints (see middlewares/mfaScope.ts).
   */
  scope?: "full" | "mfa_enroll";
}

export interface SignTokenOptions {
  amr?: string[];
  /** Set on refresh, so rotation does not extend the life of a sign-in. */
  authTime?: number;
  scope?: "full" | "mfa_enroll";
}

const DEMO_PIN = "1234";
// Session lifetime (default 12h, one field shift). Shorten via SESSION_TTL_HOURS
// for stricter environments; the mobile app also signs staff out after a
// period in the background (EXPO_PUBLIC_IDLE_LOGOUT_MINUTES).
export const TOKEN_TTL_MS = (() => {
  const hours = Number(process.env.SESSION_TTL_HOURS);
  return (Number.isFinite(hours) && hours > 0 ? hours : 12) * 60 * 60 * 1000;
})();

/**
 * Demo credentials — the fixed-PIN seed users (FO-001/1234 …) and the dynamic
 * `{PREFIX}-001|SV|CMD` + demo-PIN backdoor — are a development/demo
 * convenience and must NEVER be accepted in production builds (roadmap E1).
 *
 * Enabled outside production by default; disabled in production unless an
 * operator explicitly opts in with ALLOW_DEMO_USERS=true (e.g. a staging build
 * that wants the demo logins). ALLOW_DEMO_USERS=false forces off everywhere.
 */
export function demoAuthEnabled(): boolean {
  const flag = process.env["ALLOW_DEMO_USERS"];
  if (flag === "true") return true;
  if (flag === "false") return false;
  return process.env["NODE_ENV"] !== "production";
}

// AUTH_SECRET is required in production — refuse to start with the dev
// fallback there. In development a stable insecure fallback keeps local
// setups working, with a loud warning.
//
// Rotation (roadmap Phase 2.6 / E6): set AUTH_SECRET to the NEW secret and
// AUTH_SECRET_PREVIOUS to the OLD one. New tokens/signatures are minted with
// the current secret only, but verification accepts either — so sessions and
// signed URLs issued before the rotation stay valid until they expire
// naturally (12h TTL) instead of logging every user out at once. Drop
// AUTH_SECRET_PREVIOUS after a full TTL has elapsed.
const AUTH_SECRET = (() => {
  const secret = process.env.AUTH_SECRET;
  if (secret) {
    // Every session and signed link rests on this value. Production asks for
    // the length of a generated secret (e.g. `openssl rand -base64 48`).
    const minimum = process.env.NODE_ENV === "production" ? 32 : 16;
    if (secret.length < minimum) {
      throw new Error(`AUTH_SECRET must be at least ${minimum} characters.`);
    }
    return secret;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("AUTH_SECRET must be set in production — refusing to start with the insecure development secret.");
  }
  logger.warn("AUTH_SECRET is not set — using an insecure development secret. Set AUTH_SECRET in production.");
  return "dev-insecure-auth-secret-change-me";
})();

const AUTH_SECRET_PREVIOUS = (() => {
  const previous = process.env.AUTH_SECRET_PREVIOUS;
  if (!previous) return null;
  if (previous.length < 16) {
    throw new Error("AUTH_SECRET_PREVIOUS must be at least 16 characters.");
  }
  if (previous === AUTH_SECRET) return null; // No-op rotation; ignore.
  logger.info("AUTH_SECRET_PREVIOUS is set — accepting signatures from the previous secret during rotation.");
  return previous;
})();

/** Every secret verification may accept; only VERIFY_SECRETS[0] signs. */
const VERIFY_SECRETS: string[] = AUTH_SECRET_PREVIOUS ? [AUTH_SECRET, AUTH_SECRET_PREVIOUS] : [AUTH_SECRET];

function hmac(secret: string | Buffer, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

function signatureMatches(secret: string | Buffer, payload: string, signature: string): boolean {
  const expected = hmac(secret, payload);
  if (signature.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  } catch {
    return false;
  }
}

/**
 * HMAC-sign an arbitrary payload with the shared auth secret. Used for
 * short-lived signed artifacts beyond login tokens (e.g. evidence download
 * URLs) so they all rotate with AUTH_SECRET.
 */
export function signPayload(payload: string): string {
  return hmac(AUTH_SECRET, payload);
}

/**
 * Constant-time comparison of a signature against the expected value.
 * Accepts the previous secret during a rotation window.
 */
export function verifyPayloadSignature(payload: string, signature: string): boolean {
  return VERIFY_SECRETS.some((secret) => signatureMatches(secret, payload, signature));
}

/**
 * A signing key for one purpose, derived from a secret (HKDF). What is signed
 * with it can never pass for a session token or for a payload signed with the
 * secret itself, nor the reverse, whatever the signed text looks like.
 */
function purposeKey(secret: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "", purpose, 32));
}

/** Sign a payload with the key derived for `purpose`; rotates with AUTH_SECRET. */
export function signForPurpose(purpose: string, payload: string): string {
  return hmac(purposeKey(AUTH_SECRET, purpose), payload);
}

/** Check a signature made by signForPurpose; accepts the previous secret during a rotation. */
export function verifyForPurpose(purpose: string, payload: string, signature: string): boolean {
  return VERIFY_SECRETS.some((secret) => signatureMatches(purposeKey(secret, purpose), payload, signature));
}

// ---- Stateless HMAC token (no session store; survives restart while secret is stable) ----

export function signToken(user: AuthUser, options: SignTokenOptions = {}): string {
  const now = Date.now();
  const claims: AuthClaims = {
    ...(options.amr ? { amr: options.amr } : {}),
    ...(options.scope && options.scope !== "full" ? { scope: options.scope } : {}),
    sub: user.id,
    badgeNumber: user.badgeNumber,
    agency: user.agency,
    role: user.role,
    name: user.name,
    jti: randomUUID(),
    exp: now + TOKEN_TTL_MS,
    iat: now,
    authTime: options.authTime ?? now,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${payload}.${hmac(AUTH_SECRET, payload)}`;
}

export function verifyToken(token: string): AuthClaims | null {
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;
  // Accept the current secret, or the previous one during a rotation window.
  if (!VERIFY_SECRETS.some((secret) => signatureMatches(secret, payload, signature))) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as AuthClaims;
    if (typeof claims.exp !== "number" || claims.exp < Date.now()) return null;
    return claims;
  } catch {
    return null;
  }
}

// ---- Token revocation (logout / refresh rotation) ---------------------------
// DB-backed when DATABASE_URL is set so revocation survives restarts and is
// shared across instances; in-memory fallback for local/demo development.

const revokedInMemory = new Map<string, number>();

/**
 * Redis is the fast path for revocation checks (attachAuth runs on every
 * authenticated request): O(1) shared across instances, entries expire with
 * the token's own TTL. The database remains the durable record; in-memory is
 * the last resort for single-instance demo mode.
 */
function redisRevocationKey(jti: string): string {
  return `revoked:${jti}`;
}

export async function revokeToken(claims: AuthClaims): Promise<void> {
  if (!claims.jti) return; // Legacy tokens (pre-jti) expire naturally.

  // Shared fast path (multi-instance): best-effort, never blocks revocation.
  const redis = getRedis();
  if (redis && redis.status === "ready") {
    const ttlMs = Math.max(1000, claims.exp - Date.now());
    try {
      await redis.set(redisRevocationKey(claims.jti), "1", "PX", ttlMs);
    } catch (err) {
      logger.debug({ err }, "Redis revocation write failed — DB/in-memory record still applies");
    }
  }

  const db = getDb();
  if (db && isDbConfigured()) {
    try {
      await db
        .insert(revokedTokens)
        .values({ jti: claims.jti, expiresAt: new Date(claims.exp) })
        .onConflictDoNothing({ target: revokedTokens.jti });
      // Opportunistic cleanup of rows for tokens that have expired anyway.
      await db.delete(revokedTokens).where(lt(revokedTokens.expiresAt, new Date()));
      return;
    } catch (err) {
      logger.warn({ err }, "Failed to persist token revocation — falling back to in-memory");
    }
  }
  revokedInMemory.set(claims.jti, claims.exp);
}

export async function isTokenRevoked(claims: AuthClaims): Promise<boolean> {
  if (!claims.jti) return false;
  const local = revokedInMemory.get(claims.jti);
  if (local !== undefined) return true;

  // Shared fast path — a hit is definitive; a miss/failure falls through to
  // the durable store (Redis may have restarted and lost its keys).
  const redis = getRedis();
  if (redis && redis.status === "ready") {
    try {
      if (await redis.exists(redisRevocationKey(claims.jti))) return true;
    } catch (err) {
      logger.debug({ err }, "Redis revocation check failed — falling through to database");
    }
  }

  const db = getDb();
  if (db && isDbConfigured()) {
    try {
      const [row] = await db
        .select({ jti: revokedTokens.jti })
        .from(revokedTokens)
        .where(eq(revokedTokens.jti, claims.jti))
        .limit(1);
      return Boolean(row);
    } catch (err) {
      // A signed-out token must not come back to life because the record of
      // its sign-out is briefly unreadable: the caller answers 503 instead.
      logger.warn({ err }, "Token revocation check failed");
      throw err;
    }
  }
  return false;
}

// ---- Capabilities (coarse, useful for the client; RBAC is still enforced server-side) ----

/** Capabilities advertised to the client — derived from the enforced matrix. */
export function capabilitiesForRole(role: Role): string[] {
  return capabilitiesFor(role);
}

export function isAdminRole(role: Role): boolean {
  return role === "admin" || role === "super_admin";
}

// ---- User repository abstraction -------------------------------------------
// `authenticate` (and the management helpers) delegate to the active repository:
//   - DB-backed (Drizzle/Postgres) when DATABASE_URL is configured, OR
//   - demo (in-memory) otherwise.
// Route handlers depend only on `authenticate`, never on a concrete repo.

/** Outcome of an authentication attempt — distinguishes bad creds from inactive. */
export type AuthOutcome =
  | { ok: true; user: AuthUser }
  | { ok: false; reason: "invalid" | "inactive" };

/** Optional work contact and posting; "" clears a value on update. */
interface UserDetailsInput {
  email?: string;
  phone?: string;
  sector?: string;
  station?: string;
}

export interface CreateUserInput extends UserDetailsInput {
  badgeNumber: string;
  displayName: string;
  agency: string;
  role: Role;
  pin: string;
  isActive?: boolean;
}

export interface UpdateUserInput extends UserDetailsInput {
  displayName?: string;
  agency?: string;
  role?: Role;
  isActive?: boolean;
}

/** Safe admin-user view — never carries the PIN hash. */
export interface AdminUserView {
  id: string;
  badgeNumber: string;
  displayName: string;
  agency: string;
  role: Role;
  isActive: boolean;
  email?: string | null;
  phone?: string | null;
  sector?: string | null;
  station?: string | null;
  createdAt?: string;
  updatedAt?: string;
  lastLoginAt?: string | null;
}

export interface AdminUserFilter {
  agency?: string;
  role?: Role;
  isActive?: boolean;
}

export interface SessionState {
  badgeNumber: string;
  role: Role;
  agency: string;
  isActive: boolean;
  /** Epoch milliseconds, or null when sessions were never ended. */
  validAfter: number | null;
}

export interface UserRepository {
  readonly kind: "db" | "demo";
  authenticate(badgeNumber: string, pin: string, agency?: string): Promise<AuthOutcome>;
  /** Look up an active user by badge (for OTP/PIN-reset flows). */
  findByBadge(badgeNumber: string): Promise<(AuthUser & { email?: string | null }) | null>;
  /** Self-service PIN reset by badge (after OTP verification). */
  resetPinByBadge(badgeNumber: string, newPin: string): Promise<boolean>;
  /** What a session is checked against on every request; null if unknown. */
  sessionState(id: string): Promise<SessionState | null>;
  /** Refuse every session of this user issued before `before` (default: now). */
  endSessions(id: string, before?: Date): Promise<void>;
  // Admin user management (returns safe views; never a PIN hash).
  listUsers(filter?: AdminUserFilter): Promise<AdminUserView[]>;
  createUser(input: CreateUserInput): Promise<AdminUserView>;
  updateUser(id: string, patch: UpdateUserInput): Promise<AdminUserView | null>;
  setActive(id: string, isActive: boolean): Promise<AdminUserView | null>;
  resetPin(id: string, newPin: string, sessionsValidAfter?: Date): Promise<boolean>;
  /** Idempotently seed the documented demo users (no-op in demo mode). */
  seedDefaults(): Promise<void>;
}

const DEMO_PIN_VALUE = DEMO_PIN;

function roleFromBadgeSuffix(badge: string): Role | null {
  if (/-CMD$/i.test(badge)) return "commander";
  if (/-SV$/i.test(badge)) return "supervisor";
  if (/-001$/i.test(badge)) return "officer";
  return null;
}

/**
 * Synthesize a user for the dynamic-agency demo pattern ({PREFIX}-001|SV|CMD with
 * the demo PIN). This keeps DSS / Fire Service / custom agencies — which are
 * open-ended and cannot all be pre-seeded — logging in during the demo, in both
 * repository modes. Returns null when the badge/PIN don't match the pattern.
 */
function synthesizeDynamicUser(badge: string, pin: string, agency?: string): AuthUser | null {
  if (!demoAuthEnabled()) return null;
  const role = roleFromBadgeSuffix(badge);
  if (role && pin === DEMO_PIN_VALUE && agency) {
    return {
      id: `${agency}-${badge.toLowerCase()}`,
      name: `${agency.toUpperCase()} ${role.charAt(0).toUpperCase()}${role.slice(1)}`,
      badgeNumber: badge,
      agency,
      role,
    };
  }
  return null;
}

/** The documented demo users (PART 4). Shared by both repositories. */
interface SeedUser extends AuthUser {
  pin: string;
}

// Mirrors the full demo roster the mobile app advertises on its login screens
// (context/AuthContext.tsx) — with the server as the login authority, any badge
// the app shows MUST authenticate server-side or the login screen lies.
// All of these are disabled in production by demoAuthEnabled().
const SEED_USERS: SeedUser[] = [
  // Admin platform
  { id: "demo-admin", name: "Admin Miriam Bello", badgeNumber: "ADMIN-001", agency: "admin", role: "admin", pin: DEMO_PIN, station: "Operations Centre", sector: "Platform Operations" },
  { id: "demo-super", name: "Super Admin Tunde Lawal", badgeNumber: "SUPER-001", agency: "admin", role: "super_admin", pin: DEMO_PIN, station: "HQ", sector: "Administration" },
  // FRSC
  { id: "demo-frsc", name: "Okafor Emmanuel", badgeNumber: "FO-001", agency: "frsc", role: "officer", pin: DEMO_PIN, station: "Kubwa Outpost", sector: "Abuja FCT" },
  { id: "demo-frsc-sv", name: "Adaeze Nwosu", badgeNumber: "SV-042", agency: "frsc", role: "supervisor", pin: DEMO_PIN, station: "FCT Sector Command", sector: "Abuja FCT" },
  { id: "demo-frsc-cmd", name: "Brig. Usman Aliyu", badgeNumber: "CMD-007", agency: "frsc", role: "commander", pin: DEMO_PIN, station: "Zonal Command HQ", sector: "North Central Zone" },
  { id: "demo-frsc-22", name: "Chukwudi Eze", badgeNumber: "FO-022", agency: "frsc", role: "officer", pin: "5678", station: "Ikeja Checkpoint", sector: "Lagos State" },
  { id: "demo-frsc-37", name: "Fatima Bello", badgeNumber: "FO-037", agency: "frsc", role: "officer", pin: "5678", station: "Kano Metro Command", sector: "Kano State" },
  // Police
  { id: "demo-police", name: "Insp. Chukwuemeka Okonkwo", badgeNumber: "NPF-001", agency: "police", role: "officer", pin: DEMO_PIN, station: "Maitama Divisional HQ", sector: "FCT Command" },
  { id: "demo-police-sv", name: "DSP Aisha Ibrahim", badgeNumber: "NPF-042", agency: "police", role: "supervisor", pin: DEMO_PIN, station: "Area 'E' Command Festac", sector: "Lagos State Command" },
  { id: "demo-police-17", name: "Sgt. Bola Ogunleye", badgeNumber: "NPF-017", agency: "police", role: "officer", pin: "5678", station: "Surulere Division", sector: "Lagos State Command" },
  { id: "demo-police-23", name: "Cpl. Ifeanyi Obi", badgeNumber: "NPF-023", agency: "police", role: "officer", pin: "5678", station: "Wuse Division", sector: "FCT Command" },
  { id: "demo-police-cmd", name: "ACP Rotimi Adeyemi", badgeNumber: "NPF-CMD", agency: "police", role: "commander", pin: DEMO_PIN, station: "Zonal HQ Onikan", sector: "South West Zone" },
  // VIO
  { id: "demo-vio", name: "Officer Grace Okafor", badgeNumber: "VIO-001", agency: "vio", role: "officer", pin: DEMO_PIN, station: "Abuja VIO Centre", sector: "FCT VIO" },
  { id: "demo-vio-sv", name: "Sr. Inspector Musa Danjuma", badgeNumber: "VIO-SV2", agency: "vio", role: "supervisor", pin: DEMO_PIN, station: "Kano VIO Centre", sector: "Kano VIO" },
  { id: "demo-vio-cmd", name: "Director Ngozi Eze", badgeNumber: "VIO-CMD", agency: "vio", role: "commander", pin: DEMO_PIN, station: "FRSC National HQ", sector: "National VIO HQ" },
  // NSCDC / Civil Defence
  { id: "demo-nscdc", name: "Officer Daniel Musa", badgeNumber: "NSCDC-001", agency: "civil_defence", role: "officer", pin: DEMO_PIN, station: "Wuse Response Unit", sector: "FCT Command" },
  { id: "demo-nscdc-sv", name: "ASC Halima Yusuf", badgeNumber: "NSCDC-SV", agency: "civil_defence", role: "supervisor", pin: DEMO_PIN, station: "Ikeja Civil Defence Office", sector: "Lagos Command" },
  { id: "demo-nscdc-cmd", name: "Commandant Peter Ade", badgeNumber: "NSCDC-CMD", agency: "civil_defence", role: "commander", pin: DEMO_PIN, station: "NSCDC Headquarters", sector: "National Command" },
];

const SEED_BADGES = new Set(SEED_USERS.map((u) => u.badgeNumber));

const MANAGEMENT_UNSUPPORTED = "User management requires DATABASE_URL (DB-backed auth). Not supported in demo mode.";

// ---- Demo (in-memory) repository -------------------------------------------

class DemoUserRepository implements UserRepository {
  readonly kind = "demo" as const;

  async authenticate(badgeNumber: string, pin: string, agency?: string): Promise<AuthOutcome> {
    // No demo credentials exist when demo auth is disabled (production).
    if (!demoAuthEnabled()) return { ok: false, reason: "invalid" };
    const badge = badgeNumber.trim().toUpperCase();
    const explicit = SEED_USERS.find(
      (user) => user.badgeNumber === badge && (!agency || user.agency === agency),
    );
    if (explicit) {
      if (explicit.pin !== pin) return { ok: false, reason: "invalid" };
      const { pin: _pin, ...safe } = explicit;
      return { ok: true, user: safe };
    }
    const dynamic = synthesizeDynamicUser(badge, pin, agency);
    if (dynamic) return { ok: true, user: dynamic };
    return { ok: false, reason: "invalid" };
  }

  async findByBadge(badgeNumber: string): Promise<(AuthUser & { email?: string | null }) | null> {
    const badge = badgeNumber.trim().toUpperCase();
    const user = SEED_USERS.find((u) => u.badgeNumber === badge);
    if (!user) return null;
    const { pin: _pin, ...safe } = user;
    return safe;
  }

  async resetPinByBadge(): Promise<boolean> {
    // Demo users have a fixed PIN; self-service reset needs DB-backed auth.
    return false;
  }

  async sessionState(): Promise<SessionState | null> {
    return null;
  }
  async endSessions(): Promise<void> {
    // Demo users cannot be changed, so there is nothing to end.
  }

  async listUsers(filter?: AdminUserFilter): Promise<AdminUserView[]> {
    // Read-only: surface the seeded demo users so the admin screen still renders
    // in API mode without a database (mutations remain unsupported below).
    return SEED_USERS.filter(
      (u) =>
        (!filter?.agency || u.agency === filter.agency) &&
        (!filter?.role || u.role === filter.role) &&
        (filter?.isActive === undefined || filter.isActive === true),
    ).map((u) => ({
      id: u.id,
      badgeNumber: u.badgeNumber,
      displayName: u.name,
      agency: u.agency,
      role: u.role,
      isActive: true,
    }));
  }
  async createUser(): Promise<AdminUserView> {
    throw new Error(MANAGEMENT_UNSUPPORTED);
  }
  async updateUser(): Promise<AdminUserView | null> {
    throw new Error(MANAGEMENT_UNSUPPORTED);
  }
  async setActive(): Promise<AdminUserView | null> {
    throw new Error(MANAGEMENT_UNSUPPORTED);
  }
  async resetPin(): Promise<boolean> {
    throw new Error(MANAGEMENT_UNSUPPORTED);
  }
  async seedDefaults(): Promise<void> {
    // Demo users are resolved in-memory; nothing to seed.
  }
}

// ---- DB-backed (Drizzle/Postgres) repository -------------------------------

type AuthUserRow = typeof authUsers.$inferSelect;

function rowToAuthUser(row: AuthUserRow): AuthUser {
  return {
    id: row.id,
    name: row.displayName,
    badgeNumber: row.badgeNumber,
    agency: row.agency,
    role: row.role as Role,
    ...(row.station ? { station: row.station } : {}),
    ...(row.sector ? { sector: row.sector } : {}),
    ...(row.email ? { email: row.email } : {}),
  };
}

/** Contact and posting columns from a create or update: "" clears, undefined leaves alone. */
function detailColumns(input: UserDetailsInput) {
  const out: { email?: string | null; phone?: string | null; sector?: string | null; station?: string | null } = {};
  for (const key of ["email", "phone", "sector", "station"] as const) {
    const value = input[key]?.trim();
    if (value === undefined) continue;
    // The phone number is encrypted at rest, like the two-step SMS number.
    out[key] = value ? (key === "phone" ? encryptField(value) : value) : null;
  }
  return out;
}

function readPhone(stored: string | null): string | null {
  if (!stored) return null;
  try {
    return decryptField(stored);
  } catch {
    return null;
  }
}

function rowToAdminView(row: AuthUserRow): AdminUserView {
  return {
    id: row.id,
    badgeNumber: row.badgeNumber,
    displayName: row.displayName,
    agency: row.agency,
    role: row.role as Role,
    isActive: row.isActive,
    email: row.email,
    phone: readPhone(row.phone),
    sector: row.sector,
    station: row.station,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    lastLoginAt: row.lastLoginAt ? row.lastLoginAt.toISOString() : null,
  };
}

const UNKNOWN_BADGE_HASH = hashPin(randomUUID());

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class DbUserRepository implements UserRepository {
  readonly kind = "db" as const;
  constructor(private readonly db: Database) {}

  async authenticate(badgeNumber: string, pin: string, agency?: string): Promise<AuthOutcome> {
    const badge = badgeNumber.trim().toUpperCase();
    const [row] = await this.db
      .select()
      .from(authUsers)
      .where(eq(authUsers.badgeNumber, badge))
      .limit(1);

    if (row) {
      // Demo accounts may already sit in the database (seeded in dev/staging,
      // or a promoted staging DB). When demo auth is disabled they must not
      // authenticate, regardless of what the table holds.
      if (!demoAuthEnabled() && SEED_BADGES.has(row.badgeNumber)) return { ok: false, reason: "invalid" };
      // The PIN is always checked, so a wrong agency answers no faster than a wrong PIN.
      const pinOk = await verifyPin(pin, row.pinHash);
      if (agency && row.agency !== agency) return { ok: false, reason: "invalid" };
      if (!pinOk) return { ok: false, reason: "invalid" };
      if (!row.isActive) return { ok: false, reason: "inactive" };
      // Best-effort last-login stamp (non-fatal).
      await this.db
        .update(authUsers)
        .set({ lastLoginAt: new Date() })
        .where(eq(authUsers.id, row.id))
        .catch((err) => logger.warn({ err }, "Failed to update lastLoginAt"));
      return { ok: true, user: rowToAuthUser(row) };
    }

    // Spend the same effort as a real check, so the time taken does not tell
    // an outsider which badge numbers exist.
    await verifyPin(pin, UNKNOWN_BADGE_HASH);
    // No DB row — preserve the dynamic-agency demo pattern (custom agencies).
    const dynamic = synthesizeDynamicUser(badge, pin, agency);
    if (dynamic) return { ok: true, user: dynamic };
    return { ok: false, reason: "invalid" };
  }

  async findByBadge(badgeNumber: string): Promise<(AuthUser & { email?: string | null }) | null> {
    const badge = badgeNumber.trim().toUpperCase();
    const [row] = await this.db
      .select()
      .from(authUsers)
      .where(eq(authUsers.badgeNumber, badge))
      .limit(1);
    if (!row || !row.isActive) return null;
    return { ...rowToAuthUser(row), email: row.email ?? undefined };
  }

  async resetPinByBadge(badgeNumber: string, newPin: string): Promise<boolean> {
    const badge = badgeNumber.trim().toUpperCase();
    const [row] = await this.db
      .update(authUsers)
      .set({ pinHash: hashPin(newPin), updatedAt: new Date(), sessionsValidAfter: new Date() })
      .where(and(eq(authUsers.badgeNumber, badge), eq(authUsers.isActive, true)))
      .returning();
    return Boolean(row);
  }

  async sessionState(id: string): Promise<SessionState | null> {
    if (!UUID.test(id)) return null;
    const [row] = await this.db
      .select({
        badgeNumber: authUsers.badgeNumber,
        role: authUsers.role,
        agency: authUsers.agency,
        isActive: authUsers.isActive,
        validAfter: authUsers.sessionsValidAfter,
      })
      .from(authUsers)
      .where(eq(authUsers.id, id))
      .limit(1);
    return row ? { ...row, role: row.role as Role, validAfter: row.validAfter?.getTime() ?? null } : null;
  }

  async endSessions(id: string, before = new Date()): Promise<void> {
    if (!UUID.test(id)) return;
    await this.db.update(authUsers).set({ sessionsValidAfter: before }).where(eq(authUsers.id, id));
  }

  async listUsers(filter?: AdminUserFilter): Promise<AdminUserView[]> {
    const conditions: SQL[] = [];
    if (filter?.agency) conditions.push(eq(authUsers.agency, filter.agency));
    if (filter?.role) conditions.push(eq(authUsers.role, filter.role));
    if (filter?.isActive !== undefined) conditions.push(eq(authUsers.isActive, filter.isActive));
    const rows = await this.db
      .select()
      .from(authUsers)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(authUsers.agency, authUsers.badgeNumber);
    return rows.map(rowToAdminView);
  }

  async createUser(input: CreateUserInput): Promise<AdminUserView> {
    const [row] = await this.db
      .insert(authUsers)
      .values({
        badgeNumber: input.badgeNumber.trim().toUpperCase(),
        displayName: input.displayName,
        agency: input.agency,
        role: input.role,
        pinHash: hashPin(input.pin),
        isActive: input.isActive ?? true,
        ...detailColumns(input),
      })
      .returning();
    return rowToAdminView(row);
  }

  async updateUser(id: string, patch: UpdateUserInput): Promise<AdminUserView | null> {
    // Suspending, or changing the role or agency, retires every token issued
    // before, so changing it back later does not bring old tokens back to life.
    // Compared with the stored values, so saving an unchanged form ends nothing.
    const changes: SQL[] = [];
    if (patch.isActive !== undefined) changes.push(sql`${authUsers.isActive} <> ${patch.isActive}`);
    if (patch.role !== undefined) changes.push(sql`${authUsers.role} <> ${patch.role}`);
    if (patch.agency !== undefined) changes.push(sql`${authUsers.agency} <> ${patch.agency}`);
    const now = new Date();
    const [row] = await this.db
      .update(authUsers)
      .set({
        ...(changes.length
          ? { sessionsValidAfter: sql`CASE WHEN ${or(...changes)} THEN ${now.toISOString()}::timestamptz ELSE ${authUsers.sessionsValidAfter} END` }
          : {}),
        ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
        ...(patch.agency !== undefined ? { agency: patch.agency } : {}),
        ...(patch.role !== undefined ? { role: patch.role } : {}),
        ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
        ...detailColumns(patch),
        updatedAt: new Date(),
      })
      .where(eq(authUsers.id, id))
      .returning();
    return row ? rowToAdminView(row) : null;
  }

  async setActive(id: string, isActive: boolean): Promise<AdminUserView | null> {
    return this.updateUser(id, { isActive });
  }

  async resetPin(id: string, newPin: string, sessionsValidAfter = new Date()): Promise<boolean> {
    const [row] = await this.db
      .update(authUsers)
      .set({ pinHash: hashPin(newPin), updatedAt: new Date(), sessionsValidAfter })
      .where(eq(authUsers.id, id))
      .returning();
    return Boolean(row);
  }

  async seedDefaults(): Promise<void> {
    // Never plant demo users with known PINs in a production database.
    if (!demoAuthEnabled()) {
      logger.info("Demo auth disabled — skipping demo user seeding (production).");
      return;
    }
    let created = 0;
    for (const user of SEED_USERS) {
      const inserted = await this.db
        .insert(authUsers)
        .values({
          badgeNumber: user.badgeNumber,
          displayName: user.name,
          agency: user.agency,
          role: user.role,
          pinHash: hashPin(user.pin),
        })
        .onConflictDoNothing({ target: authUsers.badgeNumber })
        .returning();
      if (inserted.length > 0) created += 1;
    }
    logger.info(
      { created, total: SEED_USERS.length },
      created > 0 ? "Seeded default auth users" : "Default auth users already present",
    );
  }
}

// ---- Repository selection + public API -------------------------------------

function createUserRepository(): UserRepository {
  const db = getDb();
  if (db && isDbConfigured()) {
    logger.info("Auth repository: PostgreSQL (Drizzle)");
    return new DbUserRepository(db);
  }
  logger.warn("Auth repository: demo in-memory fallback (set DATABASE_URL for DB-backed auth)");
  return new DemoUserRepository();
}

export const userRepository: UserRepository = createUserRepository();

/**
 * Initialize auth at startup: in DB mode, idempotently seed the demo users.
 * Safe to call always; never throws on a missing/unreachable DB.
 */
export async function initAuth(): Promise<void> {
  try {
    // PRIVILEGE BOUNDARY: startup seeding has no end-user caller.
    await runAsSystem(async () => {
      await userRepository.seedDefaults();
      await bootstrapFirstAdmin();
    });
  } catch (err) {
    logger.error({ err }, "Auth seeding failed — login may be limited until the database is reachable");
  }
}

/**
 * A new production database has no users, so nobody could sign in to create
 * the first one. When BOOTSTRAP_ADMIN_BADGE and BOOTSTRAP_ADMIN_PIN are set
 * and no active administrator exists, this creates one super admin. It does
 * nothing once any administrator exists, so the variables can (and should)
 * be removed after the first sign-in.
 */
async function bootstrapFirstAdmin(): Promise<void> {
  const badge = process.env["BOOTSTRAP_ADMIN_BADGE"]?.trim().toUpperCase();
  const pin = process.env["BOOTSTRAP_ADMIN_PIN"]?.trim();
  if (!badge || !pin) return;
  if (userRepository.kind !== "db") {
    logger.error("BOOTSTRAP_ADMIN_* needs DATABASE_URL — first administrator not created.");
    return;
  }
  // Digits only: the app's PIN box has a numeric keypad.
  if (!/^\d{6,12}$/.test(pin)) {
    logger.error("BOOTSTRAP_ADMIN_PIN must be 6 to 12 digits — first administrator not created.");
    return;
  }
  // Demo badges cannot sign in when demo accounts are off, so one must not be
  // chosen here, and a demo administrator left in the table does not count as
  // an administrator who can create the real accounts.
  const canSignIn = (badgeNumber: string) => demoAuthEnabled() || !SEED_BADGES.has(badgeNumber.toUpperCase());
  if (!canSignIn(badge)) {
    logger.error({ badge }, "BOOTSTRAP_ADMIN_BADGE is a demo badge, which cannot sign in here. Choose another badge — first administrator not created.");
    return;
  }
  const users = await userRepository.listUsers();
  if (users.some((user) => isAdminRole(user.role) && user.isActive && canSignIn(user.badgeNumber))) return;
  if (users.some((user) => user.badgeNumber.toUpperCase() === badge)) {
    logger.error({ badge }, "BOOTSTRAP_ADMIN_BADGE is already used by another account — first administrator not created.");
    return;
  }
  await userRepository.createUser({
    badgeNumber: badge,
    displayName: "Platform Administrator",
    agency: "admin",
    role: "super_admin",
    pin,
  });
  logger.warn({ badge }, "Created the first administrator from BOOTSTRAP_ADMIN_*. Sign in, change the PIN, then remove those variables.");
}

/**
 * Authenticate a badge + PIN (+ optional agency) against the active repository.
 * Returns an outcome distinguishing invalid credentials from an inactive account.
 */
export function authenticate(badgeNumber: string, pin: string, agency?: string): Promise<AuthOutcome> {
  // PRIVILEGE BOUNDARY: credentials are verified before any session exists, so
  // the lookup runs as 'system'. It returns only the authenticated user (or a
  // failure reason) — never other rows.
  return runAsSystem(() => userRepository.authenticate(badgeNumber, pin, agency));
}

/**
 * Why a new PIN is refused, or null when it is acceptable. Sample accounts keep
 * their 4-digit PINs; a real deployment asks for six digits that are not one
 * repeated digit or a plain run, because a PIN is all that stands in front of
 * the second step.
 */
export function newPinProblem(pin: string): string | null {
  if (demoAuthEnabled()) return /^\d{4,12}$/.test(pin) ? null : "PIN must be 4 to 12 digits.";
  if (!/^\d{6,12}$/.test(pin)) return "PIN must be 6 to 12 digits.";
  const run = "01234567890123456789";
  const easy = /^(\d)\1+$/.test(pin) || run.includes(pin) || run.includes([...pin].reverse().join(""));
  return easy ? "Choose a PIN that is not a repeated digit or a simple run such as 123456." : null;
}

/** Pre-session lookup for the OTP flow (PRIVILEGE BOUNDARY, see authenticate). */
export function findUserByBadgeForRecovery(badgeNumber: string) {
  return runAsSystem(() => userRepository.findByBadge(badgeNumber));
}

/** Pre-session PIN reset after a verified OTP grant (PRIVILEGE BOUNDARY). */
/** Set a signed-in user's own PIN; false when PINs are not stored (demo mode). */
export async function changeOwnPin(claims: AuthClaims, newPin: string): Promise<boolean> {
  if (userRepository.kind !== "db") return false;
  // Every session issued until now ends, the one making the change included:
  // the route hands that one a fresh token, so only the caller who proved the
  // current PIN carries on.
  return runAsSystem(() => userRepository.resetPin(claims.sub, newPin, new Date()));
}

function issuedAt(claims: AuthClaims): number {
  return claims.iat ?? claims.exp - TOKEN_TTL_MS;
}

/**
 * Whether the account behind a token still stands as the token describes it.
 * Tokens are self-contained, so without this a suspended or demoted officer,
 * or whoever holds a token from before a PIN reset, would keep access until
 * the token ran out, and could refresh it for ever.
 */
export async function sessionStillValid(claims: AuthClaims): Promise<boolean> {
  if (userRepository.kind !== "db") return true;
  // PRIVILEGE BOUNDARY: runs before the caller's identity is established.
  const state = await runAsSystem(() => userRepository.sessionState(claims.sub));
  // No stored account: only a sample account made up at sign-in for a custom
  // agency (synthesizeDynamicUser), which production refuses. Anything else
  // names nobody, so it is refused even where sample accounts are allowed.
  if (!state) return demoAuthEnabled() && isSynthesizedSession(claims);
  if (!demoAuthEnabled() && SEED_BADGES.has(state.badgeNumber)) return false;
  if (!state.isActive || state.role !== claims.role || state.agency !== claims.agency) return false;
  return state.validAfter === null || issuedAt(claims) >= state.validAfter;
}

/** Whether claims have exactly the shape synthesizeDynamicUser gives a sample user. */
function isSynthesizedSession(claims: AuthClaims): boolean {
  const role = roleFromBadgeSuffix(claims.badgeNumber);
  return (
    role !== null &&
    role === claims.role &&
    !isAdminRole(role) &&
    claims.sub === `${claims.agency}-${claims.badgeNumber.toLowerCase()}`
  );
}

/** End every session a user holds (PRIVILEGE BOUNDARY: administrative reset). */
export function endSessionsForUser(userId: string): Promise<void> {
  return runAsSystem(() => userRepository.endSessions(userId));
}

const SESSION_MAX_AGE_MS = (() => {
  const hours = Number(process.env.SESSION_MAX_AGE_HOURS);
  return (Number.isFinite(hours) && hours > 0 ? hours : 7 * 24) * 60 * 60 * 1000;
})();

/** A sign-in may be refreshed only for so long before the PIN is asked again. */
export function sessionTooOld(claims: AuthClaims): boolean {
  return Date.now() - (claims.authTime ?? issuedAt(claims)) > SESSION_MAX_AGE_MS;
}

export function resetPinByBadgeForRecovery(badgeNumber: string, newPin: string) {
  return runAsSystem(() => userRepository.resetPinByBadge(badgeNumber, newPin));
}
