import test from "node:test";
import assert from "node:assert/strict";

import { calculateDailyExecutionScore } from "@/lib/utils";
import {
  generateAndStoreDailyBriefing,
  getDailyBriefingForUser,
  type BriefingRepository,
  type BriefingWorkspaceSnapshot,
} from "@/server/services/briefing-service";
import {
  generateAndStoreWeeklyReview,
  getWeeklyReviewsForUser,
  WeeklyReviewServiceError,
  type WeeklyReviewRepository,
} from "@/server/services/weekly-review-service";
import {
  ApprovalServiceError,
  computeApprovalPayloadHash,
  createApprovalRequestForUser,
  decideApprovalRequestForOwner,
  listApprovalsForUser,
  verifyAndConsumeApproval,
  type ApprovalRepository,
} from "@/server/services/approval-service";
import {
  recordWorkflowRunForUser,
  WorkflowServiceError,
  type WorkflowRepository,
} from "@/server/services/workflow-service";
import type { ExecutiveDataSnapshot, ExecutiveRepository } from "@/server/services/executive-service";
import { buildCanonicalAyoPayload, computeAyoSignature } from "@/server/auth/verify-ayo";

import { GET as briefingGET, POST as briefingPOST } from "@/app/api/ayo/v1/briefings/daily/route";
import { GET as weeklyGET, POST as weeklyPOST } from "@/app/api/ayo/v1/reviews/weekly/route";
import { GET as approvalsGET, POST as approvalsPOST } from "@/app/api/ayo/v1/approvals/route";
import { POST as ownerDecidePOST } from "@/app/api/approvals/[id]/decide/route";
import { POST as workflowRunPOST } from "@/app/api/ayo/v1/workflows/[key]/runs/route";

import type { ApprovalRequest, DailyPlan, JournalEntry, ScheduledWorkflow, WeeklyReview } from "@/types";

const OWNER = "uid_owner_p4";

/* ============================================================================
 * In-Memory Repositories
 * ============================================================================ */

class InMemoryBriefingRepo implements BriefingRepository {
  plans = new Map<string, DailyPlan>();
  snapshot: Omit<BriefingWorkspaceSnapshot, "existingPlan">;

  constructor(snapshot: Omit<BriefingWorkspaceSnapshot, "existingPlan">) {
    this.snapshot = snapshot;
  }

  async getDailyPlan(userId: string, date: string): Promise<DailyPlan | null> {
    const p = this.plans.get(`plan_${userId}_${date}`);
    return p && p.userId === userId ? p : null;
  }

  async loadSnapshotForDate(userId: string, dateHint?: string): Promise<BriefingWorkspaceSnapshot> {
    const date = dateHint || "2026-12-02";
    return {
      ...this.snapshot,
      existingPlan: await this.getDailyPlan(userId, date),
    };
  }

  async saveBriefingAtomically(plan: DailyPlan, idempotencyKey?: string) {
    const existing = this.plans.get(plan.id);
    if (
      existing &&
      idempotencyKey &&
      existing.userId === plan.userId &&
      existing.briefing?.idempotencyKey === idempotencyKey
    ) {
      return { briefing: existing.briefing, idempotentReplay: true };
    }
    this.plans.set(plan.id, { ...plan });
    return { briefing: plan.briefing!, idempotentReplay: false };
  }
}

class InMemoryWeeklyRepo implements WeeklyReviewRepository {
  reviews = new Map<string, WeeklyReview>();
  notes: JournalEntry[] = [];

  async getReviewById(id: string): Promise<WeeklyReview | null> {
    return this.reviews.get(id) || null;
  }
  async listUserReviews(userId: string): Promise<WeeklyReview[]> {
    return Array.from(this.reviews.values()).filter((r) => r.userId === userId);
  }
  async saveReviewAtomically(review: WeeklyReview, forceOverwrite: boolean) {
    const existing = this.reviews.get(review.id);
    if (existing) {
      if (existing.userId === review.userId && existing.manuallyEdited && !forceOverwrite) {
        throw new WeeklyReviewServiceError(
          409,
          "review_manually_edited",
          "Weekly review was manually edited"
        );
      }
      this.reviews.set(review.id, { ...review, createdAt: existing.createdAt });
      return { review: { ...review, createdAt: existing.createdAt }, created: false };
    }
    this.reviews.set(review.id, { ...review });
    return { review, created: true };
  }
  async listAuthorizedNotesInPeriod(
    userId: string,
    startDate: string,
    endDate: string
  ): Promise<JournalEntry[]> {
    return this.notes.filter(
      (n) =>
        n.userId === userId &&
        n.ayoReadable === true &&
        n.date >= startDate &&
        n.date <= endDate
    );
  }
}

class InMemoryExecRepo implements ExecutiveRepository {
  snapshot: ExecutiveDataSnapshot;
  constructor(snapshot: ExecutiveDataSnapshot) {
    this.snapshot = snapshot;
  }
  async loadUserSnapshot(): Promise<ExecutiveDataSnapshot> {
    return this.snapshot;
  }
}

class InMemoryApprovalRepo implements ApprovalRepository {
  items = new Map<string, ApprovalRequest>();

  async listUserApprovals(userId: string): Promise<ApprovalRequest[]> {
    return Array.from(this.items.values()).filter((a) => a.userId === userId);
  }
  async getApprovalById(id: string): Promise<ApprovalRequest | null> {
    return this.items.get(id) || null;
  }
  async createApprovalIfAbsent(
    approval: ApprovalRequest
  ): Promise<{ created: boolean; approval: ApprovalRequest }> {
    const existing = this.items.get(approval.id);
    if (existing) return { created: false, approval: existing };
    this.items.set(approval.id, { ...approval });
    return { created: true, approval };
  }
  async decideAtomically(params: {
    id: string;
    userId: string;
    decision: "approved" | "rejected";
    decidedVia: "web" | "telegram" | "whatsapp";
    nowIso: string;
  }): Promise<ApprovalRequest> {
    const existing = this.items.get(params.id);
    if (!existing || existing.userId !== params.userId) {
      throw new ApprovalServiceError(404, "approval_not_found", "Not found");
    }
    if (existing.status !== "pending") {
      throw new ApprovalServiceError(409, "approval_already_decided", "Already decided");
    }
    if (existing.expiresAt <= params.nowIso) {
      this.items.set(params.id, { ...existing, status: "expired" });
      throw new ApprovalServiceError(410, "approval_expired", "Expired");
    }
    const updated: ApprovalRequest = {
      ...existing,
      status: params.decision,
      decidedAt: params.nowIso,
      decidedBy: params.userId,
      decidedVia: params.decidedVia,
    };
    this.items.set(params.id, updated);
    return updated;
  }
  async consumeAtomically(params: {
    id: string;
    userId: string;
    expectedActionType: string;
    expectedPayload: Record<string, unknown>;
    nowIso: string;
  }): Promise<ApprovalRequest> {
    const existing = this.items.get(params.id);
    if (!existing || existing.userId !== params.userId) {
      throw new ApprovalServiceError(404, "approval_not_found", "Not found");
    }
    if (existing.status !== "approved") {
      throw new ApprovalServiceError(403, "approval_not_approved", "Not approved");
    }
    if (existing.consumedAt) {
      throw new ApprovalServiceError(409, "approval_already_consumed", "Already consumed");
    }
    const expectedHash = computeApprovalPayloadHash(
      params.expectedActionType,
      params.expectedPayload
    );
    if (existing.payloadHash !== expectedHash) {
      throw new ApprovalServiceError(403, "approval_payload_mismatch", "Payload mismatch");
    }
    const consumed: ApprovalRequest = { ...existing, consumedAt: params.nowIso };
    this.items.set(params.id, consumed);
    return consumed;
  }
}

class InMemoryWorkflowRepo implements WorkflowRepository {
  workflows = new Map<string, ScheduledWorkflow>();
  timezone = "Europe/London";

  async getUserTimezone(): Promise<string> {
    return this.timezone;
  }
  async recordRunAtomically(params: {
    id: string;
    userId: string;
    workflowKey: ScheduledWorkflow["workflowKey"];
    label: string;
    timezone: string;
    runId: string;
    status: "success" | "failed" | "skipped";
    summary: string;
    deliveryChannel?: "telegram" | "whatsapp" | "web";
    nowIso: string;
  }) {
    const existing = this.workflows.get(params.id);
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
    this.workflows.set(params.id, updated);
    return { workflow: updated, idempotentReplay: false };
  }
}

/* ============================================================================
 * 1. Daily Briefing Tests
 * ============================================================================ */

test("Daily Briefing: aggregates real data in user timezone, excludes private notes, prevents duplicates via idempotencyKey", async () => {
  const repo = new InMemoryBriefingRepo({
    preferences: {
      timezone: "America/Los_Angeles",
      workStartHour: "08:30",
      workEndHour: "17:30",
      maxDailyWorkloadHours: 2,
    },
    tasks: [
      {
        id: "t_today",
        userId: OWNER,
        title: "Ship executive deck",
        status: "todo",
        priority: "urgent",
        dueDate: "2026-12-02",
        scheduledDate: "2026-12-02",
        estimatedMinutes: 150,
        actualMinutes: 0,
        category: "Leadership",
        recurrence: "none",
        subtasks: [],
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-02T00:00:00.000Z",
      },
      {
        id: "t_overdue",
        userId: OWNER,
        title: "Overdue legal signoff",
        status: "todo",
        priority: "high",
        dueDate: "2026-12-01",
        scheduledDate: "2026-12-01",
        estimatedMinutes: 30,
        actualMinutes: 0,
        category: "Business",
        recurrence: "none",
        subtasks: [],
        createdAt: "2026-11-30T00:00:00.000Z",
        updatedAt: "2026-11-30T00:00:00.000Z",
      },
    ],
    goals: [],
    milestones: [],
    projects: [],
    habits: [],
    habitEntries: [],
    focusSessions: [],
    commitments: [
      {
        id: "c1",
        userId: OWNER,
        title: "Send draft to Board",
        promisedTo: "Board",
        dueDate: "2026-12-03",
        status: "open",
        source: "web",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    authorizedNotes: [
      {
        id: "n_priv",
        userId: OWNER,
        type: "daily_reflection",
        title: "Private Thought",
        content: "Secret",
        date: "2026-12-02",
        tags: [],
        ayoReadable: false,
        createdAt: "2026-12-02T00:00:00.000Z",
        updatedAt: "2026-12-02T00:00:00.000Z",
      },
      {
        id: "n_pub",
        userId: OWNER,
        type: "lesson",
        title: "Allowed Note",
        content: "Focus early",
        date: "2026-12-02",
        tags: [],
        ayoReadable: true,
        createdAt: "2026-12-02T00:00:00.000Z",
        updatedAt: "2026-12-02T00:00:00.000Z",
      },
    ],
  });

  // 2026-12-03T02:00:00Z is still 2026-12-02 in LA
  const now = new Date("2026-12-03T02:00:00.000Z");
  const r1 = await generateAndStoreDailyBriefing(OWNER, {
    repo,
    now,
    idempotencyKey: "brief_run_20261202_001",
  });

  assert.equal(r1.idempotentReplay, false);
  assert.equal(r1.briefing.date, "2026-12-02");
  assert.equal(r1.briefing.timezone, "America/Los_Angeles");
  assert.equal(r1.briefing.todayTasks.length, 1);
  assert.equal(r1.briefing.overdueAlerts.length, 1);
  assert.equal(r1.briefing.commitmentReminders.length, 1);
  assert.equal(r1.authorizedNotesUsed, 1); // private note excluded
  assert.ok(r1.briefing.warnings.some((w) => w.includes("exceeds")));

  // Retry with same idempotencyKey -> returns stored briefing without regenerating
  const r2 = await generateAndStoreDailyBriefing(OWNER, {
    repo,
    now: new Date("2026-12-03T02:05:00.000Z"),
    idempotencyKey: "brief_run_20261202_001",
  });
  assert.equal(r2.idempotentReplay, true);
  assert.equal(r2.briefing.generatedAt, r1.briefing.generatedAt);

  // Retrieve stored briefing
  const fetched = await getDailyBriefingForUser(OWNER, "2026-12-02", { repo, now });
  assert.ok(fetched.briefing);
  assert.equal(fetched.briefing?.date, "2026-12-02");
});

/* ============================================================================
 * 2. Weekly Review Tests
 * ============================================================================ */

test("Weekly Review: aggregates 7-day data and protects manually edited reviews from overwrite", async () => {
  const weeklyRepo = new InMemoryWeeklyRepo();
  const execRepo = new InMemoryExecRepo({
    preferences: { timezone: "Europe/London" },
    tasks: [
      {
        id: "t1",
        userId: OWNER,
        title: "Completed task",
        status: "done",
        priority: "high",
        dueDate: "2026-12-02",
        scheduledDate: "2026-12-02",
        estimatedMinutes: 60,
        actualMinutes: 60,
        category: "Business",
        recurrence: "none",
        subtasks: [],
        completedAt: "2026-12-02T11:00:00.000Z",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-02T11:00:00.000Z",
      },
    ],
    goals: [],
    habits: [],
    habitEntries: [],
    focusSessions: [],
    commitments: [
      {
        id: "c1",
        userId: OWNER,
        title: "Kept promise",
        promisedTo: "Client",
        status: "kept",
        source: "web",
        createdAt: "2026-11-30T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        resolvedAt: "2026-12-01T00:00:00.000Z",
      },
    ],
  });

  const r1 = await generateAndStoreWeeklyReview(
    OWNER,
    { weekEnd: "2026-12-02" },
    { repo: weeklyRepo, executiveRepo: execRepo }
  );
  assert.equal(r1.created, true);
  assert.equal(r1.review.weekStart, "2026-11-26");
  assert.equal(r1.review.weekEnd, "2026-12-02");
  assert.equal(r1.review.tasksCompletedCount, 1);
  assert.equal(r1.review.commitmentsKeptCount, 1);

  // Mark review as manually edited by user
  weeklyRepo.reviews.set(r1.review.id, {
    ...r1.review,
    manuallyEdited: true,
    summary: "User edited",
  });

  // Attempt overwrite without forceOverwrite -> 409 Conflict
  await assert.rejects(
    () =>
      generateAndStoreWeeklyReview(
        OWNER,
        { weekEnd: "2026-12-02" },
        { repo: weeklyRepo, executiveRepo: execRepo }
      ),
    (err: unknown) =>
      err instanceof WeeklyReviewServiceError &&
      err.status === 409 &&
      err.code === "review_manually_edited"
  );

  // Retrieve reviews
  const listed = await getWeeklyReviewsForUser(OWNER, { weekEnd: "2026-12-02" }, { repo: weeklyRepo });
  assert.equal(listed.reviews.length, 1);
  assert.equal(listed.reviews[0].summary, "User edited");
});

/* ============================================================================
 * 3. Approval Workflows Security Tests
 * ============================================================================ */

test("Approvals: create, owner approve/reject, expiry, double-approval block, single-use & payload binding", async () => {
  const repo = new InMemoryApprovalRepo();
  const baseNow = new Date("2026-12-02T12:00:00.000Z");

  const { approval } = await createApprovalRequestForUser(
    OWNER,
    {
      actionType: "goal.archive",
      summary: "Archive Q3 Goal",
      rationale: "Superseded by Q4 roadmap",
      payload: { goalId: "goal_q3" },
      expiresInMinutes: 60,
    },
    { repo, now: baseNow, idempotencyKey: "apr_idem_key_001" }
  );
  assert.equal(approval.status, "pending");

  // Idempotent create returns existing
  const dup = await createApprovalRequestForUser(
    OWNER,
    {
      actionType: "goal.archive",
      summary: "Archive Q3 Goal",
      rationale: "Superseded",
      payload: { goalId: "goal_q3" },
    },
    { repo, now: baseNow, idempotencyKey: "apr_idem_key_001" }
  );
  assert.equal(dup.created, false);
  assert.equal(dup.approval.id, approval.id);

  // Owner approves
  const approved = await decideApprovalRequestForOwner(OWNER, approval.id, "approved", {
    repo,
    now: new Date("2026-12-02T12:10:00.000Z"),
  });
  assert.equal(approved.status, "approved");

  // Double-approval / re-decision rejected with 409
  await assert.rejects(
    () => decideApprovalRequestForOwner(OWNER, approval.id, "rejected", { repo }),
    (err: unknown) => err instanceof ApprovalServiceError && err.status === 409
  );

  // Attempting to execute with a DIFFERENT payload or actionType must fail with 403
  await assert.rejects(
    () =>
      verifyAndConsumeApproval(
        OWNER,
        approval.id,
        "goal.archive",
        { goalId: "goal_DIFFERENT" },
        { repo }
      ),
    (err: unknown) =>
      err instanceof ApprovalServiceError && err.code === "approval_payload_mismatch"
  );

  // Exact matching action + payload consumes once
  const consumed = await verifyAndConsumeApproval(
    OWNER,
    approval.id,
    "goal.archive",
    { goalId: "goal_q3" },
    { repo }
  );
  assert.ok(consumed.consumedAt);

  // Replay of already-consumed approval rejected with 409 (single-use)
  await assert.rejects(
    () =>
      verifyAndConsumeApproval(OWNER, approval.id, "goal.archive", { goalId: "goal_q3" }, { repo }),
    (err: unknown) =>
      err instanceof ApprovalServiceError && err.code === "approval_already_consumed"
  );

  // Expired approval cannot be approved
  const exp = await createApprovalRequestForUser(
    OWNER,
    {
      actionType: "commitment.cancel",
      summary: "Cancel old commitment",
      rationale: "Stale",
      payload: { commitmentId: "c_old" },
      expiresInMinutes: 10,
    },
    { repo, now: baseNow }
  );
  await assert.rejects(
    () =>
      decideApprovalRequestForOwner(OWNER, exp.approval.id, "approved", {
        repo,
        now: new Date("2026-12-02T13:00:00.000Z"),
      }),
    (err: unknown) => err instanceof ApprovalServiceError && err.status === 410
  );

  const list = await listApprovalsForUser(OWNER, {}, { repo, now: new Date("2026-12-02T13:00:00.000Z") });
  assert.equal(list.pendingCount, 0);
});

/* ============================================================================
 * 4. Workflow Runs Tests
 * ============================================================================ */

test("Workflow Runs: allowlisted keys succeed with idempotency, unknown keys rejected with 400", async () => {
  const repo = new InMemoryWorkflowRepo();

  await assert.rejects(
    () =>
      recordWorkflowRunForUser(
        OWNER,
        "arbitrary_unapproved_script",
        { runId: "run_1", status: "success", summary: "Should fail" },
        { repo }
      ),
    (err: unknown) => err instanceof WorkflowServiceError && err.code === "invalid_workflow_key"
  );

  const r1 = await recordWorkflowRunForUser(
    OWNER,
    "daily_briefing",
    { runId: "run_20261202_0700", status: "success", summary: "Prepared briefing", deliveryChannel: "telegram" },
    { repo }
  );
  assert.equal(r1.idempotentReplay, false);
  assert.equal(r1.workflow.runCount, 1);

  // Duplicate runId replay -> idempotent, runCount unchanged
  const r2 = await recordWorkflowRunForUser(
    OWNER,
    "daily_briefing",
    { runId: "run_20261202_0700", status: "success", summary: "Prepared briefing", deliveryChannel: "telegram" },
    { repo }
  );
  assert.equal(r2.idempotentReplay, true);
  assert.equal(r2.workflow.runCount, 1);

  // Concurrent Promise.all race with same new runId -> only 1 non-replay increment
  const [c1, c2] = await Promise.all([
    recordWorkflowRunForUser(
      OWNER,
      "daily_briefing",
      { runId: "run_concurrent_002", status: "success", summary: "Concurrent 1" },
      { repo }
    ),
    recordWorkflowRunForUser(
      OWNER,
      "daily_briefing",
      { runId: "run_concurrent_002", status: "success", summary: "Concurrent 2" },
      { repo }
    ),
  ]);
  assert.equal([c1.idempotentReplay, c2.idempotentReplay].filter(Boolean).length, 1);
  assert.equal(repo.workflows.get(`wf_${OWNER}_daily_briefing`)?.runCount, 2);
});

test("Execution Score: converts UTC completedAt into user timezone across UTC midnight boundary", () => {
  // Task completed at 2026-12-03T02:00:00Z = 2026-12-02 18:00 in America/Los_Angeles
  const scoreLA = calculateDailyExecutionScore({
    date: "2026-12-02",
    timezone: "America/Los_Angeles",
    tasks: [
      {
        id: "t_late",
        userId: OWNER,
        title: "Late evening completion",
        status: "done",
        priority: "high",
        estimatedMinutes: 30,
        actualMinutes: 30,
        category: "Business",
        recurrence: "none",
        subtasks: [],
        completedAt: "2026-12-03T02:00:00.000Z",
        createdAt: "2026-12-02T10:00:00.000Z",
        updatedAt: "2026-12-03T02:00:00.000Z",
      },
    ],
    habits: [],
    habitEntries: [],
    focusSessions: [],
    goals: [],
    focusTargetMinutes: 120,
    weights: { priorities: 50, habits: 0, focus: 0, goals: 50 },
  });
  assert.equal(scoreLA.details.completedToday, 1);
  assert.equal(scoreLA.total, 100);
});

/* ============================================================================
 * 5. Route-Level Auth, Anti-Self-Approval & Scope Tests
 * ============================================================================ */

function withTempAyoEnv(overrides: Record<string, string>, fn: () => Promise<void>) {
  const keys = [
    "AYO_API_KEY",
    "AYO_SIGNING_SECRET",
    "AYO_TARGET_USER_ID",
    "AYO_ALLOWED_SCOPES",
    "AYO_AUTH_DISABLED",
  ];
  const saved: Record<string, string | undefined> = {};
  for (const k of keys) saved[k] = process.env[k];
  for (const [k, v] of Object.entries(overrides)) process.env[k] = v;
  return fn().finally(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
}

function signedReq(method: string, url: string, bodyObj?: unknown) {
  const apiKey = "p4_test_api_key_32chars_abcdefgh";
  const secret = "p4_test_signing_secret_32chars_xyz";
  const rawBody = bodyObj !== undefined ? JSON.stringify(bodyObj) : "";
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `p4_nonce_${Math.random().toString(36).slice(2)}_${Date.now()}`;
  const canonical = buildCanonicalAyoPayload({
    method,
    pathname: new URL(url).pathname,
    timestamp: ts,
    nonce,
    rawBody,
  });
  const sig = computeAyoSignature(canonical, secret);
  return new Request(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "X-Ayo-Timestamp": ts,
      "X-Ayo-Nonce": nonce,
      "X-Ayo-Signature": sig,
    },
    body: method === "GET" ? undefined : rawBody,
  });
}

test("Phase 4 Routes: enforce auth (401), scopes (403), and prevent Ayo from approving its own requests", async () => {
  await withTempAyoEnv(
    {
      AYO_API_KEY: "p4_test_api_key_32chars_abcdefgh",
      AYO_SIGNING_SECRET: "p4_test_signing_secret_32chars_xyz",
      AYO_TARGET_USER_ID: OWNER,
      AYO_ALLOWED_SCOPES: "tasks:read", // missing Phase 4 scopes
      AYO_AUTH_DISABLED: "false",
    },
    async () => {
      // Missing auth -> 401
      assert.equal((await briefingGET(new Request("https://personal-os.example/api/ayo/v1/briefings/daily"))).status, 401);
      assert.equal((await weeklyGET(new Request("https://personal-os.example/api/ayo/v1/reviews/weekly"))).status, 401);
      assert.equal((await approvalsGET(new Request("https://personal-os.example/api/ayo/v1/approvals"))).status, 401);
      assert.equal(
        (
          await workflowRunPOST(
            new Request("https://personal-os.example/api/ayo/v1/workflows/daily_briefing/runs", {
              method: "POST",
              body: "{}",
            }),
            { params: Promise.resolve({ key: "daily_briefing" }) }
          )
        ).status,
        401
      );

      // Missing scopes -> 403
      assert.equal((await briefingPOST(signedReq("POST", "https://personal-os.example/api/ayo/v1/briefings/daily", {}))).status, 403);
      assert.equal((await weeklyPOST(signedReq("POST", "https://personal-os.example/api/ayo/v1/reviews/weekly", {}))).status, 403);
      assert.equal(
        (
          await approvalsPOST(
            signedReq("POST", "https://personal-os.example/api/ayo/v1/approvals", {
              actionType: "goal.archive",
              summary: "Test",
              rationale: "Test",
              payload: {},
            })
          )
        ).status,
        403
      );
      assert.equal(
        (
          await workflowRunPOST(
            signedReq("POST", "https://personal-os.example/api/ayo/v1/workflows/daily_briefing/runs", {
              status: "success",
              summary: "Test",
            }),
            { params: Promise.resolve({ key: "daily_briefing" }) }
          )
        ).status,
        403
      );

      // Ayo trying to call the owner-only decision route with its AYO_API_KEY MUST be rejected (401/503, never 200)
      const selfApproveRes = await ownerDecidePOST(
        signedReq("POST", "https://personal-os.example/api/approvals/apr_1/decide", {
          decision: "approved",
        }),
        { params: Promise.resolve({ id: "apr_1" }) }
      );
      assert.ok(selfApproveRes.status === 401 || selfApproveRes.status === 503);
    }
  );
});

