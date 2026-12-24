import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { isAdminRole, type AuthClaims } from "../lib/auth";
import { recordAuditEvent } from "../lib/auditStore";
import { logger } from "../lib/logger";
import { envInt, rateLimit, userOrAddress } from "../lib/rateLimit";
import { STOLEN_VEHICLE_STATUSES, stolenVehicleStore, type StolenVehicle } from "../lib/stolenVehicleStore";
import { getAuth, requireCapability } from "../middlewares/authMiddleware";

/**
 * Stolen-vehicle registry. Anyone may report a theft and read the reports
 * police have confirmed; staff of every agency read all of them so a plate
 * check flags the vehicle straight away. Only police and admins confirm or
 * close a report, and only they see who reported it.
 */
const router: IRouter = Router();

const reportLimiter = rateLimit({
  name: "stolen_vehicle_report",
  windowMs: envInt("STOLEN_VEHICLE_RATE_WINDOW_MS", 60 * 60 * 1000),
  max: envInt("STOLEN_VEHICLE_RATE_MAX", 10),
  message: "Too many stolen vehicle reports from this device. Try again later.",
});

const IdSchema = z.string().regex(/^theft-[\w-]{8,60}$/);
const text = (max: number) => z.string().trim().max(max);

const ReportSchema = z.object({
  id: IdSchema,
  plate: z.string().trim().min(2).max(15).transform((plate) => plate.toUpperCase()),
  make: text(40).default(""),
  model: text(40).default(""),
  color: text(30).default(""),
  year: text(10).default(""),
  description: text(500).default(""),
  location: text(200).default(""),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  reporterName: text(80).optional(),
  contactPhone: text(20).optional(),
  citizenReportReference: text(40).optional(),
});

const UpdateSchema = z
  .object({ status: z.enum(STOLEN_VEHICLE_STATUSES).optional(), verified: z.boolean().optional() })
  .refine((patch) => patch.status !== undefined || patch.verified !== undefined, "Nothing to change.");

/** Police and admins run the registry: they confirm, close, and may contact the reporter. */
function runsRegistry(auth: AuthClaims | undefined): boolean {
  return !!auth && (isAdminRole(auth.role) || auth.agency.toLowerCase() === "police");
}

function toView(vehicle: StolenVehicle, auth: AuthClaims | undefined) {
  if (runsRegistry(auth)) return vehicle;
  const { reporterName: _name, contactPhone: _phone, citizenReportReference: _reference, ...shared } = vehicle;
  return shared;
}

function fail(res: Response, error: unknown) {
  logger.error({ err: error }, "Stolen vehicle request failed");
  res.status(500).json({ error: "Internal error processing the request." });
}

// Open to the public, so anonymous callers are counted per address like the
// other public reads. Signed-in staff are counted each on their own: a station
// behind one address must not lose the registry because its devices poll it.
const listLimiter = rateLimit({
  name: "stolen_vehicle_list",
  keyFor: userOrAddress,
  windowMs: 10 * 60 * 1000,
  max: envInt("STOLEN_VEHICLE_LIST_RATE_MAX", 120),
  message: "Too many requests. Try again in a few minutes.",
});

router.get("/stolen-vehicles", listLimiter, async (req: Request, res: Response) => {
  const auth = getAuth(req);
  const requested = typeof req.query["ids"] === "string" ? req.query["ids"].split(",").slice(0, 20) : [];
  const ids = requested.filter((id) => IdSchema.safeParse(id).success);
  try {
    const vehicles = await stolenVehicleStore.list({ staff: !!auth, ids });
    res.json({ vehicles: vehicles.map((vehicle) => toView(vehicle, auth)) });
  } catch (error) {
    fail(res, error);
  }
});

router.post("/stolen-vehicles", reportLimiter, async (req: Request, res: Response) => {
  const body = ReportSchema.safeParse(req.body ?? {});
  if (!body.success) {
    res.status(400).json({ error: "Validation failed", issues: body.error.flatten() });
    return;
  }
  const auth = getAuth(req);
  try {
    const vehicle = await stolenVehicleStore.create(body.data, { verified: runsRegistry(auth), userId: auth?.sub });
    res.status(201).json({ vehicle: toView(vehicle, auth) });
  } catch (error) {
    fail(res, error);
  }
});

router.patch("/stolen-vehicles/:id", async (req: Request, res: Response) => {
  const auth = requireCapability(req, res, "stolen_vehicle:update");
  if (!auth) return;
  if (!runsRegistry(auth)) {
    res.status(403).json({ error: "Only police can confirm or close a stolen vehicle report.", code: "forbidden" });
    return;
  }
  const id = IdSchema.safeParse(req.params["id"]);
  const body = UpdateSchema.safeParse(req.body ?? {});
  if (!id.success || !body.success) {
    res.status(400).json({ error: "Validation failed" });
    return;
  }
  try {
    const vehicle = await stolenVehicleStore.update(id.data, body.data, auth.sub);
    if (!vehicle) {
      res.status(404).json({ error: "Stolen vehicle report not found." });
      return;
    }
    recordAuditEvent({
      type: "stolen_vehicle",
      title: "Stolen vehicle report updated",
      detail: `${vehicle.plate}: ${vehicle.status}, ${vehicle.verified ? "confirmed" : "unconfirmed"}`,
      actorUserId: auth.sub,
      actorAgency: auth.agency,
      targetId: vehicle.id,
    });
    res.json({ vehicle: toView(vehicle, auth) });
  } catch (error) {
    fail(res, error);
  }
});

export default router;
