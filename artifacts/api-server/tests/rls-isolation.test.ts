import { describe, expect, it } from "vitest";
import pg from "pg";
import { sql } from "drizzle-orm";
import {
  agencyRecords, auditEvents, citizenReports, getDb, runAsSystem, setScopedLookup, stolenVehicles, trainingCertificates,
  trainingCourseSettings, withDbContext,
} from "@workspace/db";
import { tablesWithoutRls } from "../src/lib/dbSafety";

/**
 * Proves isolation is enforced by POSTGRES, not the API: these tests bypass
 * every route/store and query the tables directly under different caller
 * identities. Database-mode only (pnpm test:db); skipped in the in-memory run.
 */
const dbMode = Boolean(process.env.DATABASE_URL);

/** Drizzle wraps the Postgres error; the policy message is on the cause. */
async function rejectionText(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "resolved";
  } catch (err) {
    const e = err as Error & { cause?: { message?: string } };
    return `${e.message} ${e.cause?.message ?? ""}`;
  }
}

async function seedReport(agency: string, reference: string): Promise<void> {
  await runAsSystem(async () => {
    await getDb()!.insert(citizenReports).values({
      reference, incidentType: "road_crash", description: "rls isolation fixture",
      emergencyLevel: "low", suggestedAgency: agency as never, status: "submitted",
      location: "Fixture Rd", address: "Fixture Rd", locationSource: "manual", timeline: [],
    }).onConflictDoNothing();
  });
}

function countReports(where = sql`true`) {
  return getDb()!.select({ n: sql<number>`count(*)::int` }).from(citizenReports).where(where).then((r) => r[0]!.n);
}

describe.skipIf(!dbMode)("Postgres row-level security", () => {
  it("every application table has row-level security switched on and forced", async () => {
    // The start-up check refuses to run in production otherwise.
    expect(await tablesWithoutRls()).toEqual([]);
  });

  it("the runtime role cannot bypass RLS (not superuser, no BYPASSRLS)", async () => {
    const rows = await getDb()!.execute(sql`select rolsuper, rolbypassrls from pg_roles where rolname = current_user`);
    const r = rows.rows[0] as { rolsuper: boolean; rolbypassrls: boolean };
    expect(r.rolsuper).toBe(false);
    expect(r.rolbypassrls).toBe(false);
  });

  it("an agency sees only its own reports, even with no WHERE clause", async () => {
    await seedReport("frsc", "CIR-RLS-FRSC-0001");
    await seedReport("police", "CIR-RLS-POL-0001");
    const frscSeesPolice = await withDbContext({ role: "officer", agency: "frsc", userId: "u-frsc" },
      () => countReports(sql`${citizenReports.reference} = 'CIR-RLS-POL-0001'`));
    const policeSeesPolice = await withDbContext({ role: "officer", agency: "police", userId: "u-pol" },
      () => countReports(sql`${citizenReports.reference} = 'CIR-RLS-POL-0001'`));
    expect(frscSeesPolice).toBe(0);
    expect(policeSeesPolice).toBe(1);
  });

  it("officer-filed records are confined to their agency, for reads and writes", async () => {
    const row = { kind: "incident", id: "INC-RLS-1", payload: { id: "INC-RLS-1" }, createdBy: "u", updatedBy: "u" };
    const frsc = { role: "officer", agency: "frsc", userId: "u-frsc" } as const;
    const police = { role: "officer", agency: "police", userId: "u-pol" } as const;
    const count = () => getDb()!.select({ n: sql<number>`count(*)::int` }).from(agencyRecords)
      .where(sql`${agencyRecords.id} = 'INC-RLS-1'`).then((r) => r[0]!.n);

    await withDbContext(frsc, () => getDb()!.insert(agencyRecords).values({ agency: "frsc", ...row }).onConflictDoNothing());
    expect(await withDbContext(frsc, count)).toBe(1);
    expect(await withDbContext(police, count)).toBe(0);
    expect(await withDbContext({ role: "anonymous" }, count)).toBe(0);

    // Police can neither file a record under FRSC nor alter the FRSC one.
    const forged = withDbContext(police, () => getDb()!.insert(agencyRecords).values({ agency: "frsc", ...row, id: "INC-RLS-2" }));
    expect(await rejectionText(forged)).toMatch(/row-level security/);
    const touched = await withDbContext(police, () => getDb()!.update(agencyRecords).set({ payload: {} })
      .where(sql`${agencyRecords.id} = 'INC-RLS-1'`).returning({ id: agencyRecords.id }));
    expect(touched).toEqual([]);

    // A referral is shared with exactly one other agency, which may update it.
    const shared = { ...row, kind: "referral", id: "REF-RLS-1", payload: { id: "REF-RLS-1" }, sharedWith: "police" };
    const seen = () => getDb()!.select({ n: sql<number>`count(*)::int` }).from(agencyRecords)
      .where(sql`${agencyRecords.id} = 'REF-RLS-1'`).then((r) => r[0]!.n);
    await withDbContext(frsc, () => getDb()!.insert(agencyRecords).values({ agency: "frsc", ...shared }).onConflictDoNothing());
    expect(await withDbContext(police, seen)).toBe(1);
    expect(await withDbContext({ role: "officer", agency: "vio", userId: "u-vio" }, seen)).toBe(0);
    expect(await withDbContext({ role: "anonymous" }, seen)).toBe(0);
    const answered = await withDbContext(police, () => getDb()!.update(agencyRecords).set({ payload: { id: "REF-RLS-1", status: "acknowledged" } })
      .where(sql`${agencyRecords.id} = 'REF-RLS-1'`).returning({ id: agencyRecords.id }));
    expect(answered).toEqual([{ id: "REF-RLS-1" }]);
  });

  it("an unconfirmed stolen vehicle report is hidden from the public and only police can change it", async () => {
    const id = `theft-rls-${Date.now()}`;
    const anonymous = { role: "anonymous" } as const;
    const frsc = { role: "officer", agency: "frsc", userId: "u-frsc" } as const;
    const police = { role: "officer", agency: "police", userId: "u-pol" } as const;
    const count = () => getDb()!.select({ n: sql<number>`count(*)::int` }).from(stolenVehicles)
      .where(sql`${stolenVehicles.id} = ${id}`).then((r) => r[0]!.n);
    const confirm = () => getDb()!.update(stolenVehicles).set({ verified: true })
      .where(sql`${stolenVehicles.id} = ${id}`).returning({ id: stolenVehicles.id });

    // The public cannot file a report that is already confirmed.
    const forged = withDbContext(anonymous, () => getDb()!.insert(stolenVehicles).values({ id: `${id}-x`, plate: "RLS-1", verified: true }));
    expect(await rejectionText(forged)).toMatch(/row-level security/);

    await withDbContext(anonymous, () => getDb()!.insert(stolenVehicles).values({ id, plate: "RLS-1" }));
    expect(await withDbContext(anonymous, count)).toBe(0);
    expect(await withDbContext(anonymous, async () => {
      await setScopedLookup("stolen_vehicle_ids", `theft-other,${id}`);
      return count();
    })).toBe(1);
    expect(await withDbContext(frsc, count)).toBe(1);

    expect(await withDbContext(anonymous, confirm)).toEqual([]);
    expect(await withDbContext(frsc, confirm)).toEqual([]);
    expect(await withDbContext(police, confirm)).toEqual([{ id }]);
    expect(await withDbContext(anonymous, count)).toBe(1);
  });

  it("an e-certificate is read by its holder, its agency's leaders, admins, or whoever has its code", async () => {
    const id = `CERT-RLS${String(Date.now()).slice(-6)}`;
    const holder = { role: "officer", agency: "frsc", userId: "u-cert-holder" } as const;
    const count = () => getDb()!.select({ n: sql<number>`count(*)::int` }).from(trainingCertificates)
      .where(sql`${trainingCertificates.id} = ${id}`).then((r) => r[0]!.n);
    const row = { id, courseId: "frsc-field", courseTitle: "FRSC", holderName: "Rls Holder", score: 9, total: 10 };

    // Nobody can issue a certificate in someone else's name.
    const forged = withDbContext(holder, () => getDb()!.insert(trainingCertificates).values({ ...row, id: `${id}X`, userId: "u-someone-else", role: "officer", agency: "frsc" }));
    expect(await rejectionText(forged)).toMatch(/row-level security/);
    const anonymousStaff = withDbContext({ role: "anonymous" }, () => getDb()!.insert(trainingCertificates).values({ ...row, id: `${id}Y`, userId: null, role: "officer" }));
    expect(await rejectionText(anonymousStaff)).toMatch(/row-level security/);

    await withDbContext(holder, () => getDb()!.insert(trainingCertificates).values({ ...row, userId: holder.userId, role: "officer", agency: "frsc" }));
    expect(await withDbContext(holder, count)).toBe(1);
    expect(await withDbContext({ role: "officer", agency: "frsc", userId: "u-colleague" }, count)).toBe(0);
    expect(await withDbContext({ role: "supervisor", agency: "frsc", userId: "u-sv" }, count)).toBe(1);
    expect(await withDbContext({ role: "commander", agency: "police", userId: "u-cmd" }, count)).toBe(0);
    expect(await withDbContext({ role: "admin", agency: "admin", userId: "u-admin" }, count)).toBe(1);
    expect(await withDbContext({ role: "anonymous" }, count)).toBe(0);
    expect(await withDbContext({ role: "anonymous" }, async () => {
      await setScopedLookup("certificate_id", id);
      return count();
    })).toBe(1);
  });

  it("only an administrator switches a training course on or off", async () => {
    const off = (context: Parameters<typeof withDbContext>[0]) => withDbContext(context, () =>
      getDb()!.insert(trainingCourseSettings).values({ courseId: "rls-course", enabled: false }));
    expect(await rejectionText(off({ role: "commander", agency: "frsc", userId: "u-cmd" }))).toMatch(/row-level security/);
    await off({ role: "admin", agency: "admin", userId: "u-admin" });
    const seen = await withDbContext({ role: "anonymous" }, () => getDb()!.select().from(trainingCourseSettings)
      .where(sql`${trainingCourseSettings.courseId} = 'rls-course'`));
    expect(seen).toHaveLength(1);
    await runAsSystem(() => getDb()!.delete(trainingCourseSettings).where(sql`${trainingCourseSettings.courseId} = 'rls-course'`));
  });

  it("an officer cannot move a report out of their agency (reassignment is admin-only)", async () => {
    await seedReport("frsc", "CIR-RLS-FRSC-0002");
    const attempt = withDbContext({ role: "officer", agency: "frsc", userId: "u-frsc" }, () =>
      getDb()!.update(citizenReports).set({ assignedAgency: "police" })
        .where(sql`${citizenReports.reference} = 'CIR-RLS-FRSC-0002'`));
    expect(await rejectionText(attempt)).toMatch(/row-level security/);
  });

  it("an anonymous caller cannot enumerate reports", async () => {
    await seedReport("frsc", "CIR-RLS-FRSC-0003");
    const visible = await withDbContext({ role: "anonymous" }, () => countReports());
    expect(visible).toBe(0);
  });

  it("an admin sees across agencies", async () => {
    const visible = await withDbContext({ role: "admin", agency: "admin", userId: "u-admin" },
      () => countReports(sql`${citizenReports.reference} like 'CIR-RLS-%'`));
    expect(visible).toBeGreaterThanOrEqual(2);
  });

  it("a connection with no identity sees nothing (fail closed)", async () => {
    // Base pool connection, no context stamped: treated as anonymous.
    expect(await countReports()).toBe(0);
  });

  it("audit records cannot be altered by the app, even as system", async () => {
    await runAsSystem(async () => {
      await getDb()!.insert(auditEvents).values({ type: "system", title: "immutability probe", detail: "rls test" });
    });
    // Layer 1 — RLS: there is no UPDATE policy on audit tables, so the app
    // role's update matches zero rows.
    await runAsSystem(() =>
      getDb()!.update(auditEvents).set({ title: "tampered" }).where(sql`${auditEvents.title} = 'immutability probe'`));
    const titles = await runAsSystem(() =>
      getDb()!.select({ t: auditEvents.title }).from(auditEvents).where(sql`${auditEvents.detail} = 'rls test'`));
    expect(titles.map((r) => r.t)).not.toContain("tampered");
  });

  it("audit records are immutable even for a database superuser (trigger)", async () => {
    // Layer 2 — trigger: fires regardless of role, so even a DBA session or a
    // misconfigured superuser connection cannot rewrite history.
    const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_ADMIN_URL ?? process.env.DATABASE_URL });
    await admin.connect();
    try {
      const attempt = admin.query("update public.audit_events set title = 'tampered' where detail = 'rls test'");
      await expect(attempt).rejects.toThrow(/immutable/);
    } finally {
      await admin.end();
    }
  });

  it("identity never leaks between pooled connections", async () => {
    await withDbContext({ role: "admin", agency: "admin", userId: "u-admin" }, async () => undefined);
    // Next anonymous unit of work may reuse that same physical connection.
    expect(await withDbContext({ role: "anonymous" }, () => countReports())).toBe(0);
  });
});
