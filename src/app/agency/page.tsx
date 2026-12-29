"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  Briefcase,
  FileText,
  ShieldAlert,
  TrendingUp,
  Users,
  Wallet,
} from "lucide-react";
import { useOS } from "@/context/OSContext";
import { agencyApiFetch, type RevenueSummaryResponse } from "@/lib/agency-client";
import {
  AGENCY_DEMO_REVENUE_SUMMARY,
  AGENCY_DEMO_STATE,
} from "@/lib/agency-demo-data";
import { formatMinorCurrency, isAgencyCrmEnabled } from "@/lib/agency-feature";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  ProgressBar,
} from "@/components/ui/primitives";
import type { AgencyExecution, AgencyOpportunity } from "@/types";

export default function AgencyHubPage() {
  const { isDemo } = useOS();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<RevenueSummaryResponse | null>(null);
  const [opportunities, setOpportunities] = useState<AgencyOpportunity[]>([]);
  const [pendingAlerts, setPendingAlerts] = useState(0);

  useEffect(() => {
    if (!isAgencyCrmEnabled()) {
      setLoading(false);
      return;
    }
    if (isDemo) {
      setSummary(AGENCY_DEMO_REVENUE_SUMMARY);
      setOpportunities(AGENCY_DEMO_STATE.opportunities);
      setPendingAlerts(0);
      setLoading(false);
      return;
    }

    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const [rev, opps, execs] = await Promise.all([
          agencyApiFetch<RevenueSummaryResponse>("/api/agency/revenue/summary"),
          agencyApiFetch<{ opportunities: AgencyOpportunity[] }>(
            "/api/agency/opportunities?archived=false&limit=50"
          ),
          agencyApiFetch<{ executions: AgencyExecution[] }>(
            "/api/agency/executions?limit=50"
          ),
        ]);
        if (cancelled) return;
        setSummary(rev);
        setOpportunities(opps.opportunities);
        setPendingAlerts(
          execs.executions.filter(
            (e) => e.status === "unknown_outcome" || Boolean(e.lateProviderReceiptId)
          ).length
        );
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load Agency CRM overview.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isDemo]);

  if (!isAgencyCrmEnabled()) {
    return (
      <EmptyState
        icon={<Briefcase className="h-5 w-5" />}
        title="Agency CRM is disabled"
        description="Set NEXT_PUBLIC_AGENCY_CRM_ENABLED to true to enable the Agency CRM module."
      />
    );
  }

  const openOpps = opportunities.filter(
    (o) => !["won", "lost", "disqualified"].includes(o.stage)
  );
  const qualifiedCount = opportunities.filter((o) => o.stage === "qualified").length;
  const proposalCount = opportunities.filter(
    (o) => o.stage === "proposal" || o.stage === "negotiation"
  ).length;
  const pct = Math.max(0, Math.min(100, summary?.cashBasis.targetAttainmentPct ?? 0));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <p className="text-xs font-medium uppercase tracking-wider text-[var(--accent)]">
              Agency Business Development
            </p>
            {isDemo && <Badge tone="warning">Demo Seed</Badge>}
          </div>
          <h1 className="mt-1 text-2xl sm:text-3xl font-semibold tracking-tight">
            Agency Hub
          </h1>
          <p className="text-sm text-[var(--text-secondary)] mt-0.5">
            Cash-basis NGN revenue tracking, qualified pipeline, contacts, and finance controls.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Link href="/agency/pipeline">
            <Button variant="outline" size="sm">
              <TrendingUp className="h-3.5 w-3.5" />
              Pipeline
            </Button>
          </Link>
          <Link href="/agency/contacts">
            <Button variant="outline" size="sm">
              <Users className="h-3.5 w-3.5" />
              Contacts
            </Button>
          </Link>
          <Link href="/agency/finance">
            <Button size="sm">
              <Wallet className="h-3.5 w-3.5" />
              Finance
            </Button>
          </Link>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-[var(--danger)]/35 bg-[var(--danger-soft)] p-3 text-xs text-[var(--danger)] flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {pendingAlerts > 0 && (
        <Link href="/ayo" className="block">
          <div className="rounded-xl border border-[var(--warning)]/40 bg-[var(--warning-soft)] p-4 flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2.5">
              <ShieldAlert className="h-4 w-4 text-[var(--warning)] shrink-0" />
              <span className="font-medium text-[var(--text-primary)]">
                {pendingAlerts} execution(s) require owner reconciliation (unknown outcome or late receipt).
              </span>
            </div>
            <span className="inline-flex items-center gap-1 font-medium text-[var(--warning)]">
              Review in Ayo Control <ArrowRight className="h-3.5 w-3.5" />
            </span>
          </div>
        </Link>
      )}

      {/* Cash-Basis Monthly Revenue Target */}
      <Card>
        <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <CardTitle>
              Monthly Cash-Basis Net Collections ({summary?.month || "—"} WAT)
            </CardTitle>
            <CardDescription>
              Measures confirmed NGN cash received minus refunds & reversals — excludes unpaid invoices & credit notes.
            </CardDescription>
          </div>
          <Badge tone={summary?.monthStatus === "closed" ? "neutral" : "success"}>
            Period: {summary?.monthStatus || "open"}
          </Badge>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading ? (
            <p className="text-xs text-[var(--text-muted)]">Loading revenue metrics...</p>
          ) : summary ? (
            <>
              <div className="flex flex-wrap items-baseline justify-between gap-3">
                <div>
                  <span className="text-2xl sm:text-3xl font-semibold tracking-tight">
                    {formatMinorCurrency(summary.cashBasis.netCollectedNgnKobo, "NGN")}
                  </span>
                  <span className="ml-2 text-xs text-[var(--text-secondary)]">
                    of {formatMinorCurrency(summary.cashBasis.targetNgnKobo, "NGN")} target
                  </span>
                </div>
                <Badge tone={pct >= 100 ? "success" : "accent"}>
                  {summary.cashBasis.targetAttainmentPct === null
                    ? "No target set"
                    : `${summary.cashBasis.targetAttainmentPct}%`}
                </Badge>
              </div>
              <ProgressBar value={pct} />
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1 text-xs">
                <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3">
                  <p className="text-[var(--text-muted)]">Gross Collected</p>
                  <p className="mt-0.5 font-semibold">
                    {formatMinorCurrency(summary.cashBasis.grossCollectedNgnKobo, "NGN")}
                  </p>
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3">
                  <p className="text-[var(--text-muted)]">Refunds / Reversals</p>
                  <p className="mt-0.5 font-semibold">
                    {formatMinorCurrency(
                      summary.cashBasis.refundsNgnKobo + summary.cashBasis.reversalsNgnKobo,
                      "NGN"
                    )}
                  </p>
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3">
                  <p className="text-[var(--text-muted)]">Realized FX G/L</p>
                  <p className="mt-0.5 font-semibold">
                    {formatMinorCurrency(summary.cashBasis.realizedFxGainLossNgnKobo, "NGN")}
                  </p>
                </div>
                <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3">
                  <p className="text-[var(--text-muted)]">Settled by Credit (No Cash)</p>
                  <p className="mt-0.5 font-semibold">
                    {summary.accountsReceivable.settledByCreditCount} invoice(s)
                  </p>
                </div>
              </div>
            </>
          ) : null}
        </CardContent>
      </Card>

      {/* Summary KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Link href="/agency/pipeline">
          <Card className="p-5 hover:border-[var(--accent)]/50 transition-colors h-full">
            <div className="flex items-center justify-between">
              <p className="text-xs text-[var(--text-secondary)]">Open Opportunities</p>
              <TrendingUp className="h-4 w-4 text-[var(--accent)]" />
            </div>
            <p className="mt-2 text-2xl font-semibold">{openOpps.length}</p>
            <p className="mt-1 text-[11px] text-[var(--text-muted)]">
              {qualifiedCount} qualified · {proposalCount} in proposal/neg.
            </p>
          </Card>
        </Link>

        <Link href="/agency/finance">
          <Card className="p-5 hover:border-[var(--accent)]/50 transition-colors h-full">
            <div className="flex items-center justify-between">
              <p className="text-xs text-[var(--text-secondary)]">Outstanding AR</p>
              <FileText className="h-4 w-4 text-[var(--accent)]" />
            </div>
            <p className="mt-2 text-2xl font-semibold">
              {summary
                ? formatMinorCurrency(summary.accountsReceivable.outstandingArBookingNgnKobo, "NGN")
                : "—"}
            </p>
            <p className="mt-1 text-[11px] text-[var(--text-muted)]">
              {summary?.accountsReceivable.openInvoiceCount ?? 0} open invoice(s)
            </p>
          </Card>
        </Link>

        <Link href="/agency/finance">
          <Card className="p-5 hover:border-[var(--danger)]/50 transition-colors h-full">
            <div className="flex items-center justify-between">
              <p className="text-xs text-[var(--text-secondary)]">Overdue Invoices</p>
              <AlertTriangle className="h-4 w-4 text-[var(--danger)]" />
            </div>
            <p className="mt-2 text-2xl font-semibold">
              {summary?.accountsReceivable.overdueInvoiceCount ?? 0}
            </p>
            <p className="mt-1 text-[11px] text-[var(--text-muted)]">
              {summary
                ? formatMinorCurrency(summary.accountsReceivable.overdueArBookingNgnKobo, "NGN")
                : "—"}{" "}
              (WAT derived)
            </p>
          </Card>
        </Link>

        <Link href="/ayo">
          <Card className="p-5 hover:border-[var(--accent)]/50 transition-colors h-full">
            <div className="flex items-center justify-between">
              <p className="text-xs text-[var(--text-secondary)]">Execution Alerts</p>
              <ShieldAlert className="h-4 w-4 text-[var(--warning)]" />
            </div>
            <p className="mt-2 text-2xl font-semibold">{pendingAlerts}</p>
            <p className="mt-1 text-[11px] text-[var(--text-muted)]">
              Unknown outcome / late receipts
            </p>
          </Card>
        </Link>
      </div>

      {/* Active Opportunities Preview */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle>Active Pipeline Snapshot</CardTitle>
            <CardDescription>Top open opportunities ordered by recent activity</CardDescription>
          </div>
          <Link href="/agency/pipeline" className="text-xs font-medium text-[var(--accent)] hover:underline">
            View all →
          </Link>
        </CardHeader>
        <CardContent>
          {opportunities.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)] py-4">
              No opportunities yet. Create your first lead in Pipeline.
            </p>
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {opportunities.slice(0, 6).map((opp) => (
                <Link
                  key={opp.id}
                  href={`/agency/opportunities/${opp.id}`}
                  className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-[var(--surface-subtle)]/50 -mx-2 px-2 rounded-lg transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium truncate">{opp.title}</span>
                      <Badge tone="accent">{opp.stage.replaceAll("_", " ")}</Badge>
                      <Badge
                        tone={
                          opp.evidence.confidence === "high"
                            ? "success"
                            : opp.evidence.confidence === "medium"
                            ? "warning"
                            : "neutral"
                        }
                      >
                        {opp.evidence.confidence} confidence
                      </Badge>
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                      {opp.companyName} · Score {opp.qualification.totalScore}/100
                      {opp.nextFollowUpDate ? ` · Follow-up ${opp.nextFollowUpDate}` : ""}
                    </p>
                  </div>
                  <div className="text-xs font-semibold shrink-0">
                    {opp.estimatedValueMinor
                      ? formatMinorCurrency(
                          opp.estimatedValueMinor,
                          opp.fxSnapshot?.currency || "NGN"
                        )
                      : "—"}
                  </div>
                </Link>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

