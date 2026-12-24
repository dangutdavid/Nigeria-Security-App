import { Linking } from "react-native";

/**
 * Start a phone call. Returns false when the phone could not open the dialler.
 *
 * Linking.canOpenURL is not asked first: on Android 11 and later it answers
 * false for "tel:" unless the app declares that scheme, even though the
 * dialler opens fine. Opening the link and catching a failure works everywhere.
 */
export async function dial(number: string): Promise<boolean> {
  const url = `tel:${number.replace(/[^+\d]/g, "")}`;
  try {
    await Linking.openURL(url);
    return true;
  } catch {
    return false;
  }
}
