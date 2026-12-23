import { mobileApiFetch } from "@/services/apiClient";
import { getMobileApiConfig, shouldUseApi } from "@/services/apiConfig";

/**
 * Uploads report evidence to the backend evidence pipeline: metadata first
 * (POST /reports/{id}/evidence), then the binary (PUT .../content). Best
 * effort by design — a failed upload never blocks the report itself, and the
 * local photoUri remains on the report as the offline fallback.
 */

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

  try {
    // Read the local file (photo library / camera uri) as raw bytes.
    const fileResponse = await fetch(photoUri);
    const bytes = await fileResponse.arrayBuffer();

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
  }
}
