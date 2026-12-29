import { getAdminDb } from "@/server/firebase-admin";
import { resolveTimezone } from "@/lib/recurrence";
import type { ScheduledWorkflow, WorkflowKey } from "@/types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/services/workflow-service.ts must never be imported in browser code."
  );
}

export const ALLOWED_WORKFLOW_KEYS: Record<WorkflowKey, string> = {
  daily_briefing: "Daily Executive Briefing",
  evening_checkin: "Evening Check-In",
  weekly_executive_review: "Weekly Executive Review",
  overdue_commitment_watchdog: "Overdue Commitment Watchdog",
  agency_lead_generation: "Agency Lead Generation",
};

export function isAllowedWorkflowKey(key: string): key is WorkflowKey {
  return Object.prototype.hasOwnProperty.call(ALLOWED_WORKFLOW_KEYS, key);
}

export class WorkflowServiceError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface WorkflowRepository {
  getUserTimezone(userId: string): Promise<string>;
  recordRunAtomically(params: {
    id: string;
    userId: string;
    workflowKey: WorkflowKey;
    label: string;
    timezone: string;
    runId: string;
    status: "success" | "failed" | "skipped";
    summary: string;
    deliveryChannel?: "telegram" | "whatsapp" | "web";
    nowIso: string;
  }): Promise<{ workflow: ScheduledWorkflow; idempotentReplay: boolean }>;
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

export class FirestoreWorkflowRepository implements WorkflowRepository {
  async getUserTimezone(userId: string): Promise<string> {
    const db = getAdminDb();
    const snap = await db.collection("userPreferences").doc(userId).get();
    const tz = snap.exists ? (snap.data()?.timezone as string | undefined) : undefined;
    return resolveTimezone(tz);
  }

  async recordRunAtomically(params: {
    id: string;
    userId: string;
    workflowKey: WorkflowKey;
    label: string;
    timezone: string;
    runId: string;
    status: "success" | "failed" | "skipped";
    summary: string;
    deliveryChannel?: "telegram" | "whatsapp" | "web";
    nowIso: string;
  }): Promise<{ workflow: ScheduledWorkflow; idempotentReplay: boolean }> {
    const db = getAdminDb();
    const ref = db.collection("scheduledWorkflows").doc(params.id);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const existing = snap.exists ? ({ ...(snap.data() as ScheduledWorkflow), id: snap.id }) : null;
      if (existing && existing.userId === params.userId && existing.lastRunId === params.runId) {
        return { workflow: existing, idempotentReplay: true };
      }
      const updated: ScheduledWorkflow = {
        id: params.id,
        userId: params.userId,
        workflowKey: params.workflowKey,
        label: params.label,
        enabled: existing?.enabled ?? false,
        timezone: params.timezone,
        deliveryChannel: params.deliveryChannel || existing?.deliveryChannel,
        lastRunId: params.runId,
        lastRunAt: params.nowIso,
        lastRunStatus: params.status,
        lastRunSummary: params.summary,
        runCount: (existing?.runCount ?? 0) + 1,
        updatedAt: params.nowIso,
      };
      tx.set(ref, stripUndefined(updated), { merge: true });
      return { workflow: updated, idempotentReplay: false };
    });
  }
}

export interface RecordWorkflowRunInput {
  runId: string;
  status: "success" | "failed" | "skipped";
  summary: string;
  deliveryChannel?: "telegram" | "whatsapp" | "web";
}

export async function recordWorkflowRunForUser(
  userId: string,
  rawKey: string,
  input: RecordWorkflowRunInput,
  options?: { repo?: WorkflowRepository; now?: Date }
): Promise<{ workflow: ScheduledWorkflow; idempotentReplay: boolean }> {
  if (!isAllowedWorkflowKey(rawKey)) {
    throw new WorkflowServiceError(
      400,
      "invalid_workflow_key",
      `Workflow key "${rawKey}" is not in the allowlist.`
    );
  }

  const repo = options?.repo || new FirestoreWorkflowRepository();
  const id = `wf_${userId}_${rawKey}`;
  const timezone = await repo.getUserTimezone(userId);
  const nowIso = (options?.now || new Date()).toISOString();

  return repo.recordRunAtomically({
    id,
    userId,
    workflowKey: rawKey,
    label: ALLOWED_WORKFLOW_KEYS[rawKey],
    timezone,
    runId: input.runId.trim(),
    status: input.status,
    summary: input.summary.trim().slice(0, 400),
    deliveryChannel: input.deliveryChannel,
    nowIso,
  });
}

