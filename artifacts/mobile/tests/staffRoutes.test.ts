import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@react-native-async-storage/async-storage", () => ({ default: {} }));
vi.mock("expo-secure-store", () => ({}));
vi.mock("react-native", () => ({ Platform: { OS: "web" }, AppState: { addEventListener: () => ({ remove() {} }) } }));

import { WORKSPACE_SCREENS, routeAwayFrom, routeForUser, type User } from "@/context/AuthContext";
import { STAFF_SCREEN_NAMES, isStaffScreen, mayOpenStaffScreen } from "@/utils/staffScreens";

const APP = path.resolve(__dirname, "../app");

const member = (agency: string, role: User["role"]): User => ({
  id: `${agency}-${role}`, name: "Test", badgeNumber: "T-1", email: "", role, sector: "", station: "",
  phone: "", status: "active", createdAt: "2026-01-01T00:00:00.000Z", agency,
});
const frscOfficer = member("frsc", "officer");
const frscSupervisor = member("frsc", "supervisor");
const policeOfficer = member("police", "officer");
const policeSupervisor = member("police", "supervisor");
const vioOfficer = member("vio", "officer");
const civilDefenceSupervisor = member("civil_defence", "supervisor");
const admin = member("admin", "admin");
const customAgencyOfficer = member("customs", "officer");

describe("routeAwayFrom", () => {
  it("lists exactly the screens each workspace has on disk", () => {
    for (const [group, screens] of Object.entries(WORKSPACE_SCREENS)) {
      const onDisk = fs
        .readdirSync(path.join(APP, group.slice(1)))
        .map((file) => file.replace(/(\.native)?\.tsx$/, ""))
        .filter((name) => name !== "_layout" && name !== "index");
      expect([...new Set(onDisk)].sort(), group).toEqual([...screens].sort());
    }
    const groups = fs.readdirSync(APP).filter((name) => name.startsWith("("));
    expect(groups.map((name) => `/${name}`).sort()).toEqual(Object.keys(WORKSPACE_SCREENS).sort());
  });

  it("keeps a user on the same-named screen of their own workspace", () => {
    // A reload of /map or /profile opens the admin area's screen first.
    expect(routeAwayFrom("/(admin)", frscOfficer, "map")).toBe("/(tabs)/map");
    expect(routeAwayFrom("/(admin)", frscOfficer, "profile")).toBe("/(tabs)/profile");
    expect(routeAwayFrom("/(admin)", policeSupervisor, "map")).toBe("/(police)/map");
    expect(routeAwayFrom("/(admin)", vioOfficer, "profile")).toBe("/(vio)/profile");
    expect(routeAwayFrom("/(admin)", civilDefenceSupervisor, "incidents")).toBe("/(civil-defence)/incidents");
    expect(routeAwayFrom("/(civil-defence)", frscOfficer, "alerts")).toBe("/(tabs)/alerts");
    expect(routeAwayFrom("/(tabs)", admin, "map")).toBe("/(admin)/map");
  });

  it("falls back to the workspace home when it has no screen of that name", () => {
    expect(routeAwayFrom("/(admin)", frscOfficer, "users")).toBe("/(tabs)");
    expect(routeAwayFrom("/(admin)", policeSupervisor, "incidents")).toBe("/(police)");
    expect(routeAwayFrom("/(police)", frscOfficer, "crime-reports")).toBe("/(tabs)");
    expect(routeAwayFrom("/(police)", frscOfficer)).toBe("/(tabs)");
    expect(routeAwayFrom("/(tabs)", customAgencyOfficer, "map")).toBe("/agency-workspace");
  });

  it("never names the area the user is being sent away from", () => {
    const users = [frscOfficer, policeOfficer, vioOfficer, civilDefenceSupervisor, admin, customAgencyOfficer];
    for (const group of Object.keys(WORKSPACE_SCREENS)) {
      for (const user of users) {
        for (const screen of [undefined, ...WORKSPACE_SCREENS[group]]) {
          const target = routeAwayFrom(group, user, screen);
          if (routeForUser(user) === group) expect(target).toBe("/unauthorized");
          else expect(target.startsWith(group), `${group} ${user.agency} ${screen}`).toBe(false);
        }
      }
    }
  });

  it("sends an administrator from the agencies' Users and Referrals screens to the admin ones", () => {
    expect(routeAwayFrom("/", admin, "users")).toBe("/(admin)/users");
    expect(routeAwayFrom("/", admin, "referrals")).toBe("/(admin)/referrals");
    expect(routeAwayFrom("/", policeOfficer, "analytics")).toBe("/(police)");
  });
});

describe("staff screens outside the agency areas", () => {
  it("has a rule for every screen the root layout marks as staff-only", () => {
    const layout = fs.readFileSync(path.join(APP, "_layout.tsx"), "utf8");
    const guarded = layout.slice(layout.indexOf("<Stack.Protected"), layout.indexOf("</Stack.Protected>"));
    const names = [...guarded.matchAll(/name="([^"]+)"/g)].map((match) => match[1]);
    expect(names.length).toBeGreaterThan(0);
    expect(names.sort()).toEqual([...STAFF_SCREEN_NAMES].sort());
  });

  const allowed = (user: User) => STAFF_SCREEN_NAMES.filter((screen) => mayOpenStaffScreen(screen, user)).sort();
  const everyone = ["change-pin", "security"];

  it("opens each agency's own screens to it and nobody else's", () => {
    expect(allowed(frscOfficer)).toEqual(
      [...everyone, "report", "case/[id]", "citizen-report/[reference]", "analytics", "vehicle-lookup", "patrol-log", "referrals"].sort(),
    );
    expect(allowed(policeOfficer)).toEqual(
      [...everyone, "crime/[id]", "citizen-report/[reference]", "analytics-police", "patrol-log", "referrals"].sort(),
    );
    expect(allowed(vioOfficer)).toEqual(
      [...everyone, "inspection/[id]", "analytics-vio", "vehicle-lookup", "patrol-log", "referrals"].sort(),
    );
  });

  it("opens officer management to supervisors and commanders only", () => {
    for (const screen of ["users", "user-form"]) {
      expect(mayOpenStaffScreen(screen, frscOfficer), screen).toBe(false);
      expect(mayOpenStaffScreen(screen, frscSupervisor), screen).toBe(true);
      expect(mayOpenStaffScreen(screen, member("vio", "commander")), screen).toBe(true);
      expect(mayOpenStaffScreen(screen, policeSupervisor), screen).toBe(true);
    }
  });

  it("offers agency leads no account management when a server holds the accounts", () => {
    process.env.EXPO_PUBLIC_USE_API = "true";
    process.env.EXPO_PUBLIC_API_BASE_URL = "https://api.example.test";
    try {
      for (const screen of ["users", "user-form"]) {
        expect(mayOpenStaffScreen(screen, frscSupervisor), screen).toBe(false);
        expect(mayOpenStaffScreen(screen, member("vio", "commander")), screen).toBe(false);
      }
      expect(mayOpenStaffScreen("user-form", admin)).toBe(true);
    } finally {
      delete process.env.EXPO_PUBLIC_USE_API;
      delete process.env.EXPO_PUBLIC_API_BASE_URL;
    }
  });

  it("gives administrators the account form and the screens for all staff, nothing of an agency's", () => {
    expect(allowed(admin)).toEqual([...everyone, "training-records", "user-form"].sort());
    expect(allowed(member("admin", "super_admin"))).toEqual([...everyone, "training-records", "user-form"].sort());
  });

  it("leaves agencies without these tools with the screens for all staff", () => {
    // Training records are the one exception: every agency's leads see their own staff's certificates.
    expect(allowed(civilDefenceSupervisor)).toEqual([...everyone, "training-records"].sort());
    expect(allowed(customAgencyOfficer)).toEqual(everyone);
  });

  it("opens training records to agency leads and administrators, not to officers", () => {
    expect(mayOpenStaffScreen("training-records", frscOfficer)).toBe(false);
    expect(mayOpenStaffScreen("training-records", policeOfficer)).toBe(false);
    expect(mayOpenStaffScreen("training-records", frscSupervisor)).toBe(true);
    expect(mayOpenStaffScreen("training-records", policeSupervisor)).toBe(true);
    expect(mayOpenStaffScreen("training-records", admin)).toBe(true);
  });

  it("does not touch screens that are not staff screens", () => {
    for (const screen of ["index", "login", "report-incident", "track-report", "(tabs)", "emergency"]) {
      expect(isStaffScreen(screen), screen).toBe(false);
      expect(mayOpenStaffScreen(screen, policeOfficer), screen).toBe(true);
    }
  });
});
