import { getPool, isDbConfigured } from "@workspace/db";
import { logger } from "./logger";

/**
 * Row-level security is silently skipped for superusers and BYPASSRLS roles.
 * If the API were (mis)configured to connect as one, every isolation policy
 * would turn off with no visible symptom — so check on boot. Production
 * refuses to start; development warns loudly (local Postgres superusers are
 * common there).
 */
export async function assertDatabaseRoleEnforcesRls(): Promise<void> {
  if (!isDbConfigured()) return;
  const pool = getPool();
  if (!pool) return;
  const { rows } = await pool.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
    "select rolname, rolsuper, rolbypassrls from pg_roles where rolname = current_user",
  );
  const role = rows[0];
  if (!role) return;
  if (role.rolsuper || role.rolbypassrls) {
    const message =
      `Database role "${role.rolname}" bypasses row-level security (superuser/BYPASSRLS). ` +
      "Connect the API as the restricted runtime role (nsa_app) — see docs/security/ROW_LEVEL_SECURITY.md.";
    if (process.env.NODE_ENV === "production") throw new Error(message);
    logger.warn(message + " Tenant isolation is NOT enforced by the database in this process.");
    return;
  }
  const unprotected = await tablesWithoutRls();
  if (unprotected.length > 0) {
    const message =
      `Row-level security is off for ${unprotected.join(", ")}. ` +
      'Apply the migrations ("pnpm --filter @workspace/db run migrate"); never use drizzle-kit push, which drops the policies.';
    if (process.env.NODE_ENV === "production") throw new Error(message);
    logger.warn(message);
    return;
  }
  logger.info({ role: role.rolname }, "Database role enforces row-level security");
}

/**
 * Application tables whose row-level security is not switched on and forced.
 * A schema push, or a table created without its migration, shows up here.
 */
export async function tablesWithoutRls(): Promise<string[]> {
  const pool = getPool();
  if (!pool) return [];
  const { rows } = await pool.query<{ relname: string }>(
    `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')
       and (not c.relrowsecurity or not c.relforcerowsecurity)
     order by c.relname`,
  );
  return rows.map((row) => row.relname);
}
