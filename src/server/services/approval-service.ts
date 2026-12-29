import crypto from "node:crypto";
import type { Transaction } from "firebase-admin/firestore";
import { getAdminDb } from "@/server/firebase-admin";
import type { ApprovalRequest, ApprovalStatus } from "@/types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/services/approval-service.ts must never be imported in browser code."
  );
}

export class ApprovalServiceError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

/**
 * Cryptographically binds an approval request to its exact actionType and payload.
 * Prevents an approval from being reused for a different action or modified payload.
 */
export function computeApprovalPayloadHash(
  actionType: string,
  payload: Record<string, unknown>
): string {
  return crypto
    .createHash("sha256")
    .update(`${actionType.trim()}\n${stableStringify(payload)}`, "utf8")
    .digest("hex");
}

export interface ApprovalRepository {
  listUserApprovals(userId: string): Promise<ApprovalRequest[]>;
  getApprovalById(id: string): Promise<ApprovalRequest | null>;
  createApprovalIfAbsent(
    req: ApprovalRequest
  ): Promise<{ created: boolean; approval: ApprovalRequest }>;
  decideAtomically(params: {
    id: string;
    userId: string;
    decision: "approved" | "rejected";
    decidedVia: "web" | "telegram" | "whatsapp";
    nowIso: string;
    onApprovedInTx?: (
      tx: Transaction,
      approval: ApprovalRequest
    ) => Promise<Partial<ApprovalRequest> | void>;
    onRejectedInTx?: (tx: Transaction, approval: ApprovalRequest) => Promise<void>;
  }): Promise<ApprovalRequest>;
  consumeAtomically(params: {
    id: string;
    userId: string;
    expectedActionType: string;
    expectedPayload: Record<string, unknown>;
    nowIso: string;
    tx?: Transaction;
  }): Promise<ApprovalRequest>;
}

function stripUndefined<T>(obj: T): T {
  if (obj === null || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(stripUndefined) as unknown as T;
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (v !== undefined) clean[k] = stripUndefined(v);
  }
  return clean as T;
}

export class FirestoreApprovalRepository implements ApprovalRepository {
  async listUserApprovals(userId: string): Promise<ApprovalRequest[]> {
    const db = getAdminDb();
    const snap = await db
      .collection("approvalRequests")
      .where("userId", "==", userId)
      .get();
    return snap.docs.map((d) => ({ ...(d.data() as ApprovalRequest), id: d.id }));
  }

  async getApprovalById(id: string): Promise<ApprovalRequest | null> {
    const db = getAdminDb();
    const snap = await db.collection("approvalRequests").doc(id).get();
    if (!snap.exists) return null;
    return { ...(snap.data() as ApprovalRequest), id: snap.id };
  }

  async createApprovalIfAbsent(
    approval: ApprovalRequest
  ): Promise<{ created: boolean; approval: ApprovalRequest }> {
    const db = getAdminDb();
    const ref = db.collection("approvalRequests").doc(approval.id);
    try {
      await ref.create(stripUndefined(approval));
      return { created: true, approval };
    } catch (err: unknown) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? (err as { code?: unknown }).code
          : undefined;
      if (code === 6 || code === "already-exists") {
        const snap = await ref.get();
        if (snap.exists) {
          return {
            created: false,
            approval: { ...(snap.data() as ApprovalRequest), id: snap.id },
          };
        }
      }
      throw err;
    }
  }

  async decideAtomically(params: {
    id: string;
    userId: string;
    decision: "approved" | "rejected";
    decidedVia: "web" | "telegram" | "whatsapp";
    nowIso: string;
    onApprovedInTx?: (
      tx: Transaction,
      approval: ApprovalRequest
    ) => Promise<Partial<ApprovalRequest> | void>;
    onRejectedInTx?: (tx: Transaction, approval: ApprovalRequest) => Promise<void>;
  }): Promise<ApprovalRequest> {
    const db = getAdminDb();
    const ref = db.collection("approvalRequests").doc(params.id);

    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        throw new ApprovalServiceError(404, "approval_not_found", "Approval request not found.");
      }
      const existing = { ...(snap.data() as ApprovalRequest), id: snap.id };
      if (existing.userId !== params.userId) {
        throw new ApprovalServiceError(404, "approval_not_found", "Approval request not found.");
      }
      if (existing.status !== "pending") {
        throw new ApprovalServiceError(
          409,
          "approval_already_decided",
          `Approval request has already been ${existing.status}.`
        );
      }
      if (existing.expiresAt <= params.nowIso) {
        const expired: ApprovalRequest = { ...existing, status: "expired" };
        tx.set(ref, stripUndefined(expired), { merge: true });
        throw new ApprovalServiceError(
          410,
          "approval_expired",
          "Approval request has expired and can no longer be approved."
        );
      }

      let updated: ApprovalRequest = {
        ...existing,
        status: params.decision,
        decidedAt: params.nowIso,
        decidedBy: params.userId,
        decidedVia: params.decidedVia,
      };
      if (params.decision === "approved" && params.onApprovedInTx) {
        const patch = await params.onApprovedInTx(tx, updated);
        if (patch) {
          updated = { ...updated, ...patch };
        }
      } else if (params.decision === "rejected" && params.onRejectedInTx) {
        await params.onRejectedInTx(tx, updated);
      }
      tx.set(ref, stripUndefined(updated), { merge: true });
      return updated;
    });
  }

  async consumeAtomically(params: {
    id: string;
    userId: string;
    expectedActionType: string;
    expectedPayload: Record<string, unknown>;
    nowIso: string;
    tx?: Transaction;
  }): Promise<ApprovalRequest> {
    const db = getAdminDb();
    const ref = db.collection("approvalRequests").doc(params.id);

    const run = async (tx: Transaction): Promise<ApprovalRequest> => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        throw new ApprovalServiceError(404, "approval_not_found", "Approval request not found.");
      }
      const existing = { ...(snap.data() as ApprovalRequest), id: snap.id };
      if (existing.userId !== params.userId) {
        throw new ApprovalServiceError(404, "approval_not_found", "Approval request not found.");
      }
      if (existing.status !== "approved") {
        throw new ApprovalServiceError(
          403,
          "approval_not_approved",
          `Approval status is "${existing.status}" and cannot be executed.`
        );
      }
      if (existing.consumedAt) {
        throw new ApprovalServiceError(
          409,
          "approval_already_consumed",
          "Approval has already been used (single-use enforcement)."
        );
      }
      const expectedHash = computeApprovalPayloadHash(
        params.expectedActionType,
        params.expectedPayload
      );
      if (existing.payloadHash !== expectedHash) {
        throw new ApprovalServiceError(
          403,
          "approval_payload_mismatch",
          "Action or payload does not match the approved request."
        );
      }

      const consumed: ApprovalRequest = { ...existing, consumedAt: params.nowIso };
      tx.set(ref, stripUndefined(consumed), { merge: true });
      return consumed;
    };

    return params.tx ? run(params.tx) : db.runTransaction(run);
  }
}

export interface CreateApprovalInput {
  actionType: string;
  summary: string;
  rationale: string;
  payload: Record<string, unknown>;
  expiresInMinutes?: number;
}

export async function createApprovalRequestForUser(
  userId: string,
  input: CreateApprovalInput,
  options?: { repo?: ApprovalRepository; idempotencyKey?: string; now?: Date }
): Promise<{ approval: ApprovalRequest; created: boolean }> {
  const repo = options?.repo || new FirestoreApprovalRepository();
  const now = options?.now || new Date();
  const nowIso = now.toISOString();
  const ttlMins = Math.min(Math.max(input.expiresInMinutes ?? 1440, 5), 10080); // 5m to 7d
  const expiresAt = new Date(now.getTime() + ttlMins * 60_000).toISOString();

  const id = options?.idempotencyKey
    ? `apr_idem_${crypto
        .createHash("sha256")
        .update(`${userId}:${options.idempotencyKey.trim()}`, "utf8")
        .digest("hex")
        .slice(0, 24)}`
    : `apr_${now.getTime().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;

  const approval: ApprovalRequest = {
    id,
    userId,
    requestedBy: "ayo",
    actionType: input.actionType.trim(),
    summary: input.summary.trim(),
    rationale: input.rationale.trim(),
    payload: input.payload,
    payloadHash: computeApprovalPayloadHash(input.actionType, input.payload),
    status: "pending",
    expiresAt,
    createdAt: nowIso,
  };

  const res = await repo.createApprovalIfAbsent(approval);
  if (!res.created && res.approval.userId !== userId) {
    throw new ApprovalServiceError(409, "idempotency_conflict", "Idempotency key conflict.");
  }
  return res;
}

export async function listApprovalsForUser(
  userId: string,
  filters?: { status?: ApprovalStatus; limit?: number },
  options?: { repo?: ApprovalRepository; now?: Date }
): Promise<{ approvals: ApprovalRequest[]; pendingCount: number }> {
  const repo = options?.repo || new FirestoreApprovalRepository();
  const nowIso = (options?.now || new Date()).toISOString();
  const all = (await repo.listUserApprovals(userId))
    .filter((a) => a.userId === userId)
    .map((a) =>
      a.status === "pending" && a.expiresAt <= nowIso
        ? { ...a, status: "expired" as const }
        : a
    );

  const pendingCount = all.filter((a) => a.status === "pending").length;
  let filtered = all;
  if (filters?.status) {
    filtered = filtered.filter((a) => a.status === filters.status);
  }
  filtered.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const limit = Math.min(Math.max(filters?.limit ?? 50, 1), 100);
  return { approvals: filtered.slice(0, limit), pendingCount };
}

/**
 * Owner-only decision handler (MUST ONLY be called from Firebase-authenticated owner routes,
 * NEVER from Ayo server-to-server routes).
 */
export async function decideApprovalRequestForOwner(
  ownerUid: string,
  approvalId: string,
  decision: "approved" | "rejected",
  options?: {
    decidedVia?: "web" | "telegram" | "whatsapp";
    repo?: ApprovalRepository;
    now?: Date;
    onApprovedInTx?: (
      tx: Transaction,
      approval: ApprovalRequest
    ) => Promise<Partial<ApprovalRequest> | void>;
    onRejectedInTx?: (tx: Transaction, approval: ApprovalRequest) => Promise<void>;
  }
): Promise<ApprovalRequest> {
  const repo = options?.repo || new FirestoreApprovalRepository();
  const nowIso = (options?.now || new Date()).toISOString();
  return repo.decideAtomically({
    id: approvalId,
    userId: ownerUid,
    decision,
    decidedVia: options?.decidedVia || "web",
    nowIso,
    onApprovedInTx: options?.onApprovedInTx,
    onRejectedInTx: options?.onRejectedInTx,
  });
}

/**
 * Verifies an approval is approved, unconsumed, and bound to the exact actionType + payload,
 * then atomically marks it consumed (single-use).
 */
export async function verifyAndConsumeApproval(
  userId: string,
  approvalId: string,
  expectedActionType: string,
  expectedPayload: Record<string, unknown>,
  options?: { repo?: ApprovalRepository; now?: Date; tx?: Transaction }
): Promise<ApprovalRequest> {
  const repo = options?.repo || new FirestoreApprovalRepository();
  return repo.consumeAtomically({
    id: approvalId,
    userId,
    expectedActionType,
    expectedPayload,
    nowIso: (options?.now || new Date()).toISOString(),
    tx: options?.tx,
  });
}

