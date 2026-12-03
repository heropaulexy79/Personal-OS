import { addDays, format, parseISO, subDays } from "date-fns";
import { getAdminDb } from "@/server/firebase-admin";
import { getTodayInTimezone, resolveTimezone } from "@/lib/recurrence";
import { calculateDailyExecutionScore } from "@/lib/utils";
import type {
  Commitment,
  ExecutionScoreWeights,
  FocusSession,
  Goal,
  Habit,
  HabitEntry,
  Task,
  UserPreferences,
} from "@/types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/services/executive-service.ts must never be imported in browser code."
  );
}

export type ReportingPeriod = "today" | "7d" | "30d" | "custom";

export interface ExecutiveSummaryParams {
  period?: ReportingPeriod;
  from?: string; // YYYY-MM-DD (required when period === "custom")
  to?: string; // YYYY-MM-DD (required when period === "custom")
}

export interface ExecutiveDataSnapshot {
  preferences: Partial<UserPreferences> | null;
  tasks: Task[];
  goals: Goal[];
  habits: Habit[];
  habitEntries: HabitEntry[];
  focusSessions: FocusSession[];
  commitments: Commitment[];
}

export interface ExecutiveRepository {
  loadUserSnapshot(userId: string): Promise<ExecutiveDataSnapshot>;
}

export class FirestoreExecutiveRepository implements ExecutiveRepository {
  async loadUserSnapshot(userId: string): Promise<ExecutiveDataSnapshot> {
    const db = getAdminDb();
    const [
      prefSnap,
      tasksSnap,
      goalsSnap,
      habitsSnap,
      habitEntriesSnap,
      focusSnap,
      commitmentsSnap,
    ] = await Promise.all([
      db.collection("userPreferences").doc(userId).get(),
      db.collection("tasks").where("userId", "==", userId).get(),
      db.collection("goals").where("userId", "==", userId).get(),
      db.collection("habits").where("userId", "==", userId).get(),
      db.collection("habitEntries").where("userId", "==", userId).get(),
      db.collection("focusSessions").where("userId", "==", userId).get(),
      db.collection("commitments").where("userId", "==", userId).get(),
    ]);

    return {
      preferences: prefSnap.exists ? (prefSnap.data() as Partial<UserPreferences>) : null,
      tasks: tasksSnap.docs.map((d) => ({ ...(d.data() as Task), id: d.id })),
      goals: goalsSnap.docs.map((d) => ({ ...(d.data() as Goal), id: d.id })),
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
    };
  }
}

const DEFAULT_WEIGHTS: ExecutionScoreWeights = {
  priorities: 35,
  habits: 25,
  focus: 25,
  goals: 15,
};

function enumerateDates(startISO: string, endISO: string): string[] {
  const start = parseISO(startISO);
  const end = parseISO(endISO);
  const dates: string[] = [];
  let cursor = start;
  let guard = 0;
  while (cursor <= end && guard < 366) {
    dates.push(format(cursor, "yyyy-MM-dd"));
    cursor = addDays(cursor, 1);
    guard++;
  }
  return dates;
}

export async function getExecutiveSummaryForUser(
  userId: string,
  params: ExecutiveSummaryParams = {},
  options?: { repo?: ExecutiveRepository; now?: Date }
) {
  const repo = options?.repo || new FirestoreExecutiveRepository();
  const snapshot = await repo.loadUserSnapshot(userId);
  const now = options?.now || new Date();

  const timezone = resolveTimezone(snapshot.preferences?.timezone);
  const today = getTodayInTimezone(timezone, now);
  const period: ReportingPeriod = params.period || "7d";

  let startDate = today;
  let endDate = today;
  if (period === "7d") {
    startDate = format(subDays(parseISO(today), 6), "yyyy-MM-dd");
  } else if (period === "30d") {
    startDate = format(subDays(parseISO(today), 29), "yyyy-MM-dd");
  } else if (period === "custom" && params.from && params.to) {
    startDate = params.from;
    endDate = params.to;
  }

  const periodDates = enumerateDates(startDate, endDate);
  const periodDaysCount = Math.max(periodDates.length, 1);
  const periodDateSet = new Set(periodDates);
  const dueSoonCutoff = format(addDays(parseISO(today), 3), "yyyy-MM-dd");

  // Defense-in-depth userId filtering
  const tasks = snapshot.tasks.filter((t) => t.userId === userId);
  const goals = snapshot.goals.filter((g) => g.userId === userId);
  const habits = snapshot.habits.filter((h) => h.userId === userId);
  const habitEntries = snapshot.habitEntries.filter((e) => e.userId === userId);
  const focusSessions = snapshot.focusSessions.filter((s) => s.userId === userId);
  const commitments = snapshot.commitments.filter((c) => c.userId === userId);

  // ---- 1. Task Execution ----
  const tasksCompletedTotal = tasks.filter((t) => t.status === "done").length;
  const tasksCompletedInPeriod = tasks.filter(
    (t) =>
      t.status === "done" &&
      Boolean(t.completedAt) &&
      periodDateSet.has(getTodayInTimezone(timezone, new Date(t.completedAt!)))
  ).length;
  const tasksOutstanding = tasks.filter((t) => t.status !== "done").length;
  const tasksDeferred = tasks.filter((t) => t.status === "deferred").length;
  const tasksOverdue = tasks.filter(
    (t) => t.status !== "done" && Boolean(t.dueDate) && (t.dueDate as string) < today
  ).length;
  const completionRatePct =
    tasks.length > 0 ? Math.round((tasksCompletedTotal / tasks.length) * 100) : null;

  // ---- 2. Goal Progress ----
  const activeGoals = goals.filter((g) => g.status === "active");
  const completedGoals = goals.filter((g) => g.status === "completed");
  const pausedGoals = goals.filter((g) => g.status === "paused");
  const averageActiveProgressPct =
    activeGoals.length > 0
      ? Math.round(
          activeGoals.reduce((sum, g) => sum + (g.progress || 0), 0) / activeGoals.length
        )
      : null;

  const strategicPriorities = activeGoals
    .filter((g) => g.priority === "urgent" || g.priority === "high")
    .sort((a, b) => a.targetDate.localeCompare(b.targetDate))
    .map((g) => ({
      id: g.id,
      title: g.title,
      category: g.category,
      priority: g.priority,
      progress: g.progress,
      targetDate: g.targetDate,
    }));

  // ---- 3. Focus & Productivity ----
  const periodFocusSessions = focusSessions.filter((s) => periodDateSet.has(s.date));
  const totalFocusMinutes = periodFocusSessions.reduce(
    (sum, s) => sum + (s.actualMinutes || 0),
    0
  );
  const totalFocusHours = Number((totalFocusMinutes / 60).toFixed(2));
  const completedFocusSessions = periodFocusSessions.filter((s) => s.completed).length;

  const focusTargetMinutes = snapshot.preferences?.dailyFocusTargetMinutes ?? 180;
  const weights = snapshot.preferences?.scoreWeights ?? DEFAULT_WEIGHTS;

  const todayExecutionScore = calculateDailyExecutionScore({
    date: today,
    timezone,
    tasks,
    habits,
    habitEntries,
    focusSessions,
    goals,
    focusTargetMinutes,
    weights,
  });

  // ---- 4. Habit Consistency ----
  const activeHabits = habits.filter((h) => h.status === "active");
  let habitHitsInPeriod = 0;
  let habitPossibleInPeriod = 0;
  const perHabit = activeHabits.map((h) => {
    const hits = habitEntries.filter(
      (e) => e.habitId === h.id && e.completed && periodDateSet.has(e.date)
    ).length;
    const expected = Math.max(
      1,
      Math.round(((h.targetPerWeek || 7) / 7) * periodDaysCount)
    );
    habitHitsInPeriod += hits;
    habitPossibleInPeriod += expected;
    return {
      id: h.id,
      title: h.title,
      category: h.category,
      completedDays: hits,
      expectedDays: expected,
      consistencyPct: Math.min(100, Math.round((hits / expected) * 100)),
    };
  });

  const overallHabitConsistencyPct =
    activeHabits.length > 0 && habitPossibleInPeriod > 0
      ? Math.min(100, Math.round((habitHitsInPeriod / habitPossibleInPeriod) * 100))
      : null;

  // ---- 5. Commitments (exclude cancelled from kept/missed rate) ----
  const openCommitments = commitments.filter((c) => c.status === "open");
  const dueSoonCommitments = commitments.filter(
    (c) =>
      (c.status === "open" || c.status === "renegotiated") &&
      Boolean(c.dueDate) &&
      (c.dueDate as string) >= today &&
      (c.dueDate as string) <= dueSoonCutoff
  );
  const overdueCommitments = commitments.filter(
    (c) =>
      (c.status === "open" || c.status === "renegotiated") &&
      Boolean(c.dueDate) &&
      (c.dueDate as string) < today
  );
  const keptCommitments = commitments.filter((c) => c.status === "kept");
  const missedCommitments = commitments.filter((c) => c.status === "missed");
  const renegotiatedCommitments = commitments.filter((c) => c.status === "renegotiated");
  const cancelledCommitments = commitments.filter((c) => c.status === "cancelled");

  const resolvedNonCancelled = keptCommitments.length + missedCommitments.length;
  const commitmentKeptRatePct =
    resolvedNonCancelled > 0
      ? Math.round((keptCommitments.length / resolvedNonCancelled) * 100)
      : null;

  // ---- 6. Warnings & Data-Quality Limitations ----
  const warnings: string[] = [];
  const dataLimitations: string[] = [];

  if (!snapshot.preferences?.timezone) {
    dataLimitations.push(
      `User timezone preference is not configured; ${timezone} was used as fallback.`
    );
  }
  if (tasks.length === 0) {
    dataLimitations.push("No tasks exist in workspace yet (completionRatePct is null).");
  }
  if (activeHabits.length === 0) {
    dataLimitations.push("No active habits exist (habit consistency is null).");
  }
  if (resolvedNonCancelled === 0) {
    dataLimitations.push(
      "No kept or missed commitments yet (keptRatePct is null; cancelled commitments are excluded)."
    );
  }
  if (tasksOverdue > 0) {
    warnings.push(`${tasksOverdue} overdue task(s) require attention or rescheduling.`);
  }
  if (overdueCommitments.length > 0) {
    warnings.push(
      `${overdueCommitments.length} open commitment(s) are past their due date.`
    );
  }
  if (dueSoonCommitments.length > 0) {
    warnings.push(
      `${dueSoonCommitments.length} commitment(s) are due within the next 3 days.`
    );
  }

  return {
    period: {
      type: period,
      startDate,
      endDate,
      days: periodDaysCount,
      today,
      timezone,
    },
    taskExecution: {
      hasData: tasks.length > 0,
      total: tasks.length,
      completed: tasksCompletedTotal,
      completedInPeriod: tasksCompletedInPeriod,
      outstanding: tasksOutstanding,
      overdue: tasksOverdue,
      deferred: tasksDeferred,
      completionRatePct,
    },
    goalProgress: {
      hasData: goals.length > 0,
      activeCount: activeGoals.length,
      completedCount: completedGoals.length,
      pausedCount: pausedGoals.length,
      averageActiveProgressPct,
      strategicPriorities,
      goals: goals.map((g) => ({
        id: g.id,
        title: g.title,
        category: g.category,
        status: g.status,
        priority: g.priority,
        progress: g.progress,
        targetDate: g.targetDate,
      })),
    },
    focusAndProductivity: {
      hasFocusData: periodFocusSessions.length > 0,
      totalFocusHours,
      totalFocusMinutes,
      sessionsCompleted: completedFocusSessions,
      sessionsTotal: periodFocusSessions.length,
      dailyFocusTargetMinutes: focusTargetMinutes,
      todayExecutionScore: {
        total: todayExecutionScore.total,
        prioritiesScore: todayExecutionScore.prioritiesScore,
        habitsScore: todayExecutionScore.habitsScore,
        focusScore: todayExecutionScore.focusScore,
        goalsScore: todayExecutionScore.goalsScore,
      },
    },
    habitConsistency: {
      hasData: activeHabits.length > 0,
      activeHabitsCount: activeHabits.length,
      overallConsistencyPct: overallHabitConsistencyPct,
      habits: perHabit,
    },
    commitments: {
      hasData: commitments.length > 0,
      open: openCommitments.length,
      dueSoon: dueSoonCommitments.length,
      overdue: overdueCommitments.length,
      kept: keptCommitments.length,
      missed: missedCommitments.length,
      renegotiated: renegotiatedCommitments.length,
      cancelled: cancelledCommitments.length,
      keptRatePct: commitmentKeptRatePct,
      upcomingItems: dueSoonCommitments.slice(0, 10).map((c) => ({
        id: c.id,
        title: c.title,
        promisedTo: c.promisedTo,
        dueDate: c.dueDate,
        status: c.status,
      })),
    },
    warnings,
    dataLimitations,
  };
}

