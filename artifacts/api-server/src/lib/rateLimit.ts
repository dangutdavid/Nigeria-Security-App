import type { NextFunction, Request, Response } from "express";
import { rateLimitRejections } from "./metrics";
import { getRedis } from "./redis";
import { logger } from "./logger";

/**
 * Fixed-window rate limiter with two backends:
 *
 *  - Redis (REDIS_URL set): counters shared across all API instances, so the
 *    limit is a hard global limit — the configuration production needs (E2).
 *  - In-process Map (default): per-instance windows, correct for a single
 *    instance and for local dev/tests.
 *
 * Failure posture: if Redis errors mid-request the limiter falls back to the
 * local window for that request — the API never 500s because the shared store
 * blinked, and a local bound still applies while Redis reconnects.
 */

interface WindowEntry {
  count: number;
  resetAt: number;
}

interface WindowHit {
  count: number;
  resetAt: number;
}

export interface RateLimitOptions {
  /** Window length in milliseconds. */
  windowMs: number;
  /** Max requests per window per key. */
  max: number;
  /** Derive the bucket key; defaults to client IP. */
  keyFor?: (req: Request) => string;
  /** Message returned with the 429. */
  message?: string;
  /** Label for the rate_limit_rejections_total metric; also namespaces Redis keys. */
  name?: string;
  /** Requests for which this returns true are not counted or limited at all. */
  skip?: (req: Request) => boolean;
  /**
   * Count only requests that fail (status 400 or above): a request that
   * succeeds gives its hit back, so a busy shared address is not limited for
   * doing what it is meant to do.
   */
  countFailuresOnly?: boolean;
}

/** Read a positive integer from the environment, else the fallback. */
export function envInt(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

// Atomic INCR + set-expiry-on-first-hit + read-ttl. One round trip per request.
const HIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
return {count, ttl}
`;

// Give a hit back, but never bring an expired window back as -1 with no expiry.
const UNHIT_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 1 then
  return redis.call('DECR', KEYS[1])
end
return 0
`;

/**
 * The key an address is counted under. One IPv6 subscriber is handed a whole
 * /64 (18 quintillion addresses), so counting each address separately would
 * let a single machine look like unlimited visitors: IPv6 counts by /64.
 */
export function addressGroup(ip: string | undefined): string {
  if (!ip) return "unknown";
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/**
 * The bucket for a caller: the signed-in user when there is one (attachAuth
 * runs before every route), otherwise the address group. Staff behind one
 * station or carrier address then each have their own allowance.
 */
export function userOrAddress(req: Request): string {
  const sub = (req as Request & { auth?: { sub?: string } }).auth?.sub;
  return sub ? `user:${sub}` : addressGroup(req.ip);
}

export function rateLimit(options: RateLimitOptions) {
  const buckets = new Map<string, WindowEntry>();
  const keyFor = options.keyFor ?? ((req: Request) => addressGroup(req.ip));
  const limiterName = options.name ?? "unnamed";

  // Opportunistic sweep so the map doesn't grow unbounded.
  function sweep(now: number) {
    if (buckets.size < 10_000) return;
    for (const [key, entry] of buckets) {
      if (entry.resetAt <= now) buckets.delete(key);
    }
  }

  function hitLocal(key: string, now: number): WindowHit {
    sweep(now);
    const entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      const fresh = { count: 1, resetAt: now + options.windowMs };
      buckets.set(key, fresh);
      return fresh;
    }
    entry.count += 1;
    return entry;
  }

  async function hitShared(key: string, now: number): Promise<WindowHit | null> {
    const redis = getRedis();
    if (!redis || redis.status !== "ready") return null;
    try {
      const result = (await redis.eval(
        HIT_SCRIPT,
        1,
        `ratelimit:${limiterName}:${key}`,
        String(options.windowMs),
      )) as [number, number];
      const [count, ttl] = result;
      return { count, resetAt: now + (ttl > 0 ? ttl : options.windowMs) };
    } catch (err) {
      logger.debug({ err, limiter: limiterName }, "Redis rate-limit hit failed — using local window");
      return null;
    }
  }

  async function unhit(key: string, shared: boolean, resetAt: number): Promise<void> {
    if (shared) {
      const redis = getRedis();
      if (!redis || redis.status !== "ready") return;
      try {
        await redis.eval(UNHIT_SCRIPT, 1, `ratelimit:${limiterName}:${key}`);
      } catch (err) {
        logger.debug({ err, limiter: limiterName }, "Redis rate-limit refund failed");
      }
      return;
    }
    const entry = buckets.get(key);
    // Only the window the hit was counted in: a new window starts from nothing.
    if (entry && entry.resetAt === resetAt && entry.count > 0) entry.count -= 1;
  }

  return async function rateLimitMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
    if (options.skip?.(req)) {
      next();
      return;
    }
    const now = Date.now();
    const key = keyFor(req);
    const sharedHit = await hitShared(key, now);
    const hit = sharedHit ?? hitLocal(key, now);

    if (hit.count > options.max) {
      rateLimitRejections.inc({ limiter: limiterName });
      res.setHeader("Retry-After", Math.max(1, Math.ceil((hit.resetAt - now) / 1000)).toString());
      res.status(429).json({
        error: options.message ?? "Too many requests. Please try again later.",
      });
      return;
    }
    if (options.countFailuresOnly) {
      const resetAt = hit.resetAt;
      res.once("finish", () => {
        if (res.statusCode < 400) void unhit(key, sharedHit !== null, resetAt);
      });
    }
    next();
  };
}
