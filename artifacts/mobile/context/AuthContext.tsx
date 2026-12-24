import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";

import { createAuditEvent } from "@/services/auditLogService";
import {
  clearApiSession,
  retryPendingLogout,
  establishApiSession,
  requestOtp as requestOtpOnApi,
  resetPin as resetPinOnApi,
  sessionNeedsMfaSetup,
  validateApiSession,
  verifyOtp as verifyOtpOnApi,
  type MfaMethod,
  type PinResetResult,
} from "@/services/authRepository";
import { setSessionEndedListener } from "@/services/apiClient";
import { sendMfaSms, verifyMfa } from "@/services/mfaRepository";
import { demoAccountsEnabled, shouldUseApi } from "@/services/apiConfig";
import { clearStaffStorage, closeStaffStores, countUnsentStaffRecords } from "@/services/staffData";

export type UserRole = "citizen" | "officer" | "supervisor" | "commander" | "admin" | "super_admin";
export type UserStatus = "active" | "inactive" | "suspended";
export type AgencyType = string;

export interface User {
  id: string;
  name: string;
  badgeNumber: string;
  email: string;
  role: UserRole;
  sector: string;
  station: string;
  phone: string;
  status: UserStatus;
  createdAt: string;
  agency: AgencyType;
}

export interface UserRecord {
  user: User;
  pin: string;
}

export interface AgencyDemoSeedInput {
  id: AgencyType;
  shortName: string;
  fullName: string;
  badgePrefix: string;
}

/**
 * "mfa_required": PIN accepted, second factor pending — see completeMfaLogin.
 * "mfa_enrollment_required": signed in, but the role needs 2FA set up first (enrol-only session).
 */
/**
 * "locked": the server refused to check the PIN (too many attempts).
 * "server_error": the server answered with an error; the PIN was not checked.
 */
export type LoginResult =
  | "ok" | "invalid" | "inactive" | "suspended" | "mfa_required" | "mfa_enrollment_required"
  | "offline" | "locked" | "server_error";
/** "busy": too many attempts for now. "failed": the server could not be reached or had an error. */
export type OtpResult = "sent" | "not_found" | "email_mismatch" | "no_device" | "busy" | "failed";
export type OtpVerifyResult = "ok" | "invalid" | "expired" | "busy" | "failed";

interface PendingOtp {
  badgeNumber: string;
  code: string;
  expiresAt: number;
}

type StoredUser = Omit<User, "role" | "agency"> & {
  role: UserRole | "field_officer";
  agency?: AgencyType;
};

type StoredUserRecord = Omit<UserRecord, "user"> & { user: StoredUser };

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  /** Debug/diagnostic: whether a backend bearer session is active (API mode). */
  apiSessionEstablished: boolean;
  login: (badgeNumber: string, pin: string, agency?: AgencyType) => Promise<LoginResult>;
  /**
   * Signs out and removes the staff records kept on this device. Records that
   * could not be uploaded are not thrown away unasked: the user stays signed in
   * and the number still waiting is returned (0 means signed out). Call again
   * with `discardUnsent` once the user has chosen to sign out without them.
   */
  logout: (options?: { discardUnsent?: boolean }) => Promise<number>;
  allUsers: User[];
  addUser: (user: Omit<User, "id" | "createdAt">, pin: string) => Promise<void>;
  updateUser: (id: string, updates: Partial<Omit<User, "id" | "createdAt">>) => Promise<void>;
  deleteUser: (id: string) => Promise<void>;
  resetPin: (id: string, newPin: string) => Promise<void>;
  getUserById: (id: string) => User | undefined;
  /** Display-only merge of backend users into the in-memory store (API mode; not persisted). */
  mergeApiUsers: (users: User[]) => void;
  ensureAgencyDemoUsers: (agency: AgencyDemoSeedInput) => Promise<User[]>;
  requestOtp: (badgeNumber: string, email: string) => Promise<{ result: OtpResult; code?: string }>;
  verifyOtp: (badgeNumber: string, code: string) => Promise<OtpVerifyResult>;
  resetPinWithOtp: (badgeNumber: string, newPin: string) => Promise<PinResetResult>;
  /** Set after login() returns "mfa_required"; cleared on success/cancel. */
  pendingMfa: PendingMfa | null;
  completeMfaLogin: (method: MfaMethod, code: string) => Promise<{ ok: true; user: User } | { ok: false; error: string }>;
  sendMfaSmsCode: () => Promise<{ ok: true; maskedPhone: string; devCode?: string } | { ok: false; error: string }>;
  cancelMfa: () => void;
  /** The signed-in role requires 2FA and none is set up yet (enrol-only session). */
  mfaEnrollmentRequired: boolean;
  markMfaEnrolled: () => void;
  /** The server ended the last session (expired or revoked): the user must sign in again. */
  sessionEnded: boolean;
}

export interface PendingMfa {
  challengeToken: string;
  methods: MfaMethod[];
  smsMaskedPhone: string | null;
  badgeNumber: string;
  agency?: AgencyType;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  isLoading: true,
  apiSessionEstablished: false,
  login: async () => "invalid",
  logout: async () => 0,
  allUsers: [],
  addUser: async () => {},
  updateUser: async () => {},
  deleteUser: async () => {},
  resetPin: async () => {},
  getUserById: () => undefined,
  mergeApiUsers: () => {},
  ensureAgencyDemoUsers: async () => [],
  requestOtp: async () => ({ result: "not_found" }),
  verifyOtp: async () => "invalid",
  resetPinWithOtp: async () => "failed",
  pendingMfa: null,
  completeMfaLogin: async () => ({ ok: false, error: "Not available" }),
  sendMfaSmsCode: async () => ({ ok: false, error: "Not available" }),
  cancelMfa: () => {},
  mfaEnrollmentRequired: false,
  markMfaEnrolled: () => {},
  sessionEnded: false,
});

const SAMPLE_RECORDS: UserRecord[] = [
  // ── FRSC ───────────────────────────────────────────────
  {
    pin: "1234",
    user: {
      id: "u1", name: "Okafor Emmanuel", badgeNumber: "FO-001",
      email: "o.emmanuel@frsc.gov.ng", role: "officer",
      sector: "Abuja FCT", station: "Kubwa Outpost",
      phone: "+234 803 111 2222", status: "active",
      createdAt: "2024-01-15T08:00:00.000Z", agency: "frsc",
    },
  },
  {
    pin: "1234",
    user: {
      id: "u2", name: "Adaeze Nwosu", badgeNumber: "SV-042",
      email: "a.nwosu@frsc.gov.ng", role: "supervisor",
      sector: "Abuja FCT", station: "FCT Sector Command",
      phone: "+234 805 333 4444", status: "active",
      createdAt: "2023-06-10T08:00:00.000Z", agency: "frsc",
    },
  },
  {
    pin: "1234",
    user: {
      id: "u3", name: "Brig. Usman Aliyu", badgeNumber: "CMD-007",
      email: "u.aliyu@frsc.gov.ng", role: "commander",
      sector: "North Central Zone", station: "Zonal Command HQ",
      phone: "+234 809 555 6666", status: "active",
      createdAt: "2022-03-01T08:00:00.000Z", agency: "frsc",
    },
  },
  {
    pin: "5678",
    user: {
      id: "u4", name: "Chukwudi Eze", badgeNumber: "FO-022",
      email: "c.eze@frsc.gov.ng", role: "officer",
      sector: "Lagos State", station: "Ikeja Checkpoint",
      phone: "+234 802 444 5555", status: "active",
      createdAt: "2024-03-20T08:00:00.000Z", agency: "frsc",
    },
  },
  {
    pin: "5678",
    user: {
      id: "u5", name: "Fatima Bello", badgeNumber: "FO-037",
      email: "f.bello@frsc.gov.ng", role: "officer",
      sector: "Kano State", station: "Kano Metro Command",
      phone: "+234 807 777 8888", status: "inactive",
      createdAt: "2024-05-01T08:00:00.000Z", agency: "frsc",
    },
  },
  // ── Nigeria Police Force ────────────────────────────────
  {
    pin: "1234",
    user: {
      id: "p1", name: "Insp. Chukwuemeka Okonkwo", badgeNumber: "NPF-001",
      email: "c.okonkwo@npf.gov.ng", role: "officer",
      sector: "FCT Command", station: "Maitama Divisional HQ",
      phone: "+234 803 222 3333", status: "active",
      createdAt: "2023-09-01T08:00:00.000Z", agency: "police",
    },
  },
  {
    pin: "1234",
    user: {
      id: "p2", name: "DSP Aisha Ibrahim", badgeNumber: "NPF-042",
      email: "a.ibrahim@npf.gov.ng", role: "supervisor",
      sector: "Lagos State Command", station: "Area 'E' Command Festac",
      phone: "+234 805 444 5555", status: "active",
      createdAt: "2022-11-15T08:00:00.000Z", agency: "police",
    },
  },
  {
    pin: "1234",
    user: {
      id: "p3", name: "ACP Rotimi Adeyemi", badgeNumber: "NPF-CMD",
      email: "r.adeyemi@npf.gov.ng", role: "commander",
      sector: "South West Zone", station: "Zonal HQ Onikan",
      phone: "+234 809 666 7777", status: "active",
      createdAt: "2021-06-01T08:00:00.000Z", agency: "police",
    },
  },
  {
    pin: "5678",
    user: {
      id: "p4", name: "Sgt. Bola Ogunleye", badgeNumber: "NPF-017",
      email: "b.ogunleye@npf.gov.ng", role: "officer",
      sector: "Lagos State Command", station: "Surulere Division",
      phone: "+234 803 888 9999", status: "active",
      createdAt: "2024-02-12T08:00:00.000Z", agency: "police",
    },
  },
  {
    pin: "5678",
    user: {
      id: "p5", name: "Cpl. Ifeanyi Obi", badgeNumber: "NPF-023",
      email: "i.obi@npf.gov.ng", role: "officer",
      sector: "FCT Command", station: "Wuse Division",
      phone: "+234 806 222 1111", status: "active",
      createdAt: "2024-07-08T08:00:00.000Z", agency: "police",
    },
  },
  // ── Vehicle Inspection Officers ─────────────────────────
  {
    pin: "1234",
    user: {
      id: "v1", name: "Officer Grace Okafor", badgeNumber: "VIO-001",
      email: "g.okafor@vio.gov.ng", role: "officer",
      sector: "FCT VIO", station: "Abuja VIO Centre",
      phone: "+234 803 888 9999", status: "active",
      createdAt: "2024-02-01T08:00:00.000Z", agency: "vio",
    },
  },
  {
    pin: "1234",
    user: {
      id: "v2", name: "Sr. Inspector Musa Danjuma", badgeNumber: "VIO-SV2",
      email: "m.danjuma@vio.gov.ng", role: "supervisor",
      sector: "Kano VIO", station: "Kano VIO Centre",
      phone: "+234 805 000 1111", status: "active",
      createdAt: "2023-03-10T08:00:00.000Z", agency: "vio",
    },
  },
  {
    pin: "1234",
    user: {
      id: "v3", name: "Director Ngozi Eze", badgeNumber: "VIO-CMD",
      email: "n.eze@vio.gov.ng", role: "commander",
      sector: "National VIO HQ", station: "FRSC National HQ",
      phone: "+234 809 222 3333", status: "active",
      createdAt: "2021-01-15T08:00:00.000Z", agency: "vio",
    },
  },
  // ── Civil Defence / NSCDC ───────────────────────────────
  {
    pin: "1234",
    user: {
      id: "c1", name: "Officer Daniel Musa", badgeNumber: "NSCDC-001",
      email: "d.musa@nscdc.gov.ng", role: "officer",
      sector: "FCT Command", station: "Wuse Response Unit",
      phone: "+234 803 555 1212", status: "active",
      createdAt: "2024-04-01T08:00:00.000Z", agency: "civil_defence",
    },
  },
  {
    pin: "1234",
    user: {
      id: "c2", name: "ASC Halima Yusuf", badgeNumber: "NSCDC-SV",
      email: "h.yusuf@nscdc.gov.ng", role: "supervisor",
      sector: "Lagos Command", station: "Ikeja Civil Defence Office",
      phone: "+234 805 555 3434", status: "active",
      createdAt: "2023-08-10T08:00:00.000Z", agency: "civil_defence",
    },
  },
  {
    pin: "1234",
    user: {
      id: "c3", name: "Commandant Peter Ade", badgeNumber: "NSCDC-CMD",
      email: "p.ade@nscdc.gov.ng", role: "commander",
      sector: "National Command", station: "NSCDC Headquarters",
      phone: "+234 809 555 5656", status: "active",
      createdAt: "2021-05-20T08:00:00.000Z", agency: "civil_defence",
    },
  },
  // ── Platform Administration ─────────────────────────────
  {
    pin: "1234",
    user: {
      id: "a1", name: "Admin Miriam Bello", badgeNumber: "ADMIN-001",
      email: "m.bello@security.gov.ng", role: "admin",
      sector: "Platform Operations", station: "Operations Centre",
      phone: "+234 803 555 7878", status: "active",
      createdAt: "2022-01-15T08:00:00.000Z", agency: "admin",
    },
  },
  {
    pin: "1234",
    user: {
      id: "a2", name: "Super Admin Tunde Lawal", badgeNumber: "SUPER-001",
      email: "t.lawal@security.gov.ng", role: "super_admin",
      sector: "National Platform Administration", station: "System Control",
      phone: "+234 809 555 9090", status: "active",
      createdAt: "2021-01-01T08:00:00.000Z", agency: "admin",
    },
  },
];

// Sample officers exist only where demo sign-in is allowed; a release build
// lists the real users the server returns.
const SEED_RECORDS: UserRecord[] = demoAccountsEnabled() ? SAMPLE_RECORDS : [];

const AUTH_STORAGE_KEY = "@frsc_auth_user";
const USERS_STORAGE_KEY = "@frsc_users";
const OTP_STORAGE_KEY = "@frsc_pending_otp";
const OTP_VERIFIED_KEY = "@frsc_otp_verified";
const OTP_TTL_MS = 10 * 60 * 1000;
// Kept with the signed-in user, so a restart neither skips the mandatory
// two-step setup nor the automatic sign-out after inactivity.
const MFA_ENROL_KEY = "@security_mfa_enrollment_required";
const LAST_ACTIVE_KEY = "@security_last_active_at";
const SESSION_KEYS = [AUTH_STORAGE_KEY, OTP_STORAGE_KEY, OTP_VERIFIED_KEY, MFA_ENROL_KEY, LAST_ACTIVE_KEY];

/** Staff are signed out after this long without using the app (0 turns it off). */
function idleLimitMs(): number {
  return Number(process.env.EXPO_PUBLIC_IDLE_LOGOUT_MINUTES ?? 15) * 60 * 1000;
}

const markActive = () => AsyncStorage.setItem(LAST_ACTIVE_KEY, String(Date.now())).catch(() => undefined);

export function normalizeRole(role: UserRole | "field_officer" | undefined): UserRole {
  if (role === "field_officer") return "officer";
  return role ?? "officer";
}

function normalizeAgency(agency: AgencyType | undefined): AgencyType {
  return agency ?? "frsc";
}

function normalizeUser(user: StoredUser | User): User {
  return {
    ...user,
    role: normalizeRole(user.role),
    agency: normalizeAgency(user.agency),
  };
}

export function routeForUser(user: User | null | undefined): string {
  if (!user) return "/";
  if (user.role === "admin" || user.role === "super_admin" || user.agency === "admin") return "/(admin)";
  if (user.agency === "police") return "/(police)";
  if (user.agency === "vio") return "/(vio)";
  if (user.agency === "civil_defence") return "/(civil-defence)";
  if (user.agency === "frsc") return "/(tabs)";
  return "/agency-workspace";
}

/**
 * The screens inside each agency's area, by address. Kept in step with the
 * files in app/ by tests/staffRoutes.test.ts.
 */
export const WORKSPACE_SCREENS: Record<string, readonly string[]> = {
  "/(tabs)": ["cases", "map", "alerts", "profile"],
  "/(police)": ["crime-reports", "vehicle-check", "map", "stolen-alerts", "profile"],
  "/(vio)": ["inspections", "new-inspection", "map", "certificates", "profile"],
  "/(civil-defence)": ["incidents", "map", "alerts", "profile"],
  "/(admin)": ["incidents", "map", "profile", "agencies", "users", "referrals", "audit", "erase-data"],
};

/**
 * Where to send a signed-in user who lands in another agency's area. Screens
 * such as /map and /profile exist in every agency's area, so a browser refresh
 * can open the wrong one: send the user to the screen of that name (`screen`)
 * in their own workspace, or to its home when it has none, instead of telling
 * them they have no access. The address names the user's own area, so it can
 * never lead back to the area they are being sent away from.
 */
export function routeAwayFrom(group: string, user: User, screen?: string): string {
  const home = routeForUser(user);
  if (home === group) return "/unauthorized";
  return screen && WORKSPACE_SCREENS[home]?.includes(screen) ? `${home}/${screen}` : home;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [apiSessionEstablished, setApiSessionEstablished] = useState(false);
  const [pendingMfa, setPendingMfa] = useState<PendingMfa | null>(null);
  const backgroundedAt = useRef<number | null>(null);
  const [mfaEnrollmentRequired, setMfaEnrollmentRequired] = useState(false);
  const [sessionEnded, setSessionEnded] = useState(false);
  const [records, setRecords] = useState<UserRecord[]>(SEED_RECORDS);

  useEffect(() => {
    void loadAll();
  }, []);

  async function loadAll() {
    try {
      void retryPendingLogout();
      const [storedUser, storedUsers, enrolment, lastActive] = await Promise.all([
        AsyncStorage.getItem(AUTH_STORAGE_KEY),
        AsyncStorage.getItem(USERS_STORAGE_KEY),
        AsyncStorage.getItem(MFA_ENROL_KEY),
        AsyncStorage.getItem(LAST_ACTIVE_KEY),
      ]);
      // The saved session first: ending it resets the user list read next.
      if (storedUser) await restoreSession(normalizeUser(JSON.parse(storedUser) as StoredUser), enrolment, lastActive);
      if (storedUsers) {
        const parsed: StoredUserRecord[] = JSON.parse(storedUsers);
        const patched: UserRecord[] = parsed.map((r) => ({
          ...r,
          user: normalizeUser({ ...r.user, email: r.user.email ?? "" }),
        }));
        // Merge stored users with seeds so new agency seed users are always present
        const storedIds = new Set(patched.map((r) => r.user.id));
        const seedsToAdd = SEED_RECORDS.filter((s) => !storedIds.has(s.user.id));
        setRecords([...patched, ...seedsToAdd]);
      }
    } finally {
      setIsLoading(false);
    }
  }

  async function restoreSession(restored: User, enrolment: string | null, lastActive: string | null) {
    const limitMs = idleLimitMs();
    if (restored.role !== "citizen" && limitMs > 0 && lastActive && Date.now() - Number(lastActive) >= limitMs) {
      // Closed or killed and left longer than the idle limit: the session
      // ends as it would have in the background.
      await endSessionKeepingUnsent(restored, "Automatic sign-out", `${restored.name} was signed out after inactivity.`);
      return;
    }
    // A network failure leaves the session in place (it is checked again
    // later); a refusal from the server ends it. Outside demo builds a
    // signed-in user always has a server session.
    const check = await validateApiSession().catch(() => "unknown" as const);
    const noSession = check === "none" && shouldUseApi() && !demoAccountsEnabled() && restored.role !== "citizen";
    if (check === "ended" || noSession) {
      setSessionEnded(true);
      await endSessionKeepingUnsent(restored, "Session ended", `${restored.name}'s session ended on the server.`);
      return;
    }
    // The server's word on two-step setup wins over what was saved; offline, the saved state stands.
    const needsSetup = check === "valid" ? (sessionNeedsMfaSetup() ?? enrolment === "1") : enrolment === "1";
    if (needsSetup) await AsyncStorage.setItem(MFA_ENROL_KEY, "1");
    else await AsyncStorage.removeItem(MFA_ENROL_KEY);
    setUser(restored);
    setApiSessionEstablished(check === "valid");
    setMfaEnrollmentRequired(needsSetup);
    if (restored.role !== "citizen") void markActive();
  }

  async function persistRecords(next: UserRecord[]) {
    setRecords(next);
    await AsyncStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(next));
  }

  async function login(badgeNumber: string, pin: string, agency?: AgencyType): Promise<LoginResult> {
    const entry = records.find((r) => {
      const badgeMatch = r.user.badgeNumber.toUpperCase() === badgeNumber.toUpperCase();
      const agencyMatch = agency ? r.user.agency === agency : true;
      return badgeMatch && agencyMatch;
    });

    const auditFailed = (reason: string) =>
      createAuditEvent({
        type: "auth.failed_login",
        title: "Failed login attempt",
        detail: `Failed login for badge ${badgeNumber.toUpperCase()}${agency ? ` in ${agency}` : ""}.`,
        actor: { name: badgeNumber.toUpperCase(), agency },
        agency,
        severity: "warning",
        metadata: { reason },
      });

    // The SERVER is the login authority when API mode is on. Attempt it first:
    // an explicit rejection (401/403) fails the login and is NEVER overridden by
    // local credentials. Only an unreachable backend (genuine offline) permits
    // the local-records fallback below.
    if (shouldUseApi()) {
      const outcome = await establishApiSession(badgeNumber, pin, agency ?? entry?.user.agency);
      if (outcome.status === "rejected") {
        await auditFailed(outcome.reason === "inactive" ? "server_inactive" : "server_rejected");
        return outcome.reason;
      }
      // The server answered without checking the PIN: never sign in on the device instead.
      if (outcome.status === "refused") {
        await auditFailed(outcome.reason === "locked" ? "server_locked" : "server_error");
        return outcome.reason === "locked" ? "locked" : "server_error";
      }
      if (outcome.status === "mfa_required") {
        // PIN accepted; the server withholds the session until a second factor.
        setPendingMfa({
          challengeToken: outcome.challengeToken,
          methods: outcome.methods,
          smsMaskedPhone: outcome.smsMaskedPhone,
          badgeNumber,
          agency: agency ?? entry?.user.agency,
        });
        return "mfa_required";
      }
      if (outcome.status === "ok") {
        // Server authorized. Prefer the richer local profile if present;
        // otherwise synthesize one from the server's user. The local PIN is NOT
        // re-checked — the server already validated it and may hold a newer PIN.
        const user = entry?.user ?? apiUserToUser(outcome.user, badgeNumber, agency);
        if (!user) {
          await auditFailed("no_local_profile");
          return "invalid";
        }
        if (user.status === "inactive") {
          await auditAuthBlocked(user, "inactive");
          return "inactive";
        }
        if (user.status === "suspended") {
          await auditAuthBlocked(user, "suspended");
          return "suspended";
        }
        await handOver(user);
        await AsyncStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(user));
        if (outcome.enrollmentRequired) await AsyncStorage.setItem(MFA_ENROL_KEY, "1");
        else await AsyncStorage.removeItem(MFA_ENROL_KEY);
        void markActive();
        setUser(user);
        setApiSessionEstablished(true);
        setSessionEnded(false);
        setMfaEnrollmentRequired(Boolean(outcome.enrollmentRequired));
        await createAuditEvent({
          type: "auth.login",
          title: "User signed in",
          detail: `${user.name} signed in to ${user.agency}.`,
          actor: { id: user.id, name: user.name, agency: user.agency, role: user.role },
          agency: user.agency,
          severity: "info",
        });
        return outcome.enrollmentRequired ? "mfa_enrollment_required" : "ok";
      }
      // outcome.status === "unreachable" → fall through to offline local auth.
    }

    // Offline / non-API path: local credential authority. The accounts held on
    // the device are demo accounts with a published PIN, so outside demo builds
    // signing in always needs the server (a signed-in officer stays signed in
    // and can keep working offline).
    if (!demoAccountsEnabled()) {
      await auditFailed("server_unreachable");
      return "offline";
    }
    if (!entry || entry.pin !== pin) {
      await auditFailed("invalid_credentials");
      return "invalid";
    }
    if (entry.user.status === "inactive") {
      await auditAuthBlocked(entry.user, "inactive");
      return "inactive";
    }
    if (entry.user.status === "suspended") {
      await auditAuthBlocked(entry.user, "suspended");
      return "suspended";
    }
    await handOver(entry.user);
    await AsyncStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(entry.user));
    await AsyncStorage.removeItem(MFA_ENROL_KEY);
    void markActive();
    setUser(entry.user);
    setSessionEnded(false);
    setMfaEnrollmentRequired(false);
    // API mode but the backend was unreachable — offline login, no server session.
    setApiSessionEstablished(false);
    await createAuditEvent({
      type: "auth.login",
      title: "User signed in",
      detail: `${entry.user.name} signed in to ${entry.user.agency}.`,
      actor: { id: entry.user.id, name: entry.user.name, agency: entry.user.agency, role: entry.user.role },
      agency: entry.user.agency,
      severity: "info",
    });
    return "ok";
  }

  async function completeMfaLogin(method: MfaMethod, code: string) {
    const pending = pendingMfa;
    if (!pending) return { ok: false as const, error: "Your sign-in expired. Please sign in again." };
    const res = await verifyMfa(pending.challengeToken, method, code);
    if (!res.ok) return { ok: false as const, error: res.error };
    const entry = records.find(
      (r) =>
        r.user.badgeNumber.toUpperCase() === pending.badgeNumber.toUpperCase() &&
        (!pending.agency || r.user.agency === pending.agency),
    );
    const signedIn = entry?.user ?? apiUserToUser(res.data.user, pending.badgeNumber, pending.agency);
    if (!signedIn) return { ok: false as const, error: "Account profile not found." };
    await handOver(signedIn);
    await AsyncStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(signedIn));
    await AsyncStorage.removeItem(MFA_ENROL_KEY);
    void markActive();
    setUser(signedIn);
    setApiSessionEstablished(true);
    setSessionEnded(false);
    setMfaEnrollmentRequired(false);
    setPendingMfa(null);
    await createAuditEvent({
      type: "auth.login",
      title: "User signed in (two-factor)",
      detail: `${signedIn.name} signed in to ${signedIn.agency} with ${method}.`,
      actor: { id: signedIn.id, name: signedIn.name, agency: signedIn.agency, role: signedIn.role },
      agency: signedIn.agency,
      severity: "info",
    });
    return { ok: true as const, user: signedIn };
  }

  async function sendMfaSmsCode() {
    if (!pendingMfa) return { ok: false as const, error: "Your sign-in expired. Please sign in again." };
    const res = await sendMfaSms(pendingMfa.challengeToken);
    return res.ok ? { ok: true as const, ...res.data } : { ok: false as const, error: res.error };
  }

  // Automatic logoff (HIPAA §164.312(a)(2)(iii)): a staff session ends when the
  // app returns from the background after the idle limit, so an unattended or
  // lost phone doesn't stay signed in. Citizens have no session to protect.
  useEffect(() => {
    const limitMs = idleLimitMs();
    if (!user || user.role === "citizen" || !(limitMs > 0)) return;
    // The time last seen in use is also kept on the device, for when the app
    // is closed or killed instead of coming back (checked in loadAll).
    const heartbeat = setInterval(() => {
      if (AppState.currentState === "active") void markActive();
    }, 60 * 1000);
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "background" || state === "inactive") {
        backgroundedAt.current ??= Date.now();
        void AsyncStorage.setItem(LAST_ACTIVE_KEY, String(backgroundedAt.current)).catch(() => undefined);
        return;
      }
      if (state === "active") {
        const since = backgroundedAt.current;
        backgroundedAt.current = null;
        if (since !== null && Date.now() - since >= limitMs) {
          // Nobody is asked here: the session must end. Records that cannot
          // be uploaded stay on the device for the officer's next sign-in.
          void countUnsentStaffRecords({ agency: user.agency, userId: user.id }).then((unsent) =>
            endSession(unsent > 0, "Automatic sign-out", `${user.name} was signed out after inactivity.`),
          );
        } else void markActive();
      }
    });
    return () => {
      clearInterval(heartbeat);
      sub.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // The server refused the session a request carried: sign out, keeping what
  // was not uploaded for the next sign-in, and say why on the sign-in screen.
  const endingSession = useRef(false);
  const sessionLostRef = useRef(sessionLost);
  sessionLostRef.current = sessionLost;
  async function sessionLost() {
    if (!user || endingSession.current) return;
    endingSession.current = true;
    try {
      const unsent = await countUnsentStaffRecords({ uploadFirst: false });
      setSessionEnded(true);
      await endSession(unsent > 0, "Session ended", `${user.name}'s session ended on the server.`);
    } finally {
      endingSession.current = false;
    }
  }
  useEffect(() => {
    setSessionEndedListener(() => void sessionLostRef.current());
    return () => setSessionEndedListener(null);
  }, []);

  // A phone that was set up for push notifications is registered again for
  // whoever now holds the session, so alerts and PIN-reset codes stop going
  // to the officer who used it before.
  useEffect(() => {
    if (!user || !apiSessionEstablished || mfaEnrollmentRequired || Platform.OS === "web") return;
    // Loaded here, not at the top, to keep the notification modules out of
    // everything that only needs the sign-in helpers.
    void (async () => {
      const [{ getSavedPushToken }, { savePushToken }] = await Promise.all([
        import("@/services/pushNotificationService"),
        import("@/services/notificationRepository"),
      ]);
      const token = await getSavedPushToken();
      if (token) await savePushToken(token);
    })().catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, apiSessionEstablished, mfaEnrollmentRequired]);

  // A session check that got no answer (weak signal, server down) is asked
  // again when the app comes back to the front and every half minute, so
  // uploads start once the server can be reached.
  useEffect(() => {
    if (!user || apiSessionEstablished || !shouldUseApi()) return;
    let stopped = false;
    const recheck = () => {
      void validateApiSession().then((check) => {
        if (stopped) return;
        if (check === "valid") {
          setApiSessionEstablished(true);
          if (sessionNeedsMfaSetup()) {
            setMfaEnrollmentRequired(true);
            void AsyncStorage.setItem(MFA_ENROL_KEY, "1").catch(() => undefined);
          }
        }
        else if (check === "ended") void sessionLostRef.current();
      });
    };
    const timer = setInterval(recheck, 30 * 1000);
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") recheck();
    });
    return () => {
      stopped = true;
      clearInterval(timer);
      sub.remove();
    };
  }, [user, apiSessionEstablished]);


  async function logout(options: { discardUnsent?: boolean } = {}): Promise<number> {
    const unsent = options.discardUnsent ? 0 : await countUnsentStaffRecords({ agency: user?.agency, userId: user?.id });
    // Signed in: the user decides what happens to records that never reached the server.
    if (unsent > 0 && user) return unsent;
    // Nobody signed in to ask (the session already ended): they wait for the next sign-in.
    await endSession(unsent > 0);
    return 0;
  }

  /**
   * Ends the session and empties the staff lists held in memory. The staff
   * records in device storage go too, unless `keepRecords` (some could not be
   * uploaded and nobody chose to lose them).
   */
  async function forgetThisPhone() {
    const [{ getSavedPushToken }, { forgetPushToken }] = await Promise.all([
      import("@/services/pushNotificationService"),
      import("@/services/notificationRepository"),
    ]);
    const token = await getSavedPushToken();
    if (token) await forgetPushToken(token);
  }

  async function endSession(keepRecords: boolean, title = "User signed out", detail?: string, previousUser = user) {
    await AsyncStorage.multiRemove(SESSION_KEYS);
    // The phone stops receiving this account's notifications before the
    // session that proves who may remove them is ended.
    void (Platform.OS === "web" ? Promise.resolve() : forgetThisPhone())
      .catch(() => undefined)
      .finally(() => void clearApiSession());
    // Memory first, so nothing still running writes a record back into the
    // storage that is cleared next.
    closeStaffStores();
    setRecords(SEED_RECORDS);
    // Unsent records stay when kept, and another officer's always stay.
    await clearStaffStorage({ keepUnsent: keepRecords, agency: previousUser?.agency, userId: previousUser?.id });
    if (keepRecords && previousUser) {
      // The on-device trail leaves with the records; it is only added to when they stay.
      await createAuditEvent({
        type: "auth.logout",
        title,
        detail: detail ?? `${previousUser.name} signed out.`,
        actor: { id: previousUser.id, name: previousUser.name, agency: previousUser.agency, role: previousUser.role },
        agency: previousUser.agency,
        severity: "info",
      });
    }
    setApiSessionEstablished(false);
    setMfaEnrollmentRequired(false);
    setUser(null);
  }

  /** Ends a session restored at start-up; records not uploaded stay for the next sign-in. */
  async function endSessionKeepingUnsent(previousUser: User, title: string, detail: string) {
    const unsent = await countUnsentStaffRecords({ uploadFirst: false });
    await endSession(unsent > 0, title, detail, previousUser);
  }

  /**
   * A sign-in while someone else was still signed in on this device: the
   * previous user's lists leave first, as they would at sign-out. What they
   * could not upload stays, to be sent when their agency next signs in; no
   * upload is tried here, because the session is already the new user's.
   */
  async function handOver(next: User) {
    if (!user || user.id === next.id) return;
    closeStaffStores();
    await clearStaffStorage({ keepUnsent: true });
  }

  async function addUser(newUser: Omit<User, "id" | "createdAt">, pin: string): Promise<void> {
    const record: UserRecord = {
      pin,
      user: {
        ...newUser,
        id: `u${Date.now()}`,
        createdAt: new Date().toISOString(),
      },
    };
    await persistRecords([...records, record]);
    await createAuditEvent({
      type: "user.created",
      title: "User created",
      detail: `${record.user.name} was created for ${record.user.agency}.`,
      actor: auditActor(user),
      agency: record.user.agency,
      targetId: record.user.id,
      severity: "info",
      metadata: { role: record.user.role, badgeNumber: record.user.badgeNumber },
    });
  }

  async function updateUser(id: string, updates: Partial<Omit<User, "id" | "createdAt">>): Promise<void> {
    const before = records.find((r) => r.user.id === id)?.user;
    const next = records.map((r) => (r.user.id === id ? { ...r, user: { ...r.user, ...updates } } : r));
    await persistRecords(next);
    const after = next.find((r) => r.user.id === id)?.user;
    if (after) {
      await createAuditEvent({
        type: "user.updated",
        title: "User updated",
        detail: `${after.name} was updated.`,
        actor: auditActor(user),
        agency: after.agency,
        targetId: after.id,
        severity: updates.status === "suspended" ? "warning" : "info",
        metadata: {
          changedFields: Object.keys(updates).join(", "),
          previousStatus: before?.status,
          nextStatus: after.status,
        },
      });
    }
    if (user?.id === id) {
      const updated = next.find((r) => r.user.id === id)?.user ?? null;
      if (updated) {
        setUser(updated);
        await AsyncStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(updated));
      }
    }
  }

  async function deleteUser(id: string): Promise<void> {
    const deleted = records.find((r) => r.user.id === id)?.user;
    const next = records.filter((r) => r.user.id !== id);
    await persistRecords(next);
    if (deleted) {
      await createAuditEvent({
        type: "user.deleted",
        title: "User deleted",
        detail: `${deleted.name} was removed from ${deleted.agency}.`,
        actor: auditActor(user),
        agency: deleted.agency,
        targetId: deleted.id,
        severity: "warning",
      });
    }
  }

  async function resetPin(id: string, newPin: string): Promise<void> {
    const next = records.map((r) => (r.user.id === id ? { ...r, pin: newPin } : r));
    await persistRecords(next);
    const changed = next.find((r) => r.user.id === id)?.user;
    if (changed) {
      await createAuditEvent({
        type: "user.pin_reset",
        title: "User PIN reset",
        detail: `PIN reset completed for ${changed.name}.`,
        actor: auditActor(user),
        agency: changed.agency,
        targetId: changed.id,
        severity: "warning",
      });
    }
  }

  function getUserById(id: string): User | undefined {
    return records.find((r) => r.user.id === id)?.user;
  }

  /**
   * Merge backend (API-mode) users into the in-memory store for display/edit.
   * Upserts by badge number — existing local records keep their PIN, id, and
   * contact fields (only display fields update); unknown backend users are added
   * with an empty PIN (display-only). NOT persisted to AsyncStorage, so the
   * offline/local demo store is never polluted by API-mode data.
   */
  function mergeApiUsers(apiUsers: User[]): void {
    if (apiUsers.length === 0) return;
    setRecords((prev) => {
      const next = [...prev];
      for (const u of apiUsers) {
        const idx = next.findIndex(
          (r) => r.user.badgeNumber.toUpperCase() === u.badgeNumber.toUpperCase(),
        );
        if (idx >= 0) {
          next[idx] = {
            ...next[idx],
            user: {
              ...next[idx].user,
              name: u.name, role: u.role, agency: u.agency, status: u.status,
              // The server is the record of contact and posting once it holds any.
              ...(u.email || u.phone || u.sector || u.station
                ? { email: u.email, phone: u.phone, sector: u.sector, station: u.station }
                : {}),
            },
          };
        } else {
          next.push({ pin: "", user: u });
        }
      }
      return next;
    });
  }

  async function ensureAgencyDemoUsers(agency: AgencyDemoSeedInput): Promise<User[]> {
    if (!demoAccountsEnabled()) return [];
    const currentRecords = await readStoredUserRecords(records);
    const agencyId = agency.id;
    const existing = currentRecords.filter((r) => r.user.agency === agencyId);
    if (existing.length > 0) return existing.map((r) => r.user);

    const createdAt = new Date().toISOString();
    const badgePrefix = makeBadgePrefix(agency.badgePrefix || agency.shortName);
    const slug = agencyId.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
    const seedRecords: UserRecord[] = [
      makeAgencyDemoRecord({
        id: `${slug}-officer`,
        name: `${agency.shortName} Field Officer`,
        badgeNumber: `${badgePrefix}-001`,
        email: `officer@${slug}.demo`,
        role: "officer",
        sector: `${agency.fullName} Operations`,
        station: `${agency.shortName} Field Unit`,
        phone: "+234 800 000 1001",
        createdAt,
        agency: agencyId,
      }),
      makeAgencyDemoRecord({
        id: `${slug}-supervisor`,
        name: `${agency.shortName} Supervisor`,
        badgeNumber: `${badgePrefix}-SV`,
        email: `supervisor@${slug}.demo`,
        role: "supervisor",
        sector: `${agency.fullName} Command`,
        station: `${agency.shortName} Area Office`,
        phone: "+234 800 000 1002",
        createdAt,
        agency: agencyId,
      }),
      makeAgencyDemoRecord({
        id: `${slug}-commander`,
        name: `${agency.shortName} Commander`,
        badgeNumber: `${badgePrefix}-CMD`,
        email: `commander@${slug}.demo`,
        role: "commander",
        sector: `${agency.fullName} National Operations`,
        station: `${agency.shortName} Headquarters`,
        phone: "+234 800 000 1003",
        createdAt,
        agency: agencyId,
      }),
    ];

    await persistRecords([...currentRecords, ...seedRecords]);
    await createAuditEvent({
      type: "user.created",
      title: "Agency demo users seeded",
      detail: `Demo users were created for ${agency.shortName}.`,
      actor: auditActor(user),
      agency: agencyId,
      targetId: agencyId,
      severity: "info",
      metadata: {
        count: seedRecords.length,
        badges: seedRecords.map((record) => record.user.badgeNumber).join(", "),
      },
    });
    return seedRecords.map((record) => record.user);
  }

  async function localRequestOtp(badgeNumber: string, email: string): Promise<{ result: OtpResult; code?: string }> {
    // On-device PIN reset only changes the demo accounts' local PINs; anyone
    // else needs the server, which could not be reached.
    if (!demoAccountsEnabled()) return { result: "failed" };
    const entry = records.find((r) => r.user.badgeNumber.toUpperCase() === badgeNumber.toUpperCase());
    if (!entry) return { result: "not_found" };
    if (email && entry.user.email.toLowerCase() !== email.toLowerCase()) return { result: "email_mismatch" };
    const code = String(Math.floor(100000 + Math.random() * 900000));
    await AsyncStorage.setItem(OTP_STORAGE_KEY, JSON.stringify({ badgeNumber: badgeNumber.toUpperCase(), code, expiresAt: Date.now() + OTP_TTL_MS }));
    await AsyncStorage.removeItem(OTP_VERIFIED_KEY);
    return { result: "sent", code };
  }

  async function localVerifyOtp(badgeNumber: string, code: string): Promise<OtpVerifyResult> {
    if (!demoAccountsEnabled()) return "failed";
    const raw = await AsyncStorage.getItem(OTP_STORAGE_KEY);
    if (!raw) return "invalid";
    const otp: PendingOtp = JSON.parse(raw);
    if (otp.badgeNumber !== badgeNumber.toUpperCase()) return "invalid";
    if (Date.now() > otp.expiresAt) {
      await AsyncStorage.removeItem(OTP_STORAGE_KEY);
      return "expired";
    }
    if (otp.code !== code.trim()) return "invalid";
    await AsyncStorage.setItem(OTP_VERIFIED_KEY, badgeNumber.toUpperCase());
    await AsyncStorage.removeItem(OTP_STORAGE_KEY);
    return "ok";
  }

  async function localResetPinWithOtp(badgeNumber: string, newPin: string): Promise<boolean> {
    const verified = await AsyncStorage.getItem(OTP_VERIFIED_KEY);
    if (verified !== badgeNumber.toUpperCase()) return false;
    const entry = records.find((r) => r.user.badgeNumber.toUpperCase() === badgeNumber.toUpperCase());
    if (!entry) return false;
    await resetPin(entry.user.id, newPin);
    await AsyncStorage.removeItem(OTP_VERIFIED_KEY);
    return true;
  }

  // PIN recovery goes to the server; the on-device versions above only serve
  // demo accounts when the server cannot be reached or API mode is off.
  const requestOtp = (badgeNumber: string, email: string) =>
    requestOtpOnApi(badgeNumber, email, { requestOtp: localRequestOtp });
  const verifyOtp = (badgeNumber: string, code: string) =>
    verifyOtpOnApi(badgeNumber, code, { verifyOtp: localVerifyOtp });
  const resetPinWithOtp = (badgeNumber: string, newPin: string) =>
    resetPinOnApi(badgeNumber, newPin, { resetPin: localResetPinWithOtp });

  const allUsers = records.map((r) => r.user);

  return (
    <AuthContext.Provider value={{
      user, isLoading, apiSessionEstablished, login, logout,
      pendingMfa, completeMfaLogin, sendMfaSmsCode, cancelMfa: () => setPendingMfa(null),
      mfaEnrollmentRequired, sessionEnded,
      markMfaEnrolled: () => {
        setMfaEnrollmentRequired(false);
        void AsyncStorage.removeItem(MFA_ENROL_KEY).catch(() => undefined);
      },
      allUsers, addUser, updateUser, deleteUser, resetPin, getUserById,
      mergeApiUsers, ensureAgencyDemoUsers, requestOtp, verifyOtp, resetPinWithOtp,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}

function auditActor(user: User | null): { id?: string; name: string; agency?: AgencyType; role?: UserRole } {
  return user
    ? { id: user.id, name: user.name, agency: user.agency, role: user.role }
    : { name: "System" };
}

/**
 * Build a mobile User from the server's authenticated user payload, for the
 * (rare) case where the server authorizes a login for which no local demo
 * profile exists. Fields the server doesn't carry are left blank; the server
 * remains the source of truth for id / role / agency / status.
 */
function apiUserToUser(
  apiUser: Partial<User> | undefined,
  badgeNumber: string,
  agency?: AgencyType,
): User | null {
  if (!apiUser?.id || !apiUser.role) return null;
  return {
    id: apiUser.id,
    name: apiUser.name ?? badgeNumber.toUpperCase(),
    badgeNumber: apiUser.badgeNumber ?? badgeNumber.toUpperCase(),
    email: apiUser.email ?? "",
    role: apiUser.role,
    sector: apiUser.sector ?? "",
    station: apiUser.station ?? "",
    phone: apiUser.phone ?? "",
    status: apiUser.status ?? "active",
    createdAt: apiUser.createdAt ?? new Date().toISOString(),
    agency: apiUser.agency ?? agency ?? ("frsc" as AgencyType),
  };
}

async function auditAuthBlocked(user: User, reason: "inactive" | "suspended") {
  await createAuditEvent({
    type: "auth.failed_login",
    title: "Blocked login attempt",
    detail: `${user.name} attempted login while ${reason}.`,
    actor: { id: user.id, name: user.name, agency: user.agency, role: user.role },
    agency: user.agency,
    targetId: user.id,
    severity: "warning",
    metadata: { reason },
  });
}

function makeAgencyDemoRecord(user: Omit<User, "status">): UserRecord {
  return {
    pin: "1234",
    user: {
      ...user,
      status: "active",
    },
  };
}

function makeBadgePrefix(value: string) {
  const first = value.split("/")[0]?.trim() || value.trim();
  const normalized = first.toUpperCase().replace(/[^A-Z0-9]+/g, "");
  return normalized || "AGY";
}

async function readStoredUserRecords(fallback: UserRecord[]) {
  const storedUsers = await AsyncStorage.getItem(USERS_STORAGE_KEY);
  if (!storedUsers) return fallback;
  try {
    const parsed: StoredUserRecord[] = JSON.parse(storedUsers);
    const patched: UserRecord[] = parsed.map((r) => ({
      ...r,
      user: normalizeUser({ ...r.user, email: r.user.email ?? "" }),
    }));
    const storedIds = new Set(patched.map((r) => r.user.id));
    const seedsToAdd = SEED_RECORDS.filter((s) => !storedIds.has(s.user.id));
    return [...patched, ...seedsToAdd];
  } catch {
    return fallback;
  }
}
