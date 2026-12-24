import express, { Router, type IRouter, type Response } from "express";
import { setScopedLookup } from "@workspace/db";
import { z } from "zod";
import { citizenReportStore, currentAgency } from "../lib/citizenReportStore";
import {
  evidenceStore,
  type EvidenceKind,
  type EvidenceRecord,
} from "../lib/evidenceStore";
import {
  createSignedDownload,
  evidenceStorage,
  sha256Hex,
  verifySignedDownload,
} from "../lib/evidenceStorage";
import { recordAuditEvent } from "../lib/auditStore";
import { getAuth, requireAgencyAccess } from "../middlewares/authMiddleware";
import { isAdminRole } from "../lib/auth";
import { envInt, rateLimit } from "../lib/rateLimit";
import { logger } from "../lib/logger";
import { dbContextAfterBody, releaseRequestDb } from "../middlewares/dbContext";

const router: IRouter = Router();

const uploadLimiter = rateLimit({
  name: "evidence_upload",
  windowMs: envInt("EVIDENCE_UPLOAD_RATE_WINDOW_MS", 60 * 60 * 1000),
  max: envInt("EVIDENCE_UPLOAD_RATE_MAX", 60),
  message: "Too many evidence uploads from this device. Try again later.",
});

function fail(res: Response, error: unknown) {
  logger.error({ err: error }, "Evidence request failed");
  res.status(500).json({ error: "Internal error processing the evidence request." });
}

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB
const ALLOWED_UPLOAD_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "video/mp4",
  "video/quicktime",
  "audio/mpeg",
  "audio/mp4",
  "application/pdf",
]);

const MAX_EVIDENCE_PER_REPORT = 20;

/** Whether the bytes are what the declared type says, judged by their signature. */
function contentMatchesType(body: Buffer, mimeType: string): boolean {
  const starts = (...bytes: number[]) => bytes.every((b, i) => body[i] === b);
  const ascii = (from: number, to: number) => body.subarray(from, to).toString("latin1");
  switch (mimeType) {
    case "image/jpeg":
      return starts(0xff, 0xd8, 0xff);
    case "image/png":
      return starts(0x89, 0x50, 0x4e, 0x47);
    case "image/webp":
      return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
    case "application/pdf":
      return ascii(0, 5) === "%PDF-";
    case "audio/mpeg":
      return ascii(0, 3) === "ID3" || (body[0] === 0xff && (body[1] & 0xe0) === 0xe0);
    default: // heic, mp4, quicktime, audio/mp4: ISO base media files
      return ascii(4, 8) === "ftyp" || (mimeType === "video/quicktime" && ["moov", "mdat", "free", "wide"].includes(ascii(4, 8)));
  }
}

const EvidenceCreateSchema = z.object({
  kind: z.enum(["photo", "video", "audio", "document", "statement", "other"]),
  uri: z.string().min(1).max(2048),
  fileName: z.string().max(255).optional(),
  mimeType: z.string().max(100).optional(),
  sizeBytes: z.number().int().nonnegative().optional(),
  checksum: z.string().max(128).optional(),
  capturedAt: z.string().datetime({ offset: true }).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  /** Proof-of-submitter for unauthenticated attaches — must match the report's clientId. */
  clientId: z.string().min(8).max(128).optional(),
});

/**
 * Authorize an evidence attach (roadmap Phase 2.5): strangers must not be able
 * to attach files to other people's reports. Two ways in:
 *  - A signed-in officer of the agency that holds the case, or an admin.
 *  - The original submitter, proven by presenting the report's client-generated
 *    idempotency key (`clientId`) — which only the submitting device knows.
 * Reports submitted without a clientId (e.g. legacy offline queue) accept no
 * unauthenticated attaches; the citizen's photo still rides along at submit
 * time via the report's own photoUri.
 */
function canAttachEvidence(
  req: express.Request,
  report: Parameters<typeof currentAgency>[0] & { clientId?: string },
  presentedClientId: string | undefined,
): boolean {
  // Staff attach to their own agency's cases; another agency's case is not
  // theirs to add to, even though they may be able to look it up.
  const auth = getAuth(req);
  if (auth && (isAdminRole(auth.role) || auth.agency.toLowerCase() === currentAgency(report).toLowerCase())) return true;
  return Boolean(report.clientId && presentedClientId && report.clientId === presentedClientId);
}

function toEvidencePayload(record: EvidenceRecord) {
  return {
    id: record.id,
    reportId: record.reportId,
    kind: record.kind,
    uri: record.uri,
    fileName: record.fileName ?? undefined,
    mimeType: record.mimeType ?? undefined,
    sizeBytes: record.sizeBytes ?? undefined,
    checksum: record.checksum ?? undefined,
    uploadedByUserId: record.uploadedBy ?? undefined,
    metadata: record.metadata ?? undefined,
    capturedAt: record.capturedAt ?? undefined,
    createdAt: record.createdAt,
    hasBinary: Boolean(record.storageKey),
  };
}

// PART 1 — Create evidence metadata for a report. Public like report
// submission itself (citizens attach evidence when filing); authenticated
// users are recorded as the uploader.
router.post("/reports/:reportId/evidence", uploadLimiter, async (req, res) => {
  const parsed = EvidenceCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", issues: parsed.error.flatten() });
    return;
  }
  try {
    const report = await citizenReportStore.findByIdOrReference(String(req.params.reportId));
    if (!report) {
      res.status(404).json({ error: `No report found for ${String(req.params.reportId)}` });
      return;
    }
    if (!canAttachEvidence(req, report, parsed.data.clientId)) {
      res.status(403).json({
        error: "Evidence can only be attached by the report's submitter (matching clientId) or the agency handling it.",
      });
      return;
    }
    if ((await evidenceStore.listByReport(report.id)).length >= MAX_EVIDENCE_PER_REPORT) {
      res.status(409).json({ error: `A report can hold at most ${MAX_EVIDENCE_PER_REPORT} attachments.` });
      return;
    }
    const auth = getAuth(req);
    const record = await evidenceStore.create({
      reportId: report.id,
      kind: parsed.data.kind as EvidenceKind,
      uri: parsed.data.uri,
      fileName: parsed.data.fileName,
      mimeType: parsed.data.mimeType,
      sizeBytes: parsed.data.sizeBytes,
      checksum: parsed.data.checksum,
      capturedAt: parsed.data.capturedAt,
      metadata: parsed.data.metadata,
      uploadedBy: auth?.sub,
    });
    recordAuditEvent({
      type: "evidence",
      title: "Evidence metadata created",
      detail: `${parsed.data.kind} evidence added to ${report.reference}`,
      actorUserId: auth?.sub,
      actorAgency: auth?.agency,
      targetId: record.id,
      reportReference: report.reference,
    });
    res.status(201).json(toEvidencePayload(record));
  } catch (error) {
    fail(res, error);
  }
});

// PART 2 — Binary upload for previously created evidence metadata.
router.put(
  "/reports/:reportId/evidence/:evidenceId/content",
  uploadLimiter,
  // Refuse what the headers alone already rule out before reading up to 15 MB:
  // a type we never store, or a caller with neither a session nor the
  // submitter's clientId (who could never be allowed to attach).
  (req, res, next) => {
    const mimeType = req.header("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (!mimeType || !ALLOWED_UPLOAD_MIME.has(mimeType)) {
      res.status(415).json({ error: `Unsupported evidence content type: ${mimeType ?? "unknown"}` });
      return;
    }
    if (!getAuth(req) && !req.header("x-report-client-id")?.trim()) {
      res.status(403).json({
        error: "Evidence can only be uploaded by the report's submitter (matching clientId) or the agency handling it.",
      });
      return;
    }
    next();
  },
  express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }),
  // The database connection is taken only now that the whole body is here.
  dbContextAfterBody,
  async (req, res) => {
    try {
      const mimeType = req.header("content-type")!.split(";")[0]!.trim().toLowerCase();
      const body = req.body as Buffer;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        res.status(400).json({ error: "Empty upload body." });
        return;
      }
      if (!contentMatchesType(body, mimeType)) {
        res.status(415).json({ error: `The file is not a valid ${mimeType}.` });
        return;
      }
      // Same submitter binding as metadata create; the raw body can't carry a
      // clientId, so unauthenticated uploads present it as a header. With RLS,
      // presenting it is also what makes the report visible to an anonymous
      // caller at all — without it the rows don't exist for them (404).
      const presentedClientId = req.header("x-report-client-id")?.trim() || undefined;
      if (presentedClientId) await setScopedLookup("client_id", presentedClientId);
      const record = await evidenceStore.findById(String(req.params.evidenceId));
      const report = await citizenReportStore.findByIdOrReference(String(req.params.reportId));
      if (!record || !report || record.reportId !== report.id) {
        res.status(404).json({ error: "Evidence metadata not found for this report." });
        return;
      }
      if (!canAttachEvidence(req, report, presentedClientId)) {
        res.status(403).json({
          error: "Evidence can only be uploaded by the report's submitter (matching clientId) or the agency handling it.",
        });
        return;
      }
      // Evidence is written once. The same file again is a harmless retry;
      // different content for a file already held is refused, so nothing can
      // be swapped after the fact.
      const checksum = sha256Hex(body);
      if (record.storageKey) {
        if (record.checksum === checksum) res.json(toEvidencePayload(record));
        else res.status(409).json({ error: "This evidence already has a file. Add a new item instead of replacing it." });
        return;
      }
      const storageKey = `${record.reportId}/${record.id}`;
      await evidenceStorage.put(storageKey, body);
      let updated: EvidenceRecord | undefined;
      try {
        updated = await evidenceStore.attachBinary(record.id, {
          storageKey,
          mimeType,
          sizeBytes: body.length,
          checksum,
        });
      } catch (error) {
        // No row points at the file, so it must not stay behind.
        await evidenceStorage.delete(storageKey).catch(() => undefined);
        throw error;
      }
      const auth = getAuth(req);
      recordAuditEvent({
        type: "evidence",
        title: "Evidence file stored",
        detail: `${mimeType}, ${body.length} bytes, sha256 ${checksum} (${report.reference})`,
        actorUserId: auth?.sub,
        actorAgency: auth?.agency,
        targetId: record.id,
        reportReference: report.reference,
      });
      res.json(toEvidencePayload(updated ?? record));
    } catch (error) {
      fail(res, error);
    }
  },
);

// PART 3 — List evidence for a report (agency owner or admin).
router.get("/reports/:reportId/evidence", async (req, res) => {
  try {
    const report = await citizenReportStore.findByIdOrReference(req.params.reportId);
    if (!report) {
      res.status(404).json({ error: `No report found for ${req.params.reportId}` });
      return;
    }
    if (!requireAgencyAccess(req, res, currentAgency(report))) return;
    const records = await evidenceStore.listByReport(report.id);
    res.json({ evidence: records.map(toEvidencePayload) });
  } catch (error) {
    fail(res, error);
  }
});

// PART 4 — Mint a short-lived signed download URL (agency owner or admin).
router.get("/reports/:reportId/evidence/:evidenceId/download-url", async (req, res) => {
  try {
    const report = await citizenReportStore.findByIdOrReference(req.params.reportId);
    if (!report) {
      res.status(404).json({ error: `No report found for ${req.params.reportId}` });
      return;
    }
    const auth = requireAgencyAccess(req, res, currentAgency(report));
    if (!auth) return;
    const record = await evidenceStore.findById(req.params.evidenceId);
    if (!record || record.reportId !== report.id) {
      res.status(404).json({ error: "Evidence not found for this report." });
      return;
    }
    if (!record.storageKey) {
      res.status(409).json({ error: "No binary uploaded for this evidence yet." });
      return;
    }
    recordAuditEvent({
      type: "evidence",
      title: "Evidence download link issued",
      detail: `Signed download for evidence ${record.id} (${report.reference})`,
      actorUserId: auth.sub,
      actorAgency: auth.agency,
      targetId: record.id,
      reportReference: report.reference,
      metadata: { admin: isAdminRole(auth.role) },
    });
    res.json(createSignedDownload(record.id));
  } catch (error) {
    fail(res, error);
  }
});

// PART 5 — Signed download endpoint. Access is granted by the HMAC signature
// minted above, so no bearer token is needed (links can open in a browser).
router.get("/evidence-files/:evidenceId", async (req, res) => {
  try {
    const { exp, sig } = req.query as { exp?: string; sig?: string };
    if (!exp || !sig || !verifySignedDownload(req.params.evidenceId, exp, sig)) {
      res.status(403).json({ error: "Invalid or expired download link." });
      return;
    }
    // RLS: the verified signature grants exactly this one evidence row.
    await setScopedLookup("evidence_id", req.params.evidenceId);
    const record = await evidenceStore.findById(req.params.evidenceId);
    if (!record?.storageKey) {
      res.status(404).json({ error: "Evidence binary not found." });
      return;
    }
    const stream = await evidenceStorage.createReadStream(record.storageKey);
    if (!stream) {
      res.status(404).json({ error: "Evidence binary not found in storage." });
      return;
    }
    // No more queries from here on: give the connection back now rather than
    // holding it for as long as a slow reader takes to drain the file.
    releaseRequestDb(res);
    res.setHeader("Content-Type", record.mimeType ?? "application/octet-stream");
    // Always a download, never rendered in the page that linked to it. The
    // name is reduced to plain characters for the header, with the original
    // carried in the encoded form browsers prefer.
    const name = record.fileName?.trim() || `evidence-${record.id}`;
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    );
    // A read error must not crash the server: before any byte has gone out
    // the caller still gets a proper error, after that the response is cut.
    // When the reader goes away, close the file or object-store stream too.
    stream.on("error", (err) => {
      logger.error({ err, evidenceId: record.id }, "Evidence download failed while streaming");
      if (!res.headersSent) {
        res.removeHeader("Content-Disposition");
        res.status(502).json({ error: "The evidence file could not be read." });
      } else {
        res.destroy();
      }
    });
    res.once("close", () => stream.destroy());
    stream.pipe(res);
  } catch (error) {
    fail(res, error);
  }
});

export default router;
