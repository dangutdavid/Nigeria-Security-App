import { getMobileApiToken, mobileApiFetch, sessionFetchOptions, sessionHeaders } from "@/services/apiClient";
import { getMobileApiConfig } from "@/services/apiConfig";

/**
 * Officer-filed records shared across an agency's devices through the
 * /agency-records API. The device stays the working copy (offline first);
 * these calls mirror it to the server and bring colleagues' changes back.
 */
export type AgencyRecordKind = "incident" | "crime_report" | "inspection" | "referral";

export interface RemoteRecord<T> {
  id: string;
  payload: T;
  deleted: boolean;
}

/** "done": the server has answered for good. "retry": try again later. */
export type PushOutcome = "done" | "retry";

export async function fetchRecords<T>(kind: AgencyRecordKind): Promise<RemoteRecord<T>[] | null> {
  const api = await mobileApiFetch<{ records?: RemoteRecord<T>[] }>({
    method: "GET",
    path: `/agency-records/${kind}`,
    requireAuth: true,
  });
  return api.ok && Array.isArray(api.data.records) ? api.data.records : null;
}

/**
 * A refusal the server will repeat (bad request, too large, not permitted) is
 * final; anything else (offline, signed out, rate limited, server error) is
 * worth another attempt.
 */
function outcome(kind: AgencyRecordKind, id: string, api: { ok: boolean; status?: number; error?: string }): PushOutcome {
  if (api.ok) return "done";
  const status = api.status ?? 0;
  const final = status >= 400 && status < 500 && ![401, 408, 429].includes(status);
  if (final) console.warn(`[agencyRecords] ${kind} ${id} was refused by the server (${status}): ${api.error}`);
  return final ? "done" : "retry";
}

export async function pushRecord<T extends { id: string }>(kind: AgencyRecordKind, item: T): Promise<PushOutcome> {
  const api = await mobileApiFetch<unknown, { payload: T }>({
    method: "PUT",
    path: `/agency-records/${kind}/${encodeURIComponent(item.id)}`,
    requireAuth: true,
    body: { payload: item },
  });
  return outcome(kind, item.id, api);
}

export async function pushDelete(kind: AgencyRecordKind, id: string): Promise<PushOutcome> {
  const api = await mobileApiFetch<unknown>({
    method: "DELETE",
    path: `/agency-records/${kind}/${encodeURIComponent(id)}`,
    requireAuth: true,
  });
  return outcome(kind, id, api);
}

/**
 * Fold the server's copy into the device's list. A record with a local change
 * still waiting to upload (`pendingIds`) is left exactly as it is on the
 * device; otherwise the server's copy wins, and a record deleted on the server
 * is removed. Records only the server has are added at the top.
 */
export function mergeRemote<T extends { id: string }>(
  local: T[],
  remote: RemoteRecord<T>[],
  pendingIds: ReadonlySet<string>,
): T[] {
  const remoteById = new Map(remote.map((r) => [r.id, r]));
  const localIds = new Set(local.map((item) => item.id));
  const kept = local.flatMap((item) => {
    const server = remoteById.get(item.id);
    if (!server || pendingIds.has(item.id)) return [item];
    return server.deleted ? [] : [server.payload];
  });
  const added = remote
    .filter((r) => !r.deleted && !localIds.has(r.id) && !pendingIds.has(r.id))
    .map((r) => r.payload);
  return [...added, ...kept];
}

// ---- Photos attached to a record ---------------------------------------------

const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic"];

function photoType(uri: string, blobType: string): string {
  if (PHOTO_TYPES.includes(blobType)) return blobType;
  const ext = uri.split("?")[0].split(".").pop()?.toLowerCase();
  if (ext === "png" || ext === "webp" || ext === "heic") return `image/${ext}`;
  return "image/jpeg";
}

/**
 * Upload a photo held on this device. Returns the server's name for it
 * ("<kind>/<id>/<file>"), "unreadable" when the photo is not on this device
 * (it was taken on a colleague's), or "failed" when the upload should be tried
 * again later.
 */
export async function uploadRecordFile(
  kind: AgencyRecordKind,
  recordId: string,
  fileId: string,
  uri: string,
): Promise<{ remote: string } | "unreadable" | "failed"> {
  let photo: Blob;
  try {
    photo = await (await fetch(uri)).blob();
  } catch {
    return "unreadable";
  }
  const { baseUrl } = getMobileApiConfig();
  const token = await getMobileApiToken();
  if (!baseUrl || !token) return "failed";
  try {
    const response = await fetch(
      `${baseUrl}/agency-records/${kind}/${encodeURIComponent(recordId)}/files/${encodeURIComponent(fileId)}`,
      {
        method: "PUT",
        headers: { "Content-Type": photoType(uri, photo.type), ...sessionHeaders(token) },
        ...sessionFetchOptions(),
        body: photo,
      },
    );
    if (!response.ok) return "failed";
    const data = (await response.json()) as { remote?: string };
    return data.remote ? { remote: data.remote } : "failed";
  } catch {
    return "failed";
  }
}

const signedUrls = new Map<string, { url: string; expiresAt: number }>();

/**
 * A short-lived link for viewing an uploaded photo, reused until a minute
 * before it expires. Null when it cannot be obtained (offline, signed out).
 */
export async function signedFileUrl(remote: string): Promise<string | null> {
  const cached = signedUrls.get(remote);
  if (cached && cached.expiresAt - 60000 > Date.now()) return cached.url;
  const [kind, recordId, name] = remote.split("/");
  const { baseUrl } = getMobileApiConfig();
  if (!kind || !recordId || !name || !baseUrl) return null;
  const api = await mobileApiFetch<{ path?: string; expiresAt?: string }>({
    method: "GET",
    path: `/agency-records/${kind}/${encodeURIComponent(recordId)}/files/${encodeURIComponent(name)}/url`,
    requireAuth: true,
  });
  if (!api.ok || !api.data.path || !api.data.expiresAt) return null;
  const url = `${baseUrl}${api.data.path}`;
  signedUrls.set(remote, { url, expiresAt: Date.parse(api.data.expiresAt) });
  return url;
}
