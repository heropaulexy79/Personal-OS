import crypto from "node:crypto";
import type { Transaction } from "firebase-admin/firestore";
import type { IdempotencyRecord } from "@/types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/services/idempotency.ts must never be imported in browser code."
  );
}

const DEFAULT_IDEMPOTENCY_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export class IdempotencyConflictError extends Error {
  status = 409;
  code = "idempotency_key_mismatch";
  mismatchField: string;

  constructor(mismatchField: string, message?: string) {
    super(
      message ||
        `Idempotency-Key was previously used with a different ${mismatchField}.`
    );
    this.mismatchField = mismatchField;
  }
}

export function stableCanonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableCanonicalJson).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableCanonicalJson(v)}`)
    .join(",")}}`;
}

export function computeRequestBodyHash(rawOrParsedBody: string | unknown): string {
  let canonical: string;
  if (typeof rawOrParsedBody === "string") {
    if (!rawOrParsedBody.trim()) {
      canonical = "";
    } else {
      try {
        canonical = stableCanonicalJson(JSON.parse(rawOrParsedBody));
      } catch {
        canonical = rawOrParsedBody;
      }
    }
  } else {
    canonical = stableCanonicalJson(rawOrParsedBody);
  }
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * Produces a canonical endpoint string (normalized pathname + lexicographically sorted query params).
 */
export function canonicalizeEndpoint(urlString: string): string {
  const url = new URL(urlString);
  const pathname = url.pathname.replace(/\/+$/, "") || "/";
  const entries = Array.from(url.searchParams.entries()).sort(([ak, av], [bk, bv]) => {
    const kCmp = ak.localeCompare(bk);
    return kCmp !== 0 ? kCmp : av.localeCompare(bv);
  });
  if (entries.length === 0) return pathname;
  const qs = entries
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  return `${pathname}?${qs}`;
}

/**
 * Deterministic Firestore document ID keyed on (actor, userId, key).
 * Deliberately excludes method/endpoint/bodyHash so reusing the same key across
 * different endpoints or payloads explicitly triggers `409 idempotency_key_mismatch`.
 */
export function computeIdempotencyDocId(
  actor: string,
  userId: string,
  key: string
): string {
  const hash = crypto
    .createHash("sha256")
    .update(`${actor.trim()}\n${userId.trim()}\n${key.trim()}`, "utf8")
    .digest("hex");
  return `idem_${hash}`;
}

export interface IdempotencyCheckInput {
  actor: string;
  userId: string;
  key: string;
  httpMethod: string;
  canonicalEndpoint: string;
  requestBodyHash: string;
}

export type IdempotencyCheckResult =
  | { hit: false; docId: string }
  | { hit: true; record: IdempotencyRecord };

/**
 * Validates all 5 dimensions of an existing idempotency record.
 * Throws `IdempotencyConflictError` (409) if ANY dimension differs.
 */
export function validateIdempotencyMatch(
  existing: IdempotencyRecord,
  input: IdempotencyCheckInput
): void {
  const method = input.httpMethod.toUpperCase();
  if (existing.actor !== input.actor) {
    throw new IdempotencyConflictError("actor");
  }
  if (existing.userId !== input.userId) {
    throw new IdempotencyConflictError("userId");
  }
  if (existing.httpMethod.toUpperCase() !== method) {
    throw new IdempotencyConflictError("httpMethod");
  }
  if (existing.canonicalEndpoint !== input.canonicalEndpoint) {
    throw new IdempotencyConflictError("canonicalEndpoint");
  }
  if (existing.requestBodyHash !== input.requestBodyHash) {
    throw new IdempotencyConflictError("requestBodyHash");
  }
}

export function buildIdempotencyRecord(
  input: IdempotencyCheckInput & {
    resourceId: string;
    responseStatus: number;
    responseSnapshot?: Record<string, unknown>;
    now?: Date;
    ttlMs?: number;
  }
): IdempotencyRecord {
  const now = input.now || new Date();
  const ttlMs = input.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS;
  return {
    id: computeIdempotencyDocId(input.actor, input.userId, input.key),
    actor: input.actor,
    userId: input.userId,
    key: input.key.trim(),
    httpMethod: input.httpMethod.toUpperCase(),
    canonicalEndpoint: input.canonicalEndpoint,
    requestBodyHash: input.requestBodyHash,
    resourceId: input.resourceId,
    responseStatus: input.responseStatus,
    ...(input.responseSnapshot ? { responseSnapshot: input.responseSnapshot } : {}),
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + ttlMs),
  };
}

/**
 * Firestore transaction helper: MUST be called during the read phase (before any writes).
 */
export async function checkIdempotencyInTx(
  tx: Transaction,
  db: FirebaseFirestore.Firestore,
  input: IdempotencyCheckInput
): Promise<IdempotencyCheckResult> {
  const docId = computeIdempotencyDocId(input.actor, input.userId, input.key);
  const ref = db.collection("idempotencyKeys").doc(docId);
  const snap = await tx.get(ref);
  if (!snap.exists) {
    return { hit: false, docId };
  }
  const existing = snap.data() as IdempotencyRecord;
  validateIdempotencyMatch(existing, input);
  return { hit: true, record: existing };
}

/**
 * Firestore transaction helper: MUST be called during the write phase (after all reads).
 */
export function writeIdempotencyInTx(
  tx: Transaction,
  db: FirebaseFirestore.Firestore,
  record: IdempotencyRecord
): void {
  const ref = db.collection("idempotencyKeys").doc(record.id);
  tx.set(ref, record);
}

/**
 * In-memory idempotency store for unit tests.
 */
export class MemoryIdempotencyStore {
  private records = new Map<string, IdempotencyRecord>();

  check(input: IdempotencyCheckInput): IdempotencyCheckResult {
    const docId = computeIdempotencyDocId(input.actor, input.userId, input.key);
    const existing = this.records.get(docId);
    if (!existing) return { hit: false, docId };
    validateIdempotencyMatch(existing, input);
    return { hit: true, record: existing };
  }

  save(record: IdempotencyRecord): void {
    this.records.set(record.id, { ...record });
  }

  clear(): void {
    this.records.clear();
  }
}

