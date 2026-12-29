import crypto from "node:crypto";
import { getAdminDb } from "@/server/firebase-admin";
import { getTodayInTimezone, resolveTimezone } from "@/lib/recurrence";
import type { Commitment, CommitmentChannel, CommitmentStatus } from "@/types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/services/commitment-service.ts must never be imported in browser code."
  );
}

export interface ListCommitmentsFilter {
  status?: CommitmentStatus;
  dueBefore?: string; // YYYY-MM-DD
  dueAfter?: string; // YYYY-MM-DD
  promisedTo?: string;
  limit?: number;
  offset?: number;
}

export interface CreateCommitmentInput {
  title: string;
  description?: string;
  promisedTo: string;
  channel?: CommitmentChannel;
  dueDate?: string;
  status?: CommitmentStatus;
  linkedTaskId?: string;
  linkedGoalId?: string;
  opportunityId?: string;
}

export interface UpdateCommitmentInput {
  title?: string;
  description?: string | null;
  promisedTo?: string;
  channel?: CommitmentChannel | null;
  dueDate?: string | null;
  status?: CommitmentStatus;
  linkedTaskId?: string | null;
  linkedGoalId?: string | null;
  opportunityId?: string | null;
}

export class CommitmentServiceError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const ALLOWED_COMMITMENT_TRANSITIONS: Record<
  CommitmentStatus,
  CommitmentStatus[]
> = {
  open: ["open", "kept", "renegotiated", "missed", "cancelled"],
  renegotiated: ["renegotiated", "open", "kept", "missed", "cancelled"],
  missed: ["missed", "renegotiated", "kept", "cancelled"],
  kept: ["kept", "open"],
  cancelled: ["cancelled", "open"],
};

export function isValidCommitmentTransition(
  from: CommitmentStatus,
  to: CommitmentStatus
): boolean {
  return ALLOWED_COMMITMENT_TRANSITIONS[from].includes(to);
}

export interface CommitmentRepository {
  getUserTimezone?(userId: string): Promise<string>;
  listUserCommitments(userId: string): Promise<Commitment[]>;
  getCommitmentById(id: string): Promise<Commitment | null>;
  saveCommitment(commitment: Commitment): Promise<void>;
  createCommitmentIfAbsent(
    commitment: Commitment
  ): Promise<{ created: boolean; commitment: Commitment }>;
  ownsTask(userId: string, taskId: string): Promise<boolean>;
  ownsGoal(userId: string, goalId: string): Promise<boolean>;
  ownsOpportunity?(userId: string, opportunityId: string): Promise<boolean>;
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

export class FirestoreCommitmentRepository implements CommitmentRepository {
  async getUserTimezone(userId: string): Promise<string> {
    const db = getAdminDb();
    const snap = await db.collection("userPreferences").doc(userId).get();
    const tz = snap.exists ? (snap.data()?.timezone as string | undefined) : undefined;
    return resolveTimezone(tz);
  }

  async listUserCommitments(userId: string): Promise<Commitment[]> {
    const db = getAdminDb();
    const snap = await db
      .collection("commitments")
      .where("userId", "==", userId)
      .get();
    return snap.docs.map((d) => ({ ...(d.data() as Commitment), id: d.id }));
  }

  async getCommitmentById(id: string): Promise<Commitment | null> {
    const db = getAdminDb();
    const snap = await db.collection("commitments").doc(id).get();
    if (!snap.exists) return null;
    return { ...(snap.data() as Commitment), id: snap.id };
  }

  async saveCommitment(commitment: Commitment): Promise<void> {
    const db = getAdminDb();
    await db
      .collection("commitments")
      .doc(commitment.id)
      .set(stripUndefined(commitment), { merge: true });
  }

  async createCommitmentIfAbsent(
    commitment: Commitment
  ): Promise<{ created: boolean; commitment: Commitment }> {
    const db = getAdminDb();
    const ref = db.collection("commitments").doc(commitment.id);
    try {
      await ref.create(stripUndefined(commitment));
      return { created: true, commitment };
    } catch (err: unknown) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? (err as { code?: unknown }).code
          : undefined;
      if (code === 6 || code === "already-exists") {
        const existingSnap = await ref.get();
        if (existingSnap.exists) {
          return {
            created: false,
            commitment: { ...(existingSnap.data() as Commitment), id: existingSnap.id },
          };
        }
      }
      throw err;
    }
  }

  async ownsTask(userId: string, taskId: string): Promise<boolean> {
    const db = getAdminDb();
    const snap = await db.collection("tasks").doc(taskId).get();
    return snap.exists && snap.data()?.userId === userId;
  }

  async ownsGoal(userId: string, goalId: string): Promise<boolean> {
    const db = getAdminDb();
    const snap = await db.collection("goals").doc(goalId).get();
    return snap.exists && snap.data()?.userId === userId;
  }

  async ownsOpportunity(userId: string, opportunityId: string): Promise<boolean> {
    const db = getAdminDb();
    const snap = await db.collection("agencyOpportunities").doc(opportunityId).get();
    return snap.exists && snap.data()?.userId === userId;
  }
}

function defaultRepo(): CommitmentRepository {
  return new FirestoreCommitmentRepository();
}

export async function listCommitmentsForUser(
  userId: string,
  filters: ListCommitmentsFilter = {},
  options?: { repo?: CommitmentRepository; now?: Date }
): Promise<{
  commitments: Commitment[];
  totalMatched: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  today: string;
  timezone: string;
}> {
  const repo = options?.repo || defaultRepo();
  const [timezone, all] = await Promise.all([
    repo.getUserTimezone ? repo.getUserTimezone(userId) : Promise.resolve(resolveTimezone()),
    repo.listUserCommitments(userId),
  ]);
  const today = getTodayInTimezone(timezone, options?.now);
  let filtered = all.filter((c) => c.userId === userId);

  if (filters.status) {
    filtered = filtered.filter((c) => c.status === filters.status);
  }
  if (filters.dueBefore) {
    filtered = filtered.filter(
      (c) => Boolean(c.dueDate) && (c.dueDate as string) <= filters.dueBefore!
    );
  }
  if (filters.dueAfter) {
    filtered = filtered.filter(
      (c) => Boolean(c.dueDate) && (c.dueDate as string) >= filters.dueAfter!
    );
  }
  if (filters.promisedTo) {
    const needle = filters.promisedTo.trim().toLowerCase();
    filtered = filtered.filter((c) => c.promisedTo.toLowerCase().includes(needle));
  }

  filtered.sort((a, b) => {
    const aDue = a.dueDate || "9999-12-31";
    const bDue = b.dueDate || "9999-12-31";
    if (aDue !== bDue) return aDue.localeCompare(bDue);
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  const totalMatched = filtered.length;
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);
  const offset = Math.max(filters.offset ?? 0, 0);
  const page = filtered.slice(offset, offset + limit);

  return {
    commitments: page,
    totalMatched,
    limit,
    offset,
    hasMore: offset + page.length < totalMatched,
    today,
    timezone,
  };
}

export async function createCommitmentForUser(
  userId: string,
  input: CreateCommitmentInput,
  options?: { repo?: CommitmentRepository; idempotencyKey?: string; now?: Date }
): Promise<{ commitment: Commitment; created: boolean }> {
  const repo = options?.repo || defaultRepo();

  if (input.linkedTaskId) {
    const validTask = await repo.ownsTask(userId, input.linkedTaskId);
    if (!validTask) {
      throw new CommitmentServiceError(
        400,
        "invalid_task_id",
        "Referenced linkedTaskId does not exist or does not belong to this user."
      );
    }
  }

  if (input.linkedGoalId) {
    const validGoal = await repo.ownsGoal(userId, input.linkedGoalId);
    if (!validGoal) {
      throw new CommitmentServiceError(
        400,
        "invalid_goal_id",
        "Referenced linkedGoalId does not exist or does not belong to this user."
      );
    }
  }

  if (input.opportunityId && repo.ownsOpportunity) {
    const validOpp = await repo.ownsOpportunity(userId, input.opportunityId);
    if (!validOpp) {
      throw new CommitmentServiceError(
        400,
        "invalid_opportunity_id",
        "Referenced opportunityId does not exist or does not belong to this user."
      );
    }
  }

  const now = options?.now || new Date();
  const nowIso = now.toISOString();
  const id = options?.idempotencyKey
    ? `com_idem_${crypto
        .createHash("sha256")
        .update(`${userId}:${options.idempotencyKey.trim()}`, "utf8")
        .digest("hex")
        .slice(0, 24)}`
    : `com_${now.getTime().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;

  const status: CommitmentStatus = input.status || "open";
  const isResolved = status === "kept" || status === "missed" || status === "cancelled";

  const commitment: Commitment = {
    id,
    userId,
    title: input.title.trim(),
    description: input.description?.trim() || undefined,
    promisedTo: input.promisedTo.trim(),
    channel: input.channel || undefined,
    dueDate: input.dueDate || undefined,
    status,
    linkedTaskId: input.linkedTaskId || undefined,
    linkedGoalId: input.linkedGoalId || undefined,
    opportunityId: input.opportunityId || undefined,
    source: "ayo",
    createdAt: nowIso,
    updatedAt: nowIso,
    resolvedAt: isResolved ? nowIso : undefined,
  };

  const result = await repo.createCommitmentIfAbsent(commitment);
  if (!result.created && result.commitment.userId !== userId) {
    throw new CommitmentServiceError(409, "idempotency_conflict", "Idempotency key conflict.");
  }
  return result;
}

export async function updateCommitmentForUser(
  userId: string,
  commitmentId: string,
  patch: UpdateCommitmentInput,
  options?: { repo?: CommitmentRepository; now?: Date }
): Promise<Commitment> {
  const repo = options?.repo || defaultRepo();
  const existing = await repo.getCommitmentById(commitmentId);
  if (!existing || existing.userId !== userId) {
    throw new CommitmentServiceError(404, "commitment_not_found", "Commitment not found.");
  }

  if (patch.status && !isValidCommitmentTransition(existing.status, patch.status)) {
    throw new CommitmentServiceError(
      400,
      "invalid_status_transition",
      `Cannot transition commitment from "${existing.status}" to "${patch.status}".`
    );
  }

  if (patch.linkedTaskId) {
    const validTask = await repo.ownsTask(userId, patch.linkedTaskId);
    if (!validTask) {
      throw new CommitmentServiceError(
        400,
        "invalid_task_id",
        "Referenced linkedTaskId does not exist or does not belong to this user."
      );
    }
  }

  if (patch.linkedGoalId) {
    const validGoal = await repo.ownsGoal(userId, patch.linkedGoalId);
    if (!validGoal) {
      throw new CommitmentServiceError(
        400,
        "invalid_goal_id",
        "Referenced linkedGoalId does not exist or does not belong to this user."
      );
    }
  }

  const nowIso = (options?.now || new Date()).toISOString();
  const nextStatus = patch.status ?? existing.status;
  const isResolved =
    nextStatus === "kept" || nextStatus === "missed" || nextStatus === "cancelled";

  const updated: Commitment = {
    ...existing,
    id: existing.id,
    userId: existing.userId,
    source: existing.source,
    title: patch.title !== undefined ? patch.title.trim() : existing.title,
    description:
      patch.description === null
        ? undefined
        : patch.description !== undefined
        ? patch.description.trim()
        : existing.description,
    promisedTo:
      patch.promisedTo !== undefined ? patch.promisedTo.trim() : existing.promisedTo,
    channel:
      patch.channel === null
        ? undefined
        : patch.channel !== undefined
        ? patch.channel
        : existing.channel,
    dueDate:
      patch.dueDate === null
        ? undefined
        : patch.dueDate !== undefined
        ? patch.dueDate
        : existing.dueDate,
    status: nextStatus,
    linkedTaskId:
      patch.linkedTaskId === null
        ? undefined
        : patch.linkedTaskId !== undefined
        ? patch.linkedTaskId
        : existing.linkedTaskId,
    linkedGoalId:
      patch.linkedGoalId === null
        ? undefined
        : patch.linkedGoalId !== undefined
        ? patch.linkedGoalId
        : existing.linkedGoalId,
    opportunityId:
      patch.opportunityId === null
        ? undefined
        : patch.opportunityId !== undefined
        ? patch.opportunityId
        : existing.opportunityId,
    resolvedAt: isResolved
      ? existing.resolvedAt || nowIso
      : patch.status !== undefined
      ? undefined
      : existing.resolvedAt,
    updatedAt: nowIso,
  };

  await repo.saveCommitment(updated);
  return updated;
}

