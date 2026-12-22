import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { AGENCY_RECORD_KINDS, agencyRecordStore, type AgencyRecordKey } from "../lib/agencyRecordStore";
import { recordAuditEvent } from "../lib/auditStore";
import { isAdminRole, type AuthClaims } from "../lib/auth";
import { logger } from "../lib/logger";
import { hasCapability } from "../lib/permissions";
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
const SaveSchema = z.object({ payload: z.record(z.string(), z.unknown()) });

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

router.put("/agency-records/:kind/:id", async (req, res) => {
  const auth = requireCapability(req, res, "record:write");
  if (!auth) return;
  const key = ownKey(req, res, auth);
  if (!key) return;
  const body = SaveSchema.safeParse(req.body ?? {});
  if (!body.success || body.data.payload["id"] !== key.id) {
    res.status(400).json({ error: "Body must be { payload } and payload.id must match the record id." });
    return;
  }
  try {
    res.json({ record: await agencyRecordStore.save(key, body.data.payload, auth.sub) });
  } catch (error) {
    fail(res, error);
  }
});

router.delete("/agency-records/:kind/:id", async (req, res) => {
  const auth = requireCapability(req, res, "record:write");
  if (!auth) return;
  const key = ownKey(req, res, auth);
  if (!key) return;
  try {
    // Supervisors and above may delete; otherwise only whoever first saved the record.
    if (!hasCapability(auth.role, "record:delete")) {
      const existing = await agencyRecordStore.get(key);
      if (existing && !existing.deleted && existing.createdBy !== auth.sub) {
        res.status(403).json({ error: "You don't have permission to do that.", code: "forbidden", capability: "record:delete" });
        return;
      }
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

export default router;
