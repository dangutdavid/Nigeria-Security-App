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
 * the user choosing so, and never by someone else's sign-out. See
 * countUnsentStaffRecords and clearStaffStorage.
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

/** Where each kind of record is listed on the device. */
const RECORD_LIST_KEYS: Record<AgencyRecordKind, string> = {
  incident: INCIDENTS_KEY,
  crime_report: "@npf_crime_reports_v1",
  inspection: "@vio_inspections_v1",
  referral: "@shared_referrals_v1",
};

/** What the sign-out rules need to know about a patrol on this device. */
export interface PatrolOnDevice {
  officerId?: string;
  serverSessionId?: string;
  /** True once the server has the ended patrol and its log; false while not. */
  logSent?: boolean;
}

/**
 * Whether an ended patrol still has something to send. Patrols ended before
 * logSent existed count as sent when the server had their start (their end
 * was sent then, once).
 */
export function patrolLogUnsent(patrol: PatrolOnDevice): boolean {
  if (patrol.logSent !== undefined) return !patrol.logSent;
  return !patrol.serverSessionId;
}

/** Whose records a sign-out is about: the agency and id of the person signing out. */
export interface StaffOwner {
  agency?: string;
  userId?: string;
}

/**
 * Whether a waiting change belongs to `owner`. Changes saved before the
 * agency was noted belong to anyone (they are counted, and kept, for all).
 */
function ownsChange(entry: unknown, owner: StaffOwner): boolean {
  if (!owner.agency) return true;
  const by = entry && typeof entry === "object" ? (entry as { by?: unknown }).by : undefined;
  return typeof by !== "string" || by === owner.agency;
}

function ownsPatrol(patrol: PatrolOnDevice, owner: StaffOwner): boolean {
  return !owner.userId || !patrol.officerId || patrol.officerId === owner.userId;
}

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
 *  - records added, changed or deleted whose upload has not been confirmed
 *    (including ones the server refused);
 *  - a patrol in progress (it is sent when the officer ends duty) and ended
 *    patrols whose log has not reached the server.
 * With `agency` and `userId`, only that person's records are counted: what
 * an earlier officer of another agency left waiting is theirs, not this one's.
 */
export async function countUnsentStaffRecords({
  uploadFirst = true,
  agency,
  userId,
}: { uploadFirst?: boolean } & StaffOwner = {}): Promise<number> {
  if (uploadFirst) await Promise.all([...stores].map((store) => store.flush?.().catch(() => undefined)));
  const owner = { agency, userId };

  let records = 0;
  for (const kind of RECORD_KINDS) {
    const waiting = await readJson<Record<string, unknown>>(pendingUploadsKey(kind), {});
    records += Object.values(waiting ?? {}).filter((entry) => ownsChange(entry, owner)).length;
  }

  const sessions = await readJson<PatrolOnDevice[]>(PATROL_SESSIONS_KEY, []);
  const patrols = Array.isArray(sessions)
    ? sessions.filter((session) => session && patrolLogUnsent(session) && ownsPatrol(session, owner)).length
    : 0;
  const active = await readJson<PatrolOnDevice | null>(ACTIVE_PATROL_KEY, null);
  const onPatrol = active && ownsPatrol(active, owner) ? 1 : 0;

  return records + patrols + onPatrol;
}

/**
 * Empty every staff list held in memory and stop their uploads. Synchronous,
 * and called before the storage is cleared, so nothing still running can write
 * a record back afterwards.
 */
export function closeStaffStores(): void {
  for (const store of stores) store.clear();
}

/**
 * Remove staff records from device storage; citizen data and preferences stay.
 *
 * Records that have not reached the server stay, with their place in the
 * upload queue, when `keepUnsent` is set (nobody chose to lose them), and
 * always when they belong to someone other than `owner` (an earlier officer of
 * another agency left them). Everything else goes, so the next person to sign
 * in sees none of this officer's cases.
 */
export async function clearStaffStorage({
  keepUnsent = false,
  agency,
  userId,
}: { keepUnsent?: boolean } & StaffOwner = {}): Promise<void> {
  const owner = { agency, userId };
  const leave = (mine: boolean) => keepUnsent || !mine;
  // Read what stays before anything is removed.
  const kept = new Map<string, string>();
  for (const kind of RECORD_KINDS) {
    const waiting = await readJson<Record<string, unknown>>(pendingUploadsKey(kind), {});
    const stays = Object.entries(waiting ?? {}).filter(([, entry]) => leave(ownsChange(entry, owner)));
    if (stays.length === 0) continue;
    kept.set(pendingUploadsKey(kind), JSON.stringify(Object.fromEntries(stays)));
    const ids = new Set(stays.map(([id]) => id));
    const list = await readJson<{ id?: string }[]>(RECORD_LIST_KEYS[kind], []);
    const unsentRecords = Array.isArray(list) ? list.filter((item) => item && ids.has(item.id ?? "")) : [];
    if (unsentRecords.length > 0) kept.set(RECORD_LIST_KEYS[kind], JSON.stringify(unsentRecords));
  }
  const sessions = await readJson<PatrolOnDevice[]>(PATROL_SESSIONS_KEY, []);
  const unsentPatrols = Array.isArray(sessions)
    ? sessions.filter((session) => session && patrolLogUnsent(session) && leave(ownsPatrol(session, owner)))
    : [];
  if (unsentPatrols.length > 0) kept.set(PATROL_SESSIONS_KEY, JSON.stringify(unsentPatrols));
  const active = await readJson<PatrolOnDevice | null>(ACTIVE_PATROL_KEY, null);
  if (active && leave(ownsPatrol(active, owner))) kept.set(ACTIVE_PATROL_KEY, JSON.stringify(active));

  await AsyncStorage.multiRemove([...STAFF_STORAGE_KEYS]);
  for (const [key, value] of kept) await AsyncStorage.setItem(key, value);
  await removeStaffNotifications();
}
