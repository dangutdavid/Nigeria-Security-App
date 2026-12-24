import { Redirect } from "expo-router";
import React from "react";

import { routeAwayFrom, useAuth } from "@/context/AuthContext";
import { isStaffScreen, mayOpenStaffScreen } from "@/utils/staffScreens";

/**
 * Wraps every screen of the root stack. A staff screen is drawn only for the
 * agency (and rank) it is for; anyone else signed in goes to their own
 * workspace, to the screen of the same name when it has one. Nothing of the
 * screen is drawn first, not even while the saved session is still being read.
 * A signed-out visitor is sent home by the stack's own guard. A session that
 * may only set up two-step verification is kept on that screen.
 */
/** What an enrol-only session may still open; the server refuses it everything else. */
const OPEN_DURING_MFA_SETUP = new Set(["security", "logout", "emergency", "privacy", "+not-found"]);

export function StaffScreenGate({ screen, children }: { screen: string; children: React.ReactNode }) {
  const { user, isLoading, mfaEnrollmentRequired } = useAuth();

  // A role that needs two-step verification sets it up before anything else.
  if (user && mfaEnrollmentRequired && !OPEN_DURING_MFA_SETUP.has(screen)) return <Redirect href={"/security" as any} />;
  if (!isStaffScreen(screen)) return <>{children}</>;
  if (isLoading || !user) return null;
  if (!mayOpenStaffScreen(screen, user)) return <Redirect href={routeAwayFrom("/", user, screen) as any} />;
  return <>{children}</>;
}
