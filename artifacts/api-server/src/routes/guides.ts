import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Router, type IRouter } from "express";
import { isAdminRole, signForPurpose, verifyForPurpose, type AuthClaims } from "../lib/auth";
import { logger } from "../lib/logger";
import { envInt, rateLimit } from "../lib/rateLimit";
import { getAuth, requireAuth } from "../middlewares/authMiddleware";
import { releaseRequestDb } from "../middlewares/dbContext";

/**
 * User guides as PDFs, one for each group of users. Each guide holds only the
 * parts its readers need: the public guide has no staff screens, an agency's
 * guide has that agency's work but nothing of the other agency's or of
 * administration. So the public guide downloads freely; a staff guide opens
 * only for signed-in staff of that agency (administrators: every guide),
 * through a short-lived signed link the app opens in the browser.
 *
 * The files live outside the code, in GUIDES_DIR, named
 * safety-security-guide-<id>.pdf. Without it, no guide is offered.
 */
const router: IRouter = Router();

export interface UserGuide {
  id: "citizen" | "frsc" | "npf" | "admin";
  title: string;
  audience: string;
  /** Who may download it; undefined: anyone. */
  allowed?: (auth: AuthClaims) => boolean;
}

export const USER_GUIDES: UserGuide[] = [
  { id: "citizen", title: "Citizen Guide", audience: "Members of the public" },
  {
    id: "frsc",
    title: "FRSC Staff Guide",
    audience: "FRSC officers, supervisors and commanders",
    allowed: (auth) => auth.agency === "frsc" || isAdminRole(auth.role),
  },
  {
    id: "npf",
    title: "Police Staff Guide",
    audience: "Nigeria Police Force officers, supervisors and commanders",
    allowed: (auth) => auth.agency === "police" || isAdminRole(auth.role),
  },
  {
    id: "admin",
    title: "Administrator Guide",
    audience: "Administrators and super administrators (the complete guide)",
    allowed: (auth) => isAdminRole(auth.role),
  },
];

const LINK_TTL_MS = 10 * 60 * 1000;
const PURPOSE = "user-guide-download";

const downloadLimiter = rateLimit({
  name: "guide_download",
  windowMs: 10 * 60 * 1000,
  max: envInt("GUIDE_DOWNLOAD_RATE_MAX", 30),
  message: "Too many downloads. Try again in a few minutes.",
});

const mayRead = (guide: UserGuide, auth: AuthClaims | undefined) => !guide.allowed || (!!auth && guide.allowed(auth));

function guideFile(guide: UserGuide): string | null {
  const dir = process.env["GUIDES_DIR"]?.trim();
  return dir ? path.join(path.resolve(dir), `safety-security-guide-${guide.id}.pdf`) : null;
}

async function exists(file: string | null): Promise<boolean> {
  if (!file) return false;
  return stat(file).then((s) => s.isFile(), () => false);
}

const findGuide = (id: string) => USER_GUIDES.find((guide) => guide.id === id);

/** The guides this caller may download (staff: their own agency's and the public one). */
router.get("/guides", async (req, res) => {
  const auth = getAuth(req);
  const shown = USER_GUIDES.filter((guide) => mayRead(guide, auth));
  const guides = await Promise.all(
    shown.map(async (guide) => ({
      id: guide.id,
      title: guide.title,
      audience: guide.audience,
      available: await exists(guideFile(guide)),
    })),
  );
  res.json({ guides });
});

/** A link to download one guide: plain for the public guide, signed for a staff guide. */
router.get("/guides/:id/link", async (req, res) => {
  const guide = findGuide(String(req.params.id));
  if (!guide) {
    res.status(404).json({ error: "No such guide." });
    return;
  }
  if (guide.allowed) {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!guide.allowed(auth)) {
      res.status(403).json({ error: "This guide is for another group of users." });
      return;
    }
  }
  if (!(await exists(guideFile(guide)))) {
    res.status(404).json({ error: "The user guide is not available on this server yet." });
    return;
  }
  if (!guide.allowed) {
    res.json({ path: `/guides/${guide.id}/pdf` });
    return;
  }
  const exp = Date.now() + LINK_TTL_MS;
  const sig = signForPurpose(PURPOSE, `${guide.id}:${exp}`);
  res.json({ path: `/guides/${guide.id}/pdf?exp=${exp}&sig=${sig}`, expiresAt: new Date(exp).toISOString() });
});

router.get("/guides/:id/pdf", downloadLimiter, async (req, res) => {
  const guide = findGuide(String(req.params.id));
  if (!guide) {
    res.status(404).json({ error: "No such guide." });
    return;
  }
  if (guide.allowed) {
    const { exp, sig } = req.query as { exp?: string; sig?: string };
    const expMs = Number(exp);
    if (!sig || !Number.isFinite(expMs) || expMs < Date.now() || !verifyForPurpose(PURPOSE, `${guide.id}:${expMs}`, sig)) {
      res.status(403).json({ error: "This download link is not valid or has expired. Open the guide from the app again." });
      return;
    }
  }
  const file = guideFile(guide);
  if (!file || !(await exists(file))) {
    res.status(404).json({ error: "The user guide is not available on this server yet." });
    return;
  }
  // No queries from here on: give the database connection back before streaming.
  releaseRequestDb(res);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="Safety-Security-Platform-${guide.title.replace(/\s+/g, "-")}.pdf"`);
  // A staff guide must not stay in a shared cache.
  res.setHeader("Cache-Control", guide.allowed ? "private, no-store" : "public, max-age=3600");
  const stream = createReadStream(file);
  stream.on("error", (err) => {
    logger.error({ err, guide: guide.id }, "User guide download failed");
    if (!res.headersSent) res.status(500).json({ error: "The guide could not be read." });
    else res.destroy();
  });
  res.once("close", () => stream.destroy());
  stream.pipe(res);
});

export default router;
