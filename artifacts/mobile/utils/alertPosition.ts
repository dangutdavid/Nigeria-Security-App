import * as Location from "expo-location";

export interface AlertPosition {
  latitude: number;
  longitude: number;
  accuracy?: number;
}

// How long an emergency alert waits for the phone to find its position.
export const POSITION_WAIT_MS = 8000;

/** The value of the promise, or null when it fails or takes longer than ms. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/**
 * The phone's position for an emergency alert, or null when it cannot be had
 * in time (access refused, no fix indoors, a browser prompt left unanswered).
 * It never waits much longer than ms, so the alert is never stuck on
 * "Sending": a fresh fix is tried first, then the last position the phone knew.
 */
export async function readAlertPosition(ms = POSITION_WAIT_MS): Promise<AlertPosition | null> {
  const started = Date.now();
  const permission = await within(Location.requestForegroundPermissionsAsync(), ms);
  if (permission?.status !== "granted") return null;

  const left = Math.max(ms - (Date.now() - started), 1000);
  const current = await within(
    Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
    left,
  );
  const found = current ?? (await within(Location.getLastKnownPositionAsync(), 1000));
  if (!found) return null;
  const { latitude, longitude, accuracy } = found.coords;
  return { latitude, longitude, accuracy: accuracy ?? undefined };
}
