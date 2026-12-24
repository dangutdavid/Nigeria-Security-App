import { mobileApiFetch } from "@/services/apiClient";
import { getMobileApiConfig, shouldUseApi } from "@/services/apiConfig";

/**
 * Uploads report evidence to the backend evidence pipeline: metadata first
 * (POST /reports/{id}/evidence), then the binary (PUT .../content). Best
 * effort by design — a failed upload never blocks the report itself, and the
 * local photoUri remains on the report as the offline fallback.
 */

// The server's limit for one file, and how long one upload may take.
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const UPLOAD_TIMEOUT_MS = 60000;

interface EvidenceMetadataResponse {
  id?: string;
}

function guessMimeType(uri: string): string {
  const ext = uri.split("?")[0].split(".").pop()?.toLowerCase();
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  if (ext === "heic") return "image/heic";
  if (ext === "mp4") return "video/mp4";
  if (ext === "mov") return "video/quicktime";
  return "image/jpeg";
}

/**
 * The type the bytes themselves show. A file's name is not reliable (a web
 * browser hands over photos with no extension at all), and the server refuses
 * a file whose content does not match its declared type.
 */
function typeFromBytes(bytes: ArrayBuffer, fallback: string): string {
  const b = new Uint8Array(bytes.slice(0, 12));
  const text = String.fromCharCode(...b);
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (text.startsWith("\x89PNG")) return "image/png";
  if (text.startsWith("RIFF") && text.slice(8, 12) === "WEBP") return "image/webp";
  if (text.slice(4, 8) === "ftyp") return /hei[cfx]|mif1/.test(text.slice(8, 12)) ? "image/heic" : fallback === "video/quicktime" ? fallback : "video/mp4";
  return fallback;
}

/**
 * Attach a photo to a submitted report. Returns true when both metadata and
 * binary reached the backend. Safe to fire-and-forget.
 *
 * `clientId` is the report's client-generated idempotency key: the backend
 * requires it (or an authenticated session) to prove the caller is the report's
 * submitter, so strangers can't attach files to other people's reports.
 */
export async function uploadReportPhoto(
  reportReference: string,
  photoUri: string,
  clientId?: string,
): Promise<boolean> {
  if (!shouldUseApi() || !photoUri) return false;

  const fileName = photoUri.split("?")[0].split("/").pop() ?? "photo.jpg";
  const mimeType = guessMimeType(photoUri);

  // Read the local file (photo library / camera uri) as raw bytes first, so a
  // file the server would refuse for its size leaves no empty evidence entry.
  let bytes: ArrayBuffer;
  try {
    bytes = await (await fetch(photoUri)).arrayBuffer();
  } catch {
    return false;
  }
  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    console.warn(`[evidenceRepository] photo is too large to upload (${bytes.byteLength} bytes)`);
    return false;
  }

  const meta = await mobileApiFetch<EvidenceMetadataResponse>({
    method: "POST",
    path: `/reports/${encodeURIComponent(reportReference)}/evidence`,
    body: { kind: "photo", uri: photoUri, fileName, mimeType, ...(clientId ? { clientId } : {}) },
  });
  if (!meta.ok || !meta.data.id) {
    if (shouldUseApi()) {
      console.warn(`[evidenceRepository] metadata upload failed: ${meta.ok ? "no id" : meta.error}`);
    }
    return false;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const config = getMobileApiConfig();
    const upload = await fetch(
      `${config.baseUrl}/reports/${encodeURIComponent(reportReference)}/evidence/${encodeURIComponent(meta.data.id)}/content`,
      {
        method: "PUT",
        headers: {
          "Content-Type": typeFromBytes(bytes, mimeType),
          ...(clientId ? { "x-report-client-id": clientId } : {}),
        },
        body: bytes,
        signal: controller.signal,
      },
    );
    if (!upload.ok) {
      console.warn(`[evidenceRepository] binary upload failed: HTTP ${upload.status}`);
      return false;
    }
    return true;
  } catch (error) {
    console.warn(
      `[evidenceRepository] binary upload failed: ${error instanceof Error ? error.message : "unknown error"}`,
    );
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// ── Viewing a report's photos (staff) ──────────────────────────────────────
// Staff of the agency handling a report list its evidence and are given a
// short-lived signed link for each file. The link needs no session, so the
// same address works for an image on the web and on the phone.

export interface ReportPhoto {
  id: string;
  /** Set when the photo is already at hand (the offline demonstration build). */
  localUri?: string;
}

export type ReportPhotoList = { ok: true; photos: ReportPhoto[] } | { ok: false; error: string };

interface EvidencePayload {
  id?: string;
  kind?: string;
  mimeType?: string;
  hasBinary?: boolean;
}

const SERVER_NOT_REACHED = "The app could not reach the server. Check your connection.";

/** A photo that has its file on the server and that an image view can draw. */
function isViewablePhoto(item: EvidencePayload): item is EvidencePayload & { id: string } {
  if (!item.id || !item.hasBinary) return false;
  if (item.mimeType) return item.mimeType.startsWith("image/");
  return item.kind === "photo";
}

/**
 * The photos attached to a report. Without a server, the photo the report
 * itself carries (on this device) is the only one there is.
 */
export async function listReportPhotos(reference: string, devicePhotoUri?: string): Promise<ReportPhotoList> {
  if (!shouldUseApi()) {
    return { ok: true, photos: devicePhotoUri ? [{ id: "device-photo", localUri: devicePhotoUri }] : [] };
  }
  const api = await mobileApiFetch<{ evidence?: EvidencePayload[] }>({
    method: "GET",
    path: `/reports/${encodeURIComponent(reference)}/evidence`,
    requireAuth: true,
  });
  if (!api.ok) return { ok: false, error: api.status ? api.error : SERVER_NOT_REACHED };
  const photos = (api.data.evidence ?? []).filter(isViewablePhoto).map((item) => ({ id: item.id }));
  return { ok: true, photos };
}

const photoLinks = new Map<string, { url: string; expiresAt: number }>();

/**
 * The address to load one photo from: a signed link, reused until a minute
 * before it runs out. `fresh` asks for a new one (after a failed load). Null
 * when no link could be had.
 */
export async function reportPhotoUrl(reference: string, photo: ReportPhoto, fresh = false): Promise<string | null> {
  if (photo.localUri) return photo.localUri;
  const key = `${reference}/${photo.id}`;
  const cached = photoLinks.get(key);
  if (!fresh && cached && cached.expiresAt - 60000 > Date.now()) return cached.url;
  const { baseUrl } = getMobileApiConfig();
  if (!baseUrl) return null;
  const api = await mobileApiFetch<{ path?: string; expiresAt?: string }>({
    method: "GET",
    path: `/reports/${encodeURIComponent(reference)}/evidence/${encodeURIComponent(photo.id)}/download-url`,
    requireAuth: true,
  });
  if (!api.ok || !api.data.path || !api.data.expiresAt) {
    photoLinks.delete(key);
    return null;
  }
  const url = `${baseUrl}${api.data.path}`;
  photoLinks.set(key, { url, expiresAt: Date.parse(api.data.expiresAt) });
  return url;
}
