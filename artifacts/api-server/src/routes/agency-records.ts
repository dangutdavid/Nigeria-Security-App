import express, { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import {
  AGENCY_RECORD_KINDS,
  AgencyRecordConflictError,
  agencyRecordStore,
  type AgencyRecordKey,
} from "../lib/agencyRecordStore";
import { agencyStore } from "../lib/agencyStore";
import { recordAuditEvent } from "../lib/auditStore";
import { notificationStore } from "../lib/notificationStore";
import { evidenceStorage } from "../lib/evidenceStorage";
import { isAdminRole, signPayload, verifyPayloadSignature, type AuthClaims } from "../lib/auth";
import { logger } from "../lib/logger";
import { hasCapability } from "../lib/permissions";
import { envInt, rateLimit, userOrAddress } from "../lib/rateLimit";
import { requireCapability } from "../middlewares/authMiddleware";

/**
 * Officer-filed records (FRSC incidents, police crime reports, VIO
 * inspections) shared across an agency's devices. Records always belong to the
 * signed-in user's own agency; the agency is never taken from the request
 * body. Admins may read another agency's records with `?agency=`.
 */
const router: IRouter = Router();

const ParamsSchema = z.object({
  kind: z.enum(AGENCY_RECORD_KINDS),
  id: z.string().min(1).max(80).regex(/^[\w.:-]+$/),
});
const SaveSchema = z.object({
  payload: z.record(z.string(), z.unknown()),
  /** The server's updatedAt of the copy this edit started from (optional). */
  baseUpdatedAt: z.string().datetime({ offset: true }).optional(),
});

function fail(res: Response, error: unknown) {
  logger.error({ err: error }, "Agency record request failed");
  res.status(500).json({ error: "Internal error processing the request." });
}

/** Validates :kind/:id and scopes the key to the caller's agency; 400s otherwise. */
function ownKey(req: Request, res: Response, auth: AuthClaims): AgencyRecordKey | null {
  const parsed = ParamsSchema.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", issues: parsed.error.flatten() });
    return null;
  }
  return { agency: auth.agency.toLowerCase(), ...parsed.data };
}

router.get("/agency-records/:kind", async (req, res) => {
  const kind = ParamsSchema.shape.kind.safeParse(req.params.kind);
  if (!kind.success) {
    res.status(400).json({ error: "Unknown record kind." });
    return;
  }
  const requested = typeof req.query.agency === "string" ? req.query.agency : undefined;
  const auth = requireCapability(req, res, "record:view_agency", { agency: requested });
  if (!auth) return;
  try {
    const agency = (isAdminRole(auth.role) && requested ? requested : auth.agency).toLowerCase();
    res.json({ records: await agencyRecordStore.list(agency, kind.data) });
  } catch (error) {
    fail(res, error);
  }
});

/**
 * A referral is owned by the agency that sends it and shared with the one that
 * receives it. Works out where a save belongs: an existing referral keeps its
 * two agencies whoever saves it; a new one must be sent from the caller's own
 * agency to another agency that is switched on. Returns null when refused.
 */
async function referralTarget(
  key: AgencyRecordKey,
  payload: Record<string, unknown>,
): Promise<{ key: AgencyRecordKey; sharedWith?: string } | null> {
  const from = String(payload["fromAgency"] ?? "").toLowerCase();
  const to = String(payload["toAgency"] ?? "").toLowerCase();
  const existing = await agencyRecordStore.locate("referral", key.id, key.agency);
  if (existing) {
    return from === existing.agency && to === existing.sharedWith ? { key: { ...key, agency: existing.agency } } : null;
  }
  const receiver = to && to !== from && to !== "admin" ? await agencyStore.findById(to) : undefined;
  return from === key.agency && receiver?.isActive ? { key, sharedWith: to } : null;
}

router.put("/agency-records/:kind/:id", async (req, res) => {
  const auth = requireCapability(req, res, "record:write");
  if (!auth) return;
  const own = ownKey(req, res, auth);
  if (!own) return;
  const body = SaveSchema.safeParse(req.body ?? {});
  if (!body.success || body.data.payload["id"] !== own.id) {
    res.status(400).json({ error: "Body must be { payload } and payload.id must match the record id." });
    return;
  }
  try {
    const target = own.kind === "referral" ? await referralTarget(own, body.data.payload) : { key: own };
    if (!target) {
      res.status(400).json({ error: "A referral goes from your own agency to another active agency, and neither can change." });
      return;
    }
    const { key, sharedWith } = target;
    const stored = await agencyRecordStore.get(key);
    const before = uploadedFileNames(key, stored?.payload);
    const record = await agencyRecordStore.save(key, body.data.payload, auth.sub, sharedWith, body.data.baseUpdatedAt);
    if (sharedWith) {
      // A new referral: tell the receiving agency and record who sent it.
      await notificationStore.create({
        type: "agency_referral_received",
        audience: "agency",
        agency: sharedWith,
        title: "New referral",
        message: `${key.agency.toUpperCase()} referred a record to your agency.`,
        priority: "normal",
        sourceAgency: key.agency,
      });
      recordAuditEvent({
        type: "referral",
        title: "Referral created",
        detail: `${key.id} referred from ${key.agency} to ${sharedWith}`,
        actorUserId: auth.sub,
        actorAgency: auth.agency,
        targetId: key.id,
      });
    }
    // Photos the record no longer refers to (removed or replaced). Only
    // someone who could delete the record may erase them; for anyone else
    // the files stay in storage, so a mistaken save cannot destroy evidence.
    const kept = new Set(uploadedFileNames(key, record.payload));
    const dropped = record.deleted ? [] : before.filter((name) => !kept.has(name));
    if (dropped.length > 0) {
      const mayErase = hasCapability(auth.role, "record:delete") || stored?.createdBy === auth.sub;
      if (mayErase) for (const name of dropped) await evidenceStorage.delete(fileKey(key, name));
      recordAuditEvent({
        type: "agency_record",
        title: mayErase ? "Record photos removed" : "Record photos unlinked",
        detail: `${key.kind} ${key.id}: ${dropped.join(", ")}${mayErase ? " erased" : " no longer listed (files kept)"}`,
        severity: "warning",
        actorUserId: auth.sub,
        actorAgency: auth.agency,
        targetId: key.id,
      });
    }
    res.json({ record });
  } catch (error) {
    if (error instanceof AgencyRecordConflictError) {
      res.status(409).json({ error: error.message, code: "conflict", record: error.current });
      return;
    }
    fail(res, error);
  }
});

router.delete("/agency-records/:kind/:id", async (req, res) => {
  const auth = requireCapability(req, res, "record:write");
  if (!auth) return;
  const key = ownKey(req, res, auth);
  if (!key) return;
  try {
    // A referral can be withdrawn only by the agency that sent it; the
    // receiver holds a shared copy, not a record of its own to delete.
    if (key.kind === "referral") {
      const owner = await agencyRecordStore.locate("referral", key.id, key.agency);
      if (owner && owner.agency !== key.agency) {
        res.status(403).json({ error: "Only the agency that sent a referral can delete it.", code: "forbidden" });
        return;
      }
    }
    // Supervisors and above may delete; otherwise only whoever first saved the record.
    if (!hasCapability(auth.role, "record:delete")) {
      const existing = await agencyRecordStore.get(key);
      if (existing && !existing.deleted && existing.createdBy !== auth.sub) {
        res.status(403).json({ error: "You don't have permission to do that.", code: "forbidden", capability: "record:delete" });
        return;
      }
    }
    // Erase the record's uploaded photos along with it.
    const existing = await agencyRecordStore.get(key);
    for (const name of uploadedFileNames(key, existing?.payload)) {
      await evidenceStorage.delete(fileKey(key, name));
    }
    const record = await agencyRecordStore.remove(key, auth.sub);
    recordAuditEvent({
      type: "agency_record",
      title: "Record deleted",
      detail: `${key.kind} ${key.id} deleted for ${key.agency}`,
      severity: "warning",
      actorUserId: auth.sub,
      actorAgency: auth.agency,
      targetId: key.id,
    });
    res.json({ record });
  } catch (error) {
    fail(res, error);
  }
});

// ---- Photos attached to a record -------------------------------------------
// The binary lives in evidence storage under the owning agency; the record's
// payload refers to it as "<kind>/<id>/<name>". Viewing goes through a
// short-lived signed link, like citizen report evidence, so an image can load
// without a bearer token and a leaked link soon stops working.

const FILE_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
};
const FILE_TYPES = Object.fromEntries(Object.entries(FILE_EXTENSIONS).map(([type, ext]) => [ext, type]));
const MAX_FILE_BYTES = 15 * 1024 * 1024;
const FILE_LINK_TTL_MS = 15 * 60 * 1000;
const FileIdSchema = z.string().min(1).max(80).regex(/^[\w-]+$/);
const FileNameSchema = z.string().max(90).regex(/^[\w-]+\.(jpg|png|webp|heic)$/);

const fileUploadLimiter = rateLimit({
  name: "agency_record_file_upload",
  // Per signed-in officer, so one station's address is not one shared allowance.
  keyFor: userOrAddress,
  windowMs: envInt("EVIDENCE_UPLOAD_RATE_WINDOW_MS", 60 * 60 * 1000),
  max: envInt("EVIDENCE_UPLOAD_RATE_MAX", 60),
  message: "Too many photo uploads from this device. Try again later.",
});

function fileKey(key: AgencyRecordKey, name: string): string {
  return `agency-records/${key.agency}/${key.kind}/${key.id}/${name}`;
}

/** File names this record's payload refers to (evidence[].remote), for erasure. */
function uploadedFileNames(key: AgencyRecordKey, payload: Record<string, unknown> | undefined): string[] {
  const evidence = Array.isArray(payload?.["evidence"]) ? (payload["evidence"] as unknown[]) : [];
  const prefix = `${key.kind}/${key.id}/`;
  return evidence.flatMap((item) => {
    const remote = (item as { remote?: unknown } | null)?.remote;
    if (typeof remote !== "string" || !remote.startsWith(prefix)) return [];
    const name = FileNameSchema.safeParse(remote.slice(prefix.length));
    return name.success ? [name.data] : [];
  });
}

function fileSignature(key: AgencyRecordKey, name: string, exp: number): string {
  return signPayload(`agency-record-file:${fileKey(key, name)}:${exp}`);
}

router.put(
  "/agency-records/:kind/:id/files/:fileId",
  fileUploadLimiter,
  // Check the caller and the address before reading up to 15 MB of body, so
  // an anonymous sender is turned away without the server holding its file.
  // This route never queries the database, so it holds no connection either.
  (req, res, next) => {
    const auth = requireCapability(req, res, "record:write");
    if (!auth || !ownKey(req, res, auth)) return;
    next();
  },
  express.raw({ type: () => true, limit: MAX_FILE_BYTES }),
  async (req, res) => {
    const auth = requireCapability(req, res, "record:write");
    if (!auth) return;
    const key = ownKey(req, res, auth);
    if (!key) return;
    const fileId = FileIdSchema.safeParse(req.params.fileId);
    const extension = FILE_EXTENSIONS[req.header("content-type")?.split(";")[0]?.trim().toLowerCase() ?? ""];
    const body = req.body as Buffer;
    if (!fileId.success || !Buffer.isBuffer(body) || body.length === 0) {
      res.status(400).json({ error: "A file id and a non-empty body are required." });
      return;
    }
    if (!extension) {
      res.status(415).json({ error: "Only JPEG, PNG, WebP or HEIC photos can be attached." });
      return;
    }
    try {
      const name = `${fileId.data}.${extension}`;
      // A photo is written once: the same bytes again is a harmless retry,
      // different bytes under a name already held are refused, so a photo
      // cannot be swapped unnoticed.
      const existing = await evidenceStorage.createReadStream(fileKey(key, name));
      if (existing) {
        const chunks: Buffer[] = [];
        for await (const chunk of existing) chunks.push(Buffer.from(chunk as Buffer));
        if (!Buffer.concat(chunks).equals(body)) {
          res.status(409).json({ error: "This photo already exists. Attach a new photo instead of replacing it." });
          return;
        }
      } else {
        await evidenceStorage.put(fileKey(key, name), body);
        recordAuditEvent({
          type: "agency_record",
          title: "Record photo stored",
          detail: `${key.kind} ${key.id}: ${name}, ${body.length} bytes`,
          actorUserId: auth.sub,
          actorAgency: auth.agency,
          targetId: key.id,
        });
      }
      res.json({ remote: `${key.kind}/${key.id}/${name}` });
    } catch (error) {
      fail(res, error);
    }
  },
);

// Mint a signed link for one photo (own agency; admins may name an agency).
router.get("/agency-records/:kind/:id/files/:name/url", async (req, res) => {
  const requested = typeof req.query.agency === "string" ? req.query.agency : undefined;
  const auth = requireCapability(req, res, "record:view_agency", { agency: requested });
  if (!auth) return;
  const own = ownKey(req, res, auth);
  if (!own) return;
  const name = FileNameSchema.safeParse(req.params.name);
  if (!name.success) {
    res.status(400).json({ error: "Unknown file name." });
    return;
  }
  const key = { ...own, agency: (isAdminRole(auth.role) && requested ? requested : auth.agency).toLowerCase() };
  // Links (and their audit entries) only for photos that exist: otherwise
  // anyone could flood the audit trail with opens of made-up files.
  try {
    if (!(await evidenceStorage.exists(fileKey(key, name.data)))) {
      res.status(404).json({ error: "No such photo for this record." });
      return;
    }
  } catch (error) {
    fail(res, error);
    return;
  }
  const exp = Date.now() + FILE_LINK_TTL_MS;
  const location = [key.agency, key.kind, key.id, name.data].map(encodeURIComponent).join("/");
  // Evidence access is recorded: who opened which photo, and when.
  recordAuditEvent({
    type: "agency_record",
    title: "Record photo opened",
    detail: `${key.kind} ${key.id}: ${name.data} (${key.agency})`,
    actorUserId: auth.sub,
    actorAgency: auth.agency,
    targetId: key.id,
  });
  res.json({
    path: `/agency-record-files/${location}?exp=${exp}&sig=${fileSignature(key, name.data, exp)}`,
    expiresAt: new Date(exp).toISOString(),
  });
});

// Signed download: the signature is the grant, so no bearer token is needed.
router.get("/agency-record-files/:agency/:kind/:id/:name", async (req, res) => {
  const params = ParamsSchema.safeParse(req.params);
  const name = FileNameSchema.safeParse(req.params.name);
  const exp = Number(req.query.exp);
  const sig = typeof req.query.sig === "string" ? req.query.sig : "";
  const key = params.success ? { agency: String(req.params.agency).toLowerCase(), ...params.data } : null;
  if (!key || !name.success || !Number.isFinite(exp) || exp < Date.now()
    || !verifyPayloadSignature(`agency-record-file:${fileKey(key, name.data)}:${exp}`, sig)) {
    res.status(403).json({ error: "Invalid or expired link." });
    return;
  }
  try {
    const stream = await evidenceStorage.createReadStream(fileKey(key, name.data));
    if (!stream) {
      res.status(404).json({ error: "File not found." });
      return;
    }
    res.setHeader("Content-Type", FILE_TYPES[name.data.split(".").pop() ?? ""] ?? "application/octet-stream");
    res.setHeader("Cache-Control", "private, max-age=600");
    stream.pipe(res);
  } catch (error) {
    fail(res, error);
  }
});

export default router;
