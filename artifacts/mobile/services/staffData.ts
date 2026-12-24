import AsyncStorage from "@react-native-async-storage/async-storage";

import type { AgencyRecordKind } from "@/services/agencyRecordRepository";
import { removeStaffNotifications } from "@/services/notificationService";

/**
 * What the staff screens keep on this device, and how it leaves at sign-out.
 *
 * A shared computer or a handed-over phone must not show the next person the
 * previous officer's cases, so at sign-out staff records are removed from
 * device storage and from memory. What a citizen keeps without an account
 * (their report references, renewal reminders, the public stolen-vehicle
 * list) and device preferences (theme, chosen agency, notification settings,
 * push token) are not listed here and stay.
 *
 * One exception protects the officer's work: a record that exists only on
 * this device, because it has not been uploaded yet, is never removed without
 * the user choosing so. See countUnsentStaffRecords.
 */

const RECORD_KINDS = Object.keys({
  incident: true,
  crime_report: true,
  inspection: true,
  referral: true,
} satisfies Record<AgencyRecordKind, true>) as AgencyRecordKind[];

/** Where the changes of one kind that still wait for upload are remembered. */
export function pendingUploadsKey(kind: AgencyRecordKind): string {
  return `@agency_records_pending_${kind}`;
}

const INCIDENTS_KEY = "@frsc_incidents_v2";
const PATROL_SESSIONS_KEY = "@frsc_patrol_sessions";
const ACTIVE_PATROL_KEY = "@frsc_active_patrol";

/** Device storage that holds staff records. tests/staffData.test.ts checks no key is missed. */
export const STAFF_STORAGE_KEYS: readonly string[] = [
  INCIDENTS_KEY,
  "@frsc_incidents_v2_reset",
  "@npf_crime_reports_v1",
  "@vio_inspections_v1",
  "@shared_referrals_v1",
  ...RECORD_KINDS.map(pendingUploadsKey),
  PATROL_SESSIONS_KEY,
  ACTIVE_PATROL_KEY,
  // Officers' names, contact details and demo PINs.
  "@frsc_users",
  // The on-device activity trail names officers and report references.
  "@security_audit_events_v1",
  "@frsc_recent_plates",
  "@frsc_dismissed_alerts",
  "@frsc_read_alerts",
];

/** A list of staff records held in memory while someone is signed in. */
export interface StaffStore {
  /** Try once more to upload what is still waiting. */
  flush?: () => Promise<void>;
  /** Forget everything held in memory, at once. */
  clear: () => void;
}

const stores = new Set<StaffStore>();

/** Returns the function that takes the store off the list again. */
export function registerStaffStore(store: StaffStore): () => void {
  stores.add(store);
  return () => {
    stores.delete(store);
  };
}

async function readJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * How many records exist only on this device. Everything waiting is offered
 * to the server once more first, so the answer is what could not be sent:
 *  - records added, changed or deleted whose upload has not been confirmed;
 *  - incidents still queued from a time without network;
 *  - a patrol in progress (it is sent when the officer ends duty) and ended
 *    patrols whose start never reached the server.
 */
export async function countUnsentStaffRecords({ uploadFirst = true } = {}): Promise<number> {
  if (uploadFirst) await Promise.all([...stores].map((store) => store.flush?.().catch(() => undefined)));

  const records = new Set<string>();
  for (const kind of RECORD_KINDS) {
    const waiting = await readJson<Record<string, unknown>>(pendingUploadsKey(kind), {});
    for (const id of Object.keys(waiting ?? {})) records.add(`${kind}:${id}`);
  }
  const incidents = await readJson<{ id: string; pendingSync?: boolean }[]>(INCIDENTS_KEY, []);
  if (Array.isArray(incidents)) {
    for (const incident of incidents) if (incident?.pendingSync) records.add(`incident:${incident.id}`);
  }

  const sessions = await readJson<{ serverSessionId?: string }[]>(PATROL_SESSIONS_KEY, []);
  const patrols = Array.isArray(sessions) ? sessions.filter((session) => !session?.serverSessionId).length : 0;
  const onPatrol = (await readJson<unknown>(ACTIVE_PATROL_KEY, null)) ? 1 : 0;

  return records.size + patrols + onPatrol;
}

/**
 * Empty every staff list held in memory and stop their uploads. Synchronous,
 * and called before the storage is cleared, so nothing still running can write
 * a record back afterwards.
 */
export function closeStaffStores(): void {
  for (const store of stores) store.clear();
}

/** Remove staff records from device storage; citizen data and preferences stay. */
export async function clearStaffStorage(): Promise<void> {
  await AsyncStorage.multiRemove([...STAFF_STORAGE_KEYS]);
  await removeStaffNotifications();
}
