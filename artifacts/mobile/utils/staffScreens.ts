import type { User } from "@/context/AuthContext";
import { shouldUseApi } from "@/services/apiConfig";

type Rule = (user: User) => boolean;

const anyStaff: Rule = () => true;
const isAdmin: Rule = (user) => user.role === "admin" || user.role === "super_admin";
const leadsAgency: Rule = (user) => user.role === "supervisor" || user.role === "commander";
const agency = (...agencies: string[]): Rule => (user) => agencies.includes(user.agency);

// The agencies whose workspaces link to the shared tools below.
const fieldAgency = agency("frsc", "police", "vio");

/**
 * Who each staff screen outside the agency areas is for, by route name. A
 * screen belongs to the agencies whose workspace links to it; the server
 * applies the same split to the records behind it (an agency reads only its
 * own records, only administrators manage accounts across agencies).
 *
 * Administrators have their own Users and Referrals screens in the admin
 * area, so they are sent there from the ones here.
 */
const STAFF_SCREENS: Record<string, Rule> = {
  // Road safety corps
  report: agency("frsc"),
  "case/[id]": agency("frsc"),
  analytics: agency("frsc"),
  // Police
  "crime/[id]": agency("police"),
  "analytics-police": agency("police"),
  // Vehicle inspection
  "inspection/[id]": agency("vio"),
  "analytics-vio": agency("vio"),
  // A citizen report, for the road safety corps and police staff handling it
  "citizen-report/[reference]": agency("frsc", "police"),
  // Shared tools
  "vehicle-lookup": agency("frsc", "vio"),
  "patrol-log": fieldAgency,
  referrals: (user) => fieldAgency(user) && !isAdmin(user),
  // Managing an agency's officers is for its supervisors and commanders.
  // Only in the offline demonstration build: with a server, accounts are the administrators' (see can()).
  users: (user) => fieldAgency(user) && leadsAgency(user) && !shouldUseApi(),
  "user-form": (user) => isAdmin(user) || (fieldAgency(user) && leadsAgency(user) && !shouldUseApi()),
  // E-certificates of the agency's staff (administrators: every agency; they also switch courses).
  "training-records": (user) => leadsAgency(user) || isAdmin(user),
  // Every member of staff
  "change-pin": anyStaff,
  security: anyStaff,
};

/** Whether this route is a staff screen at all (citizens' screens are not listed). */
export function isStaffScreen(screen: string): boolean {
  return Object.prototype.hasOwnProperty.call(STAFF_SCREENS, screen);
}

/** Whether a signed-in user may open a staff screen. Unlisted screens are open. */
export function mayOpenStaffScreen(screen: string, user: User): boolean {
  return !isStaffScreen(screen) || STAFF_SCREENS[screen](user);
}

export const STAFF_SCREEN_NAMES: readonly string[] = Object.keys(STAFF_SCREENS);
