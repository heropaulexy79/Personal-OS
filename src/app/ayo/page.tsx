"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Check,
  Clock,
  Info,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Workflow,
  X,
} from "lucide-react";
import { useOS } from "@/context/OSContext";
import { agencyApiFetch } from "@/lib/agency-client";
import { isAgencyCrmEnabled } from "@/lib/agency-feature";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  Input,
  Select,
} from "@/components/ui/primitives";
import type { AgencyExecution, WorkflowKey } from "@/types";

const KNOWN_WORKFLOWS: Array<{ key: WorkflowKey; label: string; purpose: string }> = [
  {
    key: "daily_briefing",
    label: "Daily Executive Briefing",
    purpose: "Compiles today's priorities, overdue alerts, workload, and commitment reminders.",
  },
  {
    key: "evening_checkin",
    label: "Evening Check-In",
    purpose: "Prompts end-of-day wrap-up and captures unfinished priorities.",
  },
  {
    key: "weekly_executive_review",
    label: "Weekly Executive Review",
    purpose: "Prepares the 7-day execution, commitment, and goal accountability review.",
  },
  {
    key: "overdue_commitment_watchdog",
    label: "Overdue Commitment Watchdog",
    purpose: "Flags open commitments approaching or past their due dates.",
  },
  {
    key: "agency_lead_generation",
    label: "Agency Lead Generation",
    purpose: "Runs daily prospect research and logs qualified leads into Agency CRM.",
  },
];

export default function AyoControlCenterPage() {
  const { data, isDemo, decideApproval, showToast } = useOS();
  const [tab, setTab] = useState<"approvals" | "executions" | "activity" | "workflows">("approvals");
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [executions, setExecutions] = useState<Array<AgencyExecution & { isLeaseExpired: boolean }>>([]);
  const [execLoading, setExecLoading] = useState(false);
  const [sweeping, setSweeping] = useState(false);
  const [reconcileNote, setReconcileNote] = useState<Record<string, string>>({});

  const loadExecutions = useCallback(async () => {
    if (!isAgencyCrmEnabled() || isDemo) {
      setExecutions([]);
      return;
    }
    setExecLoading(true);
    try {
      const res = await agencyApiFetch<{
        executions: Array<AgencyExecution & { isLeaseExpired: boolean }>;
      }>("/api/agency/executions?limit=50");
      setExecutions(res.executions);
    } catch {
      // keep silent when offline / unauthenticated
    } finally {
      setExecLoading(false);
    }
  }, [isDemo]);

  useEffect(() => {
    void loadExecutions();
  }, [loadExecutions]);

  const handleSweepExpired = async () => {
    if (isDemo) return;
    setSweeping(true);
    try {
      const res = await agencyApiFetch<{ sweptCount: number; skippedCount: number }>(
        "/api/agency/executions/sweep-expired",
        { method: "POST", body: JSON.stringify({ maxBatch: 25 }) }
      );
      showToast(`Watchdog swept ${res.sweptCount} expired lease(s)`, "success");
      await loadExecutions();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Watchdog sweep failed", "error");
    } finally {
      setSweeping(false);
    }
  };

  const handleReconcile = async (
    execId: string,
    mode: "reconcile" | "manual-confirm",
    resolution: "confirmed_sent" | "confirmed_not_sent" | "cancelled"
  ) => {
    const note = (reconcileNote[execId] || "").trim();
    if (note.length < 10) {
      showToast("Please enter at least 10 characters explaining the confirmation.", "error");
      return;
    }
    setSubmittingId(execId);
    try {
      await agencyApiFetch(`/api/agency/executions/${execId}/${mode}`, {
        method: "POST",
        body: JSON.stringify(
          mode === "reconcile"
            ? { resolution, manualConfirmationNote: note }
            : { outcome: resolution, manualConfirmationNote: note }
        ),
      });
      showToast("Execution updated", "success");
      await loadExecutions();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to update execution", "error");
    } finally {
      setSubmittingId(null);
    }
  };

  const alertExecutions = executions.filter(
    (e) => e.status === "unknown_outcome" || Boolean(e.lateProviderReceiptId) || e.isLeaseExpired
  );

  // Activity Log filters
  const [logDateFilter, setLogDateFilter] = useState("");
  const [logActionFilter, setLogActionFilter] = useState("");
  const [logStatusFilter, setLogStatusFilter] = useState<"all" | "success" | "denied" | "error">("all");

  const nowIso = new Date().toISOString();
  const approvals = useMemo(
    () =>
      (data.approvalRequests || []).map((a) =>
        a.status === "pending" && a.expiresAt <= nowIso
          ? { ...a, status: "expired" as const }
          : a
      ),
    [data.approvalRequests, nowIso]
  );

  const pendingApprovals = approvals.filter((a) => a.status === "pending");
  const historicalApprovals = approvals.filter((a) => a.status !== "pending");

  const filteredLogs = useMemo(() => {
    return (data.agentActivityLogs || []).filter((l) => {
      if (logStatusFilter !== "all" && l.status !== logStatusFilter) return false;
      if (logDateFilter && !l.timestamp.startsWith(logDateFilter)) return false;
      if (logActionFilter.trim()) {
        const q = logActionFilter.toLowerCase();
        if (
          !l.action.toLowerCase().includes(q) &&
          !l.summary.toLowerCase().includes(q) &&
          !l.resourceType.toLowerCase().includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [data.agentActivityLogs, logStatusFilter, logDateFilter, logActionFilter]);

  const handleDecision = async (id: string, decision: "approved" | "rejected") => {
    setSubmittingId(id);
    try {
      await decideApproval(id, decision);
    } finally {
      setSubmittingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-[var(--accent)]">
            Governance & Oversight
          </p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-semibold tracking-tight">
            Ayo Control Center
          </h1>
          <p className="text-sm text-[var(--text-secondary)] mt-0.5">
            Approve high-impact proposals, audit every Ayo action, and monitor workflow runs.
          </p>
        </div>

        <div className="flex rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1">
          {(
            [
              ["approvals", `Approval Inbox (${pendingApprovals.length})`],
              ...(isAgencyCrmEnabled()
                ? [["executions", `Executions (${alertExecutions.length} alerts)`] as const]
                : []),
              ["activity", "Activity Log"],
              ["workflows", "Workflow Monitor"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setTab(key)}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-medium cursor-pointer ${
                tab === key
                  ? "bg-[var(--accent)] text-white"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* APPROVAL INBOX TAB */}
      {tab === "approvals" && (
        <div className="space-y-5">
          <div>
            <h2 className="text-sm font-semibold mb-3">
              Pending Approvals ({pendingApprovals.length})
            </h2>
            {pendingApprovals.length === 0 ? (
              <EmptyState
                icon={<ShieldCheck className="h-5 w-5" />}
                title="No pending approval requests"
                description="High-impact actions proposed by Ayo will appear here for your explicit sign-off."
              />
            ) : (
              <div className="space-y-3">
                {pendingApprovals.map((req) => (
                  <Card key={req.id} className="p-5 border-[var(--warning)]/35">
                    <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                      <div className="space-y-2 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone="warning">Pending Owner Decision</Badge>
                          <Badge tone="accent">{req.actionType}</Badge>
                          <span className="text-[11px] text-[var(--text-muted)]">
                            Expires {new Date(req.expiresAt).toLocaleString()}
                          </span>
                        </div>
                        <h3 className="text-base font-semibold">{req.summary}</h3>
                        <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                          <strong>Rationale:</strong> {req.rationale}
                        </p>
                        <pre className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-[11px] font-mono overflow-x-auto text-[var(--text-secondary)]">
                          {JSON.stringify(req.payload, null, 2)}
                        </pre>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <Button
                          size="sm"
                          disabled={submittingId === req.id}
                          onClick={() => void handleDecision(req.id, "approved")}
                        >
                          <Check className="h-3.5 w-3.5" />
                          Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={submittingId === req.id}
                          onClick={() => void handleDecision(req.id, "rejected")}
                        >
                          <X className="h-3.5 w-3.5" />
                          Reject
                        </Button>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            )}
          </div>

          {historicalApprovals.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Decision History</CardTitle>
                <CardDescription>Previously approved, rejected, or expired requests</CardDescription>
              </CardHeader>
              <CardContent className="divide-y divide-[var(--border)]">
                {historicalApprovals.map((req) => (
                  <div
                    key={req.id}
                    className="py-3 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-medium truncate">{req.summary}</p>
                      <p className="text-[11px] text-[var(--text-muted)]">
                        {req.actionType} · {req.decidedAt ? `Decided ${new Date(req.decidedAt).toLocaleString()}` : `Expired ${new Date(req.expiresAt).toLocaleString()}`}
                      </p>
                    </div>
                    <Badge
                      tone={
                        req.status === "approved"
                          ? "success"
                          : req.status === "rejected"
                          ? "danger"
                          : "neutral"
                      }
                    >
                      {req.status}
                    </Badge>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* EXECUTIONS & LEASE ALERTS TAB */}
      {tab === "executions" && isAgencyCrmEnabled() && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">
                Agency Executions & Alerts ({executions.length})
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Reconcile unknown outcomes and late provider receipts. GET requests never mutate state.
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={sweeping || isDemo}
              onClick={() => void handleSweepExpired()}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${sweeping ? "animate-spin" : ""}`} />
              Sweep Expired Leases
            </Button>
          </div>

          {execLoading ? (
            <p className="text-xs text-[var(--text-muted)]">Loading executions...</p>
          ) : executions.length === 0 ? (
            <EmptyState
              icon={<ShieldAlert className="h-5 w-5" />}
              title="No agency executions queued"
              description="Approved outreach and proposal sends appear here for tracking, manual confirmation, or unknown-outcome reconciliation."
            />
          ) : (
            <div className="space-y-3">
              {executions.map((ex) => (
                <Card
                  key={ex.id}
                  className={`p-4 space-y-2.5 text-xs ${
                    ex.status === "unknown_outcome" || ex.lateProviderReceiptId
                      ? "border-[var(--warning)]/45"
                      : ""
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        tone={
                          ex.status === "succeeded"
                            ? "success"
                            : ex.status === "unknown_outcome" || ex.isLeaseExpired
                            ? "warning"
                            : ex.status === "cancelled" || ex.status === "failed_terminal"
                            ? "danger"
                            : "accent"
                        }
                      >
                        {ex.status}
                      </Badge>
                      <span className="font-mono font-medium">{ex.actionType}</span>
                      <Badge tone="neutral">{ex.executorMode}</Badge>
                      <Badge tone="neutral">ft={ex.fencingToken}</Badge>
                      {ex.isLeaseExpired && <Badge tone="danger">Lease expired</Badge>}
                      {ex.lateProviderReceiptId && (
                        <Badge tone="warning">Late receipt: {ex.lateProviderReceiptId}</Badge>
                      )}
                    </div>
                    <span className="text-[11px] font-mono text-[var(--text-muted)]">{ex.id}</span>
                  </div>

                  {ex.lastErrorMessage && (
                    <p className="text-[var(--text-secondary)]">{ex.lastErrorMessage}</p>
                  )}

                  {(ex.status === "unknown_outcome" ||
                    (ex.executorMode === "manual_owner" && ex.status === "pending_execution")) && (
                    <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-[var(--border)]">
                      <Input
                        value={reconcileNote[ex.id] || ""}
                        onChange={(e) =>
                          setReconcileNote((prev) => ({ ...prev, [ex.id]: e.target.value }))
                        }
                        placeholder="Owner confirmation note (min 10 chars)..."
                        className="flex-1 h-8 text-xs"
                      />
                      <Button
                        size="xs"
                        disabled={submittingId === ex.id}
                        onClick={() =>
                          void handleReconcile(
                            ex.id,
                            ex.status === "unknown_outcome" ? "reconcile" : "manual-confirm",
                            "confirmed_sent"
                          )
                        }
                      >
                        Confirmed Sent
                      </Button>
                      <Button
                        size="xs"
                        variant="danger"
                        disabled={submittingId === ex.id}
                        onClick={() =>
                          void handleReconcile(
                            ex.id,
                            ex.status === "unknown_outcome" ? "reconcile" : "manual-confirm",
                            ex.status === "unknown_outcome" ? "confirmed_not_sent" : "cancelled"
                          )
                        }
                      >
                        {ex.status === "unknown_outcome" ? "Confirmed Not Sent" : "Cancel"}
                      </Button>
                    </div>
                  )}
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ACTIVITY LOG TAB */}
      {tab === "activity" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <Input
              value={logActionFilter}
              onChange={(e) => setLogActionFilter(e.target.value)}
              placeholder="Filter by action, resource, or summary..."
              className="flex-1 min-w-[200px] h-9 text-xs"
            />
            <Input
              type="date"
              value={logDateFilter}
              onChange={(e) => setLogDateFilter(e.target.value)}
              className="w-40 h-9 text-xs"
            />
            <Select
              value={logStatusFilter}
              onChange={(e) =>
                setLogStatusFilter(e.target.value as typeof logStatusFilter)
              }
              className="w-36 h-9 text-xs"
            >
              <option value="all">All Statuses</option>
              <option value="success">Success</option>
              <option value="denied">Denied</option>
              <option value="error">Error</option>
            </Select>
          </div>

          {filteredLogs.length === 0 ? (
            <EmptyState
              icon={<Activity className="h-5 w-5" />}
              title="No activity logs match"
              description="Every API request Ayo makes is recorded here (append-only, without secrets or private note content)."
            />
          ) : (
            <Card className="divide-y divide-[var(--border)] overflow-hidden">
              {filteredLogs.map((log) => (
                <div
                  key={log.id}
                  className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        tone={
                          log.status === "success"
                            ? "success"
                            : log.status === "denied"
                            ? "warning"
                            : "danger"
                        }
                      >
                        {log.status}
                      </Badge>
                      <span className="font-mono font-medium text-[var(--text-primary)]">
                        {log.action}
                      </span>
                      <Badge tone="neutral">{log.resourceType}</Badge>
                      <Badge tone="neutral">{log.channel}</Badge>
                    </div>
                    <p className="mt-1 text-[var(--text-secondary)]">{log.summary}</p>
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] font-mono shrink-0">
                    {new Date(log.timestamp).toLocaleString()}
                  </div>
                </div>
              ))}
            </Card>
          )}
        </div>
      )}

      {/* WORKFLOW MONITOR TAB */}
      {tab === "workflows" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 flex items-start gap-3 text-xs text-[var(--text-secondary)]">
            <Info className="h-4 w-4 text-[var(--accent)] shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              <strong className="text-[var(--text-primary)]">Workflow Records Only (Phase 4):</strong>{" "}
              This monitor displays workflow execution records reported to Personal OS. Actual VPS
              cron scheduling and Telegram/WhatsApp delivery automation are connected in Phase 5—a
              recorded run does not imply an active VPS schedule.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {KNOWN_WORKFLOWS.map((wf) => {
              const rec = (data.scheduledWorkflows || []).find(
                (w) => w.workflowKey === wf.key
              );
              return (
                <Card key={wf.key} className="p-5 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Workflow className="h-4 w-4 text-[var(--accent)] shrink-0" />
                      <h3 className="text-sm font-semibold">{wf.label}</h3>
                    </div>
                    <Badge
                      tone={
                        rec?.lastRunStatus === "success"
                          ? "success"
                          : rec?.lastRunStatus === "failed"
                          ? "danger"
                          : "neutral"
                      }
                    >
                      {rec?.lastRunStatus || "Not Run Yet"}
                    </Badge>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)]">{wf.purpose}</p>
                  <div className="pt-2 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {rec?.lastRunAt
                        ? `Last run: ${new Date(rec.lastRunAt).toLocaleString()}`
                        : "No execution recorded"}
                    </span>
                    <span className="font-mono">
                      {rec ? `${rec.runCount} run(s) · ${rec.enabled ? "enabled" : "not scheduled"}` : "not scheduled"}
                    </span>
                  </div>
                  {rec?.lastRunSummary && (
                    <p className="text-xs text-[var(--text-primary)] bg-[var(--bg)] rounded-lg p-2.5 border border-[var(--border)]">
                      {rec.lastRunSummary}
                    </p>
                  )}
                </Card>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

