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
  /** When the server last saved it; the version a change is made on. */
  updatedAt?: string;
}

/**
 * How an upload ended:
 *  - "done": the server has it (`updatedAt` is the server's new version);
 *  - "retry": not answered (offline, signed out, rate limited, server error);
 *  - "refused": the server said no (`reason`); the change is kept, not sent;
 *  - "conflict": the server holds a newer copy than the one the change was made on.
 */
export type PushOutcome =
  | { status: "done"; updatedAt?: string }
  | { status: "retry" }
  | { status: "refused"; reason: string }
  | { status: "conflict" };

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
 * reported as refused, so the change can be kept and shown as not sent; a 409
 * is a newer copy on the server. Anything else (offline, signed out, rate
 * limited, server error) is worth another attempt.
 */
function outcome(
  kind: AgencyRecordKind,
  id: string,
  api: { ok: boolean; status?: number; error?: string; data?: unknown },
): PushOutcome {
  if (api.ok) {
    const record = (api.data as { record?: { updatedAt?: unknown } } | null)?.record;
    return { status: "done", updatedAt: typeof record?.updatedAt === "string" ? record.updatedAt : undefined };
  }
  const status = api.status ?? 0;
  if (status === 409) return { status: "conflict" };
  const final = status >= 400 && status < 500 && ![401, 408, 429].includes(status);
  if (!final) return { status: "retry" };
  console.warn(`[agencyRecords] ${kind} ${id} was refused by the server (${status}): ${api.error}`);
  return { status: "refused", reason: api.error || `The server refused it (${status}).` };
}

/**
 * Upload a record. `baseUpdatedAt` is the server version the change was made
 * on (none for a new record), so the server can refuse a change made on a
 * copy that is no longer the latest.
 */
export async function pushRecord<T extends { id: string }>(
  kind: AgencyRecordKind,
  item: T,
  baseUpdatedAt?: string,
): Promise<PushOutcome> {
  const api = await mobileApiFetch<unknown, { payload: T; baseUpdatedAt?: string }>({
    method: "PUT",
    path: `/agency-records/${kind}/${encodeURIComponent(item.id)}`,
    requireAuth: true,
    body: baseUpdatedAt ? { payload: item, baseUpdatedAt } : { payload: item },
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
 * is removed. Records only the server has are added at the top. `repair`,
 * when given, fixes each server copy or rejects it (null): a rejected copy is
 * never taken, and the device keeps what it had.
 */
export function mergeRemote<T extends { id: string }>(
  local: T[],
  remote: RemoteRecord<T>[],
  pendingIds: ReadonlySet<string>,
  repair?: (payload: unknown) => T | null,
): T[] {
  const usable = (r: RemoteRecord<T>): T | null => {
    if (!repair) return r.payload;
    const fixed = repair(r.payload);
    return fixed && fixed.id === r.id ? fixed : null;
  };
  const remoteById = new Map(remote.map((r) => [r.id, r]));
  const localIds = new Set(local.map((item) => item.id));
  const kept = local.flatMap((item) => {
    const server = remoteById.get(item.id);
    if (!server || pendingIds.has(item.id)) return [item];
    if (server.deleted) return [];
    return [usable(server) ?? item];
  });
  const added = remote
    .filter((r) => !r.deleted && !localIds.has(r.id) && !pendingIds.has(r.id))
    .flatMap((r) => usable(r) ?? []);
  return [...added, ...kept];
}

// ---- Photos attached to a record ---------------------------------------------

const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic"];
/** The server takes photos up to 15 MB. */
export const MAX_PHOTO_BYTES = 15 * 1024 * 1024;

const NOT_PHOTO_EXTENSIONS = new Set(["mp4", "mov", "m4v", "3gp", "avi", "mkv", "webm", "gif", "pdf"]);

/** The photo's type, or null when it is not a photo the server takes. */
function photoType(uri: string, blobType: string): string | null {
  if (blobType === "image/jpg") return "image/jpeg";
  if (PHOTO_TYPES.includes(blobType)) return blobType;
  // Anything else the device names (a video, a document) is not a photo.
  if (blobType && blobType !== "application/octet-stream") return null;
  const ext = uri.split("?")[0].split(".").pop()?.toLowerCase() ?? "";
  if (ext === "png" || ext === "webp" || ext === "heic") return `image/${ext}`;
  return NOT_PHOTO_EXTENSIONS.has(ext) ? null : "image/jpeg";
}

/**
 * The address to keep for a photo just picked. In a browser the picker gives
 * a blob: link that dies with the page, so a photo not yet uploaded would be
 * lost on reload; there the photo itself is kept (as data), when the picker
 * was asked for it (base64).
 */
export function durablePhotoUri(asset: { uri: string; base64?: string | null; mimeType?: string | null }): string {
  if (asset.uri.startsWith("blob:") && asset.base64) {
    return `data:${asset.mimeType || "image/jpeg"};base64,${asset.base64}`;
  }
  return asset.uri;
}

/**
 * Upload a photo held on this device. Returns the server's name for it
 * ("<kind>/<id>/<file>"), "unreadable" when the photo is not on this device
 * (it was taken on a colleague's), "refused" when it can never be sent as it
 * is (not a photo, too large, or the server said no), or "failed" when the
 * upload should be tried again later.
 */
export async function uploadRecordFile(
  kind: AgencyRecordKind,
  recordId: string,
  fileId: string,
  uri: string,
): Promise<{ remote: string } | "unreadable" | "refused" | "failed"> {
  let photo: Blob;
  try {
    photo = await (await fetch(uri)).blob();
  } catch {
    return "unreadable";
  }
  const type = photoType(uri, photo.type);
  if (!type || photo.size > MAX_PHOTO_BYTES) return "refused";
  const { baseUrl } = getMobileApiConfig();
  const token = await getMobileApiToken();
  if (!baseUrl || !token) return "failed";
  try {
    const response = await fetch(
      `${baseUrl}/agency-records/${kind}/${encodeURIComponent(recordId)}/files/${encodeURIComponent(fileId)}`,
      {
        method: "PUT",
        headers: { "Content-Type": type, ...sessionHeaders(token) },
        ...sessionFetchOptions(),
        body: photo,
      },
    );
    if (response.status === 400 || response.status === 413 || response.status === 415) return "refused";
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
