import { format, parseISO, subDays } from "date-fns";
import { getAdminDb } from "@/server/firebase-admin";
import { getTodayInTimezone, resolveTimezone } from "@/lib/recurrence";
import {
  getExecutiveSummaryForUser,
  type ExecutiveRepository,
  FirestoreExecutiveRepository,
} from "@/server/services/executive-service";
import type { JournalEntry, WeeklyReview } from "@/types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/services/weekly-review-service.ts must never be imported in browser code."
  );
}

export class WeeklyReviewServiceError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface WeeklyReviewRepository {
  getUserTimezone?(userId: string): Promise<string>;
  getReviewById(id: string): Promise<WeeklyReview | null>;
  listUserReviews(userId: string): Promise<WeeklyReview[]>;
  saveReviewAtomically(
    review: WeeklyReview,
    forceOverwrite: boolean
  ): Promise<{ review: WeeklyReview; created: boolean }>;
  listAuthorizedNotesInPeriod(
    userId: string,
    startDate: string,
    endDate: string
  ): Promise<JournalEntry[]>;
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

export class FirestoreWeeklyReviewRepository implements WeeklyReviewRepository {
  async getUserTimezone(userId: string): Promise<string> {
    const db = getAdminDb();
    const snap = await db.collection("userPreferences").doc(userId).get();
    const tz = snap.exists ? (snap.data()?.timezone as string | undefined) : undefined;
    return resolveTimezone(tz);
  }

  async getReviewById(id: string): Promise<WeeklyReview | null> {
    const db = getAdminDb();
    const snap = await db.collection("weeklyReviews").doc(id).get();
    if (!snap.exists) return null;
    return { ...(snap.data() as WeeklyReview), id: snap.id };
  }

  async listUserReviews(userId: string): Promise<WeeklyReview[]> {
    const db = getAdminDb();
    const snap = await db
      .collection("weeklyReviews")
      .where("userId", "==", userId)
      .get();
    return snap.docs.map((d) => ({ ...(d.data() as WeeklyReview), id: d.id }));
  }

  async saveReviewAtomically(
    review: WeeklyReview,
    forceOverwrite: boolean
  ): Promise<{ review: WeeklyReview; created: boolean }> {
    const db = getAdminDb();
    const ref = db.collection("weeklyReviews").doc(review.id);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const exists = snap.exists;
      if (exists) {
        const existing = snap.data() as WeeklyReview;
        if (existing.userId === review.userId && existing.manuallyEdited && !forceOverwrite) {
          throw new WeeklyReviewServiceError(
            409,
            "review_manually_edited",
            `Weekly review for ${review.weekStart}..${review.weekEnd} has been manually edited. Pass forceOverwrite: true after explicit user confirmation.`
          );
        }
        const merged: WeeklyReview = {
          ...review,
          createdAt: existing.createdAt || review.createdAt,
        };
        tx.set(ref, stripUndefined(merged), { merge: true });
        return { review: merged, created: false };
      }
      tx.set(ref, stripUndefined(review), { merge: true });
      return { review, created: true };
    });
  }

  async listAuthorizedNotesInPeriod(
    userId: string,
    startDate: string,
    endDate: string
  ): Promise<JournalEntry[]> {
    const db = getAdminDb();
    const snap = await db
      .collection("journalEntries")
      .where("userId", "==", userId)
      .where("ayoReadable", "==", true)
      .get();
    return snap.docs
      .map((d) => ({ ...(d.data() as JournalEntry), id: d.id }))
      .filter((n) => n.date >= startDate && n.date <= endDate);
  }
}

export function buildWeeklyReviewId(
  userId: string,
  weekStart: string,
  weekEnd: string
): string {
  return `wr_${userId}_${weekStart.replace(/-/g, "")}_${weekEnd.replace(/-/g, "")}`;
}

export async function getWeeklyReviewsForUser(
  userId: string,
  params?: { weekEnd?: string; limit?: number },
  options?: { repo?: WeeklyReviewRepository }
): Promise<{ reviews: WeeklyReview[]; timezone: string }> {
  const repo = options?.repo || new FirestoreWeeklyReviewRepository();
  const [timezone, allRaw] = await Promise.all([
    repo.getUserTimezone ? repo.getUserTimezone(userId) : Promise.resolve(resolveTimezone()),
    repo.listUserReviews(userId),
  ]);
  const all = allRaw.filter((r) => r.userId === userId);
  let filtered = all;
  if (params?.weekEnd) {
    filtered = filtered.filter((r) => r.weekEnd === params.weekEnd);
  }
  filtered.sort((a, b) => b.weekEnd.localeCompare(a.weekEnd));
  const limit = Math.min(Math.max(params?.limit ?? 12, 1), 52);
  return { reviews: filtered.slice(0, limit), timezone };
}

export interface GenerateWeeklyReviewInput {
  weekEnd?: string; // YYYY-MM-DD (defaults to today in user timezone)
  summary?: string;
  accomplishments?: string[];
  areasNeedingAttention?: string[];
  nextWeekAdjustments?: string[];
  accountabilityNotes?: string;
  forceOverwrite?: boolean;
  generatedBy?: "ayo" | "web";
}

export async function generateAndStoreWeeklyReview(
  userId: string,
  input: GenerateWeeklyReviewInput = {},
  options?: {
    repo?: WeeklyReviewRepository;
    executiveRepo?: ExecutiveRepository;
    now?: Date;
  }
): Promise<{
  review: WeeklyReview;
  created: boolean;
  authorizedNotesUsed: number;
  timezone: string;
}> {
  const repo = options?.repo || new FirestoreWeeklyReviewRepository();
  const executiveRepo = options?.executiveRepo || new FirestoreExecutiveRepository();
  const now = options?.now || new Date();
  const nowIso = now.toISOString();

  // Compute initial timezone-aware 7-day window
  const probeSummary = await getExecutiveSummaryForUser(
    userId,
    { period: "today" },
    { repo: executiveRepo, now }
  );
  const timezone = probeSummary.period.timezone;
  const weekEnd = input.weekEnd || getTodayInTimezone(timezone, now);
  const weekStart = format(subDays(parseISO(weekEnd), 6), "yyyy-MM-dd");
  const reviewId = buildWeeklyReviewId(userId, weekStart, weekEnd);

  // Protect manually edited reviews from silent overwrite
  const existing = await repo.getReviewById(reviewId);
  if (existing && existing.userId === userId) {
    if (existing.manuallyEdited && !input.forceOverwrite) {
      throw new WeeklyReviewServiceError(
        409,
        "review_manually_edited",
        `Weekly review for ${weekStart}..${weekEnd} has been manually edited. Pass forceOverwrite: true after explicit user confirmation.`
      );
    }
  }

  const [execSummary, authorizedNotes] = await Promise.all([
    getExecutiveSummaryForUser(
      userId,
      { period: "custom", from: weekStart, to: weekEnd },
      { repo: executiveRepo, now }
    ),
    repo.listAuthorizedNotesInPeriod(userId, weekStart, weekEnd),
  ]);

  const safeNotes = authorizedNotes.filter(
    (n) => n.userId === userId && n.ayoReadable === true
  );

  const goalsProgressed = execSummary.goalProgress.goals
    .filter((g) => g.status === "active" || g.status === "completed")
    .slice(0, 6)
    .map((g) => `${g.title} (${g.progress}%)`);

  const defaultSummary = `Week of ${weekStart} to ${weekEnd} (${timezone}): completed ${execSummary.taskExecution.completedInPeriod} task(s), logged ${execSummary.focusAndProductivity.totalFocusHours}h of focus, maintained ${execSummary.habitConsistency.overallConsistencyPct ?? 0}% habit consistency, and kept ${execSummary.commitments.kept} commitment(s).`;

  const defaultAccomplishments: string[] = [
    ...(execSummary.taskExecution.completedInPeriod > 0
      ? [`Completed ${execSummary.taskExecution.completedInPeriod} task(s) during the reporting window.`]
      : []),
    ...(execSummary.focusAndProductivity.totalFocusHours > 0
      ? [`Logged ${execSummary.focusAndProductivity.totalFocusHours} hours of deep focus across ${execSummary.focusAndProductivity.sessionsCompleted} completed session(s).`]
      : []),
    ...(execSummary.commitments.kept > 0
      ? [`Kept ${execSummary.commitments.kept} executive commitment(s).`]
      : []),
  ];

  const defaultAttention: string[] = [
    ...execSummary.warnings,
    ...(execSummary.commitments.missed > 0
      ? [`${execSummary.commitments.missed} commitment(s) marked missed — review root causes.`]
      : []),
  ];

  const defaultAdjustments: string[] = [
    execSummary.taskExecution.overdue > 0
      ? `Clear or intentionally reschedule the ${execSummary.taskExecution.overdue} overdue task(s) early next week.`
      : "Protect morning deep-work blocks for your top strategic priorities.",
    execSummary.commitments.open > 0
      ? `Confirm delivery dates on ${execSummary.commitments.open} open commitment(s).`
      : "Keep recording external promises in Commitments to maintain accountability.",
  ];

  const review: WeeklyReview = {
    id: reviewId,
    userId,
    weekStart,
    weekEnd,
    summary: input.summary?.trim() || defaultSummary,
    goalsProgressed,
    tasksCompletedCount: execSummary.taskExecution.completedInPeriod,
    tasksDeferredCount: execSummary.taskExecution.deferred,
    habitConsistencyPct: execSummary.habitConsistency.overallConsistencyPct ?? 0,
    focusHours: execSummary.focusAndProductivity.totalFocusHours,
    accomplishments:
      input.accomplishments && input.accomplishments.length > 0
        ? input.accomplishments
        : defaultAccomplishments.length > 0
        ? defaultAccomplishments
        : ["Reviewed weekly execution data."],
    areasNeedingAttention:
      input.areasNeedingAttention && input.areasNeedingAttention.length > 0
        ? input.areasNeedingAttention
        : defaultAttention.length > 0
        ? defaultAttention
        : ["No critical bottlenecks recorded this week."],
    nextWeekAdjustments:
      input.nextWeekAdjustments && input.nextWeekAdjustments.length > 0
        ? input.nextWeekAdjustments
        : defaultAdjustments,
    aiGenerated: true,
    generatedBy: input.generatedBy || "ayo",
    manuallyEdited: false,
    commitmentsKeptCount: execSummary.commitments.kept,
    commitmentsMissedCount: execSummary.commitments.missed,
    commitmentsRenegotiatedCount: execSummary.commitments.renegotiated,
    commitmentsOpenCount: execSummary.commitments.open,
    accountabilityNotes: input.accountabilityNotes?.trim() || undefined,
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
  };

  const saved = await repo.saveReviewAtomically(review, Boolean(input.forceOverwrite));

  return {
    review: saved.review,
    created: saved.created,
    authorizedNotesUsed: safeNotes.length,
    timezone,
  };
}

