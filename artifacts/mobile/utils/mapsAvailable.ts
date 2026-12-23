import { Platform } from "react-native";

/**
 * Android draws its map with Google Maps, which crashes the app when no API
 * key is built in. iOS uses Apple Maps and needs none. Screens check this and
 * show their list view instead of a map when it is false.
 */
export const nativeMapAvailable =
  Platform.OS !== "android" || Boolean(process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY);
