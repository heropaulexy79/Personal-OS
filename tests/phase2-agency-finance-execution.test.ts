import test from "node:test";
import assert from "node:assert/strict";
import { AgencyServiceError } from "../src/server/services/agency-errors";
import {
  aggregateMonthlyCloseSnapshot,
  assertFxSnapshotValid,
  assertSupportedCurrency,
  computeInvoiceBalanceAndStatus,
  computeInvoiceTotals,
  computePaymentAmounts,
  computeRefundAmounts,
  computeReversalAmounts,
  formatInvoiceNumber,
  isInvoiceOverdue,
  mulDivHalfUp,
  toSafeInt,
} from "../src/server/services/agency-money";
import {
  assertValidActiveLease,
  isExecutionLeaseExpired,
} from "../src/server/services/agency-execution-service";
import {
  buildCanonicalAyoPayload,
  computeAyoSignature,
} from "../src/server/auth/verify-ayo";
import {
  CREATE_INVOICE_BODY_SCHEMA,
  EXECUTION_RECONCILE_BODY_SCHEMA,
  MONTH_REGEX,
  VOID_REASON_BODY_SCHEMA,
} from "../src/server/services/agency-finance-schemas";
import { GET as ownerProposalsGet, POST as ownerProposalsPost } from "../src/app/api/agency/proposals/route";
import { GET as ownerInvoicesGet, POST as ownerInvoicesPost } from "../src/app/api/agency/invoices/route";
import { GET as ownerRevenueGet } from "../src/app/api/agency/revenue/summary/route";
import { POST as ownerClosePost } from "../src/app/api/agency/revenue/months/[yyyyMm]/close/route";
import { POST as ownerExecSweepPost } from "../src/app/api/agency/executions/sweep-expired/route";
import { POST as ownerExecReconcilePost } from "../src/app/api/agency/executions/[id]/reconcile/route";
import { GET as agentProposalsGet, POST as agentProposalsPost } from "../src/app/api/ayo/v1/agency/proposals/route";
import { GET as agentExecutionsGet } from "../src/app/api/ayo/v1/agency/executions/route";
import { POST as agentExecSweepPost } from "../src/app/api/ayo/v1/agency/executions/sweep-expired/route";
import { POST as agentExecReportPost } from "../src/app/api/ayo/v1/agency/executions/[id]/report/route";
import { POST as agentExecLateReceiptPost } from "../src/app/api/ayo/v1/agency/executions/[id]/late-receipt/route";
import { GET as agentRevenueGet } from "../src/app/api/ayo/v1/agency/revenue/summary/route";
import type { AgencyPayment } from "../src/types";

function expectAgencyError(fn: () => unknown, status: number, code: string) {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof AgencyServiceError, `Expected AgencyServiceError, got ${String(err)}`);
    assert.equal(err.status, status);
    assert.equal(err.code, code);
    return true;
  });
}

async function withTempEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>) {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const TEST_KEY = "p2_test_api_key_32chars_abcdef98";
const TEST_SECRET = "p2_test_signing_secret_32chars_wxy";

function signedAgentReq(method: string, url: string, body?: unknown): Request {
  const rawBody = body === undefined ? "" : JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = `p2_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
  const pathname = new URL(url).pathname;
  const canonical = buildCanonicalAyoPayload({ method, pathname, timestamp, nonce, rawBody });
  const signature = computeAyoSignature(canonical, TEST_SECRET);
  return new Request(url, {
    method,
    headers: {
      Authorization: `Bearer ${TEST_KEY}`,
      "X-Ayo-Timestamp": timestamp,
      "X-Ayo-Nonce": nonce,
      "X-Ayo-Signature": signature,
      ...(rawBody ? { "Content-Type": "application/json" } : {}),
    },
    ...(method !== "GET" && rawBody ? { body: rawBody } : {}),
  });
}

// ============================================================================
// Integer, Currency & Precision Safety
// ============================================================================

test("Money Engine: currency exponent validation, BigInt half-up rounding, and overflow guard", () => {
  assert.equal(assertSupportedCurrency("NGN"), "NGN");
  assert.equal(assertSupportedCurrency("USD"), "USD");
  assert.equal(assertSupportedCurrency("GBP"), "GBP");
  expectAgencyError(() => assertSupportedCurrency("JPY"), 400, "unsupported_currency");

  // Half-up rounding: 1/2 -> 1, 5/2 -> 3
  assert.equal(mulDivHalfUp(BigInt(1), BigInt(1), BigInt(2)), BigInt(1));
  assert.equal(mulDivHalfUp(BigInt(5), BigInt(1), BigInt(2)), BigInt(3));

  // Overflow throws 400 monetary_overflow
  expectAgencyError(
    () => toSafeInt(BigInt(Number.MAX_SAFE_INTEGER) + BigInt(1), "totalMinor"),
    400,
    "monetary_overflow"
  );

  // NGN fxRateMicros must equal 1_000_000
  expectAgencyError(
    () =>
      assertFxSnapshotValid({
        currency: "NGN",
        fxRateToNgn: 1.5,
        fxRateMicros: 1_500_000,
        fxRateSource: "manual_owner",
        fxRateAsOfDate: "2026-12-29",
      }),
    400,
    "invalid_fx_rate"
  );

  assert.equal(formatInvoiceNumber(2026, 7), "INV-2026-0007");
  assert.equal(formatInvoiceNumber(2026, 12345), "INV-2026-12345");
});

test("computeInvoiceTotals: discount before tax, server verification, and default VAT label", () => {
  const res = computeInvoiceTotals({
    lineItems: [
      { id: "l1", description: "Brand site", quantityMilli: 1500, unitPriceMinor: 100_000 }, // 150,000
      { id: "l2", description: "SEO setup", quantityMilli: 1000, unitPriceMinor: 50_000 }, // 50,000
    ],
    discountMinor: 20_000, // taxable = 180,000
    taxRateBps: 750, // 7.5% VAT = 13,500
    fxSnapshot: {
      currency: "NGN",
      fxRateToNgn: 1,
      fxRateMicros: 1_000_000,
      fxRateSource: "manual_owner",
      fxRateAsOfDate: "2026-12-29",
    },
  });

  assert.equal(res.subtotalMinor, 200_000);
  assert.equal(res.taxMinor, 13_500);
  assert.equal(res.totalMinor, 193_500);
  assert.equal(res.bookingTotalNgnKobo, 193_500);
  assert.equal(res.taxLabel, "VAT");

  // Client lineTotalMinor mismatch -> 400
  expectAgencyError(
    () =>
      computeInvoiceTotals({
        lineItems: [
          { id: "l1", description: "X", quantityMilli: 1000, unitPriceMinor: 100, lineTotalMinor: 999 },
        ],
        discountMinor: 0,
        taxRateBps: 0,
        fxSnapshot: {
          currency: "NGN",
          fxRateToNgn: 1,
          fxRateMicros: 1_000_000,
          fxRateSource: "manual_owner",
          fxRateAsOfDate: "2026-12-29",
        },
      }),
    400,
    "line_total_mismatch"
  );

  // Discount > subtotal -> 400
  expectAgencyError(
    () =>
      computeInvoiceTotals({
        lineItems: [{ id: "l1", description: "X", quantityMilli: 1000, unitPriceMinor: 1000 }],
        discountMinor: 1001,
        taxRateBps: 0,
        fxSnapshot: {
          currency: "NGN",
          fxRateToNgn: 1,
          fxRateMicros: 1_000_000,
          fxRateSource: "manual_owner",
          fxRateAsOfDate: "2026-12-29",
        },
      }),
    400,
    "discount_exceeds_subtotal"
  );
});

// ============================================================================
// Settlement Status (`settled_by_credit` vs `paid`), Debit Reopen & Overdue
// ============================================================================

test("computeInvoiceBalanceAndStatus: separates settled_by_credit from paid and handles debit reopen", () => {
  // 100% credit note -> settled_by_credit (NOT paid!)
  const credited = computeInvoiceBalanceAndStatus({
    currentStatus: "issued",
    totalMinor: 100_000,
    netPaidInvoiceMinor: 0,
    creditAppliedMinor: 100_000,
    debitAppliedMinor: 0,
  });
  assert.equal(credited.balanceMinor, 0);
  assert.equal(credited.status, "settled_by_credit");

  // Partial cash + credit note settling remainder -> paid
  const hybrid = computeInvoiceBalanceAndStatus({
    currentStatus: "partially_paid",
    totalMinor: 100_000,
    netPaidInvoiceMinor: 40_000,
    creditAppliedMinor: 60_000,
    debitAppliedMinor: 0,
  });
  assert.equal(hybrid.balanceMinor, 0);
  assert.equal(hybrid.status, "paid");

  // Debit note reopens `paid` -> `partially_paid`
  const reopenedPaid = computeInvoiceBalanceAndStatus({
    currentStatus: "paid",
    totalMinor: 100_000,
    netPaidInvoiceMinor: 100_000,
    creditAppliedMinor: 0,
    debitAppliedMinor: 25_000,
  });
  assert.equal(reopenedPaid.balanceMinor, 25_000);
  assert.equal(reopenedPaid.status, "partially_paid");

  // Debit note reopens `settled_by_credit` -> `issued`
  const reopenedCredited = computeInvoiceBalanceAndStatus({
    currentStatus: "settled_by_credit",
    totalMinor: 100_000,
    netPaidInvoiceMinor: 0,
    creditAppliedMinor: 100_000,
    debitAppliedMinor: 25_000,
  });
  assert.equal(reopenedCredited.balanceMinor, 25_000);
  assert.equal(reopenedCredited.status, "issued");

  // Over-credit / negative balance -> 409
  expectAgencyError(
    () =>
      computeInvoiceBalanceAndStatus({
        currentStatus: "issued",
        totalMinor: 100_000,
        netPaidInvoiceMinor: 0,
        creditAppliedMinor: 100_001,
        debitAppliedMinor: 0,
      }),
    409,
    "negative_invoice_balance"
  );

  // Derived isOverdue never marks draft/paid/settled_by_credit/void overdue
  assert.equal(isInvoiceOverdue({ status: "issued", dueDate: "2026-12-28" }, "2026-12-29"), true);
  assert.equal(isInvoiceOverdue({ status: "partially_paid", dueDate: "2026-12-28" }, "2026-12-29"), true);
  assert.equal(isInvoiceOverdue({ status: "issued", dueDate: "2026-12-29" }, "2026-12-29"), false);
  assert.equal(isInvoiceOverdue({ status: "paid", dueDate: "2026-12-01" }, "2026-12-29"), false);
  assert.equal(isInvoiceOverdue({ status: "settled_by_credit", dueDate: "2026-12-01" }, "2026-12-29"), false);
  assert.equal(isInvoiceOverdue({ status: "draft", dueDate: "2026-12-01" }, "2026-12-29"), false);
  assert.equal(isInvoiceOverdue({ status: "void", dueDate: "2026-12-01" }, "2026-12-29"), false);
});

// ============================================================================
// Dual-Currency Payments, 3+ Partial Reversals, 3+ Partial Refunds & Mixed Rules
// ============================================================================

test("Dual-currency: 3 partial reversals with prime remainder reconcile to exact ZERO in both currencies", () => {
  // $100.00 (10_000 cents) booked at ₦1,500/$ (15_000_000 kobo), settled at ₦1,550/$ (15_500_000 kobo)
  const payCalc = computePaymentAmounts({
    invoiceCurrency: "USD",
    invoiceFxRateMicros: 1_500_000_000,
    invoiceAppliedMinor: 10_000,
    actualNgnKobo: 15_500_000,
  });
  assert.equal(payCalc.bookingValueCoveredNgnKobo, 15_000_000);
  assert.equal(payCalc.fxVarianceNgnKobo, 500_000);

  // Prime remainder split across 3 reversals: 3333 + 3333 + 3334 = 10000
  const orig = {
    type: "payment" as const,
    invoiceCurrency: "USD" as const,
    invoiceAppliedMinor: 10_000,
    actualNgnKobo: 15_500_001, // intentionally odd kobo to exercise remainder plug!
    bookingValueCoveredNgnKobo: 15_000_001,
    reversedAppliedMinor: 0,
    reversedNgnKobo: 0,
    reversedBookingNgnKobo: 0,
    refundedAppliedMinor: 0,
  };

  const r1 = computeReversalAmounts({ originalPayment: orig, reverseAppliedMinor: 3333 });
  assert.equal(r1.isFinalLeg, false);
  orig.reversedAppliedMinor += 3333;
  orig.reversedNgnKobo += r1.actualNgnKobo;
  orig.reversedBookingNgnKobo += r1.bookingValueCoveredNgnKobo;

  const r2 = computeReversalAmounts({ originalPayment: orig, reverseAppliedMinor: 3333 });
  assert.equal(r2.isFinalLeg, false);
  orig.reversedAppliedMinor += 3333;
  orig.reversedNgnKobo += r2.actualNgnKobo;
  orig.reversedBookingNgnKobo += r2.bookingValueCoveredNgnKobo;

  const r3 = computeReversalAmounts({ originalPayment: orig, reverseAppliedMinor: 3334 });
  assert.equal(r3.isFinalLeg, true);
  orig.reversedAppliedMinor += 3334;
  orig.reversedNgnKobo += r3.actualNgnKobo;
  orig.reversedBookingNgnKobo += r3.bookingValueCoveredNgnKobo;

  // Exact zero residual!
  assert.equal(orig.reversedAppliedMinor, orig.invoiceAppliedMinor);
  assert.equal(orig.reversedNgnKobo, orig.actualNgnKobo);
  assert.equal(orig.reversedBookingNgnKobo, orig.bookingValueCoveredNgnKobo);
});

test("Dual-currency: 3 partial refunds track actual bank debit & refund FX gain/loss accurately", () => {
  const orig = {
    type: "payment" as const,
    invoiceCurrency: "USD" as const,
    invoiceAppliedMinor: 10_000, // $100
    actualNgnKobo: 15_000_000, // ₦150,000 received originally
    bookingValueCoveredNgnKobo: 15_000_000,
    reversedAppliedMinor: 0,
    reversedNgnKobo: 0,
    reversedBookingNgnKobo: 0,
    refundedAppliedMinor: 0,
    refundedOriginalNgnShareKobo: 0,
    refundedBookingNgnKobo: 0,
  };

  // Refund 1: $30 refunded when bank debit is ₦48,000 (loss of -₦3,000)
  const f1 = computeRefundAmounts({ originalPayment: orig, refundAppliedMinor: 3_000, actualNgnKobo: 4_800_000 });
  assert.equal(f1.originalNgnShareKobo, 4_500_000);
  assert.equal(f1.refundFxGainLossNgnKobo, -300_000);
  orig.refundedAppliedMinor += 3_000;
  orig.refundedOriginalNgnShareKobo += f1.originalNgnShareKobo;
  orig.refundedBookingNgnKobo += f1.bookingValueCoveredNgnKobo;

  // Refund-first then reversal MUST be blocked with 409!
  expectAgencyError(
    () =>
      computeReversalAmounts({
        originalPayment: orig,
        reverseAppliedMinor: 1_000,
      }),
    409,
    "cannot_reverse_refunded_payment"
  );

  // Refund 2: $30 refunded at ₦43,000 (gain of +₦2,000)
  const f2 = computeRefundAmounts({ originalPayment: orig, refundAppliedMinor: 3_000, actualNgnKobo: 4_300_000 });
  assert.equal(f2.refundFxGainLossNgnKobo, 200_000);
  orig.refundedAppliedMinor += 3_000;
  orig.refundedOriginalNgnShareKobo += f2.originalNgnShareKobo;
  orig.refundedBookingNgnKobo += f2.bookingValueCoveredNgnKobo;

  // Refund 3 (final leg): $40 refunded at ₦60,000 (exact share ₦60,000 -> 0 G/L)
  const f3 = computeRefundAmounts({ originalPayment: orig, refundAppliedMinor: 4_000, actualNgnKobo: 6_000_000 });
  assert.equal(f3.isFinalLeg, true);
  assert.equal(f3.originalNgnShareKobo, 6_000_000);
  assert.equal(f3.refundFxGainLossNgnKobo, 0);
});

test("Dual-currency: reversal-first then refund reconciles remaining share with exact final-leg plug", () => {
  const orig = {
    type: "payment" as const,
    invoiceCurrency: "USD" as const,
    invoiceAppliedMinor: 10_000,
    actualNgnKobo: 15_000_000,
    bookingValueCoveredNgnKobo: 15_000_000,
    reversedAppliedMinor: 0,
    reversedNgnKobo: 0,
    reversedBookingNgnKobo: 0,
    refundedAppliedMinor: 0,
    refundedOriginalNgnShareKobo: 0,
    refundedBookingNgnKobo: 0,
  };

  // Reversal first: $40
  const r1 = computeReversalAmounts({ originalPayment: orig, reverseAppliedMinor: 4_000 });
  assert.equal(r1.actualNgnKobo, 6_000_000);
  orig.reversedAppliedMinor += 4_000;
  orig.reversedNgnKobo += r1.actualNgnKobo;
  orig.reversedBookingNgnKobo += r1.bookingValueCoveredNgnKobo;

  // Refund remaining $60 at actual bank debit ₦96,000 -> -₦6,000 FX loss
  const f1 = computeRefundAmounts({ originalPayment: orig, refundAppliedMinor: 6_000, actualNgnKobo: 9_600_000 });
  assert.equal(f1.isFinalLeg, true);
  assert.equal(f1.originalNgnShareKobo, 9_000_000);
  assert.equal(f1.refundFxGainLossNgnKobo, -600_000);

  // Over-refund -> 409
  orig.refundedAppliedMinor += 6_000;
  expectAgencyError(
    () => computeRefundAmounts({ originalPayment: orig, refundAppliedMinor: 1, actualNgnKobo: 1500 }),
    409,
    "refund_exceeds_payment"
  );
});

// ============================================================================
// Monthly Close Deterministic Snapshot & Signed Negative Month
// ============================================================================

test("aggregateMonthlyCloseSnapshot: deterministic checksum and supports signed negative net month", () => {
  const basePay = (id: string, type: AgencyPayment["type"], paymentDate: string, actualNgnKobo: number, fxVar: number): AgencyPayment => ({
    id,
    userId: "u1",
    invoiceId: "inv_1",
    opportunityId: "opp_1",
    type,
    status: "confirmed",
    invoiceCurrency: "NGN",
    invoiceAppliedMinor: actualNgnKobo,
    settlementCurrency: "NGN",
    settlementAmountMinor: actualNgnKobo,
    actualNgnKobo,
    bookingValueCoveredNgnKobo: actualNgnKobo,
    effectiveFxRateToNgn: 1,
    fxVarianceNgnKobo: type === "refund" ? 0 : fxVar,
    refundFxGainLossNgnKobo: type === "refund" ? fxVar : undefined,
    reversedAppliedMinor: 0,
    reversedNgnKobo: 0,
    reversedBookingNgnKobo: 0,
    refundedAppliedMinor: 0,
    refundedOriginalNgnShareKobo: 0,
    refundedBookingNgnKobo: 0,
    refundedActualNgnKobo: 0,
    paymentDate,
    method: "bank_transfer",
    reference: `ref_${id}`,
    recordedBy: "u1",
    recordedAt: "2026-12-01T10:00:00.000Z",
  });

  const pA = basePay("pay_a", "payment", "2026-11-05", 10_000_000, 0);
  const pB = basePay("ref_b", "refund", "2026-11-20", 15_000_000, -500_000);

  const snap1 = aggregateMonthlyCloseSnapshot({ payments: [pA, pB], targetNgnKobo: 200_000_000 });
  const snap2 = aggregateMonthlyCloseSnapshot({ payments: [pB, pA], targetNgnKobo: 200_000_000 });

  assert.equal(snap1.sha256Checksum, snap2.sha256Checksum);
  assert.equal(snap1.netCollectedNgnKobo, -5_000_000); // signed negative allowed!
  assert.equal(snap1.realizedFxGainLossNgnKobo, -500_000);
  assert.equal(snap1.targetAttainmentPct, -2.5);

  const zeroTarget = aggregateMonthlyCloseSnapshot({ payments: [pA], targetNgnKobo: 0 });
  assert.equal(zeroTarget.targetAttainmentPct, null);
});

// ============================================================================
// Execution Lease Fencing
// ============================================================================

test("Execution Lease Fencing: accepts valid active lease and rejects stale/expired/wrong-status claims", () => {
  const nowIso = "2026-12-29T12:00:00.000Z";
  const active = {
    status: "executing" as const,
    leaseId: "lease_uuid_1",
    fencingToken: 2,
    leaseExpiresAt: "2026-12-29T12:02:00.000Z",
  };

  assert.equal(isExecutionLeaseExpired(active, nowIso), false);
  assert.doesNotThrow(() =>
    assertValidActiveLease(active, { leaseId: "lease_uuid_1", fencingToken: 2 }, nowIso)
  );

  // Wrong leaseId -> 409 stale_lease_fenced
  expectAgencyError(
    () => assertValidActiveLease(active, { leaseId: "old_lease", fencingToken: 2 }, nowIso),
    409,
    "stale_lease_fenced"
  );
  // Stale fencingToken -> 409 stale_lease_fenced
  expectAgencyError(
    () => assertValidActiveLease(active, { leaseId: "lease_uuid_1", fencingToken: 1 }, nowIso),
    409,
    "stale_lease_fenced"
  );
  // Expired lease -> 409 stale_lease_fenced
  const expired = { ...active, leaseExpiresAt: "2026-12-29T11:59:59.000Z" };
  assert.equal(isExecutionLeaseExpired(expired, nowIso), true);
  expectAgencyError(
    () => assertValidActiveLease(expired, { leaseId: "lease_uuid_1", fencingToken: 2 }, nowIso),
    409,
    "stale_lease_fenced"
  );
  // Already swept to unknown_outcome -> 409 stale_lease_fenced
  expectAgencyError(
    () =>
      assertValidActiveLease(
        { ...active, status: "unknown_outcome" },
        { leaseId: "lease_uuid_1", fencingToken: 2 },
        nowIso
      ),
    409,
    "stale_lease_fenced"
  );
});

// ============================================================================
// Finance Schemas & Route Auth Guards
// ============================================================================

test("Phase 2 Schemas enforce strict bounds and note lengths", () => {
  assert.equal(MONTH_REGEX.test("2026-12"), true);
  assert.equal(MONTH_REGEX.test("2026-13"), false);
  assert.equal(VOID_REASON_BODY_SCHEMA.safeParse({ voidReason: "no" }).success, false);
  assert.equal(VOID_REASON_BODY_SCHEMA.safeParse({ voidReason: "Duplicate draft issued" }).success, true);
  assert.equal(
    EXECUTION_RECONCILE_BODY_SCHEMA.safeParse({
      resolution: "confirmed_sent",
      manualConfirmationNote: "short",
    }).success,
    false
  );
  assert.equal(
    CREATE_INVOICE_BODY_SCHEMA.safeParse({
      opportunityId: "opp_1",
      dueDate: "2027-01-15",
      lineItems: [{ id: "l1", description: "Work", quantityMilli: 1000, unitPriceMinor: 1000 }],
      fxSnapshot: {
        currency: "NGN",
        fxRateToNgn: 1,
        fxRateMicros: 1_000_000,
        fxRateSource: "manual_owner",
        fxRateAsOfDate: "2026-12-29",
      },
      userId: "spoofed_uid",
    }).success,
    false
  );
});

test("Phase 2 Owner routes reject unauthenticated (401), Demo Mode (401), and Ayo keys (403)", async () => {
  const calls = [
    ownerProposalsGet(new Request("https://personal-os.example/api/agency/proposals")),
    ownerProposalsPost(new Request("https://personal-os.example/api/agency/proposals", { method: "POST", body: "{}" })),
    ownerInvoicesGet(new Request("https://personal-os.example/api/agency/invoices")),
    ownerInvoicesPost(new Request("https://personal-os.example/api/agency/invoices", { method: "POST", body: "{}" })),
    ownerRevenueGet(new Request("https://personal-os.example/api/agency/revenue/summary")),
    ownerClosePost(
      new Request("https://personal-os.example/api/agency/revenue/months/2026-11/close", { method: "POST" }),
      { params: Promise.resolve({ yyyyMm: "2026-11" }) }
    ),
    ownerExecSweepPost(new Request("https://personal-os.example/api/agency/executions/sweep-expired", { method: "POST", body: "{}" })),
    ownerExecReconcilePost(
      new Request("https://personal-os.example/api/agency/executions/exec_1/reconcile", { method: "POST", body: "{}" }),
      { params: Promise.resolve({ id: "exec_1" }) }
    ),
  ];
  for (const res of await Promise.all(calls)) {
    assert.equal(res.status, 401);
  }

  // Demo mode blocked
  const demoRes = await ownerRevenueGet(
    new Request("https://personal-os.example/api/agency/revenue/summary", {
      headers: { "X-Demo-Mode": "true" },
    })
  );
  assert.equal(demoRes.status, 401);

  // Service identity blocked from owner financial routes
  const agentOnOwnerRes = await ownerClosePost(
    new Request("https://personal-os.example/api/agency/revenue/months/2026-11/close", {
      method: "POST",
      headers: { "X-Ayo-Key-Id": "hermes_coordinator_v1" },
    }),
    { params: Promise.resolve({ yyyyMm: "2026-11" }) }
  );
  assert.equal(agentOnOwnerRes.status, 403);
});

test("Phase 2 Agent routes fail closed (503) unconfigured, reject missing auth (401), and enforce scopes (403)", async () => {
  await withTempEnv(
    {
      AYO_API_KEY: undefined,
      AYO_API_KEY_PREVIOUS: undefined,
      AYO_SIGNING_SECRET: undefined,
      AYO_TARGET_USER_ID: undefined,
      AYO_ALLOWED_SCOPES: undefined,
      AYO_AUTH_DISABLED: "false",
    },
    async () => {
      assert.equal(
        (await agentRevenueGet(new Request("https://personal-os.example/api/ayo/v1/agency/revenue/summary"))).status,
        503
      );
    }
  );

  await withTempEnv(
    {
      AYO_API_KEY: TEST_KEY,
      AYO_SIGNING_SECRET: TEST_SECRET,
      AYO_TARGET_USER_ID: "owner_uid_p2",
      AYO_ALLOWED_SCOPES: "tasks:read",
      AYO_AUTH_DISABLED: "false",
    },
    async () => {
      const unauth = [
        agentProposalsGet(new Request("https://personal-os.example/api/ayo/v1/agency/proposals")),
        agentProposalsPost(new Request("https://personal-os.example/api/ayo/v1/agency/proposals", { method: "POST", body: "{}" })),
        agentExecutionsGet(new Request("https://personal-os.example/api/ayo/v1/agency/executions")),
        agentExecSweepPost(new Request("https://personal-os.example/api/ayo/v1/agency/executions/sweep-expired", { method: "POST", body: "{}" })),
        agentExecReportPost(
          new Request("https://personal-os.example/api/ayo/v1/agency/executions/exec_1/report", { method: "POST", body: "{}" }),
          { params: Promise.resolve({ id: "exec_1" }) }
        ),
        agentExecLateReceiptPost(
          new Request("https://personal-os.example/api/ayo/v1/agency/executions/exec_1/late-receipt", { method: "POST", body: "{}" }),
          { params: Promise.resolve({ id: "exec_1" }) }
        ),
        agentRevenueGet(new Request("https://personal-os.example/api/ayo/v1/agency/revenue/summary")),
      ];
      for (const res of await Promise.all(unauth)) {
        assert.equal(res.status, 401);
      }

      const scopeDenied = await agentRevenueGet(
        signedAgentReq("GET", "https://personal-os.example/api/ayo/v1/agency/revenue/summary")
      );
      assert.equal(scopeDenied.status, 403);
    }
  );
});

