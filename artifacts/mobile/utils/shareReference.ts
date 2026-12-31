import * as Clipboard from "expo-clipboard";
import { Platform, Share } from "react-native";
import { notify } from "@/utils/confirm";

/**
 * The web address of Track Report for one reference, or null when this build
 * does not know a public web address (then the message names the app instead).
 * On the web it is this page's own origin; a native build takes
 * EXPO_PUBLIC_WEB_ORIGIN when the build sets it.
 */
export function trackReportLink(reference: string): string | null {
  const origin =
    Platform.OS === "web" && typeof window !== "undefined"
      ? window.location.origin
      : process.env.EXPO_PUBLIC_WEB_ORIGIN?.replace(/\/+$/, "");
  if (!origin) return null;
  return `${origin}/track-report?ref=${encodeURIComponent(reference)}`;
}

export function referenceMessage(reference: string): string {
  const link = trackReportLink(reference);
  return link
    ? `My report reference is ${reference}. Check its progress here: ${link}`
    : `My report reference is ${reference}. Check its progress in Track Report in the Safety & Security app.`;
}

/** Opens the phone's share sheet; where sharing is unavailable, copies the message. */
export async function shareReference(reference: string): Promise<void> {
  const message = referenceMessage(reference);
  try {
    await Share.share({ message });
  } catch (failure) {
    // Closing the browser's share sheet is a choice, not a failure.
    if ((failure as { name?: string } | null)?.name === "AbortError") return;
    await Clipboard.setStringAsync(message).catch(() => undefined);
    notify("Reference copied", "Sharing is not available here, so the message was copied. Paste it where you need it.");
  }
}
