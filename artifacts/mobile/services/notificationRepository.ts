import type { AgencyType } from "@/context/AuthContext";
import { mobileApiFetch } from "@/services/apiClient";
import { shouldUseApi } from "@/services/apiConfig";
import {
  AppNotification,
  getUnreadNotificationCount,
  listAdminNotifications,
  listCitizenNotifications,
  listNotificationsForAgency,
  listNotificationsForUser,
  markAllNotificationsRead,
  markNotificationRead,
  NotificationAudience,
} from "@/services/notificationService";
import { savePushToken as saveLocalPushToken } from "@/services/pushNotificationService";

/** Everything a signed-in staff member should see: admin feed, or agency plus personal. */
export async function listStaffNotifications(user: { id: string; agency: AgencyType; role: string }): Promise<AppNotification[]> {
  if (user.agency === "admin" || user.role === "admin" || user.role === "super_admin") {
    return listNotifications({ audience: "admin", agency: "admin" });
  }
  const [agencyNotifications, userNotifications] = await Promise.all([
    listNotifications({ agency: user.agency }),
    listNotifications({ userId: user.id }),
  ]);
  const byId = new Map([...agencyNotifications, ...userNotifications].map((item) => [item.id, item]));
  return [...byId.values()].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export async function listNotifications(options: {
  userId?: string;
  agency?: AgencyType;
  audience?: NotificationAudience | "admin";
  reportReference?: string;
}): Promise<AppNotification[]> {
  // The server only answers a citizen who gives a report reference.
  if (options.audience === "citizen" && !options.reportReference) return listCitizenNotifications();

  const query = new URLSearchParams();
  if (options.userId) query.set("userId", options.userId);
  if (options.agency) query.set("agency", options.agency);
  if (options.audience) query.set("audience", options.audience);
  if (options.reportReference) query.set("reportReference", options.reportReference);

  const api = await mobileApiFetch<{ notifications?: AppNotification[] }>({
    method: "GET",
    path: `/notifications${query.toString() ? `?${query.toString()}` : ""}`,
    requireAuth: options.audience !== "citizen" && !options.reportReference,
  });

  if (api.ok) return api.data.notifications ?? [];
  if (options.audience === "citizen") return listCitizenNotifications(options.reportReference);
  if (options.agency === "admin" || options.audience === "admin") return listAdminNotifications();
  if (options.agency) return listNotificationsForAgency(options.agency);
  if (options.userId) return listNotificationsForUser(options.userId);
  return [];
}

/**
 * A citizen's notifications for one report reference. Null when the server
 * could not be asked, so the screen can say "could not load" rather than
 * "no notifications". Without a server the device's own copy answers.
 */
export async function listCitizenNotificationsForReference(reference: string): Promise<AppNotification[] | null> {
  if (!shouldUseApi()) return listCitizenNotifications(reference);
  const query = new URLSearchParams({ audience: "citizen", reportReference: reference });
  const api = await mobileApiFetch<{ notifications?: AppNotification[] }>({
    method: "GET",
    path: `/notifications?${query.toString()}`,
  });
  return api.ok ? (api.data.notifications ?? []) : null;
}

export async function markRead(id: string): Promise<void> {
  const api = await mobileApiFetch<{ ok?: boolean }>({
    method: "PATCH",
    path: `/notifications/${encodeURIComponent(id)}/read`,
    requireAuth: true,
  });

  if (!api.ok) await markNotificationRead(id);
}

export async function markAllRead(filter?: {
  userId?: string;
  agency?: AgencyType;
  audience?: NotificationAudience;
  reportReference?: string;
}): Promise<void> {
  const api = await mobileApiFetch<{ ok?: boolean }, typeof filter>({
    method: "PATCH",
    path: "/notifications/read-all",
    body: filter,
    requireAuth: filter?.audience !== "citizen",
  });

  if (!api.ok) await markAllNotificationsRead(filter);
}

export async function unreadCount(filter?: {
  userId?: string;
  agency?: AgencyType;
  audience?: NotificationAudience;
  reportReference?: string;
}): Promise<number> {
  const api = await mobileApiFetch<{ count?: number }, typeof filter>({
    method: "POST",
    path: "/notifications/unread-count",
    body: filter,
    requireAuth: filter?.audience !== "citizen",
  });

  if (api.ok && typeof api.data.count === "number") return api.data.count;
  return getUnreadNotificationCount(filter);
}

/** Registers this device's push token with the server; false when the server did not take it. */
export async function savePushToken(token: string): Promise<boolean> {
  const api = await mobileApiFetch<{ ok?: boolean }, { token: string }>({
    method: "POST",
    path: "/push-tokens",
    body: { token },
    requireAuth: true,
  });

  if (!api.ok) await saveLocalPushToken(token);
  return api.ok;
}

/**
 * Ask the server to stop sending this phone's notifications to the account
 * that is signing out. Must run while the session is still valid. Best effort:
 * the server also forgets the phone when another account registers it.
 */
export async function forgetPushToken(token: string): Promise<void> {
  await mobileApiFetch<{ ok?: boolean }, { token: string }>({
    method: "DELETE",
    path: "/push-tokens",
    body: { token },
    requireAuth: true,
    timeoutMs: 4000,
  });
}
