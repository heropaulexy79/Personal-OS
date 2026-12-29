import crypto from "node:crypto";
import { getTodayInTimezone } from "@/lib/recurrence";
import { AgencyServiceError } from "@/server/services/agency-errors";
import type {
  AgencyInvoice,
  AgencyInvoiceLineItem,
  AgencyInvoiceStatus,
  AgencyMonthlyCloseSnapshot,
  AgencyPayment,
  CurrencyCode,
  FxSnapshot,
} from "@/types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/services/agency-money.ts must never be imported in browser code."
  );
}

/**
 * Canonical Agency CRM Money Engine (v1.3 §2–§5).
 * All calculations use BigInt half-up integer math in minor units (exponent 2).
 * Raw JS floating-point arithmetic is strictly forbidden for monetary totals.
 */

export const AGENCY_TIMEZONE = "Africa/Lagos";
export const SUPPORTED_CURRENCIES: ReadonlySet<string> = new Set(["NGN", "USD", "GBP"]);

export const MAX_QUANTITY_MILLI = 100_000_000; // 100,000.000 units
export const MAX_FX_RATE_MICROS = 10_000_000_000; // 10,000.000000 NGN per foreign unit
export const MAX_TAX_RATE_BPS = 5_000; // 50.00%

export const MAX_MINOR_BY_CURRENCY: Record<CurrencyCode, number> = {
  NGN: 100_000_000_000, // ₦1,000,000,000.00
  USD: 100_000_000, // $1,000,000.00
  GBP: 100_000_000, // £1,000,000.00
};

export function assertSupportedCurrency(currency: string): CurrencyCode {
  if (!SUPPORTED_CURRENCIES.has(currency)) {
    throw new AgencyServiceError(
      400,
      "unsupported_currency",
      `Unsupported currency "${currency}". Supported currencies: NGN, USD, GBP (exponent 2).`
    );
  }
  return currency as CurrencyCode;
}

const BIG_ZERO = BigInt(0);
const BIG_TWO = BigInt(2);
const BIG_THOUSAND = BigInt(1_000);
const BIG_TEN_THOUSAND = BigInt(10_000);
const BIG_MILLION = BigInt(1_000_000);

export function mulDivHalfUp(a: bigint, b: bigint, denom: bigint): bigint {
  if (a < BIG_ZERO || b < BIG_ZERO || denom <= BIG_ZERO) {
    throw new AgencyServiceError(
      400,
      "invalid_money_operands",
      "Monetary calculation received invalid negative or zero-divisor operands."
    );
  }
  return (a * b + denom / BIG_TWO) / denom;
}

export function toSafeInt(value: bigint, field: string): number {
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  if (value < -max || value > max) {
    throw new AgencyServiceError(
      400,
      "monetary_overflow",
      `${field} exceeds safe integer bounds.`
    );
  }
  return Number(value);
}

export function assertUnsignedMinorBound(
  value: number,
  currency: CurrencyCode,
  field: string,
  options?: { allowZero?: boolean }
): number {
  const allowZero = options?.allowZero ?? true;
  if (!Number.isInteger(value) || value < (allowZero ? 0 : 1)) {
    throw new AgencyServiceError(
      400,
      "invalid_monetary_amount",
      `${field} must be ${allowZero ? "a non-negative" : "a positive"} integer in minor units.`
    );
  }
  const max = MAX_MINOR_BY_CURRENCY[currency];
  if (value > max) {
    throw new AgencyServiceError(
      400,
      "monetary_overflow",
      `${field} (${value}) exceeds maximum permitted ${currency} minor-unit bound (${max}).`
    );
  }
  return value;
}

export function assertFxSnapshotValid(fx: FxSnapshot): FxSnapshot {
  const currency = assertSupportedCurrency(fx.currency);
  if (
    !Number.isInteger(fx.fxRateMicros) ||
    fx.fxRateMicros < 1 ||
    fx.fxRateMicros > MAX_FX_RATE_MICROS
  ) {
    throw new AgencyServiceError(
      400,
      "invalid_fx_rate",
      `fxRateMicros must be an integer between 1 and ${MAX_FX_RATE_MICROS}.`
    );
  }
  if (currency === "NGN" && fx.fxRateMicros !== 1_000_000) {
    throw new AgencyServiceError(
      400,
      "invalid_fx_rate",
      "NGN fxRateMicros must be exactly 1_000_000."
    );
  }
  const expectedRate = fx.fxRateMicros / 1_000_000;
  if (!Number.isFinite(fx.fxRateToNgn) || Math.abs(fx.fxRateToNgn - expectedRate) > 1e-6) {
    throw new AgencyServiceError(
      400,
      "invalid_fx_rate",
      `fxRateToNgn (${fx.fxRateToNgn}) must match fxRateMicros / 1_000_000 (${expectedRate}).`
    );
  }
  return {
    ...fx,
    currency,
    fxRateToNgn: expectedRate,
  };
}

export function convertMinorToNgnKobo(
  amountMinor: number,
  fxRateMicros: number,
  field = "ngnKobo"
): number {
  if (!Number.isInteger(amountMinor) || amountMinor < 0) {
    throw new AgencyServiceError(400, "invalid_monetary_amount", `${field} input must be >= 0.`);
  }
  if (!Number.isInteger(fxRateMicros) || fxRateMicros < 1 || fxRateMicros > MAX_FX_RATE_MICROS) {
    throw new AgencyServiceError(400, "invalid_fx_rate", "Invalid fxRateMicros.");
  }
  const ngn = mulDivHalfUp(BigInt(amountMinor), BigInt(fxRateMicros), BIG_MILLION);
  return toSafeInt(ngn, field);
}

/**
 * Computes and validates invoice / credit-note / debit-note line items and totals
 * using discount-before-tax BigInt half-up rounding (v1.3 §4.1).
 */
export function computeInvoiceTotals(params: {
  lineItems: Array<{
    id: string;
    description: string;
    quantityMilli: number;
    unitPriceMinor: number;
    lineTotalMinor?: number;
  }>;
  discountMinor: number;
  taxRateBps: number;
  taxLabel?: string;
  fxSnapshot: FxSnapshot;
}): {
  lineItems: AgencyInvoiceLineItem[];
  subtotalMinor: number;
  discountMinor: number;
  taxRateBps: number;
  taxLabel: string;
  taxMinor: number;
  totalMinor: number;
  bookingTotalNgnKobo: number;
  fxSnapshot: FxSnapshot;
} {
  const fx = assertFxSnapshotValid(params.fxSnapshot);
  if (!Array.isArray(params.lineItems) || params.lineItems.length === 0) {
    throw new AgencyServiceError(400, "empty_line_items", "At least one line item is required.");
  }
  if (
    !Number.isInteger(params.taxRateBps) ||
    params.taxRateBps < 0 ||
    params.taxRateBps > MAX_TAX_RATE_BPS
  ) {
    throw new AgencyServiceError(
      400,
      "invalid_tax_rate",
      `taxRateBps must be an integer between 0 and ${MAX_TAX_RATE_BPS}.`
    );
  }

  let subtotalBig = BIG_ZERO;
  const computedLines: AgencyInvoiceLineItem[] = params.lineItems.map((line, idx) => {
    if (
      !Number.isInteger(line.quantityMilli) ||
      line.quantityMilli < 1 ||
      line.quantityMilli > MAX_QUANTITY_MILLI
    ) {
      throw new AgencyServiceError(
        400,
        "invalid_quantity",
        `Line item ${idx + 1} quantityMilli must be between 1 and ${MAX_QUANTITY_MILLI}.`
      );
    }
    assertUnsignedMinorBound(line.unitPriceMinor, fx.currency, `lineItems[${idx}].unitPriceMinor`);
    const lineTotal = toSafeInt(
      mulDivHalfUp(BigInt(line.quantityMilli), BigInt(line.unitPriceMinor), BIG_THOUSAND),
      `lineItems[${idx}].lineTotalMinor`
    );
    assertUnsignedMinorBound(lineTotal, fx.currency, `lineItems[${idx}].lineTotalMinor`);
    if (line.lineTotalMinor !== undefined && line.lineTotalMinor !== lineTotal) {
      throw new AgencyServiceError(
        400,
        "line_total_mismatch",
        `Line item ${idx + 1} lineTotalMinor (${line.lineTotalMinor}) does not match server calculation (${lineTotal}).`
      );
    }
    subtotalBig += BigInt(lineTotal);
    return {
      id: line.id.trim(),
      description: line.description.trim(),
      quantityMilli: line.quantityMilli,
      unitPriceMinor: line.unitPriceMinor,
      lineTotalMinor: lineTotal,
    };
  });

  const subtotalMinor = toSafeInt(subtotalBig, "subtotalMinor");
  assertUnsignedMinorBound(subtotalMinor, fx.currency, "subtotalMinor");
  assertUnsignedMinorBound(params.discountMinor, fx.currency, "discountMinor");
  if (params.discountMinor > subtotalMinor) {
    throw new AgencyServiceError(
      400,
      "discount_exceeds_subtotal",
      "discountMinor cannot exceed subtotalMinor."
    );
  }

  const taxableMinor = subtotalMinor - params.discountMinor;
  const taxMinor = toSafeInt(
    mulDivHalfUp(BigInt(taxableMinor), BigInt(params.taxRateBps), BIG_TEN_THOUSAND),
    "taxMinor"
  );
  const totalMinor = toSafeInt(BigInt(taxableMinor) + BigInt(taxMinor), "totalMinor");
  assertUnsignedMinorBound(totalMinor, fx.currency, "totalMinor");

  const bookingTotalNgnKobo = convertMinorToNgnKobo(
    totalMinor,
    fx.fxRateMicros,
    "bookingTotalNgnKobo"
  );
  assertUnsignedMinorBound(bookingTotalNgnKobo, "NGN", "bookingTotalNgnKobo");

  const resolvedTaxLabel =
    params.taxLabel?.trim() || (params.taxRateBps > 0 ? "VAT" : "Tax");

  return {
    lineItems: computedLines,
    subtotalMinor,
    discountMinor: params.discountMinor,
    taxRateBps: params.taxRateBps,
    taxLabel: resolvedTaxLabel,
    taxMinor,
    totalMinor,
    bookingTotalNgnKobo,
    fxSnapshot: fx,
  };
}

/**
 * Recomputes invoice AR balance and persisted settlement status (v1.3 §4.2).
 * NEVER conflates `settled_by_credit` with `paid`.
 */
export function computeInvoiceBalanceAndStatus(params: {
  currentStatus: AgencyInvoiceStatus;
  totalMinor: number;
  netPaidInvoiceMinor: number;
  creditAppliedMinor: number;
  debitAppliedMinor: number;
}): { balanceMinor: number; status: AgencyInvoiceStatus } {
  const { currentStatus, totalMinor, netPaidInvoiceMinor, creditAppliedMinor, debitAppliedMinor } =
    params;

  if (currentStatus === "draft") {
    return { balanceMinor: totalMinor, status: "draft" };
  }
  if (currentStatus === "void") {
    return { balanceMinor: 0, status: "void" };
  }

  const balanceBig =
    BigInt(totalMinor) +
    BigInt(debitAppliedMinor) -
    BigInt(creditAppliedMinor) -
    BigInt(netPaidInvoiceMinor);
  const balanceMinor = toSafeInt(balanceBig, "balanceMinor");

  if (balanceMinor < 0) {
    throw new AgencyServiceError(
      409,
      "negative_invoice_balance",
      "Operation would result in a negative invoice balance."
    );
  }

  let status: AgencyInvoiceStatus;
  if (balanceMinor === 0) {
    if (netPaidInvoiceMinor > 0) {
      status = "paid";
    } else if (creditAppliedMinor > 0) {
      status = "settled_by_credit";
    } else {
      // Zero-total issued invoice
      status = "paid";
    }
  } else {
    status = netPaidInvoiceMinor > 0 ? "partially_paid" : "issued";
  }

  return { balanceMinor, status };
}

/**
 * Derived `isOverdue` flag (v1.3 §4.2) — ALWAYS computed at read time in Africa/Lagos,
 * NEVER persisted.
 */
export function isInvoiceOverdue(
  invoice: Pick<AgencyInvoice, "status" | "dueDate">,
  todayLagos = getTodayInTimezone(AGENCY_TIMEZONE)
): boolean {
  return (
    (invoice.status === "issued" || invoice.status === "partially_paid") &&
    invoice.dueDate < todayLagos
  );
}

/**
 * Dual-currency payment calculation (v1.3 §4.3).
 */
export function computePaymentAmounts(params: {
  invoiceCurrency: CurrencyCode;
  invoiceFxRateMicros: number;
  invoiceAppliedMinor: number;
  actualNgnKobo: number;
}): {
  bookingValueCoveredNgnKobo: number;
  fxVarianceNgnKobo: number;
  effectiveFxRateToNgn: number;
} {
  assertUnsignedMinorBound(params.invoiceAppliedMinor, params.invoiceCurrency, "invoiceAppliedMinor", {
    allowZero: false,
  });
  assertUnsignedMinorBound(params.actualNgnKobo, "NGN", "actualNgnKobo", {
    allowZero: false,
  });

  if (params.invoiceCurrency === "NGN" && params.actualNgnKobo !== params.invoiceAppliedMinor) {
    throw new AgencyServiceError(
      400,
      "ngn_amount_mismatch",
      "For NGN invoices, actualNgnKobo must equal invoiceAppliedMinor."
    );
  }

  const bookingValueCoveredNgnKobo = convertMinorToNgnKobo(
    params.invoiceAppliedMinor,
    params.invoiceFxRateMicros,
    "bookingValueCoveredNgnKobo"
  );
  const fxVarianceNgnKobo = toSafeInt(
    BigInt(params.actualNgnKobo) - BigInt(bookingValueCoveredNgnKobo),
    "fxVarianceNgnKobo"
  );
  const effectiveFxRateToNgn =
    params.invoiceCurrency === "NGN" ? 1 : Number((params.actualNgnKobo / params.invoiceAppliedMinor).toFixed(6));

  return {
    bookingValueCoveredNgnKobo,
    fxVarianceNgnKobo,
    effectiveFxRateToNgn,
  };
}

/**
 * Partial/full clerical reversal calculation with exact final-leg remainder plug (v1.3 §4.3).
 * Blocked (409) if ANY cash refund has already been issued against the original payment.
 */
export function computeReversalAmounts(params: {
  originalPayment: Pick<
    AgencyPayment,
    | "type"
    | "invoiceCurrency"
    | "invoiceAppliedMinor"
    | "actualNgnKobo"
    | "bookingValueCoveredNgnKobo"
    | "reversedAppliedMinor"
    | "reversedNgnKobo"
    | "reversedBookingNgnKobo"
    | "refundedAppliedMinor"
  >;
  reverseAppliedMinor: number;
}): {
  actualNgnKobo: number;
  bookingValueCoveredNgnKobo: number;
  fxVarianceNgnKobo: number;
  isFinalLeg: boolean;
} {
  const orig = params.originalPayment;
  if (orig.type !== "payment") {
    throw new AgencyServiceError(
      409,
      "cannot_reverse_non_payment",
      "Only confirmed payment records can be reversed."
    );
  }
  if (orig.refundedAppliedMinor > 0) {
    throw new AgencyServiceError(
      409,
      "cannot_reverse_refunded_payment",
      "Cannot reverse a payment that already has a cash refund recorded. Record another refund instead."
    );
  }

  assertUnsignedMinorBound(params.reverseAppliedMinor, orig.invoiceCurrency, "invoiceAppliedMinor", {
    allowZero: false,
  });

  const newTotalReversed = BigInt(orig.reversedAppliedMinor) + BigInt(params.reverseAppliedMinor);
  const origApplied = BigInt(orig.invoiceAppliedMinor);
  if (newTotalReversed > origApplied) {
    throw new AgencyServiceError(
      409,
      "reversal_exceeds_payment",
      "Cumulative reversal amount exceeds original payment invoiceAppliedMinor."
    );
  }

  const isFinalLeg = newTotalReversed === origApplied;
  const actualNgnBig = isFinalLeg
    ? BigInt(orig.actualNgnKobo) - BigInt(orig.reversedNgnKobo)
    : mulDivHalfUp(BigInt(orig.actualNgnKobo), BigInt(params.reverseAppliedMinor), origApplied);
  const bookingNgnBig = isFinalLeg
    ? BigInt(orig.bookingValueCoveredNgnKobo) - BigInt(orig.reversedBookingNgnKobo)
    : mulDivHalfUp(
        BigInt(orig.bookingValueCoveredNgnKobo),
        BigInt(params.reverseAppliedMinor),
        origApplied
      );

  const actualNgnKobo = toSafeInt(actualNgnBig, "reversal.actualNgnKobo");
  const bookingValueCoveredNgnKobo = toSafeInt(
    bookingNgnBig,
    "reversal.bookingValueCoveredNgnKobo"
  );
  // Signed reversal FX variance cancels original payment FX variance symmetrically
  const fxVarianceNgnKobo = toSafeInt(
    -(BigInt(actualNgnKobo) - BigInt(bookingValueCoveredNgnKobo)),
    "reversal.fxVarianceNgnKobo"
  );

  return {
    actualNgnKobo,
    bookingValueCoveredNgnKobo,
    fxVarianceNgnKobo,
    isFinalLeg,
  };
}

/**
 * Partial/full actual cash refund calculation (v1.3 §4.3).
 * Uses actual bank debit NGN on `paymentDate`, proportional original NGN share + booking value
 * (with exact final-leg plug across reversals + refunds).
 */
export function computeRefundAmounts(params: {
  originalPayment: Pick<
    AgencyPayment,
    | "type"
    | "invoiceCurrency"
    | "invoiceAppliedMinor"
    | "actualNgnKobo"
    | "bookingValueCoveredNgnKobo"
    | "reversedAppliedMinor"
    | "reversedNgnKobo"
    | "reversedBookingNgnKobo"
    | "refundedAppliedMinor"
    | "refundedOriginalNgnShareKobo"
    | "refundedBookingNgnKobo"
  >;
  refundAppliedMinor: number;
  actualNgnKobo: number;
}): {
  originalNgnShareKobo: number;
  bookingValueCoveredNgnKobo: number;
  refundFxGainLossNgnKobo: number;
  fxVarianceNgnKobo: number;
  effectiveFxRateToNgn: number;
  isFinalLeg: boolean;
} {
  const orig = params.originalPayment;
  if (orig.type !== "payment") {
    throw new AgencyServiceError(
      409,
      "cannot_refund_non_payment",
      "Only confirmed payment records can be refunded."
    );
  }

  assertUnsignedMinorBound(params.refundAppliedMinor, orig.invoiceCurrency, "invoiceAppliedMinor", {
    allowZero: false,
  });
  assertUnsignedMinorBound(params.actualNgnKobo, "NGN", "actualNgnKobo", {
    allowZero: false,
  });

  if (orig.invoiceCurrency === "NGN" && params.actualNgnKobo !== params.refundAppliedMinor) {
    throw new AgencyServiceError(
      400,
      "ngn_amount_mismatch",
      "For NGN invoices, refund actualNgnKobo must equal invoiceAppliedMinor."
    );
  }

  const origApplied = BigInt(orig.invoiceAppliedMinor);
  const newCumulative =
    BigInt(orig.reversedAppliedMinor) +
    BigInt(orig.refundedAppliedMinor) +
    BigInt(params.refundAppliedMinor);

  if (newCumulative > origApplied) {
    throw new AgencyServiceError(
      409,
      "refund_exceeds_payment",
      "Cumulative reversals and refunds exceed original payment invoiceAppliedMinor."
    );
  }

  const isFinalLeg = newCumulative === origApplied;
  const origNgnShareBig = isFinalLeg
    ? BigInt(orig.actualNgnKobo) -
      BigInt(orig.reversedNgnKobo) -
      BigInt(orig.refundedOriginalNgnShareKobo)
    : mulDivHalfUp(BigInt(orig.actualNgnKobo), BigInt(params.refundAppliedMinor), origApplied);
  const bookingNgnBig = isFinalLeg
    ? BigInt(orig.bookingValueCoveredNgnKobo) -
      BigInt(orig.reversedBookingNgnKobo) -
      BigInt(orig.refundedBookingNgnKobo)
    : mulDivHalfUp(
        BigInt(orig.bookingValueCoveredNgnKobo),
        BigInt(params.refundAppliedMinor),
        origApplied
      );

  const originalNgnShareKobo = toSafeInt(origNgnShareBig, "refund.originalNgnShareKobo");
  const bookingValueCoveredNgnKobo = toSafeInt(
    bookingNgnBig,
    "refund.bookingValueCoveredNgnKobo"
  );
  // Signed: positive if we paid back LESS NGN than we originally received (gain);
  // negative if we paid back MORE NGN (loss).
  const refundFxGainLossNgnKobo = toSafeInt(
    BigInt(originalNgnShareKobo) - BigInt(params.actualNgnKobo),
    "refund.refundFxGainLossNgnKobo"
  );
  const fxVarianceNgnKobo = refundFxGainLossNgnKobo;
  const effectiveFxRateToNgn =
    orig.invoiceCurrency === "NGN"
      ? 1
      : Number((params.actualNgnKobo / params.refundAppliedMinor).toFixed(6));

  return {
    originalNgnShareKobo,
    bookingValueCoveredNgnKobo,
    refundFxGainLossNgnKobo,
    fxVarianceNgnKobo,
    effectiveFxRateToNgn,
    isFinalLeg,
  };
}

/**
 * Deterministic cash-basis monthly aggregation and SHA-256 snapshot checksum (v1.3 §5 Step 2).
 * Payments MUST be passed deterministically (internally sorted by `paymentDate ASC, id ASC`).
 */
export function aggregateMonthlyCloseSnapshot(params: {
  payments: AgencyPayment[];
  targetNgnKobo: number;
}): AgencyMonthlyCloseSnapshot {
  const sorted = [...params.payments].sort((a, b) => {
    const dCmp = a.paymentDate.localeCompare(b.paymentDate);
    return dCmp !== 0 ? dCmp : a.id.localeCompare(b.id);
  });

  let grossBig = BIG_ZERO;
  let refundsBig = BIG_ZERO;
  let reversalsBig = BIG_ZERO;
  let fxBig = BIG_ZERO;
  let paymentCount = 0;
  let refundCount = 0;
  let reversalCount = 0;

  const digestRows: Array<[string, string, string, number, number]> = [];

  for (const p of sorted) {
    if (p.type === "payment") {
      grossBig += BigInt(p.actualNgnKobo);
      fxBig += BigInt(p.fxVarianceNgnKobo);
      paymentCount++;
    } else if (p.type === "refund") {
      refundsBig += BigInt(p.actualNgnKobo);
      fxBig += BigInt(p.refundFxGainLossNgnKobo ?? 0);
      refundCount++;
    } else if (p.type === "reversal") {
      reversalsBig += BigInt(p.actualNgnKobo);
      fxBig += BigInt(p.fxVarianceNgnKobo);
      reversalCount++;
    }
    digestRows.push([p.id, p.type, p.paymentDate, p.actualNgnKobo, p.invoiceAppliedMinor]);
  }

  const netBig = grossBig - refundsBig - reversalsBig;
  const grossCollectedNgnKobo = toSafeInt(grossBig, "grossCollectedNgnKobo");
  const refundsNgnKobo = toSafeInt(refundsBig, "refundsNgnKobo");
  const reversalsNgnKobo = toSafeInt(reversalsBig, "reversalsNgnKobo");
  const netCollectedNgnKobo = toSafeInt(netBig, "netCollectedNgnKobo"); // signed allowed
  const realizedFxGainLossNgnKobo = toSafeInt(fxBig, "realizedFxGainLossNgnKobo"); // signed allowed

  const targetAttainmentPct =
    params.targetNgnKobo > 0
      ? Number(((netCollectedNgnKobo / params.targetNgnKobo) * 100).toFixed(2))
      : null;

  const canonicalPayload = JSON.stringify({
    rows: digestRows,
    totals: {
      grossCollectedNgnKobo,
      refundsNgnKobo,
      reversalsNgnKobo,
      netCollectedNgnKobo,
      realizedFxGainLossNgnKobo,
      paymentCount,
      refundCount,
      reversalCount,
    },
  });
  const sha256Checksum = crypto.createHash("sha256").update(canonicalPayload, "utf8").digest("hex");

  return {
    grossCollectedNgnKobo,
    refundsNgnKobo,
    reversalsNgnKobo,
    netCollectedNgnKobo,
    targetNgnKobo: params.targetNgnKobo,
    targetAttainmentPct,
    paymentCount,
    refundCount,
    reversalCount,
    realizedFxGainLossNgnKobo,
    sha256Checksum,
  };
}

export function formatInvoiceNumber(year: number, seq: number): string {
  return `INV-${year}-${String(seq).padStart(4, "0")}`;
}

