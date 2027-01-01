import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => new Map<string, string>());

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void storage.set(key, value),
    removeItem: async (key: string) => void storage.delete(key),
    multiRemove: async (keys: string[]) => keys.forEach((key) => storage.delete(key)),
  },
}));

import {
  STAFF_STORAGE_KEYS,
  clearStaffStorage,
  closeStaffStores,
  countUnsentStaffRecords,
  pendingUploadsKey,
  registerStaffStore,
} from "@/services/staffData";

const NOTIFICATIONS_KEY = "@security_notifications_v1";

/** What stays on the device at sign-out, and why. */
const KEPT_STORAGE_KEYS = {
  // A citizen's own data: kept without an account, so it has no session to end with.
  "@citizen_incident_reports_v1": "citizen",
  // Reports a citizen has written that are still waiting to be sent.
  "@citizen_reports_waiting_v1": "citizen",
  "@frsc_theft_reports_v1": "citizen",
  "@renewal_reminders_v1": "citizen",
  "@my_report_keys_v1": "citizen",
  // E-certificates a citizen earned on this phone (staff ones stay on the server).
  "@training_certificates_v1": "citizen",
  // How this device is set up.
  "@frsc_theme_preference": "preference",
  "@frsc_selected_agency": "preference",
  "@security_agency_registry_v1": "preference",
  "@security_notification_preferences_v1": "preference",
  "@security_push_token_v1": "preference",
  // The session itself: sign-out removes these separately (AuthContext, authRepository).
  "@frsc_auth_user": "session",
  "@frsc_pending_otp": "session",
  "@frsc_otp_verified": "session",
  "@security_logout_pending": "session",
  "@security_mfa_enrollment_required": "session",
  "@security_last_active_at": "session",
} as const;

const set = (key: string, value: unknown) => storage.set(key, JSON.stringify(value));

beforeEach(() => storage.clear());

describe("clearStaffStorage", () => {
  it("removes every staff key and leaves citizen data, preferences and the session keys alone", async () => {
    for (const key of STAFF_STORAGE_KEYS) set(key, [{ id: "staff record" }]);
    for (const key of Object.keys(KEPT_STORAGE_KEYS)) set(key, "kept");

    await clearStaffStorage();

    expect([...storage.keys()].sort()).toEqual(Object.keys(KEPT_STORAGE_KEYS).sort());
  });

  it("keeps unsent records, and only those, when asked to", async () => {
    set("@frsc_incidents_v2", [{ id: "INC-1" }, { id: "INC-2" }]);
    set(pendingUploadsKey("incident"), { "INC-2": { op: "save", by: "frsc" } });
    set("@frsc_patrol_sessions", [{ id: "P1", logSent: true }, { id: "P2", logSent: false }]);
    set("@frsc_users", [{ id: "u1" }]);

    await clearStaffStorage({ keepUnsent: true, agency: "frsc" });

    expect(JSON.parse(storage.get("@frsc_incidents_v2")!)).toEqual([{ id: "INC-2" }]);
    expect(JSON.parse(storage.get(pendingUploadsKey("incident"))!)).toEqual({ "INC-2": { op: "save", by: "frsc" } });
    expect(JSON.parse(storage.get("@frsc_patrol_sessions")!)).toEqual([{ id: "P2", logSent: false }]);
    expect(storage.has("@frsc_users")).toBe(false);
  });

  it("never discards another agency's unsent records when one officer discards theirs", async () => {
    set("@frsc_incidents_v2", [{ id: "INC-1" }]);
    set(pendingUploadsKey("incident"), { "INC-1": { op: "save", by: "frsc" } });
    set("@npf_crime_reports_v1", [{ id: "cr-1" }]);
    set(pendingUploadsKey("crime_report"), { "cr-1": { op: "save", by: "police" } });
    set("@frsc_patrol_sessions", [{ id: "P2", officerId: "frsc-officer", logSent: false }]);

    await clearStaffStorage({ keepUnsent: false, agency: "police", userId: "police-officer" });

    expect(JSON.parse(storage.get("@frsc_incidents_v2")!)).toEqual([{ id: "INC-1" }]);
    expect(storage.has(pendingUploadsKey("incident"))).toBe(true);
    expect(storage.has("@frsc_patrol_sessions")).toBe(true);
    expect(storage.has("@npf_crime_reports_v1")).toBe(false);
    expect(storage.has(pendingUploadsKey("crime_report"))).toBe(false);
  });

  it("covers the lists, the upload queues and the officer's traces", () => {
    expect(STAFF_STORAGE_KEYS).toEqual(
      expect.arrayContaining([
        "@frsc_incidents_v2",
        "@frsc_incidents_v2_reset",
        "@npf_crime_reports_v1",
        "@vio_inspections_v1",
        "@shared_referrals_v1",
        "@frsc_patrol_sessions",
        "@frsc_active_patrol",
        "@frsc_users",
        "@security_audit_events_v1",
        "@frsc_recent_plates",
        "@frsc_dismissed_alerts",
        "@frsc_read_alerts",
        "@agency_records_pending_incident",
        "@agency_records_pending_crime_report",
        "@agency_records_pending_inspection",
        "@agency_records_pending_referral",
      ]),
    );
  });

  it("keeps a citizen's notifications and drops the ones addressed to staff", async () => {
    set(NOTIFICATIONS_KEY, [
      { id: "1", audience: "citizen", title: "Report submitted" },
      { id: "2", audience: "agency", agency: "frsc", title: "New citizen report" },
      { id: "3", audience: "admin", title: "Agency updated" },
      { id: "4", audience: "user", userId: "u1", title: "Case assigned" },
    ]);

    await clearStaffStorage();

    expect(JSON.parse(storage.get(NOTIFICATIONS_KEY) ?? "null")).toEqual([
      { id: "1", audience: "citizen", title: "Report submitted" },
    ]);
  });

  it("leaves no notification key behind when every notification was for staff", async () => {
    set(NOTIFICATIONS_KEY, [{ id: "2", audience: "agency", agency: "police", title: "New citizen report" }]);
    await clearStaffStorage();
    expect(storage.has(NOTIFICATIONS_KEY)).toBe(false);
  });
});

describe("countUnsentStaffRecords", () => {
  it("is zero when everything has been uploaded", async () => {
    set("@frsc_incidents_v2", [{ id: "INC-1", pendingSync: false }]);
    set(pendingUploadsKey("incident"), {});
    set("@frsc_patrol_sessions", [{ id: "P1", serverSessionId: "srv-1" }]);
    expect(await countUnsentStaffRecords()).toBe(0);
  });

  it("counts every change waiting in the upload queues, refused ones included", async () => {
    set(pendingUploadsKey("incident"), { "INC-1": "save", "INC-9": "delete", "INC-5": { op: "save", problem: "refused", refusedAt: 1 } });
    set(pendingUploadsKey("crime_report"), { "cr-1": "save" });
    set(pendingUploadsKey("inspection"), { "ins-1": "save" });
    set(pendingUploadsKey("referral"), { "ref-1": "save" });
    expect(await countUnsentStaffRecords()).toBe(6);
  });

  it("counts a patrol in progress and ended patrols whose log has not reached the server", async () => {
    set("@frsc_active_patrol", { id: "P3", status: "on_duty" });
    set("@frsc_patrol_sessions", [
      { id: "P1", serverSessionId: "srv-1" },
      { id: "P2" },
      { id: "P4", serverSessionId: "srv-4", logSent: false },
      { id: "P5", logSent: true },
    ]);
    expect(await countUnsentStaffRecords()).toBe(3);
  });

  it("counts only the records of the person signing out", async () => {
    // An FRSC officer left these when signing out with records kept.
    set(pendingUploadsKey("incident"), { "INC-1": { op: "save", by: "frsc" } });
    set("@frsc_patrol_sessions", [{ id: "P2", officerId: "frsc-officer", logSent: false }]);
    // A police officer's own change.
    set(pendingUploadsKey("crime_report"), { "cr-1": { op: "save", by: "police" } });
    expect(await countUnsentStaffRecords({ agency: "police", userId: "police-officer" })).toBe(1);
    expect(await countUnsentStaffRecords({ agency: "frsc", userId: "frsc-officer" })).toBe(2);
  });

  it("tries to upload before counting, so only what could not be sent remains", async () => {
    set(pendingUploadsKey("crime_report"), { "cr-1": "save" });
    const unregister = registerStaffStore({
      flush: async () => void set(pendingUploadsKey("crime_report"), {}),
      clear: () => {},
    });
    expect(await countUnsentStaffRecords()).toBe(0);
    unregister();
  });

  it("still counts when an upload attempt fails, and can skip the attempt", async () => {
    set(pendingUploadsKey("crime_report"), { "cr-1": "save" });
    const flush = vi.fn(async () => {
      throw new Error("offline");
    });
    const unregister = registerStaffStore({ flush, clear: () => {} });

    expect(await countUnsentStaffRecords()).toBe(1);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(await countUnsentStaffRecords({ uploadFirst: false })).toBe(1);
    expect(flush).toHaveBeenCalledTimes(1);
    unregister();
  });

  it("does not trip over unreadable storage", async () => {
    storage.set("@frsc_incidents_v2", "{not json");
    storage.set("@frsc_patrol_sessions", "null");
    expect(await countUnsentStaffRecords()).toBe(0);
  });
});

describe("closeStaffStores", () => {
  it("empties every registered list, and only those still registered", () => {
    const incidents = { clear: vi.fn() };
    const patrols = { clear: vi.fn() };
    const unregisterIncidents = registerStaffStore(incidents);
    const unregisterPatrols = registerStaffStore(patrols);
    unregisterPatrols();

    closeStaffStores();

    expect(incidents.clear).toHaveBeenCalledTimes(1);
    expect(patrols.clear).not.toHaveBeenCalled();
    unregisterIncidents();
  });
});

describe("storage keys in the source", () => {
  // Every key the app stores under must be listed as staff data (removed at
  // sign-out) or as kept, so a new one cannot slip past the sign-out clean-up.
  it("are all classified", () => {
    const root = path.resolve(__dirname, "..");
    const found = new Map<string, string>();
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(entry.name)) {
          const source = fs.readFileSync(full, "utf8");
          // "@some_key" as a whole string, or the start of a template: `@some_key_${...}`.
          for (const match of source.matchAll(/["'`](@[a-z][a-z0-9_]*)(?=["'`]|\$\{)/g)) {
            found.set(match[1], path.relative(root, full));
          }
        }
      }
    };
    for (const dir of ["app", "components", "context", "hooks", "services", "utils", "lib"]) walk(path.join(root, dir));

    const classified = [...STAFF_STORAGE_KEYS, ...Object.keys(KEPT_STORAGE_KEYS), NOTIFICATIONS_KEY];
    const unclassified = [...found].filter(([key]) => !classified.some((known) => known === key || (key.endsWith("_") && known.startsWith(key))));

    expect(found.size).toBeGreaterThan(15);
    expect(unclassified).toEqual([]);
  });
});
