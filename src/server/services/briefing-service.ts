import { addDays, format, parseISO } from "date-fns";
import { getAdminDb } from "@/server/firebase-admin";
import { getTodayInTimezone, resolveTimezone } from "@/lib/recurrence";
import { calculateDailyExecutionScore, timeToMinutes } from "@/lib/utils";
import type {
  Commitment,
  DailyBriefing,
  DailyBriefingItem,
  DailyPlan,
  ExecutionScoreWeights,
  FocusSession,
  Goal,
  Habit,
  HabitEntry,
  JournalEntry,
  Milestone,
  Priority,
  Project,
  Task,
  UserPreferences,
} from "@/types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/services/briefing-service.ts must never be imported in browser code."
  );
}

export interface BriefingWorkspaceSnapshot {
  preferences: Partial<UserPreferences> | null;
  tasks: Task[];
  goals: Goal[];
  milestones: Milestone[];
  projects: Project[];
  habits: Habit[];
  habitEntries: HabitEntry[];
  focusSessions: FocusSession[];
  commitments: Commitment[];
  authorizedNotes: JournalEntry[];
  existingPlan: DailyPlan | null;
}

export interface BriefingRepository {
  loadSnapshotForDate(userId: string, dateHint?: string): Promise<BriefingWorkspaceSnapshot>;
  getDailyPlan(userId: string, date: string): Promise<DailyPlan | null>;
  saveBriefingAtomically(
    plan: DailyPlan,
    idempotencyKey?: string
  ): Promise<{ briefing: DailyBriefing; idempotentReplay: boolean }>;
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

export class FirestoreBriefingRepository implements BriefingRepository {
  async getDailyPlan(userId: string, date: string): Promise<DailyPlan | null> {
    const db = getAdminDb();
    const id = `plan_${userId}_${date}`;
    const snap = await db.collection("dailyPlans").doc(id).get();
    if (!snap.exists) return null;
    const data = snap.data() as DailyPlan;
    if (data.userId !== userId) return null;
    return { ...data, id: snap.id };
  }

  async loadSnapshotForDate(
    userId: string,
    dateHint?: string
  ): Promise<BriefingWorkspaceSnapshot> {
    const db = getAdminDb();
    const [
      prefSnap,
      tasksSnap,
      goalsSnap,
      milestonesSnap,
      projectsSnap,
      habitsSnap,
      habitEntriesSnap,
      focusSnap,
      commitmentsSnap,
      notesSnap,
    ] = await Promise.all([
      db.collection("userPreferences").doc(userId).get(),
      db.collection("tasks").where("userId", "==", userId).get(),
      db.collection("goals").where("userId", "==", userId).get(),
      db.collection("milestones").where("userId", "==", userId).get(),
      db.collection("projects").where("userId", "==", userId).get(),
      db.collection("habits").where("userId", "==", userId).get(),
      db.collection("habitEntries").where("userId", "==", userId).get(),
      db.collection("focusSessions").where("userId", "==", userId).get(),
      db.collection("commitments").where("userId", "==", userId).get(),
      // Strictly fetch ONLY ayoReadable === true journal entries
      db
        .collection("journalEntries")
        .where("userId", "==", userId)
        .where("ayoReadable", "==", true)
        .get(),
    ]);

    const preferences = prefSnap.exists
      ? (prefSnap.data() as Partial<UserPreferences>)
      : null;
    const tz = resolveTimezone(preferences?.timezone);
    const targetDate = dateHint || getTodayInTimezone(tz);
    const existingPlan = await this.getDailyPlan(userId, targetDate);

    return {
      preferences,
      tasks: tasksSnap.docs.map((d) => ({ ...(d.data() as Task), id: d.id })),
      goals: goalsSnap.docs.map((d) => ({ ...(d.data() as Goal), id: d.id })),
      milestones: milestonesSnap.docs.map((d) => ({ ...(d.data() as Milestone), id: d.id })),
      projects: projectsSnap.docs.map((d) => ({ ...(d.data() as Project), id: d.id })),
      habits: habitsSnap.docs.map((d) => ({ ...(d.data() as Habit), id: d.id })),
      habitEntries: habitEntriesSnap.docs.map((d) => ({
        ...(d.data() as HabitEntry),
        id: d.id,
      })),
      focusSessions: focusSnap.docs.map((d) => ({
        ...(d.data() as FocusSession),
        id: d.id,
      })),
      commitments: commitmentsSnap.docs.map((d) => ({
        ...(d.data() as Commitment),
        id: d.id,
      })),
      authorizedNotes: notesSnap.docs.map((d) => ({
        ...(d.data() as JournalEntry),
        id: d.id,
      })),
      existingPlan,
    };
  }

  async saveBriefingAtomically(
    plan: DailyPlan,
    idempotencyKey?: string
  ): Promise<{ briefing: DailyBriefing; idempotentReplay: boolean }> {
    const db = getAdminDb();
    const ref = db.collection("dailyPlans").doc(plan.id);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists && idempotencyKey) {
        const existing = snap.data() as DailyPlan;
        if (
          existing.userId === plan.userId &&
          existing.briefing?.idempotencyKey === idempotencyKey
        ) {
          return { briefing: existing.briefing, idempotentReplay: true };
        }
      }
      tx.set(ref, stripUndefined(plan), { merge: true });
      return { briefing: plan.briefing!, idempotentReplay: false };
    });
  }
}

const PRIORITY_RANK: Record<Priority, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
};

const DEFAULT_WEIGHTS: ExecutionScoreWeights = {
  priorities: 35,
  habits: 25,
  focus: 25,
  goals: 15,
};

export interface GenerateBriefingOptions {
  date?: string; // YYYY-MM-DD override
  idempotencyKey?: string;
  customSummary?: string;
  deliveredVia?: Array<"telegram" | "whatsapp" | "web">;
  generatedBy?: "ayo" | "web";
  repo?: BriefingRepository;
  now?: Date;
}

export async function getDailyBriefingForUser(
  userId: string,
  date?: string,
  options?: { repo?: BriefingRepository; now?: Date }
): Promise<{ date: string; timezone: string; briefing: DailyBriefing | null }> {
  const repo = options?.repo || new FirestoreBriefingRepository();
  const snap = await repo.loadSnapshotForDate(userId, date);
  const timezone = resolveTimezone(snap.preferences?.timezone);
  const targetDate = date || getTodayInTimezone(timezone, options?.now);
  const plan = snap.existingPlan || (await repo.getDailyPlan(userId, targetDate));
  return {
    date: targetDate,
    timezone,
    briefing: plan?.briefing || null,
  };
}

export async function generateAndStoreDailyBriefing(
  userId: string,
  options: GenerateBriefingOptions = {}
): Promise<{
  briefing: DailyBriefing;
  planId: string;
  idempotentReplay: boolean;
  authorizedNotesUsed: number;
}> {
  const repo = options.repo || new FirestoreBriefingRepository();
  const now = options.now || new Date();
  const nowIso = now.toISOString();

  const snap = await repo.loadSnapshotForDate(userId, options.date);
  const timezone = resolveTimezone(snap.preferences?.timezone);
  const targetDate = options.date || getTodayInTimezone(timezone, now);
  const planId = `plan_${userId}_${targetDate}`;

  // Idempotency guard: if same idempotencyKey already generated today's briefing, return it without duplicate work
  if (
    options.idempotencyKey &&
    snap.existingPlan?.briefing?.idempotencyKey === options.idempotencyKey
  ) {
    return {
      briefing: snap.existingPlan.briefing,
      planId,
      idempotentReplay: true,
      authorizedNotesUsed: 0,
    };
  }

  const dueSoonCutoff = format(addDays(parseISO(targetDate), 3), "yyyy-MM-dd");

  // Defense-in-depth userId + ayoReadable filtering
  const tasks = snap.tasks.filter((t) => t.userId === userId);
  const goals = snap.goals.filter((g) => g.userId === userId);
  const milestones = snap.milestones.filter((m) => m.userId === userId);
  const habits = snap.habits.filter((h) => h.userId === userId);
  const habitEntries = snap.habitEntries.filter((e) => e.userId === userId);
  const focusSessions = snap.focusSessions.filter((s) => s.userId === userId);
  const commitments = snap.commitments.filter((c) => c.userId === userId);
  const authorizedNotes = snap.authorizedNotes.filter(
    (n) => n.userId === userId && n.ayoReadable === true
  );

  const todayTasksRaw = tasks
    .filter(
      (t) =>
        t.status !== "done" &&
        (t.scheduledDate === targetDate || t.dueDate === targetDate)
    )
    .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);

  const overdueTasksRaw = tasks
    .filter(
      (t) =>
        t.status !== "done" &&
        Boolean(t.dueDate) &&
        (t.dueDate as string) < targetDate
    )
    .sort((a, b) => (a.dueDate || "").localeCompare(b.dueDate || ""));

  const estimatedWorkloadMinutes = todayTasksRaw.reduce(
    (sum, t) => sum + (t.estimatedMinutes || 30),
    0
  );

  const workStart = timeToMinutes(snap.preferences?.workStartHour || "08:30");
  const workEnd = timeToMinutes(snap.preferences?.workEndHour || "17:30");
  const windowMinutes = Math.max(60, workEnd - workStart);
  const maxWorkloadMinutes = Math.round(
    (snap.preferences?.maxDailyWorkloadHours ?? 6) * 60
  );
  const availableWorkMinutes = Math.min(windowMinutes, maxWorkloadMinutes);

  // Commitments needing attention
  const openCommitments = commitments.filter(
    (c) => c.status === "open" || c.status === "renegotiated"
  );
  const commitmentReminders: DailyBriefingItem[] = openCommitments
    .filter((c) => !c.dueDate || c.dueDate <= dueSoonCutoff)
    .sort((a, b) => (a.dueDate || "9999-12-31").localeCompare(b.dueDate || "9999-12-31"))
    .slice(0, 8)
    .map((c) => ({
      id: c.id,
      title: c.title,
      detail: `Promised to ${c.promisedTo}${c.dueDate && c.dueDate < targetDate ? " (OVERDUE)" : ""}`,
      dueDate: c.dueDate,
      type: "commitment",
    }));

  // Approaching milestones & goal deadlines
  const importantDeadlines: DailyBriefingItem[] = [
    ...milestones
      .filter((m) => !m.completed && m.targetDate && m.targetDate <= dueSoonCutoff)
      .map((m) => ({
        id: m.id,
        title: m.title,
        detail: "Milestone approaching",
        dueDate: m.targetDate,
        type: "milestone" as const,
      })),
    ...goals
      .filter((g) => g.status === "active" && g.targetDate <= dueSoonCutoff)
      .map((g) => ({
        id: g.id,
        title: g.title,
        detail: `${g.progress}% complete`,
        dueDate: g.targetDate,
        priority: g.priority,
        type: "goal" as const,
      })),
  ]
    .sort((a, b) => (a.dueDate || "").localeCompare(b.dueDate || ""))
    .slice(0, 8);

  const topPriorities: DailyBriefingItem[] = [...todayTasksRaw, ...overdueTasksRaw]
    .slice(0, 3)
    .map((t) => ({
      id: t.id,
      title: t.title,
      detail: `${t.category} · ${t.estimatedMinutes}m`,
      dueDate: t.dueDate,
      priority: t.priority,
      type: "task",
    }));

  const todayTasks: DailyBriefingItem[] = todayTasksRaw.slice(0, 12).map((t) => ({
    id: t.id,
    title: t.title,
    detail: `${t.category} · ${t.estimatedMinutes}m`,
    dueDate: t.dueDate,
    priority: t.priority,
    type: "task",
  }));

  const overdueAlerts: DailyBriefingItem[] = overdueTasksRaw.slice(0, 10).map((t) => ({
    id: t.id,
    title: t.title,
    detail: `Due ${t.dueDate} · ${t.category}`,
    dueDate: t.dueDate,
    priority: t.priority,
    type: "task",
  }));

  const warnings: string[] = [];
  if (estimatedWorkloadMinutes > availableWorkMinutes) {
    warnings.push(
      `Scheduled workload (${Math.round((estimatedWorkloadMinutes / 60) * 10) / 10}h) exceeds your ${Math.round((availableWorkMinutes / 60) * 10) / 10}h daily capacity.`
    );
  }
  if (overdueTasksRaw.length > 0) {
    warnings.push(`${overdueTasksRaw.length} overdue task(s) need completion or rescheduling.`);
  }
  const overdueCommitments = openCommitments.filter(
    (c) => Boolean(c.dueDate) && (c.dueDate as string) < targetDate
  );
  if (overdueCommitments.length > 0) {
    warnings.push(`${overdueCommitments.length} commitment(s) are past their due date.`);
  }

  const score = calculateDailyExecutionScore({
    date: targetDate,
    timezone,
    tasks,
    habits,
    habitEntries,
    focusSessions,
    goals,
    focusTargetMinutes: snap.preferences?.dailyFocusTargetMinutes ?? 180,
    weights: snap.preferences?.scoreWeights ?? DEFAULT_WEIGHTS,
  });

  const recommendedFocus =
    topPriorities[0]?.title
      ? `Protect your first deep-work block for "${topPriorities[0].title}".`
      : "No urgent task scheduled today—choose one high-leverage step toward an active goal.";

  const defaultSummary = [
    `${todayTasksRaw.length} task(s) scheduled for ${targetDate} (${Math.round((estimatedWorkloadMinutes / 60) * 10) / 10}h estimated vs ${Math.round((availableWorkMinutes / 60) * 10) / 10}h cap).`,
    overdueTasksRaw.length > 0
      ? `${overdueTasksRaw.length} overdue task(s) pending.`
      : "Zero overdue tasks.",
    commitmentReminders.length > 0
      ? `${commitmentReminders.length} commitment(s) require attention.`
      : "No urgent commitment deadlines.",
    `Current daily execution score: ${score.total}/100.`,
  ].join(" ");

  const briefing: DailyBriefing = {
    date: targetDate,
    timezone,
    generatedAt: nowIso,
    generatedBy: options.generatedBy || "ayo",
    idempotencyKey: options.idempotencyKey,
    executiveSummary: options.customSummary?.trim() || defaultSummary,
    topPriorities,
    todayTasks,
    overdueAlerts,
    commitmentReminders,
    importantDeadlines,
    recommendedFocus,
    estimatedWorkloadMinutes,
    availableWorkMinutes,
    warnings,
    deliveredVia: options.deliveredVia,
  };

  const updatedPlan: DailyPlan = {
    ...(snap.existingPlan || {
      id: planId,
      userId,
      date: targetDate,
    }),
    id: planId,
    userId,
    date: targetDate,
    briefing,
    updatedAt: nowIso,
  };

  const saved = await repo.saveBriefingAtomically(updatedPlan, options.idempotencyKey);

  return {
    briefing: saved.briefing,
    planId,
    idempotentReplay: saved.idempotentReplay,
    authorizedNotesUsed: saved.idempotentReplay ? 0 : authorizedNotes.length,
  };
}

