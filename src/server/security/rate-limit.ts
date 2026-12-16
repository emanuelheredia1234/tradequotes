import "server-only";
import { env } from "../env";

// Requests a developer's own machine makes to the dev server. Exempt in development only, so
// repeated manual and automated test runs are not locked out; production counts every caller.
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

interface Bucket {
  count: number;
  resetAt: number;
}

const globalKey = Symbol.for("tradequotes.ratelimit");
type G = typeof globalThis & { [globalKey]?: Map<string, Bucket> };
const buckets: Map<string, Bucket> = ((globalThis as G)[globalKey] ??= new Map());

export interface RateLimitRule {
  /** Requests allowed per window. */
  limit: number;
  windowMs: number;
}

export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Fixed-window counter kept in process memory. Good enough to blunt abuse on a
 * single instance; with several instances each one enforces its own window.
 */
/** The developer's own machine against the dev server, which no limit should lock out. */
export function isDevLoopback(key: string): boolean {
  return LOOPBACK.has(key) && env().NODE_ENV === "development";
}

export function rateLimit(name: string, key: string, rule: RateLimitRule, now = Date.now()): RateLimitResult {
  if (isDevLoopback(key)) return { ok: true, remaining: rule.limit, retryAfterSeconds: 0 };
  const id = name + ":" + key;
  let bucket = buckets.get(id);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + rule.windowMs };
    buckets.set(id, bucket);
  }
  bucket.count += 1;
  if (buckets.size > 50_000) prune(now);
  const ok = bucket.count <= rule.limit;
  return {
    ok,
    remaining: Math.max(0, rule.limit - bucket.count),
    retryAfterSeconds: ok ? 0 : Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
  };
}

function prune(now: number) {
  for (const [id, b] of buckets) if (b.resetAt <= now) buckets.delete(id);
}

export function resetRateLimits(): void {
  buckets.clear();
}
