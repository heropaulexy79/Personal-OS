import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { getAdminDb, isFirebaseAdminConfigured } from "@/server/firebase-admin";
import {
  FirestoreServiceIdentityStore,
  hashApiKeySha256,
  resolveSigningSecretRef,
  type ServiceIdentityStore,
} from "@/server/auth/service-identity-store";
import {
  FirestoreRateLimiter,
  type RateLimiter,
} from "@/server/rate-limit";
import type { ServiceActorName } from "@/types";

if (typeof window !== "undefined") {
  throw new Error("src/server/auth/verify-ayo.ts must never be imported in browser code.");
}

export type AyoScope =
  | "tasks:read"
  | "tasks:write"
  | "goals:read"
  | "notes:read_authorized"
  | "commitments:read"
  | "commitments:write"
  | "analytics:read"
  | "briefings:read"
  | "briefings:write"
  | "reviews:read"
  | "reviews:write"
  | "approvals:read"
  | "approvals:write"
  | "workflows:write"
  | "agency:opportunities:read"
  | "agency:opportunities:write"
  | "agency:contacts:read"
  | "agency:contacts:write"
  | "agency:activities:read"
  | "agency:activities:write"
  | "agency:proposals:read"
  | "agency:proposals:write"
  | "agency:finance:read"
  | "agency:executions:read"
  | "agency:executions:write";

const TIMESTAMP_WINDOW_SECONDS = 5 * 60; // 5 minutes
const NONCE_TTL_MS = 10 * 60 * 1000; // 10 minutes (2x timestamp window)
const MIN_NONCE_LENGTH = 16;

export interface NonceStore {
  /**
   * Atomically claims a nonce if unused.
   * Returns `true` if claimed (first use), or `false` if already seen (replay).
   */
  claim(nonceHash: string, expiresAtMs: number): Promise<boolean>;
}

/**
 * In-memory nonce store with expiry pruning (used for unit tests or when Admin Firestore is unavailable).
 */
export class MemoryNonceStore implements NonceStore {
  private entries = new Map<string, number>();

  async claim(nonceHash: string, expiresAtMs: number): Promise<boolean> {
    const now = Date.now();
    for (const [k, exp] of this.entries.entries()) {
      if (exp <= now) this.entries.delete(k);
    }
    const existing = this.entries.get(nonceHash);
    if (existing !== undefined && existing > now) {
      return false;
    }
    this.entries.set(nonceHash, expiresAtMs);
    return true;
  }

  clear(): void {
    this.entries.clear();
  }
}

/**
 * Firestore-backed atomic nonce store (`ayoNonces/{nonceHash}`).
 * Uses Firestore `.create()` which atomically fails with ALREADY_EXISTS on replay.
 * Configure a Firestore TTL policy on the `expiresAt` field for automatic cleanup.
 */
export class FirestoreNonceStore implements NonceStore {
  async claim(nonceHash: string, expiresAtMs: number): Promise<boolean> {
    const db = getAdminDb();
    const ref = db.collection("ayoNonces").doc(nonceHash);
    try {
      await ref.create({
        nonceHash,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(expiresAtMs),
      });
      return true;
    } catch (err: unknown) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? (err as { code?: unknown }).code
          : undefined;
      // gRPC ALREADY_EXISTS = 6
      if (code === 6 || code === "already-exists") {
        return false;
      }
      throw err;
    }
  }
}

const defaultMemoryNonceStore = new MemoryNonceStore();

function getDefaultNonceStore(): NonceStore {
  if (isFirebaseAdminConfigured()) {
    return new FirestoreNonceStore();
  }
  return defaultMemoryNonceStore;
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function buildCanonicalAyoPayload(params: {
  method: string;
  pathname: string;
  timestamp: string;
  nonce: string;
  rawBody: string;
}): string {
  const method = params.method.toUpperCase();
  const bodyHash = sha256Hex(params.rawBody);
  return `${method}\n${params.pathname}\n${params.timestamp}\n${params.nonce}\n${bodyHash}`;
}

export function computeAyoSignature(canonicalPayload: string, signingSecret: string): string {
  return crypto
    .createHmac("sha256", signingSecret)
    .update(canonicalPayload, "utf8")
    .digest("hex");
}

function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    // Perform a dummy comparison of equal length to reduce timing variance
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function timingSafeEqualHex(providedHex: string, expectedHex: string): boolean {
  if (!/^[a-fA-F0-9]+$/.test(providedHex) || providedHex.length !== expectedHex.length) {
    return false;
  }
  const bufA = Buffer.from(providedHex.toLowerCase(), "hex");
  const bufB = Buffer.from(expectedHex.toLowerCase(), "hex");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function cleanEnv(val?: string): string {
  if (!val) return "";
  return val.trim().replace(/^["']|["']$/g, "");
}

function parseTimestampToEpochSeconds(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{10}$/.test(trimmed)) {
    return Number(trimmed);
  }
  if (/^\d{13}$/.test(trimmed)) {
    return Math.floor(Number(trimmed) / 1000);
  }
  const parsedMs = Date.parse(trimmed);
  if (Number.isNaN(parsedMs)) return null;
  return Math.floor(parsedMs / 1000);
}

export interface AyoEnvConfig {
  apiKeys: string[];
  signingSecrets: string[];
  targetUserId: string;
  allowedScopes: Set<string>;
  revoked: boolean;
}

export function loadAyoEnvConfig(
  env: Record<string, string | undefined> = process.env
): { ok: true; config: AyoEnvConfig } | { ok: false; missing: string[] } {
  const missing: string[] = [];
  const primaryKey = cleanEnv(env.AYO_API_KEY);
  const previousKey = cleanEnv(env.AYO_API_KEY_PREVIOUS);
  const primarySecret = cleanEnv(env.AYO_SIGNING_SECRET);
  const previousSecret = cleanEnv(env.AYO_SIGNING_SECRET_PREVIOUS);
  const targetUserId = cleanEnv(env.AYO_TARGET_USER_ID);
  const scopesRaw = cleanEnv(env.AYO_ALLOWED_SCOPES);
  const revoked = cleanEnv(env.AYO_AUTH_DISABLED).toLowerCase() === "true";

  if (!primaryKey) missing.push("AYO_API_KEY");
  if (!primarySecret) missing.push("AYO_SIGNING_SECRET");
  if (!targetUserId) missing.push("AYO_TARGET_USER_ID");
  if (!scopesRaw) missing.push("AYO_ALLOWED_SCOPES");

  if (missing.length > 0) {
    return { ok: false, missing };
  }

  const apiKeys = [primaryKey, ...(previousKey ? [previousKey] : [])];
  const signingSecrets = [primarySecret, ...(previousSecret ? [previousSecret] : [])];
  const allowedScopes = new Set(
    scopesRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );

  return {
    ok: true,
    config: {
      apiKeys,
      signingSecrets,
      targetUserId,
      allowedScopes,
      revoked,
    },
  };
}

export interface VerifiedAyoContext {
  actor: "ayo";
  /** Specific authenticated service identity name (legacy env fallback uses "ayo_default"). */
  actorName?: ServiceActorName;
  /** Key ID from `X-Ayo-Key-Id` when authenticated via `serviceIdentities`. */
  keyId?: string;
  /** Authoritative userId resolved exclusively from server configuration (never from request body). */
  userId: string;
  requestId: string;
  grantedScopes: string[];
  channel: "telegram" | "whatsapp" | "cron" | "api";
  rawBody: string;
}

export type VerifyAyoResult =
  | { ok: true; context: VerifiedAyoContext }
  | {
      ok: false;
      status: 401 | 403 | 429 | 503;
      code:
        | "ayo_not_configured"
        | "ayo_revoked"
        | "identity_not_found"
        | "identity_revoked"
        | "secret_ref_missing"
        | "missing_api_key"
        | "invalid_api_key"
        | "missing_signature_headers"
        | "invalid_timestamp"
        | "expired_timestamp"
        | "invalid_nonce"
        | "reused_nonce"
        | "invalid_signature"
        | "insufficient_scope"
        | "rate_limited"
        | "nonce_store_error";
      message: string;
      retryAfterSeconds?: number;
    };

export async function verifyAyoRequest(
  req: Request,
  requiredScope: AyoScope,
  options?: {
    rawBody?: string;
    nowMs?: number;
    nonceStore?: NonceStore;
    identityStore?: ServiceIdentityStore;
    rateLimiter?: RateLimiter;
    env?: Record<string, string | undefined>;
  }
): Promise<VerifyAyoResult> {
  const env = options?.env ?? process.env;
  const globalRevoked = cleanEnv(env.AYO_AUTH_DISABLED).toLowerCase() === "true";
  if (globalRevoked) {
    return {
      ok: false,
      status: 403,
      code: "ayo_revoked",
      message: "Ayo API credentials have been revoked.",
    };
  }

  const keyIdHeader = req.headers.get("x-ayo-key-id")?.trim() || "";
  let actorName: ServiceActorName = "ayo_default";
  let resolvedKeyId: string | undefined;
  let targetUserId = "";
  let allowedScopes: Set<string>;
  let signingSecrets: string[] = [];
  let rateLimitPerMinute = 0;
  let keyMatches: (providedKey: string) => boolean;

  if (keyIdHeader) {
    // ---- Phase 0 Multi-Agent Path: uncached strong read on `serviceIdentities/{keyId}` ----
    if (!/^[a-zA-Z0-9_-]{3,80}$/.test(keyIdHeader)) {
      return {
        ok: false,
        status: 401,
        code: "invalid_api_key",
        message: "Malformed X-Ayo-Key-Id header.",
      };
    }

    if (!options?.identityStore && !isFirebaseAdminConfigured()) {
      return {
        ok: false,
        status: 503,
        code: "ayo_not_configured",
        message: "Service identity store is not configured.",
      };
    }

    const identityStore = options?.identityStore || new FirestoreServiceIdentityStore();
    const identity = await identityStore.getByKeyId(keyIdHeader);
    if (!identity) {
      return {
        ok: false,
        status: 401,
        code: "identity_not_found",
        message: "Unknown service identity.",
      };
    }

    if (!identity.enabled || Boolean(identity.revokedAt)) {
      return {
        ok: false,
        status: 403,
        code: "identity_revoked",
        message: "Service identity has been revoked or disabled.",
      };
    }

    // Resolve signing secret(s) strictly by Vercel env var NAME (never stored in Firestore)
    const primarySecret = resolveSigningSecretRef(identity.signingSecretRef, env);
    if (!primarySecret.ok) {
      return {
        ok: false,
        status: 503,
        code: "secret_ref_missing",
        message: `Signing secret reference "${primarySecret.missingRef}" is not configured.`,
      };
    }
    signingSecrets = [primarySecret.secret];
    if (identity.previousSigningSecretRef) {
      const prevSecret = resolveSigningSecretRef(identity.previousSigningSecretRef, env);
      if (prevSecret.ok) {
        signingSecrets.push(prevSecret.secret);
      }
    }

    const validKeyHashes = [
      identity.apiKeyHashSha256.toLowerCase(),
      ...(identity.previousApiKeyHashSha256
        ? [identity.previousApiKeyHashSha256.toLowerCase()]
        : []),
    ];
    keyMatches = (providedKey: string) => {
      const providedHash = hashApiKeySha256(providedKey).toLowerCase();
      return validKeyHashes.some((h) => timingSafeEqualString(providedHash, h));
    };

    actorName = identity.actorName;
    resolvedKeyId = identity.keyId;
    targetUserId = identity.targetUserId;
    allowedScopes = new Set(identity.allowedScopes);
    rateLimitPerMinute = Math.max(0, identity.rateLimitPerMinute || 0);
  } else {
    // ---- Temporary Legacy Fallback (retired after Phase 5 runs 7 clean days w/o legacy calls) ----
    const envResult = loadAyoEnvConfig(env);
    if (!envResult.ok) {
      return {
        ok: false,
        status: 503,
        code: "ayo_not_configured",
        message: "Ayo server authentication is not configured.",
      };
    }

    const { config } = envResult;
    if (config.revoked) {
      return {
        ok: false,
        status: 403,
        code: "ayo_revoked",
        message: "Ayo API credentials have been revoked.",
      };
    }

    signingSecrets = config.signingSecrets;
    targetUserId = config.targetUserId;
    allowedScopes = config.allowedScopes;
    keyMatches = (providedKey: string) =>
      config.apiKeys.some((validKey) => timingSafeEqualString(providedKey, validKey));
  }

  // 1. Validate Bearer API Key using timing-safe comparison (supports primary + rotation key)
  const authHeader = req.headers.get("authorization")?.trim() || "";
  const authParts = authHeader.split(/\s+/);
  if (authParts.length !== 2 || authParts[0].toLowerCase() !== "bearer" || !authParts[1]) {
    return {
      ok: false,
      status: 401,
      code: "missing_api_key",
      message: "Missing or malformed Authorization Bearer API key.",
    };
  }

  const providedKey = authParts[1];
  if (!keyMatches(providedKey)) {
    return {
      ok: false,
      status: 401,
      code: "invalid_api_key",
      message: "Invalid Ayo API key.",
    };
  }

  // 2. Validate required signed headers
  const timestampRaw = req.headers.get("x-ayo-timestamp")?.trim() || "";
  const nonce = req.headers.get("x-ayo-nonce")?.trim() || "";
  const signature = req.headers.get("x-ayo-signature")?.trim() || "";

  if (!timestampRaw || !nonce || !signature) {
    return {
      ok: false,
      status: 401,
      code: "missing_signature_headers",
      message: "Missing required X-Ayo-Timestamp, X-Ayo-Nonce, or X-Ayo-Signature header.",
    };
  }

  // 3. Validate timestamp is within ±5-minute window
  const tsEpochSec = parseTimestampToEpochSeconds(timestampRaw);
  if (tsEpochSec === null) {
    return {
      ok: false,
      status: 401,
      code: "invalid_timestamp",
      message: "X-Ayo-Timestamp must be a valid Unix timestamp or ISO-8601 date string.",
    };
  }

  const nowMs = options?.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  if (Math.abs(nowSec - tsEpochSec) > TIMESTAMP_WINDOW_SECONDS) {
    return {
      ok: false,
      status: 401,
      code: "expired_timestamp",
      message: "Request timestamp is outside the allowed 5-minute window.",
    };
  }

  // 4. Validate nonce format
  if (nonce.length < MIN_NONCE_LENGTH || nonce.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(nonce)) {
    return {
      ok: false,
      status: 401,
      code: "invalid_nonce",
      message: "X-Ayo-Nonce must be 16–128 alphanumeric, underscore, or hyphen characters.",
    };
  }

  // 5. Verify canonical HMAC-SHA256 signature (supports primary + rotation secret)
  const rawBody = options?.rawBody !== undefined ? options.rawBody : await req.text();
  const url = new URL(req.url);
  const canonical = buildCanonicalAyoPayload({
    method: req.method,
    pathname: url.pathname,
    timestamp: timestampRaw,
    nonce,
    rawBody,
  });

  const signatureMatched = signingSecrets.some((secret) => {
    const expected = computeAyoSignature(canonical, secret);
    return timingSafeEqualHex(signature, expected);
  });

  if (!signatureMatched) {
    return {
      ok: false,
      status: 401,
      code: "invalid_signature",
      message: "Invalid request signature.",
    };
  }

  // 6. Validate required permission scope
  if (!allowedScopes.has(requiredScope)) {
    return {
      ok: false,
      status: 403,
      code: "insufficient_scope",
      message: `Ayo credential is not authorized for scope "${requiredScope}".`,
    };
  }

  // 7. Enforce durable per-identity rate limit when configured (or injected)
  const effectiveRateLimiter =
    options?.rateLimiter ||
    (resolvedKeyId && isFirebaseAdminConfigured() ? new FirestoreRateLimiter() : null);
  if (effectiveRateLimiter && rateLimitPerMinute > 0) {
    const rl = await effectiveRateLimiter.check(
      resolvedKeyId || actorName,
      { maxRequests: rateLimitPerMinute, windowMs: 60_000 },
      nowMs
    );
    if (!rl.allowed) {
      return {
        ok: false,
        status: 429,
        code: "rate_limited",
        message: "Service identity rate limit exceeded.",
        retryAfterSeconds: rl.retryAfterSeconds,
      };
    }
  }

  // 8. Claim nonce atomically to prevent replay attacks
  const nonceStore = options?.nonceStore || getDefaultNonceStore();
  const nonceHash = sha256Hex(`${targetUserId}:${nonce}`);
  let claimed: boolean;
  try {
    claimed = await nonceStore.claim(nonceHash, nowMs + NONCE_TTL_MS);
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : "Unknown store error";
    console.error("[verifyAyoRequest] Nonce store / Firebase Admin error:", errMsg);
    return {
      ok: false,
      status: 503,
      code: "nonce_store_error",
      message:
        "Server authentication store failed. Verify Firebase Admin credentials (FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY) in Vercel logs.",
    };
  }
  if (!claimed) {
    return {
      ok: false,
      status: 401,
      code: "reused_nonce",
      message: "Request nonce has already been used.",
    };
  }

  const rawChannel = req.headers.get("x-ayo-channel")?.trim().toLowerCase();
  const channel: VerifiedAyoContext["channel"] =
    rawChannel === "telegram" || rawChannel === "whatsapp" || rawChannel === "cron"
      ? rawChannel
      : "api";

  const requestId =
    req.headers.get("x-request-id")?.trim() ||
    `ayo_${nowMs.toString(36)}_${crypto.randomBytes(4).toString("hex")}`;

  return {
    ok: true,
    context: {
      actor: "ayo",
      actorName,
      ...(resolvedKeyId ? { keyId: resolvedKeyId } : {}),
      userId: targetUserId,
      requestId,
      grantedScopes: Array.from(allowedScopes),
      channel,
      rawBody,
    },
  };
}

export function ayoAuthErrorResponse(
  result: Extract<VerifyAyoResult, { ok: false }>
): NextResponse {
  return NextResponse.json(
    {
      error: result.message,
      code: result.code,
    },
    {
      status: result.status,
      headers: {
        "Cache-Control": "no-store",
        ...(result.status === 429 && result.retryAfterSeconds
          ? { "Retry-After": String(result.retryAfterSeconds) }
          : {}),
      },
    }
  );
}

