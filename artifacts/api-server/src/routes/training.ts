import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { isAdminRole, type AuthClaims } from "../lib/auth";
import { recordAuditEvent } from "../lib/auditStore";
import { certificatePdf, signatory } from "../lib/certificatePdf";
import { logger } from "../lib/logger";
import { envInt, rateLimit, userOrAddress } from "../lib/rateLimit";
import {
  canTakeCourse,
  findCourse,
  isRequiredFor,
  markQuiz,
  publicCourse,
  TRAINING_COURSES,
  type TrainingCourse,
} from "../lib/trainingCourses";
import { CERTIFICATE_ID, trainingStore, type TrainingCertificate } from "../lib/trainingStore";
import { getAuth, requireAuth, requireCapability } from "../middlewares/authMiddleware";

/**
 * E-learning: each group of users has its own courses (lib/trainingCourses).
 * The server marks every quiz, so an e-certificate cannot be had without
 * passing. Administrators switch courses on and off; a switched-off course is
 * hidden from everyone else and takes no answers, while certificates already
 * issued still verify.
 */
const router: IRouter = Router();

const attemptLimiter = rateLimit({
  name: "training_attempt",
  keyFor: userOrAddress,
  windowMs: 60 * 60 * 1000,
  max: envInt("TRAINING_ATTEMPT_RATE_MAX", 30),
  message: "Too many quiz attempts. Take a break and try again later.",
});

const verifyLimiter = rateLimit({
  name: "training_verify",
  windowMs: 10 * 60 * 1000,
  max: envInt("TRAINING_VERIFY_RATE_MAX", 60),
  message: "Too many certificate checks. Try again in a few minutes.",
});

const HolderName = z
  .string()
  .trim()
  .min(2, "Enter your full name for the certificate.")
  .max(80)
  .regex(/^\p{L}[\p{L} .'-]*$/u, "Use letters, spaces, full stops, apostrophes and hyphens only.");

function fail(res: Response, error: unknown) {
  logger.error({ err: error }, "Training request failed");
  res.status(500).json({ error: "Internal error processing the request." });
}

const caller = (auth: AuthClaims | undefined) => (auth ? { role: auth.role, agency: auth.agency } : undefined);

/** The course, if this caller may open it now; sends 404 otherwise. */
async function openCourse(req: Request, res: Response): Promise<TrainingCourse | null> {
  const auth = getAuth(req);
  const course = findCourse(String(req.params.id));
  const off = course ? (await trainingStore.disabledCourses()).has(course.id) : false;
  if (!course || !canTakeCourse(course, caller(auth)) || (off && !(auth && isAdminRole(auth.role)))) {
    res.status(404).json({ error: "This course is not available." });
    return null;
  }
  return course;
}

/** What anyone may see of a certificate: no user id. */
function certificateView(certificate: TrainingCertificate) {
  const { userId: _userId, ...shown } = certificate;
  return shown;
}

router.get("/training/courses", async (req, res) => {
  const auth = getAuth(req);
  try {
    const disabled = await trainingStore.disabledCourses();
    const admin = !!auth && isAdminRole(auth.role);
    const courses = TRAINING_COURSES.filter((course) => canTakeCourse(course, caller(auth)))
      .filter((course) => admin || !disabled.has(course.id))
      .map((course) => {
        const { lessons, questions, ...summary } = publicCourse(course);
        return {
          ...summary,
          lessonCount: lessons.length,
          questionCount: questions.length,
          required: isRequiredFor(course, caller(auth)),
          enabled: !disabled.has(course.id),
        };
      });
    res.json({ courses });
  } catch (error) {
    fail(res, error);
  }
});

router.get("/training/courses/:id", async (req, res) => {
  try {
    const course = await openCourse(req, res);
    if (course) res.json({ course: publicCourse(course) });
  } catch (error) {
    fail(res, error);
  }
});

router.post("/training/courses/:id/attempts", attemptLimiter, async (req, res) => {
  const auth = getAuth(req);
  try {
    const course = await openCourse(req, res);
    if (!course) return;
    if ((await trainingStore.disabledCourses()).has(course.id)) {
      res.status(409).json({ error: "This course is switched off, so it cannot be taken now." });
      return;
    }
    const body = z
      .object({
        answers: z.array(z.number().int().min(0).max(9)).length(course.questions.length, "Answer every question."),
        holderName: HolderName.optional(),
      })
      .safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: body.error.issues[0]?.message ?? "Validation failed" });
      return;
    }
    // A citizen names the certificate; staff certificates carry the account's name.
    if (!auth && !body.data.holderName) {
      res.status(400).json({ error: "Enter your full name for the certificate." });
      return;
    }
    const marked = markQuiz(course, body.data.answers);
    let certificate: TrainingCertificate | null = null;
    let alreadyHeld = false;
    if (marked.passed) {
      if (auth) {
        const held = (await trainingStore.listForUser(auth.sub)).find((item) => item.courseId === course.id);
        if (held) {
          certificate = held;
          alreadyHeld = true;
        }
      }
      if (!certificate) {
        certificate = await trainingStore.issue({
          courseId: course.id,
          courseTitle: course.title,
          holderName: auth ? auth.name : body.data.holderName!,
          userId: auth ? auth.sub : null,
          role: auth ? auth.role : "citizen",
          agency: auth ? auth.agency.toLowerCase() : null,
          score: marked.score,
          total: marked.total,
        });
        recordAuditEvent({
          type: "training",
          title: "E-certificate issued",
          detail: `${certificate.id} for ${course.title} (${marked.score}/${marked.total})`,
          actorUserId: auth?.sub,
          actorAgency: auth?.agency,
          targetId: certificate.id,
        });
      }
    }
    res.json({ ...marked, certificate: certificate ? certificateView(certificate) : null, alreadyHeld });
  } catch (error) {
    fail(res, error);
  }
});

router.get("/training/my-certificates", async (req, res) => {
  const auth = requireAuth(req, res);
  if (!auth) return;
  try {
    const certificates = await trainingStore.listForUser(auth.sub);
    res.json({ certificates: certificates.map(certificateView) });
  } catch (error) {
    fail(res, error);
  }
});

// Supervisors and commanders see their agency's certificates; administrators see all.
router.get("/training/certificates", async (req, res) => {
  const auth = requireCapability(req, res, "training:view_agency");
  if (!auth) return;
  const requested = typeof req.query["agency"] === "string" ? req.query["agency"].toLowerCase().slice(0, 40) : undefined;
  const agency = isAdminRole(auth.role) ? requested : auth.agency.toLowerCase();
  try {
    const certificates = await trainingStore.list({ agency, limit: 500 });
    res.json({ certificates: certificates.map(certificateView) });
  } catch (error) {
    fail(res, error);
  }
});

async function lookUp(req: Request, res: Response): Promise<TrainingCertificate | null> {
  const code = String(req.params.code).trim().toUpperCase();
  const certificate = CERTIFICATE_ID.test(code) ? await trainingStore.findById(code) : null;
  if (!certificate) res.status(404).json({ error: "No certificate has this code." });
  return certificate;
}

// Public: anyone holding the code can check the certificate is genuine.
router.get("/training/certificates/:code", verifyLimiter, async (req, res) => {
  try {
    const certificate = await lookUp(req, res);
    if (certificate) {
      res.set("Cache-Control", "no-store").json({ certificate: certificateView(certificate), signatory: signatory() });
    }
  } catch (error) {
    fail(res, error);
  }
});

/** The address printed on the certificate and in its QR code. */
function verifyUrl(req: Request, code: string): string | null {
  let origin = process.env["PUBLIC_WEB_ORIGIN"]?.replace(/\/+$/, "");
  if (!origin) {
    // Without a configured address, the app says where it runs; only a plain
    // web origin is accepted.
    const asked = typeof req.query["origin"] === "string" ? req.query["origin"] : "";
    try {
      const url = new URL(asked);
      if ((url.protocol === "https:" || url.protocol === "http:") && url.origin === asked) origin = url.origin;
    } catch {
      origin = undefined;
    }
  }
  return origin ? `${origin}/certificate/${code}` : null;
}

router.get("/training/certificates/:code/pdf", verifyLimiter, async (req, res) => {
  try {
    const certificate = await lookUp(req, res);
    if (!certificate) return;
    const pdf = certificatePdf(certificate, verifyUrl(req, certificate.id));
    res
      .set("Content-Type", "application/pdf")
      .set("Content-Disposition", `attachment; filename="e-certificate-${certificate.id}.pdf"`)
      .set("Cache-Control", "no-store")
      .send(pdf);
  } catch (error) {
    fail(res, error);
  }
});

router.get("/training/admin/courses", async (req, res) => {
  const auth = requireCapability(req, res, "training:manage");
  if (!auth) return;
  try {
    const [disabled, certificates] = await Promise.all([
      trainingStore.disabledCourses(),
      trainingStore.list({ limit: 10_000 }),
    ]);
    res.json({
      courses: TRAINING_COURSES.map((course) => ({
        id: course.id,
        title: course.title,
        audience: course.audience,
        enabled: !disabled.has(course.id),
        certificates: certificates.filter((item) => item.courseId === course.id).length,
      })),
    });
  } catch (error) {
    fail(res, error);
  }
});

router.patch("/training/admin/courses/:id", async (req, res) => {
  const auth = requireCapability(req, res, "training:manage");
  if (!auth) return;
  const course = findCourse(String(req.params.id));
  const body = z.object({ enabled: z.boolean() }).safeParse(req.body);
  if (!course) {
    res.status(404).json({ error: "No such course." });
    return;
  }
  if (!body.success) {
    res.status(400).json({ error: "Say whether the course is on or off." });
    return;
  }
  try {
    await trainingStore.setEnabled(course.id, body.data.enabled, auth.name);
    recordAuditEvent({
      type: "training",
      title: body.data.enabled ? "Training course switched on" : "Training course switched off",
      detail: course.title,
      severity: body.data.enabled ? "info" : "warning",
      actorUserId: auth.sub,
      actorAgency: auth.agency,
      targetId: course.id,
    });
    res.json({ id: course.id, enabled: body.data.enabled });
  } catch (error) {
    fail(res, error);
  }
});

export default router;
