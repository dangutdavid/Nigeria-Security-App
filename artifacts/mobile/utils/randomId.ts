import { Platform } from "react-native";

/**
 * A report's client id is the only proof that a later request (attaching a
 * photo, asking for an export or erasure) comes from the device that filed it,
 * so it has to be unguessable: 128 bits from the system's secure source.
 */
function secureBytes(count: number): Uint8Array | null {
  try {
    if (Platform.OS === "web") return globalThis.crypto.getRandomValues(new Uint8Array(count));
    // Loaded here, not at the top of the file: an installed app built before
    // this module was added does not contain it, and must keep working when it
    // receives this code as an update.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return (require("expo-crypto") as typeof import("expo-crypto")).getRandomBytes(count);
  } catch {
    return null;
  }
}

export function randomId(prefix: string): string {
  const bytes = secureBytes(16);
  const random = bytes
    ? Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
    : // Older installs only: weaker, but never absent.
      Array.from({ length: 4 }, () => Math.random().toString(36).slice(2, 10)).join("");
  return `${prefix}-${random}`;
}
