import "./loadSecrets";
import app from "./app";
import { initAuth } from "./lib/auth";
import { initAgencies } from "./lib/agencyStore";
import { logger } from "./lib/logger";
import { assertDatabaseRoleEnforcesRls } from "./lib/dbSafety";
import { assertEvidenceStorageWritable } from "./lib/evidenceStorage";
import { startHeartbeat } from "./lib/betterStack";
import { getRedis } from "./lib/redis";

const rawPort = process.env["PORT"];
const fallbackPort = process.env["API_PORT"] ?? "8081";

const port = Number(rawPort ?? fallbackPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

async function start(): Promise<void> {
  // Refuse to run with tenant isolation silently disabled (production).
  await assertDatabaseRoleEnforcesRls();
  // Refuse to run where citizen photos could not be saved (production).
  await assertEvidenceStorageWritable();
  // Connect Redis before traffic so the first requests use shared state.
  getRedis();
  // Seed demo auth users (DB mode) before accepting traffic; never blocks on a
  // missing/unreachable database.
  await initAuth();
  // Seed the built-in agency registry (DB mode) — idempotent, never throws.
  await initAgencies();

  const server = app.listen(port, (err) => {
    if (err) {
      logger.error({ err }, "Error listening on port");
      process.exit(1);
    }

    logger.info({ port }, "Server listening");
    // Dead-man's switch for Better Stack Uptime (no-op unless configured).
    startHeartbeat((err) => logger.warn({ err }, "Better Stack heartbeat failed"));
  });
  // A client that trickles its headers or body must not hold a connection
  // (and with it a database connection) open indefinitely.
  server.headersTimeout = 20_000;
  server.requestTimeout = 120_000;
}

void start();
