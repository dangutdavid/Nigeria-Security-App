import { randomInt } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import {
  getDb,
  isDbConfigured,
  setScopedLookup,
  trainingCertificates,
  trainingCourseSettings,
  type Database,
} from "@workspace/db";
import { logger } from "./logger";

export interface TrainingCertificate {
  id: string;
  courseId: string;
  courseTitle: string;
  holderName: string;
  userId: string | null;
  role: string;
  agency: string | null;
  score: number;
  total: number;
  issuedAt: string;
}

export type NewCertificate = Omit<TrainingCertificate, "id" | "issuedAt">;

export interface TrainingStore {
  issue(certificate: NewCertificate): Promise<TrainingCertificate>;
  /** The public verification lookup: one certificate by its code. */
  findById(id: string): Promise<TrainingCertificate | null>;
  listForUser(userId: string): Promise<TrainingCertificate[]>;
  /** Newest first; all agencies when agency is omitted. */
  list(filter: { agency?: string; limit: number }): Promise<TrainingCertificate[]>;
  /** Courses an administrator has switched off (a course with no setting is on). */
  disabledCourses(): Promise<Set<string>>;
  setEnabled(courseId: string, enabled: boolean, by: string): Promise<void>;
}

// No 0/O or 1/I/L, so a code read from paper is typed correctly.
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const CERTIFICATE_ID = /^CERT-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{10}$/;

export function newCertificateId(): string {
  let code = "";
  for (let i = 0; i < 10; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `CERT-${code}`;
}

class InMemoryTrainingStore implements TrainingStore {
  private readonly certificates: TrainingCertificate[] = [];
  private readonly disabled = new Set<string>();

  async issue(certificate: NewCertificate) {
    const issued = { ...certificate, id: newCertificateId(), issuedAt: new Date().toISOString() };
    this.certificates.push(issued);
    return issued;
  }
  async findById(id: string) {
    return this.certificates.find((certificate) => certificate.id === id) ?? null;
  }
  async listForUser(userId: string) {
    return this.certificates.filter((certificate) => certificate.userId === userId).reverse();
  }
  async list({ agency, limit }: { agency?: string; limit: number }) {
    return this.certificates
      .filter((certificate) => !agency || certificate.agency === agency)
      .reverse()
      .slice(0, limit);
  }
  async disabledCourses() {
    return new Set(this.disabled);
  }
  async setEnabled(courseId: string, enabled: boolean) {
    if (enabled) this.disabled.delete(courseId);
    else this.disabled.add(courseId);
  }
}

type CertificateRow = typeof trainingCertificates.$inferSelect;
const fromRow = (row: CertificateRow): TrainingCertificate => ({ ...row, issuedAt: row.issuedAt.toISOString() });

class DrizzleTrainingStore implements TrainingStore {
  constructor(private readonly db: Database) {}

  async issue(certificate: NewCertificate) {
    const issuedAt = new Date();
    const row = { ...certificate, id: newCertificateId(), issuedAt };
    // No RETURNING: a citizen may issue a certificate but not read the table.
    await this.db.insert(trainingCertificates).values(row);
    return fromRow(row);
  }
  async findById(id: string) {
    await setScopedLookup("certificate_id", id);
    const [row] = await this.db.select().from(trainingCertificates).where(eq(trainingCertificates.id, id)).limit(1);
    return row ? fromRow(row) : null;
  }
  async listForUser(userId: string) {
    const rows = await this.db
      .select()
      .from(trainingCertificates)
      .where(eq(trainingCertificates.userId, userId))
      .orderBy(desc(trainingCertificates.issuedAt));
    return rows.map(fromRow);
  }
  async list({ agency, limit }: { agency?: string; limit: number }) {
    const rows = await this.db
      .select()
      .from(trainingCertificates)
      .where(agency ? eq(trainingCertificates.agency, agency) : undefined)
      .orderBy(desc(trainingCertificates.issuedAt))
      .limit(limit);
    return rows.map(fromRow);
  }
  async disabledCourses() {
    const rows = await this.db
      .select({ courseId: trainingCourseSettings.courseId })
      .from(trainingCourseSettings)
      .where(eq(trainingCourseSettings.enabled, false));
    return new Set(rows.map((row) => row.courseId));
  }
  async setEnabled(courseId: string, enabled: boolean, by: string) {
    const values = { courseId, enabled, updatedBy: by, updatedAt: new Date() };
    await this.db
      .insert(trainingCourseSettings)
      .values(values)
      .onConflictDoUpdate({ target: trainingCourseSettings.courseId, set: { enabled, updatedBy: by, updatedAt: values.updatedAt } });
  }
}

function createTrainingStore(): TrainingStore {
  const db = getDb();
  if (db && isDbConfigured()) return new DrizzleTrainingStore(db);
  logger.warn("Training store: in-memory fallback (set DATABASE_URL to keep certificates)");
  return new InMemoryTrainingStore();
}

export const trainingStore: TrainingStore = createTrainingStore();
