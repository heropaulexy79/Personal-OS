import test from "node:test";
import assert from "node:assert/strict";

import {
  buildNextRecurringTask,
  computeNextRecurrenceDate,
  DEFAULT_TIMEZONE,
  getTodayInTimezone,
  isValidIanaTimezone,
  resolveTimezone,
} from "@/lib/recurrence";
import {
  completeTaskForUser,
  createTaskForUser,
  getTaskDetailForUser,
  listTasksForUser,
  TaskServiceError,
  updateTaskForUser,
  type TaskRepository,
} from "@/server/services/task-service";
import { listGoalsForUser, type GoalRepository } from "@/server/services/goal-service";
import {
  buildCanonicalAyoPayload,
  computeAyoSignature,
  verifyAyoRequest,
  MemoryNonceStore,
} from "@/server/auth/verify-ayo";

import { GET as tasksGET, POST as tasksPOST } from "@/app/api/ayo/v1/tasks/route";
import { GET as taskByIdGET, PATCH as taskByIdPATCH } from "@/app/api/ayo/v1/tasks/[id]/route";
import { POST as taskCompletePOST } from "@/app/api/ayo/v1/tasks/[id]/complete/route";
import { GET as goalsGET } from "@/app/api/ayo/v1/goals/route";

import type { Goal, Milestone, Project, Task } from "@/types";

/* ============================================================================
 * In-Memory Repositories for Deterministic Phase 2 Domain Tests
 * ============================================================================ */

class InMemoryTaskRepo implements TaskRepository {
  tasks = new Map<string, Task>();
  goals = new Map<string, Goal>();
  projects = new Map<string, Project>();
  timezones = new Map<string, string>();

  async getUserTimezone(userId: string): Promise<string> {
    return this.timezones.get(userId) || "UTC";
  }
  async listUserTasks(userId: string): Promise<Task[]> {
    return Array.from(this.tasks.values()).filter((t) => t.userId === userId);
  }
  async getTaskById(taskId: string): Promise<Task | null> {
    return this.tasks.get(taskId) || null;
  }
  async saveTask(task: Task): Promise<void> {
    this.tasks.set(task.id, { ...task });
  }
  async createTaskIfAbsent(task: Task): Promise<{ created: boolean; task: Task }> {
    const existing = this.tasks.get(task.id);
    if (existing) return { created: false, task: existing };
    this.tasks.set(task.id, { ...task });
    return { created: true, task };
  }
  async ownsGoal(userId: string, goalId: string): Promise<boolean> {
    const g = this.goals.get(goalId);
    return Boolean(g && g.userId === userId);
  }
  async ownsProject(userId: string, projectId: string): Promise<boolean> {
    const p = this.projects.get(projectId);
    return Boolean(p && p.userId === userId);
  }
}

class InMemoryGoalRepo implements GoalRepository {
  goals: Goal[] = [];
  milestones: Milestone[] = [];
  projects: Project[] = [];
  tasks: Task[] = [];

  async listUserGoals(userId: string): Promise<Goal[]> {
    return this.goals.filter((g) => g.userId === userId);
  }
  async listUserMilestones(userId: string): Promise<Milestone[]> {
    return this.milestones.filter((m) => m.userId === userId);
  }
  async listUserProjects(userId: string): Promise<Project[]> {
    return this.projects.filter((p) => p.userId === userId);
  }
  async listUserTasks(userId: string): Promise<Task[]> {
    return this.tasks.filter((t) => t.userId === userId);
  }
}

const OWNER_UID = "uid_owner_phase2";
const OTHER_UID = "uid_other_user";

function seedTaskRepo(): InMemoryTaskRepo {
  const repo = new InMemoryTaskRepo();
  repo.timezones.set(OWNER_UID, "America/Los_Angeles");

  repo.goals.set("goal_1", {
    id: "goal_1",
    userId: OWNER_UID,
    title: "Ship Personal OS",
    description: "Core vision goal",
    category: "Business",
    targetDate: "2026-12-31",
    priority: "high",
    status: "active",
    progress: 50,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
  repo.goals.set("goal_other", {
    id: "goal_other",
    userId: OTHER_UID,
    title: "Someone else's goal",
    description: "",
    category: "Career",
    targetDate: "2026-12-31",
    priority: "low",
    status: "active",
    progress: 10,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  });

  repo.projects.set("proj_1", {
    id: "proj_1",
    userId: OWNER_UID,
    title: "Ayo Integration",
    goalId: "goal_1",
    category: "Business",
    status: "active",
    createdAt: "2026-11-15T00:00:00.000Z",
  });

  const baseTasks: Task[] = [
    {
      id: "task_today",
      userId: OWNER_UID,
      title: "Today Task in LA",
      status: "todo",
      priority: "urgent",
      dueDate: "2026-12-02",
      scheduledDate: "2026-12-02",
      estimatedMinutes: 60,
      actualMinutes: 0,
      goalId: "goal_1",
      projectId: "proj_1",
      category: "Business",
      recurrence: "none",
      subtasks: [],
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
    },
    {
      id: "task_overdue",
      userId: OWNER_UID,
      title: "Overdue Task",
      status: "in_progress",
      priority: "high",
      dueDate: "2026-12-01",
      scheduledDate: "2026-12-01",
      estimatedMinutes: 30,
      actualMinutes: 0,
      category: "Leadership",
      recurrence: "none",
      subtasks: [],
      createdAt: "2026-11-29T10:00:00.000Z",
      updatedAt: "2026-11-29T10:00:00.000Z",
    },
    {
      id: "task_upcoming",
      userId: OWNER_UID,
      title: "Upcoming Task",
      status: "todo",
      priority: "low",
      dueDate: "2026-12-05",
      scheduledDate: "2026-12-05",
      estimatedMinutes: 45,
      actualMinutes: 0,
      category: "Health",
      recurrence: "none",
      subtasks: [],
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
    },
    {
      id: "task_other_user",
      userId: OTHER_UID,
      title: "Private Task Belonging To Another User",
      status: "todo",
      priority: "urgent",
      dueDate: "2026-12-02",
      scheduledDate: "2026-12-02",
      estimatedMinutes: 30,
      actualMinutes: 0,
      category: "Career",
      recurrence: "none",
      subtasks: [],
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
    },
  ];

  baseTasks.forEach((t) => repo.tasks.set(t.id, t));
  return repo;
}

/* ============================================================================
 * 1. Recurrence & Timezone Boundary Tests
 * ============================================================================ */

test("Recurrence: handles daily, weekdays (Fri->Mon), weekly, and monthly month-end boundaries", () => {
  assert.equal(computeNextRecurrenceDate("2026-12-02", "daily"), "2026-12-03");
  // 2026-12-04 is Friday -> next weekday must be Monday 2026-12-07
  assert.equal(computeNextRecurrenceDate("2026-12-04", "weekdays"), "2026-12-07");
  // 2026-12-05 is Saturday -> next weekday must be Monday 2026-12-07
  assert.equal(computeNextRecurrenceDate("2026-12-05", "weekdays"), "2026-12-07");
  assert.equal(computeNextRecurrenceDate("2026-12-02", "weekly"), "2026-12-09");
  // Month boundary: Jan 31 -> Feb 28 (non-leap year 2027) and Feb 29 (leap year 2028)
  assert.equal(computeNextRecurrenceDate("2027-01-31", "monthly"), "2027-02-28");
  assert.equal(computeNextRecurrenceDate("2028-01-31", "monthly"), "2028-02-29");
});

test("Timezone: computes 'today' using user timezone across UTC midnight boundary", () => {
  // 2026-12-03T02:30:00Z is still 2026-12-02 in America/Los_Angeles (UTC-8),
  // but already 2026-12-03 in Asia/Tokyo (UTC+9).
  const utcInstant = new Date("2026-12-03T02:30:00.000Z");
  assert.equal(getTodayInTimezone("America/Los_Angeles", utcInstant), "2026-12-02");
  assert.equal(getTodayInTimezone("Asia/Tokyo", utcInstant), "2026-12-03");

  // Africa/Lagos (WAT, UTC+1, no DST): 2026-12-02T23:30:00Z is 2026-12-03 in Lagos,
  // while still 2026-12-02 in Europe/London (UTC+0 in winter) and UTC.
  const lagosMidnight = new Date("2026-12-02T23:30:00.000Z");
  assert.equal(getTodayInTimezone("Africa/Lagos", lagosMidnight), "2026-12-03");
  assert.equal(getTodayInTimezone("Europe/London", lagosMidnight), "2026-12-02");
  assert.equal(getTodayInTimezone(undefined, lagosMidnight), "2026-12-03");

  assert.equal(DEFAULT_TIMEZONE, "Africa/Lagos");
  assert.equal(isValidIanaTimezone("Africa/Lagos"), true);
  assert.equal(isValidIanaTimezone("Not/A_Zone"), false);
  assert.equal(resolveTimezone("Not/A_Zone"), "Africa/Lagos");
});

/* ============================================================================
 * 2. Task Service: Ownership, Filtering, Timezone, CRUD, Idempotency & Recurrence
 * ============================================================================ */

test("Task Service: retrieves only authorized user's tasks and respects user timezone for today/overdue", async () => {
  const repo = seedTaskRepo();
  // At 2026-12-03T02:30:00Z, LA local date is 2026-12-02
  const now = new Date("2026-12-03T02:30:00.000Z");

  const allRes = await listTasksForUser(OWNER_UID, { view: "all" }, { repo, now });
  assert.equal(allRes.today, "2026-12-02");
  assert.equal(allRes.timezone, "America/Los_Angeles");
  assert.equal(allRes.tasks.length, 3);
  assert.equal(
    allRes.tasks.some((t) => t.userId === OTHER_UID),
    false
  );

  const todayRes = await listTasksForUser(OWNER_UID, { view: "today" }, { repo, now });
  assert.deepEqual(
    todayRes.tasks.map((t) => t.id),
    ["task_today"]
  );

  const overdueRes = await listTasksForUser(OWNER_UID, { view: "overdue" }, { repo, now });
  assert.deepEqual(
    overdueRes.tasks.map((t) => t.id),
    ["task_overdue"]
  );

  const upcomingRes = await listTasksForUser(OWNER_UID, { view: "upcoming" }, { repo, now });
  assert.deepEqual(
    upcomingRes.tasks.map((t) => t.id),
    ["task_upcoming"]
  );

  // Filter by goalId and priority
  const goalRes = await listTasksForUser(
    OWNER_UID,
    { goalId: "goal_1", priority: "urgent" },
    { repo, now }
  );
  assert.deepEqual(
    goalRes.tasks.map((t) => t.id),
    ["task_today"]
  );
});

test("Task Service: blocks cross-user retrieval, update, and completion", async () => {
  const repo = seedTaskRepo();

  await assert.rejects(
    () => getTaskDetailForUser(OWNER_UID, "task_other_user", { repo }),
    (err: unknown) => err instanceof TaskServiceError && err.status === 404
  );

  await assert.rejects(
    () => updateTaskForUser(OWNER_UID, "task_other_user", { title: "Hijack" }, { repo }),
    (err: unknown) => err instanceof TaskServiceError && err.status === 404
  );

  await assert.rejects(
    () => completeTaskForUser(OWNER_UID, "task_other_user", { repo }),
    (err: unknown) => err instanceof TaskServiceError && err.status === 404
  );
});

test("Task Service: creates tasks, enforces goalId ownership, and deduplicates via Idempotency-Key", async () => {
  const repo = seedTaskRepo();

  // Reject foreign goalId
  await assert.rejects(
    () =>
      createTaskForUser(
        OWNER_UID,
        { title: "Bad goal link", goalId: "goal_other" },
        { repo }
      ),
    (err: unknown) => err instanceof TaskServiceError && err.code === "invalid_goal_id"
  );

  const r1 = await createTaskForUser(
    OWNER_UID,
    {
      title: "Prepare board brief",
      priority: "high",
      dueDate: "2026-12-04",
      goalId: "goal_1",
      projectId: "proj_1",
      category: "Business",
    },
    { repo, idempotencyKey: "telegram_msg_998877" }
  );
  assert.equal(r1.created, true);
  assert.equal(r1.task.userId, OWNER_UID);

  // Exact retry with same Idempotency-Key must NOT create a duplicate
  const r2 = await createTaskForUser(
    OWNER_UID,
    {
      title: "Prepare board brief",
      priority: "high",
      dueDate: "2026-12-04",
      goalId: "goal_1",
      projectId: "proj_1",
      category: "Business",
    },
    { repo, idempotencyKey: "telegram_msg_998877" }
  );
  assert.equal(r2.created, false);
  assert.equal(r2.task.id, r1.task.id);
});

test("Task Service: updates fields without overwriting unrelated fields and updates updatedAt", async () => {
  const repo = seedTaskRepo();
  const updated = await updateTaskForUser(
    OWNER_UID,
    "task_today",
    { priority: "medium", notes: "Added by Ayo" },
    { repo, now: new Date("2026-12-02T15:00:00.000Z") }
  );

  assert.equal(updated.priority, "medium");
  assert.equal(updated.notes, "Added by Ayo");
  assert.equal(updated.title, "Today Task in LA"); // preserved
  assert.equal(updated.goalId, "goal_1"); // preserved
  assert.equal(updated.userId, OWNER_UID); // immutable
  assert.equal(updated.updatedAt, "2026-12-02T15:00:00.000Z");
});

test("Task Service: completing recurring task spawns next occurrence with reset subtasks and prevents duplicates on retry", async () => {
  const repo = seedTaskRepo();
  const recurring: Task = {
    id: "task_weekly_review",
    userId: OWNER_UID,
    title: "Weekly Executive Review",
    status: "todo",
    priority: "high",
    dueDate: "2026-12-04",
    scheduledDate: "2026-12-04",
    estimatedMinutes: 45,
    actualMinutes: 20,
    category: "Leadership",
    recurrence: "weekdays",
    subtasks: [
      { id: "st1", title: "Check goals", completed: true },
      { id: "st2", title: "Clear inbox", completed: true },
    ],
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
  await repo.saveTask(recurring);

  const first = await completeTaskForUser(OWNER_UID, recurring.id, {
    repo,
    now: new Date("2026-12-04T18:00:00.000Z"),
  });
  assert.equal(first.alreadyCompleted, false);
  assert.equal(first.task.status, "done");
  assert.ok(first.task.completedAt);
  assert.ok(first.nextOccurrence);
  // Friday 2026-12-04 -> Monday 2026-12-07
  assert.equal(first.nextOccurrence?.dueDate, "2026-12-07");
  assert.equal(first.nextOccurrence?.status, "todo");
  assert.equal(first.nextOccurrence?.actualMinutes, 0);
  assert.equal(first.nextOccurrence?.recurrence, "weekdays");
  assert.deepEqual(
    first.nextOccurrence?.subtasks.map((s) => s.completed),
    [false, false]
  );

  const countAfterFirst = (await repo.listUserTasks(OWNER_UID)).length;

  // Retry completion -> idempotent, must NOT spawn a duplicate occurrence
  const retry = await completeTaskForUser(OWNER_UID, recurring.id, {
    repo,
    now: new Date("2026-12-04T18:01:00.000Z"),
  });
  assert.equal(retry.alreadyCompleted, true);
  assert.equal(retry.nextOccurrence?.id, first.nextOccurrence?.id);
  assert.equal((await repo.listUserTasks(OWNER_UID)).length, countAfterFirst);

  // Non-recurring build check
  assert.equal(buildNextRecurringTask({ ...recurring, recurrence: "none" }), null);
});

/* ============================================================================
 * 3. Goal Service Tests
 * ============================================================================ */

test("Goal Service: returns authorized user's goals with milestones, projects, and tasks only", async () => {
  const repo = new InMemoryGoalRepo();
  repo.goals = [
    {
      id: "g1",
      userId: OWNER_UID,
      title: "Scale Personal OS",
      description: "Build Ayo integration",
      category: "Business",
      targetDate: "2026-12-31",
      priority: "high",
      status: "active",
      progress: 60,
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    {
      id: "g_other",
      userId: OTHER_UID,
      title: "Other User Goal",
      description: "",
      category: "Health",
      targetDate: "2026-12-31",
      priority: "low",
      status: "active",
      progress: 0,
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
  ];
  repo.milestones = [
    {
      id: "m1",
      userId: OWNER_UID,
      goalId: "g1",
      title: "Phase 1 Security",
      completed: true,
      order: 1,
      createdAt: "2026-11-10T00:00:00.000Z",
    },
  ];
  repo.projects = [
    {
      id: "p1",
      userId: OWNER_UID,
      goalId: "g1",
      title: "Ayo REST API",
      category: "Business",
      status: "active",
      createdAt: "2026-11-15T00:00:00.000Z",
    },
    {
      id: "p_unlinked",
      userId: OWNER_UID,
      title: "Standalone Ops Project",
      category: "Career",
      status: "active",
      createdAt: "2026-11-20T00:00:00.000Z",
    },
  ];
  repo.tasks = [
    {
      id: "t1",
      userId: OWNER_UID,
      goalId: "g1",
      title: "Build goals endpoint",
      status: "done",
      priority: "high",
      estimatedMinutes: 45,
      actualMinutes: 45,
      category: "Business",
      recurrence: "none",
      subtasks: [],
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-02T00:00:00.000Z",
    },
  ];

  const res = await listGoalsForUser(OWNER_UID, {}, { repo });
  assert.equal(res.goals.length, 1);
  assert.equal(res.goals[0].id, "g1");
  assert.equal(res.goals[0].milestones.length, 1);
  assert.equal(res.goals[0].projects.length, 1);
  assert.equal(res.goals[0].tasks.length, 1);
  assert.equal(res.goals[0].stats.milestonesCompleted, 1);
  assert.equal(res.goals[0].stats.tasksCompleted, 1);
  assert.equal(res.unlinkedProjects.length, 1);
});

/* ============================================================================
 * 4. Ayo Route Handler Auth, Scope & Validation Tests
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

function buildSignedReq(
  method: string,
  url: string,
  bodyObj?: unknown,
  env = {
    AYO_API_KEY: "p2_test_api_key_32chars_abcdefgh",
    AYO_SIGNING_SECRET: "p2_test_signing_secret_32chars_xyz",
  }
) {
  const rawBody = bodyObj !== undefined ? JSON.stringify(bodyObj) : "";
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `p2_nonce_${Math.random().toString(36).slice(2)}_${Date.now()}`;
  const canonical = buildCanonicalAyoPayload({
    method,
    pathname: new URL(url).pathname,
    timestamp: ts,
    nonce,
    rawBody,
  });
  const sig = computeAyoSignature(canonical, env.AYO_SIGNING_SECRET);
  return new Request(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.AYO_API_KEY}`,
      "X-Ayo-Timestamp": ts,
      "X-Ayo-Nonce": nonce,
      "X-Ayo-Signature": sig,
    },
    body: method === "GET" ? undefined : rawBody,
  });
}

test("Ayo Routes: reject missing authentication with 401 across all Phase 2 endpoints", async () => {
  await withTempAyoEnv(
    {
      AYO_API_KEY: "p2_test_api_key_32chars_abcdefgh",
      AYO_SIGNING_SECRET: "p2_test_signing_secret_32chars_xyz",
      AYO_TARGET_USER_ID: OWNER_UID,
      AYO_ALLOWED_SCOPES: "tasks:read,tasks:write,goals:read",
      AYO_AUTH_DISABLED: "false",
    },
    async () => {
      assert.equal(
        (await tasksGET(new Request("https://personal-os.example/api/ayo/v1/tasks"))).status,
        401
      );
      assert.equal(
        (
          await tasksPOST(
            new Request("https://personal-os.example/api/ayo/v1/tasks", {
              method: "POST",
              body: "{}",
            })
          )
        ).status,
        401
      );
      assert.equal(
        (
          await taskByIdGET(new Request("https://personal-os.example/api/ayo/v1/tasks/t1"), {
            params: Promise.resolve({ id: "t1" }),
          })
        ).status,
        401
      );
      assert.equal(
        (
          await taskByIdPATCH(
            new Request("https://personal-os.example/api/ayo/v1/tasks/t1", {
              method: "PATCH",
              body: "{}",
            }),
            { params: Promise.resolve({ id: "t1" }) }
          )
        ).status,
        401
      );
      assert.equal(
        (
          await taskCompletePOST(
            new Request("https://personal-os.example/api/ayo/v1/tasks/t1/complete", {
              method: "POST",
            }),
            { params: Promise.resolve({ id: "t1" }) }
          )
        ).status,
        401
      );
      assert.equal(
        (await goalsGET(new Request("https://personal-os.example/api/ayo/v1/goals"))).status,
        401
      );
    }
  );
});

test("Ayo Routes: reject missing permission scope with 403 and reject invalid status/priority with 400", async () => {
  await withTempAyoEnv(
    {
      AYO_API_KEY: "p2_test_api_key_32chars_abcdefgh",
      AYO_SIGNING_SECRET: "p2_test_signing_secret_32chars_xyz",
      AYO_TARGET_USER_ID: OWNER_UID,
      AYO_ALLOWED_SCOPES: "tasks:read", // intentionally missing tasks:write and goals:read
      AYO_AUTH_DISABLED: "false",
    },
    async () => {
      const noWriteRes = await tasksPOST(
        buildSignedReq("POST", "https://personal-os.example/api/ayo/v1/tasks", {
          title: "Blocked without scope",
        })
      );
      assert.equal(noWriteRes.status, 403);

      const noGoalsRes = await goalsGET(
        buildSignedReq("GET", "https://personal-os.example/api/ayo/v1/goals")
      );
      assert.equal(noGoalsRes.status, 403);
    }
  );

  // With write scope enabled, verify invalid status, invalid priority, and spoofed userId are rejected with 400
  await withTempAyoEnv(
    {
      AYO_API_KEY: "p2_test_api_key_32chars_abcdefgh",
      AYO_SIGNING_SECRET: "p2_test_signing_secret_32chars_xyz",
      AYO_TARGET_USER_ID: OWNER_UID,
      AYO_ALLOWED_SCOPES: "tasks:read,tasks:write,goals:read",
      AYO_AUTH_DISABLED: "false",
    },
    async () => {
      const badStatusRes = await tasksPOST(
        buildSignedReq("POST", "https://personal-os.example/api/ayo/v1/tasks", {
          title: "Bad status",
          status: "archived_invalid",
        })
      );
      assert.equal(badStatusRes.status, 400);

      const badPriorityRes = await taskByIdPATCH(
        buildSignedReq("PATCH", "https://personal-os.example/api/ayo/v1/tasks/t1", {
          priority: "super_critical",
        }),
        { params: Promise.resolve({ id: "t1" }) }
      );
      assert.equal(badPriorityRes.status, 400);

      // Strict schema must also reject attempts to inject userId in PATCH body
      const spoofOwnerRes = await taskByIdPATCH(
        buildSignedReq("PATCH", "https://personal-os.example/api/ayo/v1/tasks/t1", {
          userId: OTHER_UID,
        }),
        { params: Promise.resolve({ id: "t1" }) }
      );
      assert.equal(spoofOwnerRes.status, 400);

      // Verify verifyAyoRequest still works cleanly with isolated MemoryNonceStore
      const store = new MemoryNonceStore();
      const signed = buildSignedReq("GET", "https://personal-os.example/api/ayo/v1/goals");
      const v = await verifyAyoRequest(signed, "goals:read", { nonceStore: store });
      assert.equal(v.ok, true);
    }
  );
});

