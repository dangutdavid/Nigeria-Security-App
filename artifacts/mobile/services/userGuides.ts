import { Linking, Platform } from "react-native";

import type { User } from "@/context/AuthContext";
import { mobileApiFetch } from "@/services/apiClient";
import { shouldUseApi } from "@/services/apiConfig";
import { absoluteApiUrl } from "@/services/trainingApi";
import { notify } from "@/utils/confirm";

/**
 * The user guide for each group of users, as a PDF from the server. Each guide
 * holds only what its readers need; the server opens a staff guide only for
 * staff of that agency (administrators: all of them).
 */
export type GuideId = "citizen" | "frsc" | "npf" | "admin";

export const GUIDE_TITLES: Record<GuideId, string> = {
  citizen: "Citizen Guide",
  frsc: "FRSC Staff Guide",
  npf: "Police Staff Guide",
  admin: "Administrator Guide",
};

/** The guide for this person: signed out, the public one. Null for an agency without its own guide. */
export function guideFor(user: Pick<User, "role" | "agency"> | null | undefined): GuideId | null {
  if (!user) return "citizen";
  if (user.role === "admin" || user.role === "super_admin") return "admin";
  if (user.agency === "frsc") return "frsc";
  if (user.agency === "police") return "npf";
  return null;
}

/** Fetches a download link (signed for staff guides) and opens it. */
export async function downloadGuide(id: GuideId): Promise<void> {
  if (!shouldUseApi()) {
    notify("Guide not available", "Downloading the user guide needs a connection to the server.");
    return;
  }
  const answer = await mobileApiFetch<{ path: string }>({ path: `/guides/${id}/link`, requireAuth: id !== "citizen" });
  const url = answer.ok ? absoluteApiUrl(answer.data.path) : null;
  if (!url) {
    notify("Guide not available", answer.ok ? "The guide could not be opened." : answer.error);
    return;
  }
  if (Platform.OS === "web") window.open(url, "_blank", "noopener");
  else await Linking.openURL(url).catch(() => notify("Guide not available", "The file could not be opened on this phone."));
}
