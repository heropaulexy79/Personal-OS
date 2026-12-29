"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, FileText, Plus, Receipt } from "lucide-react";
import { useOS } from "@/context/OSContext";
import { agencyApiFetch, newIdempotencyKey } from "@/lib/agency-client";
import { AGENCY_DEMO_STATE } from "@/lib/agency-demo-data";
import { formatMinorCurrency, parseMajorToMinor } from "@/lib/agency-feature";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Modal,
  ProgressBar,
  Select,
  Textarea,
} from "@/components/ui/primitives";
import type {
  AgencyActivity,
  AgencyOpportunity,
  AgencyOpportunityStage,
  AgencyProposal,
} from "@/types";
import type { AgencyInvoiceView } from "@/server/services/agency-invoice-service";

const OWNER_STAGE_CHOICES: AgencyOpportunityStage[] = [
  "lead",
  "qualified",
  "outreach_pending_approval",
  "contacted",
  "discovery",
  "proposal",
  "negotiation",
  "won",
  "lost",
  "disqualified",
  "paused",
];

export default function OpportunityDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id || "";
  const { isDemo, showToast } = useOS();

  const [opp, setOpp] = useState<AgencyOpportunity | null>(null);
  const [proposals, setProposals] = useState<AgencyProposal[]>([]);
  const [invoices, setInvoices] = useState<AgencyInvoiceView[]>([]);
  const [activities, setActivities] = useState<AgencyActivity[]>([]);
  const [loading, setLoading] = useState(true);

  const [stageTarget, setStageTarget] = useState<AgencyOpportunityStage>("qualified");
  const [reopenReason, setReopenReason] = useState("");
  const [updatingStage, setUpdatingStage] = useState(false);

  const [activityModal, setActivityModal] = useState(false);
  const [actType, setActType] = useState<"note" | "call" | "meeting" | "email_in" | "whatsapp_in">("note");
  const [actSummary, setActSummary] = useState("");

  const [propModal, setPropModal] = useState(false);
  const [propTitle, setPropTitle] = useState("");
  const [propScope, setPropScope] = useState("");
  const [propAmount, setPropAmount] = useState("");

  const load = useCallback(async () => {
    if (!id) return;
    if (isDemo) {
      const found = AGENCY_DEMO_STATE.opportunities.find((o) => o.id === id) || AGENCY_DEMO_STATE.opportunities[0];
      setOpp(found || null);
      setStageTarget(found?.stage || "lead");
      setProposals(AGENCY_DEMO_STATE.proposals.filter((p) => p.opportunityId === found?.id));
      setInvoices(AGENCY_DEMO_STATE.invoices.filter((i) => i.opportunityId === found?.id));
      setActivities(AGENCY_DEMO_STATE.activities.filter((a) => a.opportunityId === found?.id));
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const [oRes, pRes, iRes, aRes] = await Promise.all([
        agencyApiFetch<{ opportunity: AgencyOpportunity }>(`/api/agency/opportunities/${id}`),
        agencyApiFetch<{ proposals: AgencyProposal[] }>(`/api/agency/proposals?opportunityId=${id}`),
        agencyApiFetch<{ invoices: AgencyInvoiceView[] }>(`/api/agency/invoices?opportunityId=${id}`),
        agencyApiFetch<{ activities: AgencyActivity[] }>(`/api/agency/activities?opportunityId=${id}`),
      ]);
      setOpp(oRes.opportunity);
      setStageTarget(oRes.opportunity.stage);
      setProposals(pRes.proposals);
      setInvoices(iRes.invoices);
      setActivities(aRes.activities);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to load opportunity", "error");
    } finally {
      setLoading(false);
    }
  }, [id, isDemo, showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleStageUpdate = async () => {
    if (!opp || stageTarget === opp.stage) return;
    if (opp.stage === "won" && !reopenReason.trim()) {
      showToast("Reopening a won opportunity requires a reason.", "error");
      return;
    }
    if (isDemo) {
      setOpp({ ...opp, stage: stageTarget });
      showToast("Stage updated (Demo Mode)", "success");
      return;
    }
    setUpdatingStage(true);
    try {
      await agencyApiFetch(`/api/agency/opportunities/${opp.id}`, {
        method: "PATCH",
        headers: { "Idempotency-Key": newIdempotencyKey("stage") },
        body: JSON.stringify({
          expectedVersion: opp.version,
          stage: stageTarget,
          ...(opp.stage === "won" ? { reopenReason: reopenReason.trim() } : {}),
        }),
      });
      setReopenReason("");
      showToast("Opportunity stage updated", "success");
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Stage update failed", "error");
    } finally {
      setUpdatingStage(false);
    }
  };

  const handleLogActivity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!opp || !actSummary.trim()) return;
    if (isDemo) {
      setActivities((prev) => [
        {
          id: `demo_act_${Date.now()}`,
          userId: "demo",
          opportunityId: opp.id,
          type: actType,
          direction: "internal",
          channel: "web",
          summary: actSummary.trim(),
          occurredAt: new Date().toISOString(),
          actor: "user",
          requestId: "demo",
          createdAt: new Date().toISOString(),
        },
        ...prev,
      ]);
      setActSummary("");
      setActivityModal(false);
      return;
    }
    try {
      await agencyApiFetch("/api/agency/activities", {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey("act") },
        body: JSON.stringify({
          opportunityId: opp.id,
          type: actType,
          channel: actType === "whatsapp_in" ? "whatsapp" : actType === "email_in" ? "email" : "web",
          summary: actSummary.trim(),
        }),
      });
      setActSummary("");
      setActivityModal(false);
      showToast("Activity logged", "success");
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to log activity", "error");
    }
  };

  const handleDraftProposal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!opp || !propTitle.trim() || !propScope.trim()) return;
    const minor = parseMajorToMinor(propAmount);
    if (minor <= 0) {
      showToast("Proposal amount must be greater than 0.", "error");
      return;
    }
    if (isDemo) {
      setPropModal(false);
      showToast("Proposal drafted (Demo Mode)", "success");
      return;
    }
    try {
      await agencyApiFetch("/api/agency/proposals", {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey("prop") },
        body: JSON.stringify({
          opportunityId: opp.id,
          title: propTitle.trim(),
          scopeSummary: propScope.trim(),
          amountMinor: minor,
          fxSnapshot: {
            currency: "NGN",
            fxRateToNgn: 1,
            fxRateMicros: 1_000_000,
            fxRateSource: "manual_owner",
            fxRateAsOfDate: new Date().toISOString().slice(0, 10),
          },
        }),
      });
      setPropTitle("");
      setPropScope("");
      setPropAmount("");
      setPropModal(false);
      showToast("Proposal draft created", "success");
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to draft proposal", "error");
    }
  };

  const handleProposalStatus = async (proposalId: string, status: "accepted" | "rejected" | "withdrawn") => {
    if (isDemo) {
      setProposals((prev) => prev.map((p) => (p.id === proposalId ? { ...p, status } : p)));
      return;
    }
    try {
      await agencyApiFetch(`/api/agency/proposals/${proposalId}`, {
        method: "PATCH",
        headers: { "Idempotency-Key": newIdempotencyKey("prop_st") },
        body: JSON.stringify({ status }),
      });
      showToast(
        status === "accepted"
          ? "Proposal accepted (opportunity NOT auto-marked won)"
          : `Proposal marked ${status}`,
        "success"
      );
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to update proposal", "error");
    }
  };

  if (loading) {
    return <p className="text-xs text-[var(--text-muted)]">Loading opportunity...</p>;
  }
  if (!opp) {
    return (
      <div className="space-y-3">
        <p className="text-sm font-medium">Opportunity not found.</p>
        <Link href="/agency/pipeline" className="text-xs text-[var(--accent)] hover:underline">
          ← Back to Pipeline
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div>
          <Link
            href="/agency/pipeline"
            className="inline-flex items-center gap-1 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] mb-2"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Pipeline
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{opp.title}</h1>
            <Badge tone="accent">{opp.stage.replaceAll("_", " ")}</Badge>
          </div>
          <p className="text-sm text-[var(--text-secondary)] mt-0.5">
            {opp.companyName} · {opp.sourceType} · v{opp.version}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={stageTarget}
            onChange={(e) => setStageTarget(e.target.value as AgencyOpportunityStage)}
            className="w-48 h-8 text-xs"
          >
            {OWNER_STAGE_CHOICES.map((s) => (
              <option key={s} value={s}>
                {s.replaceAll("_", " ")}
              </option>
            ))}
          </Select>
          {opp.stage === "won" && stageTarget !== "won" && (
            <Input
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              placeholder="Reopen reason..."
              className="w-44 h-8 text-xs"
            />
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={updatingStage || stageTarget === opp.stage}
            onClick={() => void handleStageUpdate()}
          >
            Move Stage
          </Button>
        </div>
      </div>

      {/* Rubric + Evidence */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Qualification Rubric</CardTitle>
              <CardDescription>Weighted 100-point score</CardDescription>
            </div>
            <Badge tone="accent">{opp.qualification.totalScore} / 100</Badge>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            {(
              [
                ["Observable Need", opp.qualification.observableNeed, 25],
                ["Buying Intent", opp.qualification.buyingIntent, 25],
                ["Budget / Ability to Pay", opp.qualification.budgetAbility, 20],
                ["Decision-Maker Access", opp.qualification.decisionMakerAccess, 15],
                ["Technical / Commercial Fit", opp.qualification.technicalCommercialFit, 15],
              ] as const
            ).map(([label, val, max]) => (
              <div key={label} className="space-y-1">
                <div className="flex justify-between">
                  <span className="text-[var(--text-secondary)]">{label}</span>
                  <span className="font-mono font-medium">
                    {val} / {max}
                  </span>
                </div>
                <ProgressBar value={Math.round((val / max) * 100)} />
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Evidence Assessment</CardTitle>
              <CardDescription>Tracked separately from qualification score</CardDescription>
            </div>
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
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <p className="text-[var(--text-primary)] leading-relaxed">
              {opp.evidence.evidenceSummary}
            </p>
            {(opp.evidence.buyingSignals || []).length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {opp.evidence.buyingSignals!.map((s) => (
                  <Badge key={s} tone="neutral">
                    {s}
                  </Badge>
                ))}
              </div>
            )}
            <div className="pt-2 border-t border-[var(--border)] flex justify-between text-[var(--text-muted)]">
              <span>Estimated value</span>
              <span className="font-semibold text-[var(--text-primary)]">
                {opp.estimatedValueMinor
                  ? formatMinorCurrency(opp.estimatedValueMinor, opp.fxSnapshot?.currency || "NGN")
                  : "—"}
              </span>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Proposals & Invoices */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-1.5">
                <FileText className="h-4 w-4 text-[var(--accent)]" />
                Proposals ({proposals.length})
              </CardTitle>
              <CardDescription>Accepting a proposal does not auto-mark Won</CardDescription>
            </div>
            <Button size="xs" onClick={() => setPropModal(true)}>
              <Plus className="h-3.5 w-3.5" /> Draft
            </Button>
          </CardHeader>
          <CardContent className="divide-y divide-[var(--border)]">
            {proposals.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)] py-2">No proposals yet.</p>
            ) : (
              proposals.map((p) => (
                <div key={p.id} className="py-3 first:pt-0 last:pb-0 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">
                      v{p.version} · {p.title}
                    </span>
                    <Badge tone={p.status === "accepted" ? "success" : "neutral"}>
                      {p.status}
                    </Badge>
                  </div>
                  <div className="flex items-center justify-between text-[var(--text-secondary)]">
                    <span>{formatMinorCurrency(p.amountMinor, p.fxSnapshot.currency)}</span>
                    {(p.status === "sent" || p.status === "viewed" || p.status === "negotiating") && (
                      <div className="flex gap-1.5">
                        <Button size="xs" variant="outline" onClick={() => void handleProposalStatus(p.id, "accepted")}>
                          Mark Accepted
                        </Button>
                        <Button size="xs" variant="ghost" onClick={() => void handleProposalStatus(p.id, "rejected")}>
                          Reject
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-1.5">
                <Receipt className="h-4 w-4 text-[var(--accent)]" />
                Invoices ({invoices.length})
              </CardTitle>
              <CardDescription>Manage issuance & payments in Finance</CardDescription>
            </div>
            <Link href="/agency/finance">
              <Button size="xs" variant="outline">Open Finance</Button>
            </Link>
          </CardHeader>
          <CardContent className="divide-y divide-[var(--border)]">
            {invoices.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)] py-2">No invoices linked.</p>
            ) : (
              invoices.map((inv) => (
                <div key={inv.id} className="py-3 first:pt-0 last:pb-0 flex items-center justify-between text-xs">
                  <div>
                    <p className="font-mono font-medium">
                      {inv.invoiceNumber || "DRAFT"} ({inv.docKind})
                    </p>
                    <p className="text-[var(--text-muted)]">Due {inv.dueDate}</p>
                  </div>
                  <div className="text-right">
                    <p className="font-semibold">
                      {formatMinorCurrency(inv.balanceMinor, inv.fxSnapshot.currency)}
                    </p>
                    <div className="flex justify-end gap-1 mt-0.5">
                      <Badge tone={inv.status === "paid" ? "success" : inv.status === "settled_by_credit" ? "neutral" : "accent"}>
                        {inv.status}
                      </Badge>
                      {inv.isOverdue && <Badge tone="danger">overdue</Badge>}
                    </div>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* Activity Timeline */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle>Activity Timeline</CardTitle>
            <CardDescription>Append-only interaction & state history</CardDescription>
          </div>
          <Button size="xs" onClick={() => setActivityModal(true)}>
            <Plus className="h-3.5 w-3.5" /> Log Activity
          </Button>
        </CardHeader>
        <CardContent className="divide-y divide-[var(--border)]">
          {activities.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)] py-2">No activities recorded yet.</p>
          ) : (
            activities.map((a) => (
              <div key={a.id} className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone="neutral">{a.type.replaceAll("_", " ")}</Badge>
                    <Badge tone="accent">{a.actor}</Badge>
                  </div>
                  <p className="mt-1 text-[var(--text-primary)]">{a.summary}</p>
                </div>
                <span className="text-[11px] text-[var(--text-muted)] font-mono shrink-0">
                  {new Date(a.occurredAt).toLocaleString()}
                </span>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <Modal open={activityModal} onClose={() => setActivityModal(false)} title="Log Activity">
        <form onSubmit={handleLogActivity} className="space-y-3">
          <Select value={actType} onChange={(e) => setActType(e.target.value as typeof actType)}>
            <option value="note">Note</option>
            <option value="call">Call</option>
            <option value="meeting">Meeting</option>
            <option value="email_in">Inbound Email</option>
            <option value="whatsapp_in">Inbound WhatsApp</option>
          </Select>
          <Textarea
            rows={3}
            value={actSummary}
            onChange={(e) => setActSummary(e.target.value)}
            placeholder="Summarize interaction..."
            required
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setActivityModal(false)}>Cancel</Button>
            <Button type="submit" size="sm">Save</Button>
          </div>
        </form>
      </Modal>

      <Modal open={propModal} onClose={() => setPropModal(false)} title="Draft Proposal" description="Supersedes prior draft/negotiating versions">
        <form onSubmit={handleDraftProposal} className="space-y-3">
          <div>
            <label className="block text-xs font-medium mb-1">Title *</label>
            <Input value={propTitle} onChange={(e) => setPropTitle(e.target.value)} required />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Amount (NGN) *</label>
            <Input value={propAmount} onChange={(e) => setPropAmount(e.target.value)} placeholder="1500000" required />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Scope Summary *</label>
            <Textarea rows={4} value={propScope} onChange={(e) => setPropScope(e.target.value)} required />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setPropModal(false)}>Cancel</Button>
            <Button type="submit" size="sm">Create Draft</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

