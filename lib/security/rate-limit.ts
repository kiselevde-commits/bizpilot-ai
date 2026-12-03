type Bucket = {
  count: number;
  resetAt: number;
};

/**
 * The buckets live on `globalThis`, not in module scope.
 *
 * `next dev` compiles every route handler into its own bundle, so module-level
 * state is duplicated per route: a user's budget would then count only the calls
 * that reached the same route, and the documented contract — one bucket per user
 * across the whole `proposals` group — would silently break. A process-wide map
 * is what the limiter is specified to be, and it keeps the test-only reset
 * effective for every route instead of only the one that served it.
 */
const globalStore = globalThis as typeof globalThis & {
  __bizpilotRateLimitBuckets?: Map<string, Bucket>;
};

const buckets = (globalStore.__bizpilotRateLimitBuckets ??= new Map<string, Bucket>());

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

export function rateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  const existing = buckets.get(key);

  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });

    return {
      allowed: true,
      remaining: Math.max(0, limit - 1),
      retryAfterSeconds: Math.ceil(windowMs / 1000),
    };
  }

  if (existing.count >= limit) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }

  existing.count += 1;

  return {
    allowed: true,
    remaining: Math.max(0, limit - existing.count),
    retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
  };
}

export function buildRateLimitKey(prefix: string, ip: string, userId?: string): string {
  return userId ? `${prefix}:user:${userId}` : `${prefix}:ip:${ip}`;
}

export function resetRateLimitStore(): void {
  buckets.clear();
}

export function rateLimitStoreSize(): number {
  return buckets.size;
}
