import { EventEmitter } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { getDb, getPool, withDbContext } from "@workspace/db";
import type { NextFunction, Request, Response } from "express";
import { dbContext } from "../src/middlewares/dbContext";
import { app } from "./helpers";

/**
 * A request must never keep a pooled database connection longer than it
 * needs: not when the client hangs up early, not while an upload body is still
 * arriving. Database-mode only (pnpm test:db).
 */
const dbMode = Boolean(process.env.DATABASE_URL);

function checkedOut(): number {
  const pool = getPool()!;
  return pool.totalCount - pool.idleCount;
}

async function settle(ms = 150): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function fakeExchange(method: string, path: string) {
  const req = Object.assign(new EventEmitter(), { method, path, socket: { destroyed: false } });
  const res = Object.assign(new EventEmitter(), {
    locals: {} as Record<string, unknown>,
    destroyed: false,
    writableEnded: false,
    headersSent: false,
  });
  return { req: req as unknown as Request, res: res as unknown as Response & EventEmitter };
}

describe.skipIf(!dbMode)("database connection lease", () => {
  it("gives the connection back when the client hangs up while it is being checked out", async () => {
    await settle();
    const before = checkedOut();
    const { req, res } = fakeExchange("GET", "/api/road-alerts");
    let reached = false;
    dbContext(req, res, (() => {
      reached = true;
    }) as NextFunction);
    // The client goes away before the connection arrives.
    Object.assign(res, { destroyed: true });
    res.emit("close");
    await settle(300);
    expect(reached).toBe(false);
    expect(checkedOut()).toBe(before);
  });

  it("refuses queries that run after the request's connection was released", async () => {
    let late: Promise<unknown> | undefined;
    await withDbContext({ role: "anonymous" }, async () => {
      late = settle(50).then(() => getDb()!.execute(sql`select 1`));
    });
    const error = await late!.then(() => null, (err: Error & { cause?: Error }) => err);
    expect(`${error?.message} ${error?.cause?.message}`).toMatch(/already been released/);
  });

  it("takes no connection for an assistant path written in another case", async () => {
    const before = checkedOut();
    const { req, res } = fakeExchange("POST", "/api/Assistant/chat");
    let reached = false;
    dbContext(req, res, (() => {
      reached = true;
    }) as NextFunction);
    expect(reached).toBe(true);
    await settle();
    expect(checkedOut()).toBe(before);
  });

  it("holds no connection while an upload body is still arriving", async () => {
    await settle();
    const before = checkedOut();
    const { port } = app.address() as AddressInfo;
    const upload = http.request({
      host: "127.0.0.1",
      port,
      method: "PUT",
      path: "/api/reports/CIR-NONE/evidence/none/content",
      headers: { "content-type": "image/jpeg", "content-length": 1_000_000, "x-report-client-id": "slow-sender" },
    });
    upload.on("error", () => undefined);
    upload.write(Buffer.alloc(10));
    await settle(400);
    const during = checkedOut();
    upload.destroy();
    expect(during).toBe(before);
  });
});
