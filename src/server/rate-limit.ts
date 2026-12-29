if (typeof window !== "undefined") {
  throw new Error("src/server/rate-limit.ts must never be imported in browser code.");
}

export interface RateLimitConfig {
  maxRequests: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
}

interface BucketEntry {
  timestamps: number[];
}

const globalRateStore = globalThis as unknown as {
  __personalOsRateBuckets?: Map<string, BucketEntry>;
};

function getStore(): Map<string, BucketEntry> {
  if (!globalRateStore.__personalOsRateBuckets) {
    globalRateStore.__personalOsRateBuckets = new Map();
  }
  return globalRateStore.__personalOsRateBuckets;
}

export function checkRateLimit(
  bucketKey: string,
  config: RateLimitConfig,
  nowMs: number = Date.now()
): RateLimitResult {
  const store = getStore();
  const windowStart = nowMs - config.windowMs;
  const entry = store.get(bucketKey) || { timestamps: [] };

  // Sliding window prune
  entry.timestamps = entry.timestamps.filter((ts) => ts > windowStart);

  if (entry.timestamps.length >= config.maxRequests) {
    const oldest = entry.timestamps[0] || nowMs;
    const resetAtMs = oldest + config.windowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
    store.set(bucketKey, entry);
    return {
      allowed: false,
      limit: config.maxRequests,
      remaining: 0,
      resetAtMs,
      retryAfterSeconds,
    };
  }

  entry.timestamps.push(nowMs);
  store.set(bucketKey, entry);

  // Opportunistic cleanup to avoid unbounded memory growth
  if (store.size > 5000) {
    for (const [k, v] of store.entries()) {
      const pruned = v.timestamps.filter((ts) => ts > windowStart);
      if (pruned.length === 0) store.delete(k);
      else v.timestamps = pruned;
    }
  }

  return {
    allowed: true,
    limit: config.maxRequests,
    remaining: Math.max(0, config.maxRequests - entry.timestamps.length),
    resetAtMs: nowMs + config.windowMs,
    retryAfterSeconds: 0,
  };
}

export function resetRateLimitsForTest(): void {
  getStore().clear();
}

export function extractClientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "unknown";
}

/**
 * Replaceable async rate-limiter interface (Phase 0: Firestore minute-bucket counters;
 * can be swapped to Upstash Redis without changing API routes).
 */
export interface RateLimiter {
  check(
    bucketKey: string,
    config: RateLimitConfig,
    nowMs?: number
  ): Promise<RateLimitResult>;
}

export class MemoryRateLimiter implements RateLimiter {
  private buckets = new Map<string, BucketEntry>();

  async check(
    bucketKey: string,
    config: RateLimitConfig,
    nowMs: number = Date.now()
  ): Promise<RateLimitResult> {
    const windowStart = nowMs - config.windowMs;
    const entry = this.buckets.get(bucketKey) || { timestamps: [] };
    entry.timestamps = entry.timestamps.filter((ts) => ts > windowStart);

    if (entry.timestamps.length >= config.maxRequests) {
      const oldest = entry.timestamps[0] || nowMs;
      const resetAtMs = oldest + config.windowMs;
      this.buckets.set(bucketKey, entry);
      return {
        allowed: false,
        limit: config.maxRequests,
        remaining: 0,
        resetAtMs,
        retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000)),
      };
    }

    entry.timestamps.push(nowMs);
    this.buckets.set(bucketKey, entry);
    return {
      allowed: true,
      limit: config.maxRequests,
      remaining: Math.max(0, config.maxRequests - entry.timestamps.length),
      resetAtMs: nowMs + config.windowMs,
      retryAfterSeconds: 0,
    };
  }

  clear(): void {
    this.buckets.clear();
  }
}

/**
 * Firestore-backed minute-bucket rate limiter (`rateLimitBuckets/{key}_{YYYYMMDDHHmm}`).
 * Configure Firestore TTL policy on `expiresAt` (1h TTL) for automatic cleanup.
 */
export class FirestoreRateLimiter implements RateLimiter {
  async check(
    bucketKey: string,
    config: RateLimitConfig,
    nowMs: number = Date.now()
  ): Promise<RateLimitResult> {
    // Lazy-import to avoid circular initialization issues in unit tests
    const { getAdminDb } = await import("@/server/firebase-admin");
    const db = getAdminDb();

    const windowMs = Math.max(1000, config.windowMs);
    const windowIdx = Math.floor(nowMs / windowMs);
    const resetAtMs = (windowIdx + 1) * windowMs;
    const safeKey = bucketKey.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100);
    const docId = `${safeKey}_${windowIdx}`;
    const ref = db.collection("rateLimitBuckets").doc(docId);

    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const currentCount = snap.exists ? Number(snap.data()?.count || 0) : 0;

      if (currentCount >= config.maxRequests) {
        return {
          allowed: false,
          limit: config.maxRequests,
          remaining: 0,
          resetAtMs,
          retryAfterSeconds: Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000)),
        };
      }

      const nextCount = currentCount + 1;
      tx.set(ref, {
        id: docId,
        bucketKey: safeKey,
        count: nextCount,
        windowIdx,
        expiresAt: new Date(resetAtMs + 60 * 60 * 1000), // +1h TTL buffer
      });

      return {
        allowed: true,
        limit: config.maxRequests,
        remaining: Math.max(0, config.maxRequests - nextCount),
        resetAtMs,
        retryAfterSeconds: 0,
      };
    });
  }
}

