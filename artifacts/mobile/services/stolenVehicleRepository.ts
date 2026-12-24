import { getMobileApiToken, mobileApiFetch, sessionHeaders } from "@/services/apiClient";

/**
 * The stolen-vehicle registry on the server (/stolen-vehicles). The public
 * sees reports police have confirmed; signed-in staff see every report.
 * A reporting device follows its own reports by the ids it holds.
 */
export interface RegistryVehicle {
  id: string;
  plate: string;
  make: string;
  model: string;
  color: string;
  year: string;
  description: string;
  location: string;
  latitude?: number;
  longitude?: number;
  status: "active" | "recovered" | "false_alarm";
  verified: boolean;
  reportedAt: string;
  /** Present only for police and admins. */
  reporterName?: string;
  contactPhone?: string;
  citizenReportReference?: string;
}

export type NewRegistryVehicle = Omit<RegistryVehicle, "status" | "verified" | "reportedAt">;

/** These calls work signed out; a signed-in member of staff is identified so they get the staff view. */
async function staffHeaders(): Promise<Record<string, string>> {
  return sessionHeaders(await getMobileApiToken());
}

/**
 * Null when the server could not be reached (or the app runs without one).
 *
 * The list answers anyone, and a session that has expired or been revoked
 * quietly gets the public list (confirmed reports only). For a member of staff
 * (`staff`) that list must not replace theirs, so the session is checked as
 * well, and null comes back when it no longer stands.
 */
export async function fetchStolenVehicles(
  ownIds: string[],
  { staff = false }: { staff?: boolean } = {},
): Promise<RegistryVehicle[] | null> {
  const ids = ownIds.slice(0, 20).map(encodeURIComponent).join(",");
  const api = await mobileApiFetch<{ vehicles?: RegistryVehicle[] }>({
    method: "GET",
    path: `/stolen-vehicles${ids ? `?ids=${ids}` : ""}`,
    headers: await staffHeaders(),
  });
  if (!api.ok || !Array.isArray(api.data.vehicles)) return null;
  if (staff) {
    const session = await mobileApiFetch<unknown>({ method: "GET", path: "/auth/me", requireAuth: true });
    if (!session.ok) return null;
  }
  return api.data.vehicles;
}

/**
 * Files a report. Null means try again later (offline, rate limited, server
 * error); "refused" means the server will not take this report as it stands.
 */
export async function reportStolenVehicle(vehicle: NewRegistryVehicle): Promise<RegistryVehicle | "refused" | null> {
  const api = await mobileApiFetch<{ vehicle?: RegistryVehicle }, NewRegistryVehicle>({
    method: "POST",
    path: "/stolen-vehicles",
    headers: await staffHeaders(),
    body: vehicle,
  });
  if (api.ok) return api.data.vehicle ?? null;
  const status = api.status ?? 0;
  if (status >= 400 && status < 500 && ![401, 408, 429].includes(status)) {
    console.warn(`[stolenVehicles] report ${vehicle.id} was refused by the server (${status}): ${api.error}`);
    return "refused";
  }
  return null;
}

export async function updateStolenVehicle(
  id: string,
  patch: { status?: RegistryVehicle["status"]; verified?: boolean },
): Promise<RegistryVehicle | null> {
  const api = await mobileApiFetch<{ vehicle?: RegistryVehicle }, typeof patch>({
    method: "PATCH",
    path: `/stolen-vehicles/${encodeURIComponent(id)}`,
    requireAuth: true,
    body: patch,
  });
  return api.ok && api.data.vehicle ? api.data.vehicle : null;
}

/** What the merge needs to know about a report held on this device. */
interface LocalVehicle {
  id: string;
  /** Filed on this device. */
  mine?: boolean;
  reporterName?: string;
  contactPhone?: string;
  citizenReportReference?: string;
  photoUri?: string;
  clientId?: string;
  caseStatus?: "sent" | "waiting" | "refused";
  caseReason?: string;
  photoUpload?: "sending" | "sent" | "failed";
}

/**
 * Fold the server's registry into the device's list. The server's copy wins.
 * Reports filed on this device are kept even when the server does not list
 * them (not uploaded yet), along with the details only this device holds.
 * Anything else the server no longer lists is dropped, unless `keep` says
 * otherwise (demo data).
 */
export function mergeRegistry<T extends LocalVehicle>(
  local: T[],
  remote: RegistryVehicle[],
  keep: (item: T) => boolean = () => false,
): (T | (RegistryVehicle & LocalVehicle))[] {
  const localById = new Map(local.map((item) => [item.id, item]));
  const remoteIds = new Set(remote.map((vehicle) => vehicle.id));
  const merged = remote.map((vehicle) => {
    const own = localById.get(vehicle.id);
    if (!own?.mine) return vehicle;
    return {
      ...vehicle,
      mine: true,
      reporterName: vehicle.reporterName ?? own.reporterName,
      contactPhone: vehicle.contactPhone ?? own.contactPhone,
      citizenReportReference: vehicle.citizenReportReference ?? own.citizenReportReference,
      photoUri: own.photoUri,
      clientId: own.clientId,
      caseStatus: own.caseStatus,
      caseReason: own.caseReason,
      photoUpload: own.photoUpload,
    };
  });
  const localOnly = local.filter((item) => !remoteIds.has(item.id) && (item.mine || keep(item)));
  return [...localOnly, ...merged];
}
