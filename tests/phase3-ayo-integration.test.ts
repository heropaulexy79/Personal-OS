import test from "node:test";
import assert from "node:assert/strict";

import {
  listAuthorizedNotesForUser,
  type NotesRepository,
} from "@/server/services/notes-service";
import {
  CommitmentServiceError,
  createCommitmentForUser,
  isValidCommitmentTransition,
  listCommitmentsForUser,
  updateCommitmentForUser,
  type CommitmentRepository,
} from "@/server/services/commitment-service";
import {
  getExecutiveSummaryForUser,
  type ExecutiveDataSnapshot,
  type ExecutiveRepository,
} from "@/server/services/executive-service";
import {
  buildCanonicalAyoPayload,
  computeAyoSignature,
} from "@/server/auth/verify-ayo";

import { GET as notesGET } from "@/app/api/ayo/v1/notes/route";
import { GET as commitmentsGET, POST as commitmentsPOST } from "@/app/api/ayo/v1/commitments/route";
import { PATCH as commitmentPATCH } from "@/app/api/ayo/v1/commitments/[id]/route";
import { GET as summaryGET } from "@/app/api/ayo/v1/executive/summary/route";

import type { Commitment, Goal, JournalEntry, Task } from "@/types";

const OWNER = "uid_owner_p3";
const OTHER = "uid_other_p3";

/* ============================================================================
 * In-Memory Repositories
 * ============================================================================ */

class InMemoryNotesRepo implements NotesRepository {
  entries: JournalEntry[] = [];
  async listAuthorizedJournalEntries(userId: string): Promise<JournalEntry[]> {
    // Mirrors Firestore `.where("userId", "==", userId).where("ayoReadable", "==", true)`
    return this.entries.filter((e) => e.userId === userId && e.ayoReadable === true);
  }
}

class InMemoryCommitmentRepo implements CommitmentRepository {
  items = new Map<string, Commitment>();
  tasks = new Map<string, { userId: string }>();
  goals = new Map<string, { userId: string }>();

  async listUserCommitments(userId: string): Promise<Commitment[]> {
    return Array.from(this.items.values()).filter((c) => c.userId === userId);
  }
  async getCommitmentById(id: string): Promise<Commitment | null> {
    return this.items.get(id) || null;
  }
  async saveCommitment(commitment: Commitment): Promise<void> {
    this.items.set(commitment.id, { ...commitment });
  }
  async createCommitmentIfAbsent(
    commitment: Commitment
  ): Promise<{ created: boolean; commitment: Commitment }> {
    const existing = this.items.get(commitment.id);
    if (existing) return { created: false, commitment: existing };
    this.items.set(commitment.id, { ...commitment });
    return { created: true, commitment };
  }
  async ownsTask(userId: string, taskId: string): Promise<boolean> {
    return this.tasks.get(taskId)?.userId === userId;
  }
  async ownsGoal(userId: string, goalId: string): Promise<boolean> {
    return this.goals.get(goalId)?.userId === userId;
  }
}

class InMemoryExecutiveRepo implements ExecutiveRepository {
  snapshot: ExecutiveDataSnapshot;
  constructor(snapshot: ExecutiveDataSnapshot) {
    this.snapshot = snapshot;
  }
  async loadUserSnapshot(): Promise<ExecutiveDataSnapshot> {
    return this.snapshot;
  }
}

/* ============================================================================
 * 1. Authorised Notes Tests
 * ============================================================================ */

test("Notes Service: returns only authorised entries, never private or cross-user entries, and respects revocation", async () => {
  const repo = new InMemoryNotesRepo();
  repo.entries = [
    {
      id: "jr_private_default",
      userId: OWNER,
      type: "daily_reflection",
      title: "Deeply Private Entry",
      content: "Must never be exposed",
      date: "2026-12-02",
      tags: ["private"],
      createdAt: "2026-12-02T08:00:00.000Z",
      updatedAt: "2026-12-02T08:00:00.000Z",
    },
    {
      id: "jr_private_false",
      userId: OWNER,
      type: "freeform",
      title: "Explicitly Private",
      content: "Secret note",
      date: "2026-12-01",
      tags: ["strategy"],
      ayoReadable: false,
      createdAt: "2026-12-01T08:00:00.000Z",
      updatedAt: "2026-12-01T08:00:00.000Z",
    },
    {
      id: "jr_allowed",
      userId: OWNER,
      type: "lesson",
      title: "Q4 Leadership Lesson",
      content: "Clarity removes friction.",
      date: "2026-12-02",
      tags: ["leadership", "strategy"],
      ayoReadable: true,
      createdAt: "2026-12-02T09:00:00.000Z",
      updatedAt: "2026-12-02T09:00:00.000Z",
    },
    {
      id: "jr_other_user_allowed",
      userId: OTHER,
      type: "lesson",
      title: "Another User's Authorised Note",
      content: "Must never leak across users",
      date: "2026-12-02",
      tags: ["leadership"],
      ayoReadable: true,
      createdAt: "2026-12-02T09:00:00.000Z",
      updatedAt: "2026-12-02T09:00:00.000Z",
    },
  ];

  const res = await listAuthorizedNotesForUser(OWNER, { tag: "leadership" }, { repo });
  assert.equal(res.notes.length, 1);
  assert.equal(res.notes[0].id, "jr_allowed");
  assert.equal(res.notes[0].title, "Q4 Leadership Lesson");

  // Revoke access -> immediately prevents future retrieval
  repo.entries[2].ayoReadable = false;
  const afterRevoke = await listAuthorizedNotesForUser(OWNER, {}, { repo });
  assert.equal(afterRevoke.notes.length, 0);
});

/* ============================================================================
 * 2. Commitments Service Tests
 * ============================================================================ */

test("Commitments Service: create, retrieve, idempotency, linked refs, cross-user denial, transitions & resolvedAt", async () => {
  const repo = new InMemoryCommitmentRepo();
  repo.tasks.set("task_owner", { userId: OWNER });
  repo.tasks.set("task_other", { userId: OTHER });
  repo.goals.set("goal_owner", { userId: OWNER });
  repo.goals.set("goal_other", { userId: OTHER });

  // Invalid foreign task/goal references must be rejected
  await assert.rejects(
    () =>
      createCommitmentForUser(
        OWNER,
        { title: "Bad task", promisedTo: "Alice", linkedTaskId: "task_other" },
        { repo }
      ),
    (err: unknown) => err instanceof CommitmentServiceError && err.code === "invalid_task_id"
  );
  await assert.rejects(
    () =>
      createCommitmentForUser(
        OWNER,
        { title: "Bad goal", promisedTo: "Alice", linkedGoalId: "goal_other" },
        { repo }
      ),
    (err: unknown) => err instanceof CommitmentServiceError && err.code === "invalid_goal_id"
  );

  // Create with Idempotency-Key
  const c1 = await createCommitmentForUser(
    OWNER,
    {
      title: "Send revised proposal",
      promisedTo: "Acme Corp",
      channel: "whatsapp",
      dueDate: "2026-12-05",
      linkedTaskId: "task_owner",
      linkedGoalId: "goal_owner",
    },
    { repo, idempotencyKey: "wa_msg_551234", now: new Date("2026-12-02T10:00:00.000Z") }
  );
  assert.equal(c1.created, true);
  assert.equal(c1.commitment.source, "ayo");
  assert.equal(c1.commitment.status, "open");
  assert.equal(c1.commitment.resolvedAt, undefined);

  // Duplicate idempotency retry -> returns same commitment without duplicating
  const c1Dup = await createCommitmentForUser(
    OWNER,
    { title: "Send revised proposal", promisedTo: "Acme Corp" },
    { repo, idempotencyKey: "wa_msg_551234" }
  );
  assert.equal(c1Dup.created, false);
  assert.equal(c1Dup.commitment.id, c1.commitment.id);

  // Retrieve with filters
  const listed = await listCommitmentsForUser(
    OWNER,
    { status: "open", promisedTo: "acme" },
    { repo }
  );
  assert.equal(listed.commitments.length, 1);

  // Cross-user update denied
  await assert.rejects(
    () => updateCommitmentForUser(OTHER, c1.commitment.id, { status: "kept" }, { repo }),
    (err: unknown) => err instanceof CommitmentServiceError && err.status === 404
  );

  // Valid transition: open -> kept sets resolvedAt
  const kept = await updateCommitmentForUser(
    OWNER,
    c1.commitment.id,
    { status: "kept" },
    { repo, now: new Date("2026-12-04T15:00:00.000Z") }
  );
  assert.equal(kept.status, "kept");
  assert.equal(kept.resolvedAt, "2026-12-04T15:00:00.000Z");

  // Invalid transition: kept -> missed must be rejected
  assert.equal(isValidCommitmentTransition("kept", "missed"), false);
  await assert.rejects(
    () => updateCommitmentForUser(OWNER, c1.commitment.id, { status: "missed" }, { repo }),
    (err: unknown) =>
      err instanceof CommitmentServiceError && err.code === "invalid_status_transition"
  );

  // Valid reopen: kept -> open clears resolvedAt
  const reopened = await updateCommitmentForUser(
    OWNER,
    c1.commitment.id,
    { status: "open" },
    { repo, now: new Date("2026-12-04T16:00:00.000Z") }
  );
  assert.equal(reopened.status, "open");
  assert.equal(reopened.resolvedAt, undefined);
});

/* ============================================================================
 * 3. Executive Analytics Service Tests
 * ============================================================================ */

test("Executive Service: computes accurate real metrics, respects timezone, excludes cancelled commitments", async () => {
  const tasks: Task[] = [
    {
      id: "t1",
      userId: OWNER,
      title: "Done task",
      status: "done",
      priority: "high",
      dueDate: "2026-12-02",
      scheduledDate: "2026-12-02",
      estimatedMinutes: 60,
      actualMinutes: 60,
      category: "Business",
      recurrence: "none",
      subtasks: [],
      completedAt: "2026-12-02T18:00:00.000Z",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-02T18:00:00.000Z",
    },
    {
      id: "t2",
      userId: OWNER,
      title: "Overdue task",
      status: "todo",
      priority: "urgent",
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
    {
      id: "t3",
      userId: OWNER,
      title: "Deferred task",
      status: "deferred",
      priority: "low",
      dueDate: "2026-12-05",
      scheduledDate: "2026-12-05",
      estimatedMinutes: 30,
      actualMinutes: 0,
      category: "Career",
      recurrence: "none",
      subtasks: [],
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    {
      id: "t4",
      userId: OWNER,
      title: "Today task",
      status: "in_progress",
      priority: "high",
      dueDate: "2026-12-02",
      scheduledDate: "2026-12-02",
      estimatedMinutes: 45,
      actualMinutes: 0,
      category: "Business",
      recurrence: "none",
      subtasks: [],
      createdAt: "2026-12-02T00:00:00.000Z",
      updatedAt: "2026-12-02T00:00:00.000Z",
    },
  ];

  const goals: Goal[] = [
    {
      id: "g1",
      userId: OWNER,
      title: "Launch Platform",
      description: "",
      category: "Business",
      targetDate: "2026-12-31",
      priority: "urgent",
      status: "active",
      progress: 80,
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-12-02T00:00:00.000Z",
    },
    {
      id: "g2",
      userId: OWNER,
      title: "Completed Goal",
      description: "",
      category: "Health",
      targetDate: "2026-11-30",
      priority: "medium",
      status: "completed",
      progress: 100,
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-11-30T00:00:00.000Z",
    },
  ];

  const repo = new InMemoryExecutiveRepo({
    preferences: { timezone: "America/Los_Angeles", dailyFocusTargetMinutes: 120 },
    tasks,
    goals,
    habits: [
      {
        id: "h1",
        userId: OWNER,
        title: "Reading",
        category: "Intellectual Development",
        frequency: "daily",
        status: "active",
        targetPerWeek: 7,
        createdAt: "2026-11-01T00:00:00.000Z",
      },
    ],
    habitEntries: [
      { id: "he1", userId: OWNER, habitId: "h1", date: "2026-12-02", completed: true },
      { id: "he2", userId: OWNER, habitId: "h1", date: "2026-12-01", completed: true },
    ],
    focusSessions: [
      {
        id: "fs1",
        userId: OWNER,
        taskTitle: "Deep Work",
        plannedMinutes: 90,
        actualMinutes: 90,
        breakMinutes: 10,
        completed: true,
        startedAt: "2026-12-02T16:00:00.000Z",
        endedAt: "2026-12-02T17:30:00.000Z",
        date: "2026-12-02",
      },
    ],
    commitments: [
      {
        id: "c_open",
        userId: OWNER,
        title: "Deliver deck",
        promisedTo: "Board",
        dueDate: "2026-12-04",
        status: "open",
        source: "web",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "c_kept",
        userId: OWNER,
        title: "Send invoice",
        promisedTo: "Client A",
        dueDate: "2026-12-01",
        status: "kept",
        source: "ayo",
        createdAt: "2026-11-28T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        resolvedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "c_missed",
        userId: OWNER,
        title: "Call vendor",
        promisedTo: "Vendor B",
        dueDate: "2026-11-30",
        status: "missed",
        source: "web",
        createdAt: "2026-11-27T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        resolvedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "c_cancelled",
        userId: OWNER,
        title: "Cancelled event",
        promisedTo: "Partner C",
        dueDate: "2026-12-02",
        status: "cancelled",
        source: "web",
        createdAt: "2026-11-29T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        resolvedAt: "2026-12-01T00:00:00.000Z",
      },
    ],
  });

  // 2026-12-03T02:00:00Z is still 2026-12-02 in America/Los_Angeles
  const summary = await getExecutiveSummaryForUser(
    OWNER,
    { period: "7d" },
    { repo, now: new Date("2026-12-03T02:00:00.000Z") }
  );

  assert.equal(summary.period.today, "2026-12-02");
  assert.equal(summary.period.timezone, "America/Los_Angeles");
  assert.equal(summary.taskExecution.total, 4);
  assert.equal(summary.taskExecution.completed, 1);
  assert.equal(summary.taskExecution.outstanding, 3);
  assert.equal(summary.taskExecution.overdue, 1);
  assert.equal(summary.taskExecution.deferred, 1);
  assert.equal(summary.taskExecution.completionRatePct, 25);

  assert.equal(summary.goalProgress.activeCount, 1);
  assert.equal(summary.goalProgress.completedCount, 1);
  assert.equal(summary.goalProgress.averageActiveProgressPct, 80);
  assert.equal(summary.goalProgress.strategicPriorities.length, 1);

  assert.equal(summary.focusAndProductivity.totalFocusHours, 1.5);
  assert.equal(summary.focusAndProductivity.sessionsCompleted, 1);

  assert.equal(summary.habitConsistency.activeHabitsCount, 1);
  assert.equal(summary.habitConsistency.overallConsistencyPct, 29); // 2/7 = 28.57% -> 29%

  assert.equal(summary.commitments.open, 1);
  assert.equal(summary.commitments.dueSoon, 1);
  assert.equal(summary.commitments.kept, 1);
  assert.equal(summary.commitments.missed, 1);
  assert.equal(summary.commitments.cancelled, 1);
  // Cancelled excluded: 1 kept / (1 kept + 1 missed) = 50%
  assert.equal(summary.commitments.keptRatePct, 50);
});

test("Executive Service: handles completely empty workspace safely without divide-by-zero", async () => {
  const emptyRepo = new InMemoryExecutiveRepo({
    preferences: null,
    tasks: [],
    goals: [],
    habits: [],
    habitEntries: [],
    focusSessions: [],
    commitments: [],
  });

  const summary = await getExecutiveSummaryForUser(OWNER, { period: "today" }, { repo: emptyRepo });
  assert.equal(summary.taskExecution.hasData, false);
  assert.equal(summary.taskExecution.completionRatePct, null);
  assert.equal(summary.goalProgress.averageActiveProgressPct, null);
  assert.equal(summary.habitConsistency.overallConsistencyPct, null);
  assert.equal(summary.commitments.keptRatePct, null);
  assert.equal(summary.focusAndProductivity.totalFocusHours, 0);
  assert.ok(summary.dataLimitations.length >= 3);
});

/* ============================================================================
 * 4. Phase 3 Route Security, Scope & Validation Tests
 * ============================================================================ */

function withTempAyoEnv(
  overrides: Record<string, string>,
  fn: () => Promise<void>
): Promise<void> {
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

function buildSignedReq(method: string, url: string, bodyObj?: unknown, badSig = false) {
  const apiKey = "p3_test_api_key_32chars_abcdefgh";
  const secret = "p3_test_signing_secret_32chars_xyz";
  const rawBody = bodyObj !== undefined ? JSON.stringify(bodyObj) : "";
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `p3_nonce_${Math.random().toString(36).slice(2)}_${Date.now()}`;
  const canonical = buildCanonicalAyoPayload({
    method,
    pathname: new URL(url).pathname,
    timestamp: ts,
    nonce,
    rawBody,
  });
  const sig = badSig ? "0".repeat(64) : computeAyoSignature(canonical, secret);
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

test("Phase 3 Routes: reject missing auth (401), invalid signature (401), missing scopes (403), invalid filters & userId injection (400)", async () => {
  await withTempAyoEnv(
    {
      AYO_API_KEY: "p3_test_api_key_32chars_abcdefgh",
      AYO_SIGNING_SECRET: "p3_test_signing_secret_32chars_xyz",
      AYO_TARGET_USER_ID: OWNER,
      AYO_ALLOWED_SCOPES: "tasks:read", // intentionally missing notes, commitments, analytics scopes
      AYO_AUTH_DISABLED: "false",
    },
    async () => {
      // Missing auth -> 401
      assert.equal(
        (await notesGET(new Request("https://personal-os.example/api/ayo/v1/notes"))).status,
        401
      );
      assert.equal(
        (await commitmentsGET(new Request("https://personal-os.example/api/ayo/v1/commitments")))
          .status,
        401
      );
      assert.equal(
        (
          await commitmentPATCH(
            new Request("https://personal-os.example/api/ayo/v1/commitments/c1", {
              method: "PATCH",
              body: "{}",
            }),
            { params: Promise.resolve({ id: "c1" }) }
          )
        ).status,
        401
      );
      assert.equal(
        (
          await summaryGET(
            new Request("https://personal-os.example/api/ayo/v1/executive/summary")
          )
        ).status,
        401
      );

      // Invalid signature -> 401
      assert.equal(
        (
          await notesGET(
            buildSignedReq("GET", "https://personal-os.example/api/ayo/v1/notes", undefined, true)
          )
        ).status,
        401
      );

      // Missing scopes -> 403
      assert.equal(
        (await notesGET(buildSignedReq("GET", "https://personal-os.example/api/ayo/v1/notes")))
          .status,
        403
      );
      assert.equal(
        (
          await commitmentsPOST(
            buildSignedReq("POST", "https://personal-os.example/api/ayo/v1/commitments", {
              title: "Promise",
              promisedTo: "Client",
            })
          )
        ).status,
        403
      );
      assert.equal(
        (
          await summaryGET(
            buildSignedReq("GET", "https://personal-os.example/api/ayo/v1/executive/summary")
          )
        ).status,
        403
      );
    }
  );

  // With Phase 3 scopes granted -> invalid filters & userId injection rejected with 400
  await withTempAyoEnv(
    {
      AYO_API_KEY: "p3_test_api_key_32chars_abcdefgh",
      AYO_SIGNING_SECRET: "p3_test_signing_secret_32chars_xyz",
      AYO_TARGET_USER_ID: OWNER,
      AYO_ALLOWED_SCOPES: "notes:read_authorized,commitments:read,commitments:write,analytics:read",
      AYO_AUTH_DISABLED: "false",
    },
    async () => {
      // Invalid date range on notes
      assert.equal(
        (
          await notesGET(
            buildSignedReq(
              "GET",
              "https://personal-os.example/api/ayo/v1/notes?from=2026-12-10&to=2026-12-01"
            )
          )
        ).status,
        400
      );

      // Injecting userId in commitment POST -> rejected by Zod .strict()
      assert.equal(
        (
          await commitmentsPOST(
            buildSignedReq("POST", "https://personal-os.example/api/ayo/v1/commitments", {
              title: "Spoof",
              promisedTo: "Client",
              userId: OTHER,
            })
          )
        ).status,
        400
      );

      // Invalid custom period without from/to on executive summary
      assert.equal(
        (
          await summaryGET(
            buildSignedReq(
              "GET",
              "https://personal-os.example/api/ayo/v1/executive/summary?period=custom"
            )
          )
        ).status,
        400
      );
    }
  );
});

