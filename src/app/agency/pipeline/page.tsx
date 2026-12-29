"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Plus, Search, TrendingUp } from "lucide-react";
import { useOS } from "@/context/OSContext";
import { agencyApiFetch, newIdempotencyKey } from "@/lib/agency-client";
import { AGENCY_DEMO_STATE } from "@/lib/agency-demo-data";
import { formatMinorCurrency, isAgencyCrmEnabled, parseMajorToMinor } from "@/lib/agency-feature";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Modal,
  Select,
  Textarea,
} from "@/components/ui/primitives";
import type { AgencyOpportunity, AgencyOpportunityStage, AgencySourceType } from "@/types";

const STAGES: AgencyOpportunityStage[] = [
  "lead",
  "qualified",
  "outreach_pending_approval",
  "outreach_approved_queued",
  "contacted",
  "discovery",
  "proposal",
  "negotiation",
  "won",
  "lost",
  "disqualified",
  "paused",
];

export default function AgencyPipelinePage() {
  const { isDemo, showToast } = useOS();
  const [items, setItems] = useState<AgencyOpportunity[]>([]);
  const [loading, setLoading] = useState(true);
  const [stageFilter, setStageFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  // Create form
  const [companyName, setCompanyName] = useState("");
  const [title, setTitle] = useState("");
  const [sourceType, setSourceType] = useState<AgencySourceType>("direct");
  const [sourcePlatform, setSourcePlatform] = useState("");
  const [estimatedMajor, setEstimatedMajor] = useState("");
  const [need, setNeed] = useState(15);
  const [intent, setIntent] = useState(15);
  const [budget, setBudget] = useState(12);
  const [access, setAccess] = useState(10);
  const [fit, setFit] = useState(10);
  const [confidence, setConfidence] = useState<"low" | "medium" | "high">("medium");
  const [evidenceSummary, setEvidenceSummary] = useState("");

  const load = useCallback(async () => {
    if (!isAgencyCrmEnabled()) {
      setLoading(false);
      return;
    }
    if (isDemo) {
      setItems(AGENCY_DEMO_STATE.opportunities);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const qs = new URLSearchParams({ archived: "false", limit: "100" });
      if (stageFilter !== "all") qs.set("stage", stageFilter);
      if (search.trim()) qs.set("search", search.trim());
      const res = await agencyApiFetch<{ opportunities: AgencyOpportunity[] }>(
        `/api/agency/opportunities?${qs.toString()}`
      );
      setItems(res.opportunities);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to load pipeline", "error");
    } finally {
      setLoading(false);
    }
  }, [isDemo, stageFilter, search, showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const totalScore = need + intent + budget + access + fit;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyName.trim() || !title.trim() || !evidenceSummary.trim()) {
      showToast("Company, title, and evidence summary are required.", "error");
      return;
    }
    const minor = parseMajorToMinor(estimatedMajor);
    if (isDemo) {
      const created: AgencyOpportunity = {
        id: `demo_opp_${Date.now()}`,
        userId: "demo",
        sourceType,
        sourcePlatform: sourcePlatform.trim() || undefined,
        companyName: companyName.trim(),
        title: title.trim(),
        stage: "lead",
        qualification: {
          observableNeed: need,
          buyingIntent: intent,
          budgetAbility: budget,
          decisionMakerAccess: access,
          technicalCommercialFit: fit,
          totalScore,
        },
        evidence: {
          confidence,
          evidenceSummary: evidenceSummary.trim(),
          evidenceUrls: [],
          buyingSignals: [],
          verifiedSourceCount: 0,
          lastVerifiedAt: new Date().toISOString(),
        },
        estimatedValueMinor: minor || undefined,
        fxSnapshot: minor
          ? {
              currency: "NGN",
              fxRateToNgn: 1,
              fxRateMicros: 1_000_000,
              fxRateSource: "manual_owner",
              fxRateAsOfDate: new Date().toISOString().slice(0, 10),
            }
          : undefined,
        estimatedValueNgnKobo: minor || undefined,
        probabilityPct: 20,
        contactRoles: {},
        createdBy: "user",
        archived: false,
        version: 1,
        stageChangedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setItems((prev) => [created, ...prev]);
      setModalOpen(false);
      showToast("Opportunity added (Demo Mode)", "success");
      return;
    }

    setSaving(true);
    try {
      await agencyApiFetch("/api/agency/opportunities", {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey("opp") },
        body: JSON.stringify({
          sourceType,
          sourcePlatform: sourcePlatform.trim() || undefined,
          companyName: companyName.trim(),
          title: title.trim(),
          qualification: {
            observableNeed: need,
            buyingIntent: intent,
            budgetAbility: budget,
            decisionMakerAccess: access,
            technicalCommercialFit: fit,
          },
          evidence: {
            confidence,
            evidenceSummary: evidenceSummary.trim(),
          },
          ...(minor > 0
            ? {
                estimatedValueMinor: minor,
                estimatedValueNgnKobo: minor,
                fxSnapshot: {
                  currency: "NGN",
                  fxRateToNgn: 1,
                  fxRateMicros: 1_000_000,
                  fxRateSource: "manual_owner",
                  fxRateAsOfDate: new Date().toISOString().slice(0, 10),
                },
              }
            : {}),
        }),
      });
      setModalOpen(false);
      setCompanyName("");
      setTitle("");
      setEvidenceSummary("");
      setEstimatedMajor("");
      showToast("Opportunity created", "success");
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to create opportunity", "error");
    } finally {
      setSaving(false);
    }
  };

  const filtered = isDemo
    ? items.filter((o) => {
        if (stageFilter !== "all" && o.stage !== stageFilter) return false;
        if (
          search.trim() &&
          !`${o.title} ${o.companyName}`.toLowerCase().includes(search.toLowerCase())
        ) {
          return false;
        }
        return true;
      })
    : items;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-[var(--accent)]">
            <Link href="/agency" className="hover:underline">Agency Hub</Link> / Pipeline
          </p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-semibold tracking-tight">Pipeline</h1>
          <p className="text-sm text-[var(--text-secondary)] mt-0.5">
            Track opportunities scored with the 100-point rubric and separate evidence confidence.
          </p>
        </div>
        <Button size="sm" onClick={() => setModalOpen(true)}>
          <Plus className="h-4 w-4" />
          New Opportunity
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search company or opportunity..."
            className="pl-8 h-9 text-xs"
          />
        </div>
        <Select
          value={stageFilter}
          onChange={(e) => setStageFilter(e.target.value)}
          className="w-52 h-9 text-xs"
        >
          <option value="all">All Stages</option>
          {STAGES.map((s) => (
            <option key={s} value={s}>
              {s.replaceAll("_", " ")}
            </option>
          ))}
        </Select>
      </div>

      {loading ? (
        <p className="text-xs text-[var(--text-muted)]">Loading opportunities...</p>
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<TrendingUp className="h-5 w-5" />}
          title="No opportunities match"
          description="Create an opportunity manually or wait for Hermes research leads."
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filtered.map((opp) => (
            <Link key={opp.id} href={`/agency/opportunities/${opp.id}`}>
              <Card className="p-5 hover:border-[var(--accent)]/50 transition-colors h-full flex flex-col justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-1.5 mb-2">
                    <Badge tone="accent">{opp.stage.replaceAll("_", " ")}</Badge>
                    <Badge tone="neutral">{opp.sourceType}</Badge>
                    <Badge
                      tone={
                        opp.evidence.confidence === "high"
                          ? "success"
                          : opp.evidence.confidence === "medium"
                          ? "warning"
                          : "neutral"
                      }
                    >
                      {opp.evidence.confidence} conf.
                    </Badge>
                  </div>
                  <h3 className="text-sm font-semibold">{opp.title}</h3>
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5">{opp.companyName}</p>
                  <p className="text-xs text-[var(--text-muted)] mt-2 line-clamp-2">
                    {opp.evidence.evidenceSummary}
                  </p>
                </div>
                <div className="pt-3 border-t border-[var(--border)] flex items-center justify-between text-xs">
                  <span className="font-mono text-[var(--text-secondary)]">
                    Rubric: <strong>{opp.qualification.totalScore}</strong>/100
                  </span>
                  <span className="font-semibold">
                    {opp.estimatedValueMinor
                      ? formatMinorCurrency(
                          opp.estimatedValueMinor,
                          opp.fxSnapshot?.currency || "NGN"
                        )
                      : "Unvalued"}
                  </span>
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="New Opportunity"
        description="Weighted 100-point rubric + separate evidence confidence"
      >
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1">Company *</label>
              <Input value={companyName} onChange={(e) => setCompanyName(e.target.value)} required />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Opportunity Title *</label>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} required />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Source Type</label>
              <Select
                value={sourceType}
                onChange={(e) => setSourceType(e.target.value as AgencySourceType)}
              >
                <option value="direct">Direct</option>
                <option value="freelance">Freelance</option>
                <option value="referral">Referral</option>
              </Select>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Est. Value (NGN)</label>
              <Input
                value={estimatedMajor}
                onChange={(e) => setEstimatedMajor(e.target.value)}
                placeholder="e.g. 1500000"
              />
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 space-y-2.5">
            <div className="flex items-center justify-between text-xs font-medium">
              <span>Qualification Rubric</span>
              <Badge tone="accent">{totalScore}/100</Badge>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
              {(
                [
                  ["Need (25)", need, setNeed, 25],
                  ["Intent (25)", intent, setIntent, 25],
                  ["Budget (20)", budget, setBudget, 20],
                  ["Access (15)", access, setAccess, 15],
                  ["Fit (15)", fit, setFit, 15],
                ] as const
              ).map(([label, val, setter, max]) => (
                <div key={label}>
                  <label className="block text-[var(--text-muted)] mb-0.5">{label}</label>
                  <Input
                    type="number"
                    min={0}
                    max={max}
                    value={val}
                    onChange={(e) =>
                      setter(Math.min(max, Math.max(0, Number(e.target.value) || 0)))
                    }
                    className="h-8 text-xs"
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1">Evidence Confidence</label>
              <Select
                value={confidence}
                onChange={(e) => setConfidence(e.target.value as "low" | "medium" | "high")}
              >
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </Select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium mb-1">Source Platform</label>
              <Input
                value={sourcePlatform}
                onChange={(e) => setSourcePlatform(e.target.value)}
                placeholder="LinkedIn, Upwork, WhatsApp..."
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium mb-1">Evidence Summary *</label>
            <Textarea
              rows={3}
              value={evidenceSummary}
              onChange={(e) => setEvidenceSummary(e.target.value)}
              placeholder="Observable buying signal or verified need..."
              required
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? "Saving..." : "Create Opportunity"}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

