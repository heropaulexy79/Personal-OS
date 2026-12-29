import crypto from "node:crypto";
import { getAdminDb } from "@/server/firebase-admin";
import {
  buildNextRecurringTask,
  getTodayInTimezone,
  resolveTimezone,
} from "@/lib/recurrence";
import type { Priority, Recurrence, Subtask, Task, TaskStatus } from "@/types";

if (typeof window !== "undefined") {
  throw new Error("src/server/services/task-service.ts must never be imported in browser code.");
}

export type TaskViewFilter = "today" | "overdue" | "upcoming" | "all";

export interface ListTasksFilter {
  view?: TaskViewFilter;
  status?: TaskStatus;
  priority?: Priority;
  goalId?: string;
  category?: string;
  limit?: number;
}

export interface CreateTaskInput {
  title: string;
  description?: string;
  notes?: string;
  priority?: Priority;
  status?: TaskStatus;
  dueDate?: string;
  scheduledDate?: string;
  estimatedMinutes?: number;
  category?: string;
  goalId?: string;
  projectId?: string;
  opportunityId?: string;
  contactId?: string;
  recurrence?: Recurrence;
  subtasks?: Subtask[];
  whyItMatters?: string;
  isTopPriority?: boolean;
}

export interface UpdateTaskInput {
  title?: string;
  description?: string | null;
  notes?: string | null;
  priority?: Priority;
  status?: TaskStatus;
  dueDate?: string | null;
  scheduledDate?: string | null;
  estimatedMinutes?: number;
  actualMinutes?: number;
  category?: string;
  goalId?: string | null;
  projectId?: string | null;
  opportunityId?: string | null;
  contactId?: string | null;
  recurrence?: Recurrence;
  subtasks?: Subtask[];
  whyItMatters?: string | null;
  isTopPriority?: boolean;
}

export interface TaskRepository {
  getUserTimezone(userId: string): Promise<string>;
  listUserTasks(userId: string): Promise<Task[]>;
  getTaskById(taskId: string): Promise<Task | null>;
  saveTask(task: Task): Promise<void>;
  createTaskIfAbsent(task: Task): Promise<{ created: boolean; task: Task }>;
  ownsGoal(userId: string, goalId: string): Promise<boolean>;
  ownsProject(userId: string, projectId: string): Promise<boolean>;
  ownsOpportunity?(userId: string, opportunityId: string): Promise<boolean>;
  ownsContact?(userId: string, contactId: string): Promise<boolean>;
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

export class FirestoreTaskRepository implements TaskRepository {
  async getUserTimezone(userId: string): Promise<string> {
    const db = getAdminDb();
    const snap = await db.collection("userPreferences").doc(userId).get();
    const tz = snap.exists ? (snap.data()?.timezone as string | undefined) : undefined;
    return resolveTimezone(tz);
  }

  async listUserTasks(userId: string): Promise<Task[]> {
    const db = getAdminDb();
    const snap = await db
      .collection("tasks")
      .where("userId", "==", userId)
      .get();
    return snap.docs.map((d) => ({ ...(d.data() as Task), id: d.id }));
  }

  async getTaskById(taskId: string): Promise<Task | null> {
    const db = getAdminDb();
    const snap = await db.collection("tasks").doc(taskId).get();
    if (!snap.exists) return null;
    return { ...(snap.data() as Task), id: snap.id };
  }

  async saveTask(task: Task): Promise<void> {
    const db = getAdminDb();
    await db
      .collection("tasks")
      .doc(task.id)
      .set(stripUndefined(task), { merge: true });
  }

  async createTaskIfAbsent(task: Task): Promise<{ created: boolean; task: Task }> {
    const db = getAdminDb();
    const ref = db.collection("tasks").doc(task.id);
    try {
      await ref.create(stripUndefined(task));
      return { created: true, task };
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
            task: { ...(existingSnap.data() as Task), id: existingSnap.id },
          };
        }
      }
      throw err;
    }
  }

  async ownsGoal(userId: string, goalId: string): Promise<boolean> {
    const db = getAdminDb();
    const snap = await db.collection("goals").doc(goalId).get();
    return snap.exists && snap.data()?.userId === userId;
  }

  async ownsProject(userId: string, projectId: string): Promise<boolean> {
    const db = getAdminDb();
    const snap = await db.collection("projects").doc(projectId).get();
    return snap.exists && snap.data()?.userId === userId;
  }

  async ownsOpportunity(userId: string, opportunityId: string): Promise<boolean> {
    const db = getAdminDb();
    const snap = await db.collection("agencyOpportunities").doc(opportunityId).get();
    return snap.exists && snap.data()?.userId === userId;
  }

  async ownsContact(userId: string, contactId: string): Promise<boolean> {
    const db = getAdminDb();
    const snap = await db.collection("agencyContacts").doc(contactId).get();
    return snap.exists && snap.data()?.userId === userId;
  }
}

export class TaskServiceError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const PRIORITY_ORDER: Record<Priority, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
};

function defaultRepo(): TaskRepository {
  return new FirestoreTaskRepository();
}

export async function listTasksForUser(
  userId: string,
  filters: ListTasksFilter = {},
  options?: { repo?: TaskRepository; now?: Date }
): Promise<{ tasks: Task[]; today: string; timezone: string; totalMatched: number }> {
  const repo = options?.repo || defaultRepo();
  const [timezone, allTasks] = await Promise.all([
    repo.getUserTimezone(userId),
    repo.listUserTasks(userId),
  ]);
  const today = getTodayInTimezone(timezone, options?.now);
  const view = filters.view || "all";

  let filtered = allTasks.filter((t) => t.userId === userId);

  if (view === "today") {
    filtered = filtered.filter(
      (t) =>
        t.status !== "done" &&
        (t.dueDate === today || t.scheduledDate === today)
    );
  } else if (view === "overdue") {
    filtered = filtered.filter(
      (t) => t.status !== "done" && Boolean(t.dueDate) && (t.dueDate as string) < today
    );
  } else if (view === "upcoming") {
    filtered = filtered.filter(
      (t) => t.status !== "done" && Boolean(t.dueDate) && (t.dueDate as string) > today
    );
  }

  if (filters.status) {
    filtered = filtered.filter((t) => t.status === filters.status);
  }
  if (filters.priority) {
    filtered = filtered.filter((t) => t.priority === filters.priority);
  }
  if (filters.goalId) {
    filtered = filtered.filter((t) => t.goalId === filters.goalId);
  }
  if (filters.category) {
    const catLower = filters.category.trim().toLowerCase();
    filtered = filtered.filter((t) => t.category.toLowerCase() === catLower);
  }

  filtered.sort((a, b) => {
    const aDue = a.dueDate || "9999-12-31";
    const bDue = b.dueDate || "9999-12-31";
    if (aDue !== bDue) return aDue.localeCompare(bDue);
    const pDiff = PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
    if (pDiff !== 0) return pDiff;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  const totalMatched = filtered.length;
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);
  return {
    tasks: filtered.slice(0, limit),
    today,
    timezone,
    totalMatched,
  };
}

export async function getTaskDetailForUser(
  userId: string,
  taskId: string,
  options?: { repo?: TaskRepository }
): Promise<Task> {
  const repo = options?.repo || defaultRepo();
  const task = await repo.getTaskById(taskId);
  if (!task || task.userId !== userId) {
    throw new TaskServiceError(404, "task_not_found", "Task not found.");
  }
  return task;
}

export async function createTaskForUser(
  userId: string,
  input: CreateTaskInput,
  options?: { repo?: TaskRepository; idempotencyKey?: string; now?: Date }
): Promise<{ task: Task; created: boolean }> {
  const repo = options?.repo || defaultRepo();

  if (input.goalId) {
    const validGoal = await repo.ownsGoal(userId, input.goalId);
    if (!validGoal) {
      throw new TaskServiceError(
        400,
        "invalid_goal_id",
        "Referenced goalId does not exist or does not belong to this user."
      );
    }
  }

  if (input.projectId) {
    const validProject = await repo.ownsProject(userId, input.projectId);
    if (!validProject) {
      throw new TaskServiceError(
        400,
        "invalid_project_id",
        "Referenced projectId does not exist or does not belong to this user."
      );
    }
  }

  if (input.opportunityId && repo.ownsOpportunity) {
    const validOpp = await repo.ownsOpportunity(userId, input.opportunityId);
    if (!validOpp) {
      throw new TaskServiceError(
        400,
        "invalid_opportunity_id",
        "Referenced opportunityId does not exist or does not belong to this user."
      );
    }
  }

  if (input.contactId && repo.ownsContact) {
    const validContact = await repo.ownsContact(userId, input.contactId);
    if (!validContact) {
      throw new TaskServiceError(
        400,
        "invalid_contact_id",
        "Referenced contactId does not exist or does not belong to this user."
      );
    }
  }

  const now = options?.now || new Date();
  const nowIso = now.toISOString();
  const id = options?.idempotencyKey
    ? `task_idem_${crypto
        .createHash("sha256")
        .update(`${userId}:${options.idempotencyKey.trim()}`, "utf8")
        .digest("hex")
        .slice(0, 24)}`
    : `task_${now.getTime().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;

  const status: TaskStatus = input.status || "todo";
  const task: Task = {
    id,
    userId,
    title: input.title.trim(),
    description: input.description?.trim() || undefined,
    notes: input.notes?.trim() || undefined,
    status,
    priority: input.priority || "medium",
    dueDate: input.dueDate || undefined,
    scheduledDate: input.scheduledDate || input.dueDate || undefined,
    estimatedMinutes: input.estimatedMinutes ?? 30,
    actualMinutes: 0,
    goalId: input.goalId || undefined,
    projectId: input.projectId || undefined,
    opportunityId: input.opportunityId || undefined,
    contactId: input.contactId || undefined,
    category: input.category?.trim() || "Personal Development",
    recurrence: input.recurrence || "none",
    subtasks: (input.subtasks || []).map((st) => ({
      id: st.id || `st_${crypto.randomBytes(4).toString("hex")}`,
      title: st.title.trim(),
      completed: Boolean(st.completed),
    })),
    whyItMatters: input.whyItMatters?.trim() || undefined,
    isTopPriority: input.isTopPriority ?? undefined,
    completedAt: status === "done" ? nowIso : undefined,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const result = await repo.createTaskIfAbsent(task);
  if (!result.created && result.task.userId !== userId) {
    throw new TaskServiceError(409, "idempotency_conflict", "Idempotency key conflict.");
  }
  return result;
}

export async function updateTaskForUser(
  userId: string,
  taskId: string,
  patch: UpdateTaskInput,
  options?: { repo?: TaskRepository; now?: Date }
): Promise<Task> {
  const repo = options?.repo || defaultRepo();
  const existing = await repo.getTaskById(taskId);
  if (!existing || existing.userId !== userId) {
    throw new TaskServiceError(404, "task_not_found", "Task not found.");
  }

  if (patch.goalId) {
    const validGoal = await repo.ownsGoal(userId, patch.goalId);
    if (!validGoal) {
      throw new TaskServiceError(
        400,
        "invalid_goal_id",
        "Referenced goalId does not exist or does not belong to this user."
      );
    }
  }

  if (patch.projectId) {
    const validProject = await repo.ownsProject(userId, patch.projectId);
    if (!validProject) {
      throw new TaskServiceError(
        400,
        "invalid_project_id",
        "Referenced projectId does not exist or does not belong to this user."
      );
    }
  }

  const nowIso = (options?.now || new Date()).toISOString();
  const nextStatus = patch.status ?? existing.status;

  const updated: Task = {
    ...existing,
    // Ownership and identity are strictly immutable
    id: existing.id,
    userId: existing.userId,
    title: patch.title !== undefined ? patch.title.trim() : existing.title,
    description:
      patch.description === null
        ? undefined
        : patch.description !== undefined
        ? patch.description.trim()
        : existing.description,
    notes:
      patch.notes === null
        ? undefined
        : patch.notes !== undefined
        ? patch.notes.trim()
        : existing.notes,
    priority: patch.priority ?? existing.priority,
    status: nextStatus,
    dueDate:
      patch.dueDate === null
        ? undefined
        : patch.dueDate !== undefined
        ? patch.dueDate
        : existing.dueDate,
    scheduledDate:
      patch.scheduledDate === null
        ? undefined
        : patch.scheduledDate !== undefined
        ? patch.scheduledDate
        : existing.scheduledDate,
    estimatedMinutes: patch.estimatedMinutes ?? existing.estimatedMinutes,
    actualMinutes: patch.actualMinutes ?? existing.actualMinutes,
    category: patch.category !== undefined ? patch.category.trim() : existing.category,
    goalId:
      patch.goalId === null
        ? undefined
        : patch.goalId !== undefined
        ? patch.goalId
        : existing.goalId,
    projectId:
      patch.projectId === null
        ? undefined
        : patch.projectId !== undefined
        ? patch.projectId
        : existing.projectId,
    opportunityId:
      patch.opportunityId === null
        ? undefined
        : patch.opportunityId !== undefined
        ? patch.opportunityId
        : existing.opportunityId,
    contactId:
      patch.contactId === null
        ? undefined
        : patch.contactId !== undefined
        ? patch.contactId
        : existing.contactId,
    recurrence: patch.recurrence ?? existing.recurrence,
    subtasks: patch.subtasks !== undefined ? patch.subtasks : existing.subtasks,
    whyItMatters:
      patch.whyItMatters === null
        ? undefined
        : patch.whyItMatters !== undefined
        ? patch.whyItMatters.trim()
        : existing.whyItMatters,
    isTopPriority:
      patch.isTopPriority !== undefined ? patch.isTopPriority : existing.isTopPriority,
    completedAt:
      nextStatus === "done"
        ? existing.completedAt || nowIso
        : patch.status !== undefined
        ? undefined
        : existing.completedAt,
    updatedAt: nowIso,
  };

  await repo.saveTask(updated);
  return updated;
}

export async function completeTaskForUser(
  userId: string,
  taskId: string,
  options?: { repo?: TaskRepository; now?: Date }
): Promise<{
  task: Task;
  nextOccurrence: Task | null;
  alreadyCompleted: boolean;
}> {
  const repo = options?.repo || defaultRepo();
  const existing = await repo.getTaskById(taskId);
  if (!existing || existing.userId !== userId) {
    throw new TaskServiceError(404, "task_not_found", "Task not found.");
  }

  const now = options?.now || new Date();
  const nowIso = now.toISOString();

  if (existing.status === "done") {
    // Check if deterministic recurring occurrence already exists so retries return consistent state
    let existingNext: Task | null = null;
    if (existing.recurrence && existing.recurrence !== "none") {
      const tz = await repo.getUserTimezone(userId);
      const candidate = buildNextRecurringTask(existing, {
        nowIso,
        fallbackTodayISO: getTodayInTimezone(tz, now),
        deterministicId: true,
      });
      if (candidate) {
        const found = await repo.getTaskById(candidate.id);
        if (found && found.userId === userId) {
          existingNext = found;
        }
      }
    }
    return {
      task: existing,
      nextOccurrence: existingNext,
      alreadyCompleted: true,
    };
  }

  const completed: Task = {
    ...existing,
    status: "done",
    completedAt: nowIso,
    updatedAt: nowIso,
  };
  await repo.saveTask(completed);

  let nextOccurrence: Task | null = null;
  if (completed.recurrence && completed.recurrence !== "none") {
    const tz = await repo.getUserTimezone(userId);
    const candidate = buildNextRecurringTask(completed, {
      nowIso,
      fallbackTodayISO: getTodayInTimezone(tz, now),
      deterministicId: true,
    });
    if (candidate) {
      const res = await repo.createTaskIfAbsent(candidate);
      nextOccurrence = res.task;
    }
  }

  return {
    task: completed,
    nextOccurrence,
    alreadyCompleted: false,
  };
}

