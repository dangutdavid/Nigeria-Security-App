import { Redirect } from "expo-router";
import React from "react";

import { routeAwayFrom, useAuth } from "@/context/AuthContext";
import { isStaffScreen, mayOpenStaffScreen } from "@/utils/staffScreens";

/**
 * Wraps every screen of the root stack. A staff screen is drawn only for the
 * agency (and rank) it is for; anyone else signed in goes to their own
 * workspace, to the screen of the same name when it has one. Nothing of the
 * screen is drawn first, not even while the saved session is still being read.
 * A signed-out visitor is sent home by the stack's own guard.
 */
export function StaffScreenGate({ screen, children }: { screen: string; children: React.ReactNode }) {
  const { user, isLoading } = useAuth();

  if (!isStaffScreen(screen)) return <>{children}</>;
  if (isLoading || !user) return null;
  if (!mayOpenStaffScreen(screen, user)) return <Redirect href={routeAwayFrom("/", user, screen) as any} />;
  return <>{children}</>;
}
