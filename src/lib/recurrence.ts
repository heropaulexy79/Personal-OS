import { addDays, addMonths, format, parseISO } from "date-fns";
import type { Recurrence, Task } from "@/types";

export const DEFAULT_TIMEZONE = "Africa/Lagos";

export const COMMON_TIMEZONES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "Africa/Lagos", label: "Africa/Lagos (WAT, UTC+1)" },
  { value: "UTC", label: "UTC (Coordinated Universal Time)" },
  { value: "Europe/London", label: "Europe/London (GMT/BST)" },
  { value: "Europe/Berlin", label: "Europe/Berlin (CET/CEST)" },
  { value: "Africa/Johannesburg", label: "Africa/Johannesburg (SAST, UTC+2)" },
  { value: "Africa/Nairobi", label: "Africa/Nairobi (EAT, UTC+3)" },
  { value: "Asia/Dubai", label: "Asia/Dubai (GST, UTC+4)" },
  { value: "America/New_York", label: "America/New_York (ET)" },
  { value: "America/Chicago", label: "America/Chicago (CT)" },
  { value: "America/Los_Angeles", label: "America/Los_Angeles (PT)" },
  { value: "Asia/Singapore", label: "Asia/Singapore (SGT, UTC+8)" },
  { value: "Asia/Tokyo", label: "Asia/Tokyo (JST, UTC+9)" },
];

/**
 * Checks whether a string is a valid IANA timezone identifier supported by Intl.
 */
export function isValidIanaTimezone(timeZone?: string): boolean {
  const tz = timeZone?.trim();
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns the trimmed IANA timezone if valid, otherwise DEFAULT_TIMEZONE ("Africa/Lagos").
 */
export function resolveTimezone(timeZone?: string): string {
  const tz = timeZone?.trim();
  if (tz && isValidIanaTimezone(tz)) {
    return tz;
  }
  return DEFAULT_TIMEZONE;
}

/**
 * Returns today's calendar date (YYYY-MM-DD) in the specified IANA timezone.
 * Falls back safely to DEFAULT_TIMEZONE ("Africa/Lagos") if missing or invalid.
 */
export function getTodayInTimezone(
  timeZone?: string,
  now: Date = new Date()
): string {
  const tz = resolveTimezone(timeZone);
  try {
    // en-CA formats deterministically as YYYY-MM-DD
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  }
}

/**
 * Computes the next calendar date (YYYY-MM-DD) for a recurring task.
 * Uses pure local-date arithmetic on YYYY-MM-DD strings so UTC offsets never shift days.
 */
export function computeNextRecurrenceDate(
  baseDateISO: string,
  recurrence: Exclude<Recurrence, "none">
): string {
  const base = parseISO(baseDateISO);
  if (Number.isNaN(base.getTime())) {
    throw new Error(`Invalid base date for recurrence: ${baseDateISO}`);
  }

  let nextDate: Date;
  if (recurrence === "daily") {
    nextDate = addDays(base, 1);
  } else if (recurrence === "weekdays") {
    nextDate = addDays(base, 1);
    while (nextDate.getDay() === 0 || nextDate.getDay() === 6) {
      nextDate = addDays(nextDate, 1);
    }
  } else if (recurrence === "weekly") {
    nextDate = addDays(base, 7);
  } else {
    // monthly — date-fns addMonths clamps month-end boundaries (e.g. Jan 31 -> Feb 28/29)
    nextDate = addMonths(base, 1);
  }

  return format(nextDate, "yyyy-MM-dd");
}

/**
 * Generates a deterministic ID for the next recurring occurrence of a task
 * so retries cannot create duplicate occurrences.
 */
export function buildDeterministicRecurrenceId(
  sourceTaskId: string,
  nextDateISO: string
): string {
  return `task_rec_${sourceTaskId}_${nextDateISO.replace(/-/g, "")}`;
}

/**
 * Builds the next recurring Task occurrence when `completedTask` is marked done.
 * Returns `null` if the task does not recur (`recurrence === "none"`).
 */
export function buildNextRecurringTask(
  completedTask: Task,
  options?: {
    nowIso?: string;
    fallbackTodayISO?: string;
    deterministicId?: boolean;
    customId?: string;
  }
): Task | null {
  if (!completedTask.recurrence || completedTask.recurrence === "none") {
    return null;
  }

  const nowIso = options?.nowIso || new Date().toISOString();
  const baseDue =
    completedTask.dueDate ||
    completedTask.scheduledDate ||
    options?.fallbackTodayISO ||
    getTodayInTimezone(DEFAULT_TIMEZONE);

  const nextDueDate = computeNextRecurrenceDate(baseDue, completedTask.recurrence);

  let nextScheduledDate = nextDueDate;
  if (
    completedTask.scheduledDate &&
    completedTask.dueDate &&
    completedTask.scheduledDate !== completedTask.dueDate
  ) {
    nextScheduledDate = computeNextRecurrenceDate(
      completedTask.scheduledDate,
      completedTask.recurrence
    );
  }

  const nextId =
    options?.customId ||
    (options?.deterministicId !== false
      ? buildDeterministicRecurrenceId(completedTask.id, nextDueDate)
      : `task_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`);

  return {
    ...completedTask,
    id: nextId,
    status: "todo",
    dueDate: nextDueDate,
    scheduledDate: nextScheduledDate,
    actualMinutes: 0,
    completedAt: undefined,
    subtasks: (completedTask.subtasks || []).map((s) => ({
      ...s,
      completed: false,
    })),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

