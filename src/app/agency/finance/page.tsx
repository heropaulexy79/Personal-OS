"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Lock, Plus, Receipt, RotateCcw, Unlock, Wallet } from "lucide-react";
import { useOS } from "@/context/OSContext";
import {
  agencyApiFetch,
  newIdempotencyKey,
  type RevenueSummaryResponse,
} from "@/lib/agency-client";
import {
  AGENCY_DEMO_REVENUE_SUMMARY,
  AGENCY_DEMO_STATE,
} from "@/lib/agency-demo-data";
import {
  formatMinorCurrency,
  isAgencyCrmEnabled,
  parseMajorToMinor,
} from "@/lib/agency-feature";
import { getTodayInTimezone } from "@/lib/recurrence";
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
  Modal,
  ProgressBar,
  Select,
} from "@/components/ui/primitives";
import type { AgencyOpportunity, AgencyPayment } from "@/types";
import type { AgencyInvoiceView } from "@/server/services/agency-invoice-service";

export default function AgencyFinancePage() {
  const { isDemo, showToast } = useOS();
  const todayLagos = getTodayInTimezone("Africa/Lagos");
  const [month, setMonth] = useState(todayLagos.slice(0, 7));
  const [tab, setTab] = useState<"invoices" | "payments">("invoices");

  const [summary, setSummary] = useState<RevenueSummaryResponse | null>(null);
  const [invoices, setInvoices] = useState<AgencyInvoiceView[]>([]);
  const [payments, setPayments] = useState<AgencyPayment[]>([]);
  const [opportunities, setOpportunities] = useState<AgencyOpportunity[]>([]);
  const [loading, setLoading] = useState(true);

  // Draft invoice modal
  const [invModal, setInvModal] = useState(false);
  const [invOppId, setInvOppId] = useState("");
  const [invDueDate, setInvDueDate] = useState(todayLagos);
  const [invDesc, setInvDesc] = useState("");
  const [invAmount, setInvAmount] = useState("");
  const [invDiscount, setInvDiscount] = useState("");
  const [invTaxBps, setInvTaxBps] = useState(0);

  // Payment modal
  const [payInvoice, setPayInvoice] = useState<AgencyInvoiceView | null>(null);
  const [payMajor, setPayMajor] = useState("");
  const [payDate, setPayDate] = useState(todayLagos);
  const [payMethod, setPayMethod] = useState<AgencyPayment["method"]>("bank_transfer");
  const [payRef, setPayRef] = useState("");

  // Reverse / Refund modal
  const [adjustPayment, setAdjustPayment] = useState<{
    mode: "reverse" | "refund";
    payment: AgencyPayment;
  } | null>(null);
  const [adjMajor, setAdjMajor] = useState("");
  const [adjDate, setAdjDate] = useState(todayLagos);
  const [adjRef, setAdjRef] = useState("");
  const [adjNotes, setAdjNotes] = useState("");

  // Void invoice modal
  const [voidInv, setVoidInv] = useState<AgencyInvoiceView | null>(null);
  const [voidReason, setVoidReason] = useState("");

  const load = useCallback(async () => {
    if (!isAgencyCrmEnabled()) {
      setLoading(false);
      return;
    }
    if (isDemo) {
      setSummary({ ...AGENCY_DEMO_REVENUE_SUMMARY, month });
      setInvoices(AGENCY_DEMO_STATE.invoices);
      setPayments(AGENCY_DEMO_STATE.payments);
      setOpportunities(AGENCY_DEMO_STATE.opportunities);
      if (!invOppId && AGENCY_DEMO_STATE.opportunities[0]) {
        setInvOppId(AGENCY_DEMO_STATE.opportunities[0].id);
      }
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const [rev, invs, pays, opps] = await Promise.all([
        agencyApiFetch<RevenueSummaryResponse>(`/api/agency/revenue/summary?month=${month}`),
        agencyApiFetch<{ invoices: AgencyInvoiceView[] }>("/api/agency/invoices?limit=100"),
        agencyApiFetch<{ payments: AgencyPayment[] }>(`/api/agency/payments?month=${month}&limit=100`),
        agencyApiFetch<{ opportunities: AgencyOpportunity[] }>("/api/agency/opportunities?limit=100"),
      ]);
      setSummary(rev);
      setInvoices(invs.invoices);
      setPayments(pays.payments);
      setOpportunities(opps.opportunities);
      if (!invOppId && opps.opportunities[0]) {
        setInvOppId(opps.opportunities[0].id);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to load finance data", "error");
    } finally {
      setLoading(false);
    }
  }, [isDemo, month, invOppId, showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreateDraftInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    const amountMinor = parseMajorToMinor(invAmount);
    const discountMinor = parseMajorToMinor(invDiscount);
    if (!invOppId || !invDesc.trim() || amountMinor <= 0) {
      showToast("Opportunity, line item description, and positive amount are required.", "error");
      return;
    }
    if (isDemo) {
      setInvModal(false);
      showToast("Draft invoice created (Demo Mode)", "success");
      return;
    }
    try {
      await agencyApiFetch("/api/agency/invoices", {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey("inv") },
        body: JSON.stringify({
          opportunityId: invOppId,
          issueDate: todayLagos,
          dueDate: invDueDate,
          lineItems: [
            {
              id: "line_1",
              description: invDesc.trim(),
              quantityMilli: 1000,
              unitPriceMinor: amountMinor,
            },
          ],
          discountMinor,
          taxRateBps: invTaxBps,
          taxLabel: invTaxBps > 0 ? "VAT" : "Tax",
          fxSnapshot: {
            currency: "NGN",
            fxRateToNgn: 1,
            fxRateMicros: 1_000_000,
            fxRateSource: "manual_owner",
            fxRateAsOfDate: todayLagos,
          },
        }),
      });
      setInvModal(false);
      setInvDesc("");
      setInvAmount("");
      setInvDiscount("");
      showToast("Draft invoice created (number assigned on issuance)", "success");
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to create draft invoice", "error");
    }
  };

  const handleIssueInvoice = async (inv: AgencyInvoiceView) => {
    if (isDemo) {
      showToast("Demo Mode: invoice issued", "success");
      return;
    }
    try {
      const res = await agencyApiFetch<{ invoice: AgencyInvoiceView }>(
        `/api/agency/invoices/${inv.id}/issue`,
        {
          method: "POST",
          headers: { "Idempotency-Key": newIdempotencyKey("issue") },
          body: JSON.stringify({ issueDate: todayLagos }),
        }
      );
      showToast(`Issued ${res.invoice.invoiceNumber}`, "success");
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to issue invoice", "error");
    }
  };

  const handleVoidInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidInv || voidReason.trim().length < 5) {
      showToast("Void reason must be at least 5 characters.", "error");
      return;
    }
    if (isDemo) {
      setVoidInv(null);
      return;
    }
    try {
      await agencyApiFetch(`/api/agency/invoices/${voidInv.id}/void`, {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey("void") },
        body: JSON.stringify({ voidReason: voidReason.trim() }),
      });
      setVoidInv(null);
      setVoidReason("");
      showToast("Invoice voided (number permanently burned)", "success");
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to void invoice", "error");
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payInvoice) return;
    const minor = parseMajorToMinor(payMajor);
    if (minor <= 0 || payRef.trim().length < 2) {
      showToast("Positive payment amount and reference are required.", "error");
      return;
    }
    if (isDemo) {
      setPayInvoice(null);
      showToast("Payment recorded (Demo Mode)", "success");
      return;
    }
    try {
      await agencyApiFetch(`/api/agency/invoices/${payInvoice.id}/payments`, {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey("pay") },
        body: JSON.stringify({
          invoiceAppliedMinor: minor,
          actualNgnKobo: minor,
          paymentDate: payDate,
          method: payMethod,
          reference: payRef.trim(),
        }),
      });
      setPayInvoice(null);
      setPayMajor("");
      setPayRef("");
      showToast("Payment confirmed and added to cash collections", "success");
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to record payment", "error");
    }
  };

  const handleAdjustPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustPayment) return;
    const minor = parseMajorToMinor(adjMajor);
    if (minor <= 0 || adjRef.trim().length < 2 || adjNotes.trim().length < 5) {
      showToast("Amount, reference, and notes (min 5 chars) are required.", "error");
      return;
    }
    if (isDemo) {
      setAdjustPayment(null);
      return;
    }
    const { mode, payment } = adjustPayment;
    try {
      await agencyApiFetch(`/api/agency/payments/${payment.id}/${mode}`, {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey(mode) },
        body: JSON.stringify(
          mode === "reverse"
            ? {
                invoiceAppliedMinor: minor,
                paymentDate: adjDate,
                reference: adjRef.trim(),
                notes: adjNotes.trim(),
              }
            : {
                invoiceAppliedMinor: minor,
                actualNgnKobo: minor,
                paymentDate: adjDate,
                reference: adjRef.trim(),
                notes: adjNotes.trim(),
              }
        ),
      });
      setAdjustPayment(null);
      setAdjMajor("");
      setAdjRef("");
      setAdjNotes("");
      showToast(mode === "reverse" ? "Reversal recorded" : "Refund recorded", "success");
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : `Failed to ${mode} payment`, "error");
    }
  };

  const handleCloseMonth = async () => {
    if (isDemo) {
      showToast("Demo Mode: period close disabled", "error");
      return;
    }
    try {
      await agencyApiFetch(`/api/agency/revenue/months/${month}/close`, {
        method: "POST",
      });
      showToast(`Month ${month} permanently closed`, "success");
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to close month", "error");
    }
  };

  const handleAbortClose = async () => {
    if (isDemo) return;
    try {
      await agencyApiFetch(`/api/agency/revenue/months/${month}/abort-close`, {
        method: "POST",
      });
      showToast(`Aborted stuck close barrier for ${month}`, "success");
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to abort close", "error");
    }
  };

  const pct = Math.max(0, Math.min(100, summary?.cashBasis.targetAttainmentPct ?? 0));
  const canCloseMonth = month < todayLagos.slice(0, 7) && summary?.monthStatus === "open";

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-[var(--accent)]">
            <Link href="/agency" className="hover:underline">Agency Hub</Link> / Finance
          </p>
          <h1 className="mt-1 text-2xl sm:text-3xl font-semibold tracking-tight">Finance</h1>
          <p className="text-sm text-[var(--text-secondary)] mt-0.5">
            Shared INV-YYYY-NNNN ledger, cash-basis WAT revenue, reversals, refunds, and period locks.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="w-40 h-9 text-xs"
          />
          <Button size="sm" onClick={() => setInvModal(true)}>
            <Plus className="h-4 w-4" /> Draft Invoice
          </Button>
        </div>
      </div>

      {/* Period Close & Cash-Basis Summary */}
      {summary && (
        <Card>
          <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <CardTitle>Cash-Basis Summary ({summary.month} WAT)</CardTitle>
              <CardDescription>
                Checksum:{" "}
                <span className="font-mono">{summary.cashBasis.sha256Checksum.slice(0, 16)}…</span>
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Badge
                tone={
                  summary.monthStatus === "closed"
                    ? "neutral"
                    : summary.monthStatus === "closing"
                    ? "warning"
                    : "success"
                }
              >
                {summary.monthStatus === "closed" ? (
                  <span className="inline-flex items-center gap-1"><Lock className="h-3 w-3" /> Closed</span>
                ) : (
                  <span className="inline-flex items-center gap-1"><Unlock className="h-3 w-3" /> {summary.monthStatus}</span>
                )}
              </Badge>
              {canCloseMonth && (
                <Button size="xs" variant="outline" onClick={() => void handleCloseMonth()}>
                  Close Month
                </Button>
              )}
              {summary.monthStatus === "closing" && (
                <Button size="xs" variant="danger" onClick={() => void handleAbortClose()}>
                  Abort Close
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-2xl font-semibold">
                {formatMinorCurrency(summary.cashBasis.netCollectedNgnKobo, "NGN")}
              </span>
              <span className="text-xs text-[var(--text-secondary)]">
                Target {formatMinorCurrency(summary.cashBasis.targetNgnKobo, "NGN")} ({summary.cashBasis.targetAttainmentPct ?? "—"}%)
              </span>
            </div>
            <ProgressBar value={pct} />
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs pt-1">
              <div><span className="text-[var(--text-muted)]">Gross:</span> <strong>{formatMinorCurrency(summary.cashBasis.grossCollectedNgnKobo, "NGN")}</strong></div>
              <div><span className="text-[var(--text-muted)]">Refunds:</span> <strong>{formatMinorCurrency(summary.cashBasis.refundsNgnKobo, "NGN")}</strong></div>
              <div><span className="text-[var(--text-muted)]">Reversals:</span> <strong>{formatMinorCurrency(summary.cashBasis.reversalsNgnKobo, "NGN")}</strong></div>
              <div><span className="text-[var(--text-muted)]">Credit-settled:</span> <strong>{summary.accountsReceivable.settledByCreditCount}</strong></div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Tabs */}
      <div className="flex rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1 w-fit">
        {(
          [
            ["invoices", `Invoices & Notes (${invoices.length})`],
            ["payments", `Payments Ledger (${payments.length})`],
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

      {loading ? (
        <p className="text-xs text-[var(--text-muted)]">Loading ledger...</p>
      ) : tab === "invoices" ? (
        invoices.length === 0 ? (
          <EmptyState
            icon={<Receipt className="h-5 w-5" />}
            title="No invoices yet"
            description="Create a draft invoice linked to an opportunity to begin billing."
          />
        ) : (
          <Card className="divide-y divide-[var(--border)] overflow-hidden">
            {invoices.map((inv) => (
              <div key={inv.id} className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-semibold text-sm">
                      {inv.invoiceNumber || "DRAFT"}
                    </span>
                    <Badge tone="neutral">{inv.docKind.replace("_", " ")}</Badge>
                    <Badge
                      tone={
                        inv.status === "paid"
                          ? "success"
                          : inv.status === "void"
                          ? "danger"
                          : inv.status === "settled_by_credit"
                          ? "neutral"
                          : "accent"
                      }
                    >
                      {inv.status}
                    </Badge>
                    {inv.isOverdue && <Badge tone="danger">overdue</Badge>}
                  </div>
                  <p className="text-[var(--text-secondary)]">
                    Total {formatMinorCurrency(inv.totalMinor, inv.fxSnapshot.currency)} · Balance{" "}
                    <strong>{formatMinorCurrency(inv.balanceMinor, inv.fxSnapshot.currency)}</strong> · Due {inv.dueDate}
                  </p>
                </div>

                {inv.docKind === "invoice" && (
                  <div className="flex flex-wrap gap-2">
                    {inv.status === "draft" && (
                      <Button size="xs" onClick={() => void handleIssueInvoice(inv)}>
                        Issue
                      </Button>
                    )}
                    {(inv.status === "issued" || inv.status === "partially_paid") && (
                      <Button
                        size="xs"
                        onClick={() => {
                          setPayInvoice(inv);
                          setPayMajor((inv.balanceMinor / 100).toFixed(2));
                        }}
                      >
                        Record Payment
                      </Button>
                    )}
                    {inv.status === "issued" &&
                      inv.netPaidInvoiceMinor === 0 &&
                      inv.creditAppliedMinor === 0 &&
                      inv.debitAppliedMinor === 0 && (
                        <Button size="xs" variant="danger" onClick={() => setVoidInv(inv)}>
                          Void
                        </Button>
                      )}
                  </div>
                )}
              </div>
            ))}
          </Card>
        )
      ) : payments.length === 0 ? (
        <EmptyState
          icon={<Wallet className="h-5 w-5" />}
          title={`No payments in ${month}`}
          description="Confirmed payments, reversals, and refunds posted to this WAT month appear here."
        />
      ) : (
        <Card className="divide-y divide-[var(--border)] overflow-hidden">
          {payments.map((p) => (
            <div key={p.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    tone={p.type === "payment" ? "success" : p.type === "refund" ? "warning" : "danger"}
                  >
                    {p.type}
                  </Badge>
                  <span className="font-mono font-medium">{p.reference}</span>
                  <span className="text-[var(--text-muted)]">{p.paymentDate}</span>
                </div>
                <p className="text-[var(--text-secondary)]">
                  {formatMinorCurrency(p.actualNgnKobo, "NGN")} · {p.method.replace("_", " ")}
                  {p.refundedAppliedMinor > 0 ? " · has refund (reversal blocked)" : ""}
                </p>
              </div>
              {p.type === "payment" &&
                p.reversedAppliedMinor + p.refundedAppliedMinor < p.invoiceAppliedMinor && (
                  <div className="flex gap-2">
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        setAdjustPayment({ mode: "refund", payment: p });
                        setAdjMajor(((p.invoiceAppliedMinor - p.reversedAppliedMinor - p.refundedAppliedMinor) / 100).toFixed(2));
                      }}
                    >
                      Refund
                    </Button>
                    {p.refundedAppliedMinor === 0 && (
                      <Button
                        size="xs"
                        variant="danger"
                        onClick={() => {
                          setAdjustPayment({ mode: "reverse", payment: p });
                          setAdjMajor(((p.invoiceAppliedMinor - p.reversedAppliedMinor) / 100).toFixed(2));
                        }}
                      >
                        <RotateCcw className="h-3 w-3" /> Reverse
                      </Button>
                    )}
                  </div>
                )}
            </div>
          ))}
        </Card>
      )}

      {/* Draft Invoice Modal */}
      <Modal open={invModal} onClose={() => setInvModal(false)} title="Draft Invoice" description="Discount applied before tax; number assigned on Issue">
        <form onSubmit={handleCreateDraftInvoice} className="space-y-3">
          <div>
            <label className="block text-xs font-medium mb-1">Opportunity *</label>
            <Select value={invOppId} onChange={(e) => setInvOppId(e.target.value)} required>
              {opportunities.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.companyName} — {o.title}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Line Item Description *</label>
            <Input value={invDesc} onChange={(e) => setInvDesc(e.target.value)} required />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div>
              <label className="block text-xs font-medium mb-1">Amount (NGN)</label>
              <Input value={invAmount} onChange={(e) => setInvAmount(e.target.value)} required />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Discount (NGN)</label>
              <Input value={invDiscount} onChange={(e) => setInvDiscount(e.target.value)} placeholder="0" />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Tax (bps)</label>
              <Input type="number" min={0} max={5000} value={invTaxBps} onChange={(e) => setInvTaxBps(Number(e.target.value) || 0)} />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Due Date</label>
              <Input type="date" value={invDueDate} onChange={(e) => setInvDueDate(e.target.value)} required />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setInvModal(false)}>Cancel</Button>
            <Button type="submit" size="sm">Save Draft</Button>
          </div>
        </form>
      </Modal>

      {/* Record Payment Modal */}
      <Modal open={Boolean(payInvoice)} onClose={() => setPayInvoice(null)} title={`Record Payment — ${payInvoice?.invoiceNumber || ""}`}>
        <form onSubmit={handleRecordPayment} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1">Amount (NGN)</label>
              <Input value={payMajor} onChange={(e) => setPayMajor(e.target.value)} required />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Payment Date (WAT)</label>
              <Input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} required />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Method</label>
              <Select value={payMethod} onChange={(e) => setPayMethod(e.target.value as AgencyPayment["method"])}>
                <option value="bank_transfer">Bank Transfer</option>
                <option value="paystack">Paystack</option>
                <option value="flutterwave">Flutterwave</option>
                <option value="card">Card</option>
                <option value="cash">Cash</option>
                <option value="other">Other</option>
              </Select>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Reference *</label>
              <Input value={payRef} onChange={(e) => setPayRef(e.target.value)} required />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setPayInvoice(null)}>Cancel</Button>
            <Button type="submit" size="sm">Confirm Payment</Button>
          </div>
        </form>
      </Modal>

      {/* Reverse / Refund Modal */}
      <Modal
        open={Boolean(adjustPayment)}
        onClose={() => setAdjustPayment(null)}
        title={adjustPayment?.mode === "reverse" ? "Reverse Payment (Clerical Error)" : "Record Cash Refund"}
      >
        <form onSubmit={handleAdjustPayment} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1">Amount (NGN)</label>
              <Input value={adjMajor} onChange={(e) => setAdjMajor(e.target.value)} required />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Posting Date (WAT)</label>
              <Input type="date" value={adjDate} onChange={(e) => setAdjDate(e.target.value)} required />
            </div>
          </div>
          <Input value={adjRef} onChange={(e) => setAdjRef(e.target.value)} placeholder="Reference *" required />
          <Input value={adjNotes} onChange={(e) => setAdjNotes(e.target.value)} placeholder="Reason / bank note (min 5 chars) *" required />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setAdjustPayment(null)}>Cancel</Button>
            <Button type="submit" variant="danger" size="sm">Submit</Button>
          </div>
        </form>
      </Modal>

      {/* Void Invoice Modal */}
      <Modal open={Boolean(voidInv)} onClose={() => setVoidInv(null)} title={`Void ${voidInv?.invoiceNumber || ""}`} description="Invoice number will be permanently burned.">
        <form onSubmit={handleVoidInvoice} className="space-y-3">
          <Input value={voidReason} onChange={(e) => setVoidReason(e.target.value)} placeholder="Reason for voiding (min 5 chars) *" required />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setVoidInv(null)}>Cancel</Button>
            <Button type="submit" variant="danger" size="sm">Burn & Void</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

