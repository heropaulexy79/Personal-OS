import crypto from "node:crypto";
import { NextResponse } from "next/server";
import type { Transaction } from "firebase-admin/firestore";
import { unauthorizedResponse, verifyUserRequest, type VerifiedUser } from "@/server/auth/verify-user";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/services/agency-errors.ts must never be imported in browser code."
  );
}

export class AgencyServiceError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function stripUndefined<T>(obj: T): T {
  if (obj === null || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(stripUndefined) as unknown as T;
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (v !== undefined) clean[k] = stripUndefined(v);
  }
  return clean as T;
}

export function normalizeEmail(email?: string): string | undefined {
  const cleaned = email?.trim().toLowerCase();
  return cleaned || undefined;
}

export function normalizePhoneE164(phone?: string): string | undefined {
  const cleaned = phone?.trim().replace(/[\s()-]/g, "");
  return cleaned || undefined;
}

/**
 * Fail-closed `doNotContact` check (v1.3 C-05).
 * Only an explicit boolean `false` permits outreach.
 * Missing, null, undefined, or malformed values are treated as RESTRICTED (do NOT contact).
 */
export function isContactRestricted(contact: { doNotContact?: unknown }): boolean {
  return contact.doNotContact !== false;
}

export function buildEntityId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
}

export function buildDeterministicExternalId(
  prefix: string,
  userId: string,
  externalKey: string
): string {
  const hash = crypto
    .createHash("sha256")
    .update(`${userId.trim()}\n${externalKey.trim().toLowerCase()}`, "utf8")
    .digest("hex")
    .slice(0, 24);
  return `${prefix}_ext_${hash}`;
}

export function isAlreadyExistsError(err: unknown): boolean {
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? (err as { code?: unknown }).code
      : undefined;
  return code === 6 || code === "already-exists";
}

export function agencyErrorResponse(err: unknown, fallbackMessage: string): NextResponse {
  if (err instanceof AgencyServiceError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: err.status, headers: { "Cache-Control": "no-store" } }
    );
  }
  const maybeStatus =
    typeof err === "object" && err !== null && "status" in err
      ? Number((err as { status?: unknown }).status)
      : 500;
  const maybeCode =
    typeof err === "object" && err !== null && "code" in err
      ? String((err as { code?: unknown }).code)
      : "internal_error";
  if (maybeStatus >= 400 && maybeStatus < 500 && err instanceof Error) {
    return NextResponse.json(
      { error: err.message, code: maybeCode },
      { status: maybeStatus, headers: { "Cache-Control": "no-store" } }
    );
  }
  return NextResponse.json(
    { error: fallbackMessage, code: "internal_error" },
    { status: 500, headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * Owner-only authentication guard for `/api/agency/*`.
 * - Strictly requires a valid Firebase ID token (`verifyUserRequest`).
 * - Explicitly rejects `X-Demo-Mode: true` (401) — Demo Mode is strictly localStorage-only.
 * - Explicitly rejects Ayo/Hermes API keys (401/403).
 */
export async function requireOwnerAgencyRequest(
  req: Request
): Promise<{ ok: true; user: VerifiedUser; requestId: string } | { ok: false; response: NextResponse }> {
  const isDemoHeader = req.headers.get("x-demo-mode")?.trim().toLowerCase() === "true";
  const hasKeyId = Boolean(req.headers.get("x-ayo-key-id")?.trim());
  if (hasKeyId) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Service identity credentials are not permitted on owner-only Agency endpoints.",
          code: "owner_auth_required",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }
  if (isDemoHeader && !req.headers.get("authorization")?.trim()) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Demo Mode cannot access live Agency CRM APIs.",
          code: "demo_mode_blocked",
        },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  const verified = await verifyUserRequest(req);
  if (!verified.ok) {
    return { ok: false, response: unauthorizedResponse(verified) };
  }
  const requestId =
    req.headers.get("x-request-id")?.trim() ||
    `web_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
  return { ok: true, user: verified.user, requestId };
}

export async function assertDocOwnedInTx(
  tx: Transaction,
  db: FirebaseFirestore.Firestore,
  collectionName: string,
  docId: string,
  userId: string,
  notFoundCode: string,
  label: string
): Promise<Record<string, unknown>> {
  const snap = await tx.get(db.collection(collectionName).doc(docId));
  if (!snap.exists) {
    throw new AgencyServiceError(404, notFoundCode, `${label} not found.`);
  }
  const data = snap.data() as Record<string, unknown>;
  if (data.userId !== userId) {
    throw new AgencyServiceError(404, notFoundCode, `${label} not found.`);
  }
  return { ...data, id: snap.id };
}

