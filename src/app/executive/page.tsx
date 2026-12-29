"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { addDays, format, parseISO, subDays } from "date-fns";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Briefcase,
  Calendar,
  CheckCircle2,
  Flame,
  Handshake,
  Lightbulb,
  ShieldAlert,
  Target,
  Timer,
} from "lucide-react";
import { useOS } from "@/context/OSContext";
import { agencyApiFetch, type RevenueSummaryResponse } from "@/lib/agency-client";
import { AGENCY_DEMO_REVENUE_SUMMARY } from "@/lib/agency-demo-data";
import { formatMinorCurrency, isAgencyCrmEnabled } from "@/lib/agency-feature";
import { getTodayInTimezone, resolveTimezone } from "@/lib/recurrence";
import {
  calculateDailyExecutionScore,
  formatFriendlyDate,
  formatMinutes,
  timeToMinutes,
} from "@/lib/utils";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  PriorityBadge,
  ProgressBar,
} from "@/components/ui/primitives";

export default function ExecutiveCommandCentrePage() {
  const { data, isDemo } = useOS();
  const [agencyRev, setAgencyRev] = useState<RevenueSummaryResponse | null>(null);

  useEffect(() => {
    if (!isAgencyCrmEnabled()) return;
    if (isDemo) {
      setAgencyRev(AGENCY_DEMO_REVENUE_SUMMARY);
      return;
    }
    let cancelled = false;
    agencyApiFetch<RevenueSummaryResponse>("/api/agency/revenue/summary")
      .then((res) => {
        if (!cancelled) setAgencyRev(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isDemo]);
  const timezone = resolveTimezone(data.preferences.timezone);
  const today = getTodayInTimezone(timezone);
  const todayDateObj = parseISO(today);
  const todayFormatted = format(todayDateObj, "EEEE, MMMM d, yyyy");
  const dueSoonCutoff = format(addDays(todayDateObj, 3), "yyyy-MM-dd");

  const todayPlan = data.dailyPlans.find((p) => p.date === today);
  const storedBriefing = todayPlan?.briefing;

  const todayTasks = useMemo(
    () =>
      data.tasks.filter(
        (t) =>
          t.status !== "done" && (t.scheduledDate === today || t.dueDate === today)
      ),
    [data.tasks, today]
  );

  const overdueTasks = useMemo(
    () =>
      data.tasks.filter(
        (t) => t.status !== "done" && Boolean(t.dueDate) && (t.dueDate as string) < today
      ),
    [data.tasks, today]
  );

  const upcomingDeadlines = useMemo(
    () =>
      data.tasks
        .filter(
          (t) =>
            t.status !== "done" &&
            Boolean(t.dueDate) &&
            (t.dueDate as string) >= today &&
            (t.dueDate as string) <= dueSoonCutoff
        )
        .sort((a, b) => (a.dueDate || "").localeCompare(b.dueDate || "")),
    [data.tasks, today, dueSoonCutoff]
  );

  const activeGoals = useMemo(
    () => data.goals.filter((g) => g.status === "active"),
    [data.goals]
  );

  const approachingMilestones = useMemo(
    () =>
      data.milestones
        .filter((m) => !m.completed && m.targetDate && m.targetDate <= dueSoonCutoff)
        .sort((a, b) => (a.targetDate || "").localeCompare(b.targetDate || "")),
    [data.milestones, dueSoonCutoff]
  );

  const commitments = useMemo(() => data.commitments || [], [data.commitments]);
  const commitmentStats = useMemo(() => {
    const open = commitments.filter((c) => c.status === "open");
    const dueSoon = commitments.filter(
      (c) =>
        (c.status === "open" || c.status === "renegotiated") &&
        Boolean(c.dueDate) &&
        (c.dueDate as string) >= today &&
        (c.dueDate as string) <= dueSoonCutoff
    );
    const overdue = commitments.filter(
      (c) =>
        (c.status === "open" || c.status === "renegotiated") &&
        Boolean(c.dueDate) &&
        (c.dueDate as string) < today
    );
    const kept = commitments.filter((c) => c.status === "kept").length;
    const missed = commitments.filter((c) => c.status === "missed").length;
    const renegotiated = commitments.filter((c) => c.status === "renegotiated").length;
    return { open, dueSoon, overdue, kept, missed, renegotiated };
  }, [commitments, today, dueSoonCutoff]);

  // Workload vs Available Hours
  const estimatedWorkloadMins = todayTasks.reduce(
    (s, t) => s + (t.estimatedMinutes || 30),
    0
  );
  const availableWorkMins = Math.min(
    Math.max(
      60,
      timeToMinutes(data.preferences.workEndHour || "17:30") -
        timeToMinutes(data.preferences.workStartHour || "08:30")
    ),
    Math.round((data.preferences.maxDailyWorkloadHours || 6) * 60)
  );

  // Daily & Weekly Execution Scores
  const dailyScore = useMemo(
    () =>
      calculateDailyExecutionScore({
        date: today,
        timezone,
        tasks: data.tasks,
        habits: data.habits,
        habitEntries: data.habitEntries,
        focusSessions: data.focusSessions,
        goals: data.goals,
        focusTargetMinutes: data.preferences.dailyFocusTargetMinutes,
        weights: data.preferences.scoreWeights,
      }),
    [data, today, timezone]
  );

  const weeklyMetrics = useMemo(() => {
    const base = parseISO(today);
    const last7 = Array.from({ length: 7 }, (_, i) =>
      format(subDays(base, i), "yyyy-MM-dd")
    );
    const last7Set = new Set(last7);
    const avgScore = Math.round(
      last7.reduce(
        (sum, d) =>
          sum +
          calculateDailyExecutionScore({
            date: d,
            timezone,
            tasks: data.tasks,
            habits: data.habits,
            habitEntries: data.habitEntries,
            focusSessions: data.focusSessions,
            goals: data.goals,
            focusTargetMinutes: data.preferences.dailyFocusTargetMinutes,
            weights: data.preferences.scoreWeights,
          }).total,
        0
      ) / 7
    );
    const focusMins = data.focusSessions
      .filter((s) => last7Set.has(s.date))
      .reduce((sum, s) => sum + s.actualMinutes, 0);
    const activeHabits = data.habits.filter((h) => h.status === "active");
    const activeHabitIds = new Set(activeHabits.map((h) => h.id));
    const habitHits = data.habitEntries.filter(
      (e) => e.completed && activeHabitIds.has(e.habitId) && last7Set.has(e.date)
    ).length;
    const expectedWeeklyHits = activeHabits.reduce(
      (sum, h) => sum + Math.max(1, h.targetPerWeek || 7),
      0
    );
    const habitPct =
      activeHabits.length > 0 && expectedWeeklyHits > 0
        ? Math.min(100, Math.round((habitHits / expectedWeeklyHits) * 100))
        : null;
    const completedTasks = data.tasks.filter((t) => t.status === "done").length;
    const completionRate =
      data.tasks.length > 0 ? Math.round((completedTasks / data.tasks.length) * 100) : null;
    return {
      avgScore,
      focusHours: Number((focusMins / 60).toFixed(1)),
      habitPct,
      completionRate,
    };
  }, [data, today, timezone]);

  // Ayo Activity Overview
  const logs = useMemo(() => data.agentActivityLogs || [], [data.agentActivityLogs]);
  const approvals = useMemo(() => data.approvalRequests || [], [data.approvalRequests]);
  const workflows = useMemo(() => data.scheduledWorkflows || [], [data.scheduledWorkflows]);
  const nowIso = new Date().toISOString();
  const pendingApprovals = approvals.filter(
    (a) => a.status === "pending" && a.expiresAt > nowIso
  );
  const ayoCounts = useMemo(() => {
    const success = logs.filter((l) => l.status === "success").length;
    const error = logs.filter((l) => l.status === "error").length;
    const denied = logs.filter((l) => l.status === "denied").length;
    const lastWorkflow = [...workflows]
      .filter((w) => w.lastRunAt)
      .sort((a, b) => (b.lastRunAt || "").localeCompare(a.lastRunAt || ""))[0];
    return { success, error, denied, lastWorkflow };
  }, [logs, workflows]);

  // Data-grounded Executive Recommendations (distinct from tasks/commitments; never auto-created)
  const recommendations = useMemo(() => {
    const recs: Array<{
      title: string;
      reason: string;
      evidence: string;
      nextAction: string;
      href: string;
    }> = [];

    if (estimatedWorkloadMins > availableWorkMins) {
      recs.push({
        title: "Rebalance today's workload to protect deep work",
        reason: `Scheduled work (${formatMinutes(estimatedWorkloadMins)}) exceeds your ${formatMinutes(availableWorkMins)} daily capacity.`,
        evidence: `${todayTasks.length} open tasks scheduled for ${today}`,
        nextAction: "Review and defer 1–2 lower-priority tasks in Daily Planner",
        href: "/planner",
      });
    }

    if (commitmentStats.overdue.length > 0) {
      recs.push({
        title: "Address or renegotiate overdue commitments",
        reason: "Unresolved past-due promises erode trust and create cognitive drag.",
        evidence: `${commitmentStats.overdue.length} overdue commitment(s), starting with "${commitmentStats.overdue[0].title}"`,
        nextAction: "Mark kept, renegotiate due date, or follow up in Commitments",
        href: "/commitments",
      });
    }

    const neglectedGoals = activeGoals.filter(
      (g) => !data.tasks.some((t) => t.goalId === g.id && t.status !== "done")
    );
    if (neglectedGoals.length > 0) {
      recs.push({
        title: `Re-engage neglected goal: "${neglectedGoals[0].title}"`,
        reason: "This active goal has no open tasks moving it forward.",
        evidence: `Progress: ${neglectedGoals[0].progress}% · Target ${formatFriendlyDate(neglectedGoals[0].targetDate)}`,
        nextAction: "Open goal detail and define one concrete next step",
        href: `/goals/${neglectedGoals[0].id}`,
      });
    }

    if (pendingApprovals.length > 0) {
      recs.push({
        title: `Review ${pendingApprovals.length} pending Ayo approval request(s)`,
        reason: "Ayo is waiting on your explicit sign-off before proceeding with proposed high-impact actions.",
        evidence: pendingApprovals[0].summary,
        nextAction: "Open Ayo Control Center to approve or reject",
        href: "/ayo",
      });
    }

    return recs;
  }, [
    estimatedWorkloadMins,
    availableWorkMins,
    todayTasks.length,
    today,
    commitmentStats.overdue,
    activeGoals,
    data.tasks,
    pendingApprovals,
  ]);

  const topPriorities = useMemo(() => {
    if (storedBriefing?.topPriorities?.length) return storedBriefing.topPriorities;
    return [...todayTasks, ...overdueTasks].slice(0, 3).map((t) => ({
      id: t.id,
      title: t.title,
      detail: `${t.category} · ${formatMinutes(t.estimatedMinutes)}`,
      dueDate: t.dueDate,
      priority: t.priority,
      type: "task" as const,
    }));
  }, [storedBriefing, todayTasks, overdueTasks]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-[var(--accent)]">
            {todayFormatted}
          </p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-semibold tracking-tight">
            Executive Command Centre
          </h1>
          <p className="text-sm text-[var(--text-secondary)] mt-0.5">
            Priorities, strategic progress, commitments, real-time performance, and Ayo oversight.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/ayo"
            className="inline-flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-xs font-medium hover:border-[var(--accent)] transition-colors"
          >
            <ShieldAlert className="h-3.5 w-3.5 text-[var(--accent)]" />
            Ayo Control Center
            {pendingApprovals.length > 0 && (
              <Badge tone="warning">{pendingApprovals.length} pending</Badge>
            )}
          </Link>
        </div>
      </div>

      {/* Agency Cash-Basis Revenue Target KPI */}
      {isAgencyCrmEnabled() && agencyRev && (
        <Link href="/agency/finance" className="block">
          <Card className="p-4 hover:border-[var(--accent)]/50 transition-colors">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                  <Briefcase className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-medium text-[var(--text-secondary)]">
                    Agency Cash-Basis Collections ({agencyRev.month} WAT)
                  </p>
                  <p className="text-base font-semibold truncate">
                    {formatMinorCurrency(agencyRev.cashBasis.netCollectedNgnKobo, "NGN")}{" "}
                    <span className="text-xs font-normal text-[var(--text-muted)]">
                      / {formatMinorCurrency(agencyRev.cashBasis.targetNgnKobo, "NGN")}
                    </span>
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3 sm:w-56 shrink-0">
                <div className="flex-1">
                  <ProgressBar
                    value={Math.max(0, Math.min(100, agencyRev.cashBasis.targetAttainmentPct ?? 0))}
                  />
                </div>
                <Badge tone={(agencyRev.cashBasis.targetAttainmentPct ?? 0) >= 100 ? "success" : "accent"}>
                  {agencyRev.cashBasis.targetAttainmentPct === null
                    ? "—"
                    : `${agencyRev.cashBasis.targetAttainmentPct}%`}
                </Badge>
              </div>
            </div>
          </Card>
        </Link>
      )}

      {/* A. Daily Executive Briefing Card */}
      <Card className="p-6 border-[var(--accent)]/25">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Badge tone="accent">Daily Executive Briefing</Badge>
              {storedBriefing ? (
                <Badge tone="success">
                  Prepared by {storedBriefing.generatedBy === "ayo" ? "Ayo" : "Web"}
                </Badge>
              ) : (
                <Badge tone="neutral">Live Workspace Synthesis</Badge>
              )}
            </div>
            <p className="mt-3 text-sm text-[var(--text-primary)] leading-relaxed max-w-3xl">
              {storedBriefing?.executiveSummary ||
                `You have ${todayTasks.length} open task(s) scheduled today (${formatMinutes(estimatedWorkloadMins)} vs ${formatMinutes(availableWorkMins)} cap), ${overdueTasks.length} overdue item(s), and ${commitmentStats.open.length} open commitment(s).`}
            </p>
          </div>
          <div className="text-right text-xs">
            <p className="text-[var(--text-secondary)]">Workload vs Capacity</p>
            <p className="mt-1 text-base font-semibold tabular-nums">
              {formatMinutes(estimatedWorkloadMins)}{" "}
              <span className="text-xs font-normal text-[var(--text-muted)]">
                / {formatMinutes(availableWorkMins)}
              </span>
            </p>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-[var(--border)]">
          {/* Top 3 Priorities */}
          <div>
            <p className="text-xs font-semibold text-[var(--text-secondary)] uppercase tracking-wider mb-2">
              Top Priorities
            </p>
            {topPriorities.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">No open priorities scheduled.</p>
            ) : (
              <ul className="space-y-2">
                {topPriorities.map((p, idx) => (
                  <li key={p.id || idx} className="text-xs flex items-start justify-between gap-2">
                    <Link
                      href="/tasks"
                      className="font-medium text-[var(--text-primary)] hover:text-[var(--accent)] leading-snug"
                    >
                      {idx + 1}. {p.title}
                    </Link>
                    {p.priority && <PriorityBadge priority={p.priority} />}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Overdue & Deadlines */}
          <div>
            <p className="text-xs font-semibold text-[var(--text-secondary)] uppercase tracking-wider mb-2">
              Overdue & Upcoming (3d)
            </p>
            {overdueTasks.length === 0 && upcomingDeadlines.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">No overdue or immediate deadlines.</p>
            ) : (
              <ul className="space-y-1.5 text-xs">
                {overdueTasks.slice(0, 3).map((t) => (
                  <li key={t.id} className="flex items-center justify-between gap-2 text-[var(--danger)]">
                    <Link href="/tasks" className="truncate hover:underline">
                      {t.title}
                    </Link>
                    <span className="text-[11px] font-mono shrink-0">{t.dueDate}</span>
                  </li>
                ))}
                {upcomingDeadlines.slice(0, 2).map((t) => (
                  <li key={t.id} className="flex items-center justify-between gap-2 text-[var(--text-secondary)]">
                    <Link href="/tasks" className="truncate hover:text-[var(--text-primary)]">
                      {t.title}
                    </Link>
                    <span className="text-[11px] font-mono shrink-0">{t.dueDate}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Commitment Reminders */}
          <div>
            <p className="text-xs font-semibold text-[var(--text-secondary)] uppercase tracking-wider mb-2">
              Commitment Reminders
            </p>
            {commitmentStats.overdue.length === 0 && commitmentStats.dueSoon.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">No commitments due in next 3 days.</p>
            ) : (
              <ul className="space-y-1.5 text-xs">
                {[...commitmentStats.overdue, ...commitmentStats.dueSoon]
                  .slice(0, 4)
                  .map((c) => (
                    <li key={c.id} className="flex items-center justify-between gap-2">
                      <Link href="/commitments" className="truncate hover:text-[var(--accent)]">
                        {c.title} <span className="text-[var(--text-muted)]">({c.promisedTo})</span>
                      </Link>
                      <span className="text-[11px] font-mono shrink-0 text-[var(--text-secondary)]">
                        {c.dueDate || "—"}
                      </span>
                    </li>
                  ))}
              </ul>
            )}
          </div>
        </div>
      </Card>

      {/* C. Execution & Productivity Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>Daily / 7d Score</span>
            <Activity className="h-4 w-4 text-[var(--accent)]" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums">
            {dailyScore.total}
            <span className="text-xs font-normal text-[var(--text-muted)]">
              {" "}
              / {weeklyMetrics.avgScore} avg
            </span>
          </p>
        </Card>
        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>Task Completion</span>
            <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums">
            {weeklyMetrics.completionRate !== null ? `${weeklyMetrics.completionRate}%` : "—"}
          </p>
        </Card>
        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>Focus (7d)</span>
            <Timer className="h-4 w-4 text-[var(--accent)]" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums">{weeklyMetrics.focusHours}h</p>
        </Card>
        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>Habit Rhythm (7d)</span>
            <Flame className="h-4 w-4 text-[var(--warning)]" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums">
            {weeklyMetrics.habitPct !== null ? `${weeklyMetrics.habitPct}%` : "—"}
          </p>
        </Card>
        <Card className="p-4 col-span-2 lg:col-span-1">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span>Commitments Kept</span>
            <Handshake className="h-4 w-4 text-[var(--success)]" />
          </div>
          <p className="mt-2 text-2xl font-semibold tabular-nums">
            {commitmentStats.kept}
            <span className="text-xs font-normal text-[var(--text-muted)]">
              {" "}
              / {commitmentStats.kept + commitmentStats.missed}
            </span>
          </p>
        </Card>
      </div>

      {/* B. Strategic Performance + D. Commitments Overview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Card className="lg:col-span-7">
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Strategic Performance</CardTitle>
              <CardDescription>
                {activeGoals.length} active goals · {data.projects.filter((p) => p.status === "active").length} active projects · {approachingMilestones.length} approaching milestones
              </CardDescription>
            </div>
            <Link href="/goals" className="text-xs font-medium text-[var(--accent)] hover:underline inline-flex items-center gap-1">
              Goals <ArrowRight className="h-3 w-3" />
            </Link>
          </CardHeader>
          <CardContent className="space-y-3.5">
            {activeGoals.length === 0 ? (
              <p className="text-xs text-[var(--text-secondary)] py-6 text-center">
                No active goals defined yet.
              </p>
            ) : (
              activeGoals.map((g) => (
                <Link
                  key={g.id}
                  href={`/goals/${g.id}`}
                  className="block rounded-xl p-2 -mx-2 hover:bg-[var(--surface-subtle)] transition-colors"
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <Target className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                      <span className="text-xs font-semibold truncate">{g.title}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <PriorityBadge priority={g.priority} />
                      <span className="text-xs font-semibold tabular-nums">{g.progress}%</span>
                    </div>
                  </div>
                  <ProgressBar value={g.progress} />
                  <div className="mt-1 flex justify-between text-[11px] text-[var(--text-muted)]">
                    <span>{g.category}</span>
                    <span>Target {formatFriendlyDate(g.targetDate)}</span>
                  </div>
                </Link>
              ))
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-5">
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Commitments Overview</CardTitle>
              <CardDescription>Promises & accountability standing</CardDescription>
            </div>
            <Link href="/commitments" className="text-xs font-medium text-[var(--accent)] hover:underline inline-flex items-center gap-1">
              Manage <ArrowRight className="h-3 w-3" />
            </Link>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2.5">
                <p className="text-lg font-semibold tabular-nums">{commitmentStats.open.length}</p>
                <p className="text-[11px] text-[var(--text-secondary)]">Open</p>
              </div>
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2.5">
                <p className="text-lg font-semibold tabular-nums text-[var(--warning)]">
                  {commitmentStats.dueSoon.length}
                </p>
                <p className="text-[11px] text-[var(--text-secondary)]">Due Soon</p>
              </div>
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2.5">
                <p className="text-lg font-semibold tabular-nums text-[var(--danger)]">
                  {commitmentStats.overdue.length}
                </p>
                <p className="text-[11px] text-[var(--text-secondary)]">Overdue</p>
              </div>
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2.5">
                <p className="text-lg font-semibold tabular-nums text-[var(--success)]">
                  {commitmentStats.kept}
                </p>
                <p className="text-[11px] text-[var(--text-secondary)]">Kept</p>
              </div>
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2.5">
                <p className="text-lg font-semibold tabular-nums">{commitmentStats.missed}</p>
                <p className="text-[11px] text-[var(--text-secondary)]">Missed</p>
              </div>
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2.5">
                <p className="text-lg font-semibold tabular-nums">
                  {commitmentStats.renegotiated}
                </p>
                <p className="text-[11px] text-[var(--text-secondary)]">Renegotiated</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* E. Ayo Activity Overview + F. Executive Recommendations */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Card className="lg:col-span-5">
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Ayo Activity Overview</CardTitle>
              <CardDescription>Audited actions, approvals, and workflow status</CardDescription>
            </div>
            <Link href="/ayo" className="text-xs font-medium text-[var(--accent)] hover:underline inline-flex items-center gap-1">
              Control Center <ArrowRight className="h-3 w-3" />
            </Link>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3">
                <p className="text-[var(--text-secondary)]">Pending Approvals</p>
                <p className="mt-1 text-xl font-semibold tabular-nums text-[var(--warning)]">
                  {pendingApprovals.length}
                </p>
              </div>
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3">
                <p className="text-[var(--text-secondary)]">Audited Actions</p>
                <p className="mt-1 text-xl font-semibold tabular-nums">
                  {ayoCounts.success}{" "}
                  <span className="text-[11px] font-normal text-[var(--text-muted)]">
                    ok · {ayoCounts.error + ayoCounts.denied} err/denied
                  </span>
                </p>
              </div>
            </div>

            {ayoCounts.lastWorkflow ? (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)]/60 p-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{ayoCounts.lastWorkflow.label}</span>
                  <Badge tone={ayoCounts.lastWorkflow.lastRunStatus === "success" ? "success" : "warning"}>
                    {ayoCounts.lastWorkflow.lastRunStatus}
                  </Badge>
                </div>
                <p className="mt-1 text-[var(--text-secondary)]">
                  {ayoCounts.lastWorkflow.lastRunSummary}
                </p>
              </div>
            ) : (
              <p className="text-xs text-[var(--text-muted)]">
                No workflow executions recorded yet.
              </p>
            )}

            <div className="space-y-1.5">
              {logs.slice(0, 4).map((l) => (
                <div
                  key={l.id}
                  className="flex items-center justify-between gap-2 text-xs border-b border-[var(--border)] last:border-0 pb-1.5"
                >
                  <span className="truncate text-[var(--text-primary)]">{l.summary}</span>
                  <Badge
                    tone={
                      l.status === "success"
                        ? "success"
                        : l.status === "denied"
                        ? "warning"
                        : "danger"
                    }
                  >
                    {l.status}
                  </Badge>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card className="lg:col-span-7">
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Lightbulb className="h-4 w-4 text-[var(--accent)]" />
                  Executive Recommendations
                </CardTitle>
                <CardDescription>
                  Advisory signals derived from live data — never converted into tasks without your approval
                </CardDescription>
              </div>
              <Badge tone="neutral">Advisory Only</Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {recommendations.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border)] p-6 text-center text-xs text-[var(--text-secondary)]">
                Execution is balanced — no urgent corrective recommendations right now.
              </div>
            ) : (
              recommendations.map((rec, i) => (
                <div
                  key={i}
                  className="rounded-xl border border-[var(--border)] bg-[var(--bg)]/50 p-4 space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm font-semibold">{rec.title}</p>
                    <AlertTriangle className="h-4 w-4 text-[var(--warning)] shrink-0 mt-0.5" />
                  </div>
                  <p className="text-xs text-[var(--text-secondary)]">{rec.reason}</p>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    <strong>Evidence:</strong> {rec.evidence}
                  </p>
                  <Link
                    href={rec.href}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline pt-1"
                  >
                    <Calendar className="h-3 w-3" />
                    {rec.nextAction} →
                  </Link>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

