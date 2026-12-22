import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

/**
 * Renewal reminders for a citizen's own papers (driver's licence, vehicle
 * licence, roadworthiness, insurance). Everything stays on the phone: nothing
 * here is sent to the server.
 */
export const RENEWAL_KINDS = [
  "Driver's licence",
  "Vehicle licence",
  "Roadworthiness certificate",
  "Motor insurance",
  "Other",
] as const;
export type RenewalKind = (typeof RENEWAL_KINDS)[number];

export interface Renewal {
  id: string;
  kind: RenewalKind;
  /** Free text the owner adds to tell papers apart, such as a plate number. */
  note: string;
  /** Expiry day as YYYY-MM-DD. */
  expiry: string;
  notificationIds: string[];
}

const KEY = "@renewal_reminders_v1";
const DAY_MS = 86_400_000;
/** Days before expiry on which the phone reminds the owner (0 = the day itself). */
const REMIND_DAYS_BEFORE = [30, 7, 0];

/** Read a date typed as DD/MM/YYYY. Returns YYYY-MM-DD, or null if it is not a real date. */
export function parseExpiry(input: string): string | null {
  const m = /^\s*(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\s*$/.exec(input);
  if (!m) return null;
  const [day, month, year] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function localMidnight(isoDay: string): Date {
  const [y, m, d] = isoDay.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** Whole days from today until the expiry day; negative once it has passed. */
export function daysLeft(expiry: string, now = new Date()): number {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((localMidnight(expiry).getTime() - today.getTime()) / DAY_MS);
}

/** The 9 am reminders still ahead of `now`: 30 days before, 7 days before, and on the day. */
export function reminderTimes(expiry: string, now = new Date()): { at: Date; daysBefore: number }[] {
  const end = localMidnight(expiry);
  return REMIND_DAYS_BEFORE.map((daysBefore) => {
    const at = new Date(end.getFullYear(), end.getMonth(), end.getDate() - daysBefore, 9, 0, 0);
    return { at, daysBefore };
  }).filter((reminder) => reminder.at.getTime() > now.getTime());
}

export function formatExpiry(expiry: string): string {
  const [y, m, d] = expiry.split("-");
  return `${d}/${m}/${y}`;
}

export async function listRenewals(): Promise<Renewal[]> {
  try {
    const stored = JSON.parse((await AsyncStorage.getItem(KEY)) ?? "[]") as Renewal[];
    return stored.sort((a, b) => a.expiry.localeCompare(b.expiry));
  } catch {
    return [];
  }
}

/** Phones schedule the reminders; a browser cannot, so it only keeps the list. */
async function schedule(kind: RenewalKind, note: string, expiry: string): Promise<string[]> {
  if (Platform.OS === "web") return [];
  try {
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== "granted") ({ status } = await Notifications.requestPermissionsAsync());
    if (status !== "granted") return [];
    const name = note ? `${kind} (${note})` : kind;
    const ids: string[] = [];
    for (const { at, daysBefore } of reminderTimes(expiry)) {
      ids.push(
        await Notifications.scheduleNotificationAsync({
          content: {
            title: daysBefore === 0 ? `${kind} expires today` : `${kind} expires in ${daysBefore} days`,
            body: `${name} expires on ${formatExpiry(expiry)}. Renew it in time.`,
          },
          trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at },
        }),
      );
    }
    return ids;
  } catch {
    return [];
  }
}

/** Save a reminder. `remindersSet` is false when the phone will not notify (browser, or permission refused). */
export async function addRenewal(
  kind: RenewalKind,
  note: string,
  expiry: string,
): Promise<{ renewals: Renewal[]; remindersSet: boolean }> {
  const notificationIds = await schedule(kind, note.trim(), expiry);
  const renewal: Renewal = {
    id: `renewal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    kind,
    note: note.trim(),
    expiry,
    notificationIds,
  };
  const renewals = [...(await listRenewals()), renewal];
  await AsyncStorage.setItem(KEY, JSON.stringify(renewals));
  return { renewals: await listRenewals(), remindersSet: notificationIds.length > 0 };
}

export async function removeRenewal(id: string): Promise<Renewal[]> {
  const renewals = await listRenewals();
  const target = renewals.find((item) => item.id === id);
  if (target && Platform.OS !== "web") {
    for (const notificationId of target.notificationIds) {
      await Notifications.cancelScheduledNotificationAsync(notificationId).catch(() => {});
    }
  }
  const rest = renewals.filter((item) => item.id !== id);
  await AsyncStorage.setItem(KEY, JSON.stringify(rest));
  return rest;
}
