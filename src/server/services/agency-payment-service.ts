import crypto from "node:crypto";
import { FieldValue, type Transaction } from "firebase-admin/firestore";
import { getTodayInTimezone } from "@/lib/recurrence";
import { getAdminDb } from "@/server/firebase-admin";
import {
  buildAuditLogRecord,
  writeAuditLogInTx,
} from "@/server/services/audit-service";
import {
  buildIdempotencyRecord,
  checkIdempotencyInTx,
  writeIdempotencyInTx,
  type IdempotencyCheckInput,
} from "@/server/services/idempotency";
import {
  AgencyServiceError,
  assertDocOwnedInTx,
  buildEntityId,
  stripUndefined,
} from "@/server/services/agency-errors";
import {
  AGENCY_TIMEZONE,
  aggregateMonthlyCloseSnapshot,
  computeInvoiceBalanceAndStatus,
  computePaymentAmounts,
  computeRefundAmounts,
  computeReversalAmounts,
  isInvoiceOverdue,
  toSafeInt,
} from "@/server/services/agency-money";
import {
  DEFAULT_MONTHLY_REVENUE_TARGET_NGN_KOBO,
  getAgencySettingsForUser,
} from "@/server/services/agency-settings-service";
import type {
  AgencyActivity,
  AgencyInvoice,
  AgencyMonthlyClose,
  AgencyPayment,
  CurrencyCode,
  PaymentRefRecord,
} from "@/types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/services/agency-payment-service.ts must never be imported in browser code."
  );
}

const CLOSING_LEASE_MS = 120_000;

function computePaymentRefDocId(userId: string, method: string, reference: string): string {
  const hash = crypto
    .createHash("sha256")
    .update(`${userId.trim()}\n${method.trim().toLowerCase()}\n${reference.trim().toLowerCase()}`, "utf8")
    .digest("hex")
    .slice(0, 32);
  return `pref_${hash}`;
}

/**
 * Closed-month write barrier (v1.3 §5.1).
 * MUST be called in the READ phase of every payment, reversal, and refund transaction.
 */
async function assertPeriodOpenInTx(
  tx: Transaction,
  db: FirebaseFirestore.Firestore,
  userId: string,
  paymentDate: string
): Promise<string> {
  const month = paymentDate.slice(0, 7);
  const closeRef = db.collection("agencyMonthlyCloses").doc(`${userId}_${month}`);
  const closeSnap = await tx.get(closeRef);
  if (closeSnap.exists) {
    const close = closeSnap.data() as AgencyMonthlyClose;
    if (close.status === "closing") {
      throw new AgencyServiceError(
        409,
        "period_closing_retry_later",
        `Reporting month ${month} is currently closing. Retry after the close completes.`
      );
    }
    if (close.status === "closed") {
      throw new AgencyServiceError(
        409,
        "period_closed",
        `Reporting month ${month} is permanently closed. Record this entry in the current open WAT month with effectiveDate="${paymentDate}".`
      );
    }
  }
  return month;
}

export interface RecordPaymentInput {
  invoiceAppliedMinor: number;
  actualNgnKobo: number;
  settlementCurrency?: CurrencyCode;
  settlementAmountMinor?: number;
  paymentDate: string;
  effectiveDate?: string;
  method: AgencyPayment["method"];
  reference: string;
  notes?: string;
}

export async function recordPaymentForUser(
  userId: string,
  invoiceId: string,
  input: RecordPaymentInput,
  meta: { requestId: string; idempotency?: IdempotencyCheckInput }
): Promise<{
  payment: AgencyPayment;
  invoice: AgencyInvoice;
  idempotentReplay: boolean;
}> {
  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const refDocId = computePaymentRefDocId(userId, input.method, input.reference);

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: "user",
      action: "agency.payment.record",
      resourceType: "agencyPayment",
      requestId: meta.requestId,
      channel: "web",
      status: "success",
      summary: `Recorded payment for invoice ${invoiceId} (${input.paymentDate})`,
      timestamp: nowIso,
    },
    { deterministic: true }
  );

  return db.runTransaction(async (tx) => {
    // 1. ALL READS FIRST
    const idem = meta.idempotency
      ? await checkIdempotencyInTx(tx, db, meta.idempotency)
      : null;
    if (idem?.hit) {
      const snap = idem.record.responseSnapshot as unknown as {
        payment: AgencyPayment;
        invoice: AgencyInvoice;
      };
      return { ...snap, idempotentReplay: true };
    }

    await assertPeriodOpenInTx(tx, db, userId, input.paymentDate);

    const inv = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyInvoices",
      invoiceId,
      userId,
      "invoice_not_found",
      "Invoice"
    )) as unknown as AgencyInvoice;

    const paymentRefSnap = await tx.get(db.collection("paymentRefs").doc(refDocId));
    if (paymentRefSnap.exists) {
      throw new AgencyServiceError(
        409,
        "duplicate_payment_reference",
        `A payment with method "${input.method}" and reference "${input.reference}" already exists.`
      );
    }

    if (inv.docKind !== "invoice") {
      throw new AgencyServiceError(
        409,
        "cannot_pay_adjustment_note",
        "Payments cannot be recorded directly against credit or debit notes."
      );
    }
    if (inv.status !== "issued" && inv.status !== "partially_paid") {
      throw new AgencyServiceError(
        409,
        "invalid_invoice_status",
        `Cannot record payment against invoice in "${inv.status}" status.`
      );
    }
    if (input.invoiceAppliedMinor > inv.balanceMinor) {
      throw new AgencyServiceError(
        409,
        "overpayment_not_allowed",
        `Payment amount (${input.invoiceAppliedMinor}) exceeds remaining invoice balance (${inv.balanceMinor}).`
      );
    }

    const amounts = computePaymentAmounts({
      invoiceCurrency: inv.fxSnapshot.currency,
      invoiceFxRateMicros: inv.fxSnapshot.fxRateMicros,
      invoiceAppliedMinor: input.invoiceAppliedMinor,
      actualNgnKobo: input.actualNgnKobo,
    });

    const newNetPaid = inv.netPaidInvoiceMinor + input.invoiceAppliedMinor;
    const newBookingCovered = toSafeInt(
      BigInt(inv.bookingValueCoveredNgnKobo) + BigInt(amounts.bookingValueCoveredNgnKobo),
      "bookingValueCoveredNgnKobo"
    );
    const newNetSettled = toSafeInt(
      BigInt(inv.netSettledNgnKobo) + BigInt(input.actualNgnKobo),
      "netSettledNgnKobo"
    );
    const newRealizedFx = toSafeInt(
      BigInt(newNetSettled) - BigInt(newBookingCovered),
      "realizedFxGainLossNgnKobo"
    );

    const { balanceMinor, status } = computeInvoiceBalanceAndStatus({
      currentStatus: inv.status,
      totalMinor: inv.totalMinor,
      netPaidInvoiceMinor: newNetPaid,
      creditAppliedMinor: inv.creditAppliedMinor,
      debitAppliedMinor: inv.debitAppliedMinor,
    });

    const paymentId = buildEntityId("pay");
    const payment: AgencyPayment = stripUndefined({
      id: paymentId,
      userId,
      invoiceId,
      opportunityId: inv.opportunityId,
      type: "payment",
      status: "confirmed",
      invoiceCurrency: inv.fxSnapshot.currency,
      invoiceAppliedMinor: input.invoiceAppliedMinor,
      settlementCurrency: input.settlementCurrency || "NGN",
      settlementAmountMinor: input.settlementAmountMinor || input.actualNgnKobo,
      actualNgnKobo: input.actualNgnKobo,
      bookingValueCoveredNgnKobo: amounts.bookingValueCoveredNgnKobo,
      effectiveFxRateToNgn: amounts.effectiveFxRateToNgn,
      fxVarianceNgnKobo: amounts.fxVarianceNgnKobo,
      reversedAppliedMinor: 0,
      reversedNgnKobo: 0,
      reversedBookingNgnKobo: 0,
      refundedAppliedMinor: 0,
      refundedOriginalNgnShareKobo: 0,
      refundedBookingNgnKobo: 0,
      refundedActualNgnKobo: 0,
      paymentDate: input.paymentDate,
      effectiveDate: input.effectiveDate,
      method: input.method,
      reference: input.reference.trim(),
      notes: input.notes?.trim(),
      recordedBy: userId,
      recordedAt: nowIso,
    });

    const updatedInvoice: AgencyInvoice = stripUndefined({
      ...inv,
      netPaidInvoiceMinor: newNetPaid,
      balanceMinor,
      status,
      bookingValueCoveredNgnKobo: newBookingCovered,
      netSettledNgnKobo: newNetSettled,
      realizedFxGainLossNgnKobo: newRealizedFx,
      updatedAt: nowIso,
    });

    const paymentRefDoc: PaymentRefRecord = {
      id: refDocId,
      userId,
      paymentId,
      createdAt: nowIso,
    };

    // 2. WRITES
    tx.create(db.collection("paymentRefs").doc(refDocId), paymentRefDoc);
    tx.create(db.collection("agencyPayments").doc(paymentId), payment);
    tx.set(db.collection("agencyInvoices").doc(invoiceId), updatedInvoice);

    const activity: AgencyActivity = {
      id: buildEntityId("act"),
      userId,
      opportunityId: inv.opportunityId,
      type: "payment_recorded",
      direction: "inbound",
      channel: "web",
      summary: `Payment recorded against ${inv.invoiceNumber}: ₦${(input.actualNgnKobo / 100).toLocaleString("en-NG")} (${status})`,
      metadata: {
        invoiceId,
        paymentId,
        actualNgnKobo: input.actualNgnKobo,
        invoiceAppliedMinor: input.invoiceAppliedMinor,
        paymentDate: input.paymentDate,
      },
      occurredAt: nowIso,
      actor: "user",
      requestId: meta.requestId,
      createdAt: nowIso,
    };
    tx.create(db.collection("agencyActivities").doc(activity.id), activity);
    writeAuditLogInTx(tx, db, { ...preLog, resourceId: paymentId });

    if (meta.idempotency && idem && !idem.hit) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: paymentId,
          responseStatus: 201,
          responseSnapshot: { payment, invoice: updatedInvoice },
          now,
        })
      );
    }

    return { payment, invoice: updatedInvoice, idempotentReplay: false };
  });
}

export interface ReversePaymentInput {
  invoiceAppliedMinor: number;
  paymentDate: string;
  effectiveDate?: string;
  reference: string;
  notes: string;
}

export async function reversePaymentForUser(
  userId: string,
  originalPaymentId: string,
  input: ReversePaymentInput,
  meta: { requestId: string; idempotency?: IdempotencyCheckInput }
): Promise<{
  reversal: AgencyPayment;
  originalPayment: AgencyPayment;
  invoice: AgencyInvoice;
  idempotentReplay: boolean;
}> {
  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();

  const previewSnap = await db.collection("agencyPayments").doc(originalPaymentId).get();
  if (!previewSnap.exists || (previewSnap.data() as AgencyPayment).userId !== userId) {
    throw new AgencyServiceError(404, "payment_not_found", "Payment not found.");
  }
  const invoiceId = (previewSnap.data() as AgencyPayment).invoiceId;

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: "user",
      action: "agency.payment.reverse",
      resourceType: "agencyPayment",
      requestId: meta.requestId,
      channel: "web",
      status: "success",
      summary: `Reversed payment ${originalPaymentId} (${input.paymentDate})`,
      timestamp: nowIso,
    },
    { deterministic: true }
  );

  return db.runTransaction(async (tx) => {
    const idem = meta.idempotency
      ? await checkIdempotencyInTx(tx, db, meta.idempotency)
      : null;
    if (idem?.hit) {
      const snap = idem.record.responseSnapshot as unknown as {
        reversal: AgencyPayment;
        originalPayment: AgencyPayment;
        invoice: AgencyInvoice;
      };
      return { ...snap, idempotentReplay: true };
    }

    await assertPeriodOpenInTx(tx, db, userId, input.paymentDate);

    const orig = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyPayments",
      originalPaymentId,
      userId,
      "payment_not_found",
      "Payment"
    )) as unknown as AgencyPayment;

    const inv = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyInvoices",
      invoiceId,
      userId,
      "invoice_not_found",
      "Invoice"
    )) as unknown as AgencyInvoice;

    const revAmounts = computeReversalAmounts({
      originalPayment: orig,
      reverseAppliedMinor: input.invoiceAppliedMinor,
    });

    const newNetPaid = inv.netPaidInvoiceMinor - input.invoiceAppliedMinor;
    const newBookingCovered = toSafeInt(
      BigInt(inv.bookingValueCoveredNgnKobo) - BigInt(revAmounts.bookingValueCoveredNgnKobo),
      "bookingValueCoveredNgnKobo"
    );
    const newNetSettled = toSafeInt(
      BigInt(inv.netSettledNgnKobo) - BigInt(revAmounts.actualNgnKobo),
      "netSettledNgnKobo"
    );
    const newRealizedFx = toSafeInt(
      BigInt(newNetSettled) - BigInt(newBookingCovered),
      "realizedFxGainLossNgnKobo"
    );

    const { balanceMinor, status } = computeInvoiceBalanceAndStatus({
      currentStatus: inv.status,
      totalMinor: inv.totalMinor,
      netPaidInvoiceMinor: newNetPaid,
      creditAppliedMinor: inv.creditAppliedMinor,
      debitAppliedMinor: inv.debitAppliedMinor,
    });

    const reversalId = buildEntityId("rev");
    const reversal: AgencyPayment = stripUndefined({
      id: reversalId,
      userId,
      invoiceId,
      opportunityId: orig.opportunityId,
      type: "reversal",
      reversesPaymentId: originalPaymentId,
      status: "confirmed",
      invoiceCurrency: orig.invoiceCurrency,
      invoiceAppliedMinor: input.invoiceAppliedMinor,
      settlementCurrency: orig.settlementCurrency,
      settlementAmountMinor: revAmounts.actualNgnKobo,
      actualNgnKobo: revAmounts.actualNgnKobo,
      bookingValueCoveredNgnKobo: revAmounts.bookingValueCoveredNgnKobo,
      effectiveFxRateToNgn: orig.effectiveFxRateToNgn,
      fxVarianceNgnKobo: revAmounts.fxVarianceNgnKobo,
      reversedAppliedMinor: 0,
      reversedNgnKobo: 0,
      reversedBookingNgnKobo: 0,
      refundedAppliedMinor: 0,
      refundedOriginalNgnShareKobo: 0,
      refundedBookingNgnKobo: 0,
      refundedActualNgnKobo: 0,
      paymentDate: input.paymentDate,
      effectiveDate: input.effectiveDate,
      method: orig.method,
      reference: input.reference.trim(),
      notes: input.notes.trim(),
      recordedBy: userId,
      recordedAt: nowIso,
    });

    const updatedOriginal: AgencyPayment = {
      ...orig,
      reversedAppliedMinor: orig.reversedAppliedMinor + input.invoiceAppliedMinor,
      reversedNgnKobo: orig.reversedNgnKobo + revAmounts.actualNgnKobo,
      reversedBookingNgnKobo: orig.reversedBookingNgnKobo + revAmounts.bookingValueCoveredNgnKobo,
    };

    const updatedInvoice: AgencyInvoice = stripUndefined({
      ...inv,
      netPaidInvoiceMinor: newNetPaid,
      balanceMinor,
      status,
      bookingValueCoveredNgnKobo: newBookingCovered,
      netSettledNgnKobo: newNetSettled,
      realizedFxGainLossNgnKobo: newRealizedFx,
      updatedAt: nowIso,
    });

    tx.create(db.collection("agencyPayments").doc(reversalId), reversal);
    tx.set(db.collection("agencyPayments").doc(originalPaymentId), updatedOriginal);
    tx.set(db.collection("agencyInvoices").doc(invoiceId), updatedInvoice);

    const activity: AgencyActivity = {
      id: buildEntityId("act"),
      userId,
      opportunityId: orig.opportunityId,
      type: "payment_reversed",
      direction: "internal",
      channel: "web",
      summary: `Reversed payment ${originalPaymentId} (${revAmounts.isFinalLeg ? "final leg" : "partial"}): ${input.notes.trim()}`,
      metadata: {
        invoiceId,
        originalPaymentId,
        reversalId,
        actualNgnKobo: revAmounts.actualNgnKobo,
        isFinalLeg: revAmounts.isFinalLeg,
      },
      occurredAt: nowIso,
      actor: "user",
      requestId: meta.requestId,
      createdAt: nowIso,
    };
    tx.create(db.collection("agencyActivities").doc(activity.id), activity);
    writeAuditLogInTx(tx, db, { ...preLog, resourceId: reversalId });

    if (meta.idempotency && idem && !idem.hit) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: reversalId,
          responseStatus: 201,
          responseSnapshot: {
            reversal,
            originalPayment: updatedOriginal,
            invoice: updatedInvoice,
          },
          now,
        })
      );
    }

    return {
      reversal,
      originalPayment: updatedOriginal,
      invoice: updatedInvoice,
      idempotentReplay: false,
    };
  });
}

export interface RefundPaymentInput {
  invoiceAppliedMinor: number;
  actualNgnKobo: number;
  paymentDate: string;
  effectiveDate?: string;
  method?: AgencyPayment["method"];
  reference: string;
  notes: string;
}

export async function refundPaymentForUser(
  userId: string,
  originalPaymentId: string,
  input: RefundPaymentInput,
  meta: { requestId: string; idempotency?: IdempotencyCheckInput }
): Promise<{
  refund: AgencyPayment;
  originalPayment: AgencyPayment;
  invoice: AgencyInvoice;
  idempotentReplay: boolean;
}> {
  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();

  const previewSnap = await db.collection("agencyPayments").doc(originalPaymentId).get();
  if (!previewSnap.exists || (previewSnap.data() as AgencyPayment).userId !== userId) {
    throw new AgencyServiceError(404, "payment_not_found", "Payment not found.");
  }
  const invoiceId = (previewSnap.data() as AgencyPayment).invoiceId;

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: "user",
      action: "agency.payment.refund",
      resourceType: "agencyPayment",
      requestId: meta.requestId,
      channel: "web",
      status: "success",
      summary: `Refunded payment ${originalPaymentId} (${input.paymentDate})`,
      timestamp: nowIso,
    },
    { deterministic: true }
  );

  return db.runTransaction(async (tx) => {
    const idem = meta.idempotency
      ? await checkIdempotencyInTx(tx, db, meta.idempotency)
      : null;
    if (idem?.hit) {
      const snap = idem.record.responseSnapshot as unknown as {
        refund: AgencyPayment;
        originalPayment: AgencyPayment;
        invoice: AgencyInvoice;
      };
      return { ...snap, idempotentReplay: true };
    }

    await assertPeriodOpenInTx(tx, db, userId, input.paymentDate);

    const orig = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyPayments",
      originalPaymentId,
      userId,
      "payment_not_found",
      "Payment"
    )) as unknown as AgencyPayment;

    const inv = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyInvoices",
      invoiceId,
      userId,
      "invoice_not_found",
      "Invoice"
    )) as unknown as AgencyInvoice;

    const refAmounts = computeRefundAmounts({
      originalPayment: orig,
      refundAppliedMinor: input.invoiceAppliedMinor,
      actualNgnKobo: input.actualNgnKobo,
    });

    const newNetPaid = inv.netPaidInvoiceMinor - input.invoiceAppliedMinor;
    const newBookingCovered = toSafeInt(
      BigInt(inv.bookingValueCoveredNgnKobo) - BigInt(refAmounts.bookingValueCoveredNgnKobo),
      "bookingValueCoveredNgnKobo"
    );
    const newNetSettled = toSafeInt(
      BigInt(inv.netSettledNgnKobo) - BigInt(input.actualNgnKobo),
      "netSettledNgnKobo"
    );
    const newRealizedFx = toSafeInt(
      BigInt(newNetSettled) - BigInt(newBookingCovered),
      "realizedFxGainLossNgnKobo"
    );

    const { balanceMinor, status } = computeInvoiceBalanceAndStatus({
      currentStatus: inv.status,
      totalMinor: inv.totalMinor,
      netPaidInvoiceMinor: newNetPaid,
      creditAppliedMinor: inv.creditAppliedMinor,
      debitAppliedMinor: inv.debitAppliedMinor,
    });

    const refundId = buildEntityId("ref");
    const refund: AgencyPayment = stripUndefined({
      id: refundId,
      userId,
      invoiceId,
      opportunityId: orig.opportunityId,
      type: "refund",
      reversesPaymentId: originalPaymentId,
      status: "confirmed",
      invoiceCurrency: orig.invoiceCurrency,
      invoiceAppliedMinor: input.invoiceAppliedMinor,
      settlementCurrency: "NGN",
      settlementAmountMinor: input.actualNgnKobo,
      actualNgnKobo: input.actualNgnKobo,
      bookingValueCoveredNgnKobo: refAmounts.bookingValueCoveredNgnKobo,
      effectiveFxRateToNgn: refAmounts.effectiveFxRateToNgn,
      fxVarianceNgnKobo: refAmounts.fxVarianceNgnKobo,
      originalNgnShareKobo: refAmounts.originalNgnShareKobo,
      refundFxGainLossNgnKobo: refAmounts.refundFxGainLossNgnKobo,
      reversedAppliedMinor: 0,
      reversedNgnKobo: 0,
      reversedBookingNgnKobo: 0,
      refundedAppliedMinor: 0,
      refundedOriginalNgnShareKobo: 0,
      refundedBookingNgnKobo: 0,
      refundedActualNgnKobo: 0,
      paymentDate: input.paymentDate,
      effectiveDate: input.effectiveDate,
      method: input.method || "bank_transfer",
      reference: input.reference.trim(),
      notes: input.notes.trim(),
      recordedBy: userId,
      recordedAt: nowIso,
    });

    const updatedOriginal: AgencyPayment = {
      ...orig,
      refundedAppliedMinor: orig.refundedAppliedMinor + input.invoiceAppliedMinor,
      refundedOriginalNgnShareKobo: orig.refundedOriginalNgnShareKobo + refAmounts.originalNgnShareKobo,
      refundedBookingNgnKobo: orig.refundedBookingNgnKobo + refAmounts.bookingValueCoveredNgnKobo,
      refundedActualNgnKobo: orig.refundedActualNgnKobo + input.actualNgnKobo,
    };

    const updatedInvoice: AgencyInvoice = stripUndefined({
      ...inv,
      netPaidInvoiceMinor: newNetPaid,
      balanceMinor,
      status,
      bookingValueCoveredNgnKobo: newBookingCovered,
      netSettledNgnKobo: newNetSettled,
      realizedFxGainLossNgnKobo: newRealizedFx,
      updatedAt: nowIso,
    });

    tx.create(db.collection("agencyPayments").doc(refundId), refund);
    tx.set(db.collection("agencyPayments").doc(originalPaymentId), updatedOriginal);
    tx.set(db.collection("agencyInvoices").doc(invoiceId), updatedInvoice);

    const activity: AgencyActivity = {
      id: buildEntityId("act"),
      userId,
      opportunityId: orig.opportunityId,
      type: "refund_recorded",
      direction: "outbound",
      channel: "web",
      summary: `Refund recorded on payment ${originalPaymentId}: ₦${(input.actualNgnKobo / 100).toLocaleString("en-NG")} (FX G/L: ${refAmounts.refundFxGainLossNgnKobo} kobo)`,
      metadata: {
        invoiceId,
        originalPaymentId,
        refundId,
        actualNgnKobo: input.actualNgnKobo,
        refundFxGainLossNgnKobo: refAmounts.refundFxGainLossNgnKobo,
        isFinalLeg: refAmounts.isFinalLeg,
      },
      occurredAt: nowIso,
      actor: "user",
      requestId: meta.requestId,
      createdAt: nowIso,
    };
    tx.create(db.collection("agencyActivities").doc(activity.id), activity);
    writeAuditLogInTx(tx, db, { ...preLog, resourceId: refundId });

    if (meta.idempotency && idem && !idem.hit) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: refundId,
          responseStatus: 201,
          responseSnapshot: {
            refund,
            originalPayment: updatedOriginal,
            invoice: updatedInvoice,
          },
          now,
        })
      );
    }

    return {
      refund,
      originalPayment: updatedOriginal,
      invoice: updatedInvoice,
      idempotentReplay: false,
    };
  });
}

export async function listAgencyPaymentsForUser(
  userId: string,
  filters: { invoiceId?: string; month?: string; limit?: number } = {}
): Promise<{ payments: AgencyPayment[] }> {
  const db = getAdminDb();
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);

  let snap: FirebaseFirestore.QuerySnapshot;
  if (filters.invoiceId) {
    snap = await db
      .collection("agencyPayments")
      .where("userId", "==", userId)
      .where("invoiceId", "==", filters.invoiceId)
      .limit(limit)
      .get();
  } else if (filters.month) {
    snap = await db
      .collection("agencyPayments")
      .where("userId", "==", userId)
      .where("paymentDate", ">=", `${filters.month}-01`)
      .where("paymentDate", "<=", `${filters.month}-31`)
      .orderBy("paymentDate", "desc")
      .limit(limit)
      .get();
  } else {
    snap = await db
      .collection("agencyPayments")
      .where("userId", "==", userId)
      .orderBy("paymentDate", "desc")
      .limit(limit)
      .get();
  }

  const payments = snap.docs
    .map((d) => ({ ...(d.data() as AgencyPayment), id: d.id }))
    .sort((a, b) => b.paymentDate.localeCompare(a.paymentDate) || b.id.localeCompare(a.id));
  return { payments };
}

// ============================================================================
// Two-Phase Closed-Month Protocol (v1.3 §5)
// ============================================================================

export async function closeRevenueMonthForUser(
  userId: string,
  yyyyMm: string,
  meta: { requestId: string }
): Promise<{ close: AgencyMonthlyClose; alreadyClosed: boolean }> {
  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const currentMonthLagos = getTodayInTimezone(AGENCY_TIMEZONE, now).slice(0, 7);

  if (yyyyMm >= currentMonthLagos) {
    throw new AgencyServiceError(
      400,
      "cannot_close_open_month",
      `Month ${yyyyMm} cannot be closed yet (current WAT month is ${currentMonthLagos}).`
    );
  }

  const closeRef = db.collection("agencyMonthlyCloses").doc(`${userId}_${yyyyMm}`);
  const runId = crypto.randomUUID();
  const leaseExpiresAt = new Date(now.getTime() + CLOSING_LEASE_MS).toISOString();

  // Step 1 — Establish barrier (Tx 1)
  const step1 = await db.runTransaction(async (tx) => {
    const snap = await tx.get(closeRef);
    if (snap.exists) {
      const existing = snap.data() as AgencyMonthlyClose;
      if (existing.status === "closed") {
        return { alreadyClosed: true as const, close: existing };
      }
      if (
        existing.status === "closing" &&
        existing.closingLeaseExpiresAt &&
        existing.closingLeaseExpiresAt > nowIso
      ) {
        throw new AgencyServiceError(
          409,
          "close_in_progress",
          `Month ${yyyyMm} is already being closed by another process.`
        );
      }
    }

    const barrier: AgencyMonthlyClose = {
      id: `${userId}_${yyyyMm}`,
      userId,
      month: yyyyMm,
      status: "closing",
      closingRunId: runId,
      closingStartedAt: nowIso,
      closingLeaseExpiresAt: leaseExpiresAt,
      closedBy: userId,
      updatedAt: nowIso,
    };
    tx.set(closeRef, barrier);
    return { alreadyClosed: false as const, close: barrier };
  });

  if (step1.alreadyClosed) {
    return { close: step1.close, alreadyClosed: true };
  }

  // Step 2 — Deterministic non-tx snapshot aggregation ordered (paymentDate ASC, id ASC)
  const settings = await getAgencySettingsForUser(userId);
  const paySnap = await db
    .collection("agencyPayments")
    .where("userId", "==", userId)
    .where("paymentDate", ">=", `${yyyyMm}-01`)
    .where("paymentDate", "<=", `${yyyyMm}-31`)
    .orderBy("paymentDate", "asc")
    .get();

  const payments = paySnap.docs.map((d) => ({ ...(d.data() as AgencyPayment), id: d.id }));
  const snapshot = aggregateMonthlyCloseSnapshot({
    payments,
    targetNgnKobo: settings.monthlyRevenueTargetNgnKobo || DEFAULT_MONTHLY_REVENUE_TARGET_NGN_KOBO,
  });

  // Step 3 — Commit final immutable snapshot (Tx 2)
  const finalizedIso = new Date().toISOString();
  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: "user",
      action: "agency.month.closed",
      resourceType: "agencyMonthlyClose",
      resourceId: `${userId}_${yyyyMm}`,
      requestId: meta.requestId,
      channel: "web",
      status: "success",
      summary: `Closed month ${yyyyMm} (netCollectedNgnKobo=${snapshot.netCollectedNgnKobo}, checksum=${snapshot.sha256Checksum.slice(0, 12)})`,
      timestamp: finalizedIso,
    },
    { id: `log_close_${userId}_${yyyyMm}_${runId}` }
  );

  const finalized = await db.runTransaction(async (tx) => {
    const snap = await tx.get(closeRef);
    if (!snap.exists) {
      throw new AgencyServiceError(409, "close_barrier_missing", "Month-close barrier vanished.");
    }
    const cur = snap.data() as AgencyMonthlyClose;
    if (cur.status !== "closing" || cur.closingRunId !== runId) {
      throw new AgencyServiceError(
        409,
        "close_run_superseded",
        "Another close/abort operation superseded this run."
      );
    }

    const finalDoc: AgencyMonthlyClose = {
      id: `${userId}_${yyyyMm}`,
      userId,
      month: yyyyMm,
      status: "closed",
      closedAt: finalizedIso,
      closedBy: userId,
      snapshot,
      updatedAt: finalizedIso,
    };
    tx.set(closeRef, {
      ...finalDoc,
      closingRunId: FieldValue.delete(),
      closingStartedAt: FieldValue.delete(),
      closingLeaseExpiresAt: FieldValue.delete(),
    });
    writeAuditLogInTx(tx, db, preLog);
    return finalDoc;
  });

  return { close: finalized, alreadyClosed: false };
}

export async function abortMonthCloseForUser(
  userId: string,
  yyyyMm: string,
  meta: { requestId: string }
): Promise<{ close: AgencyMonthlyClose }> {
  const db = getAdminDb();
  const nowIso = new Date().toISOString();
  const closeRef = db.collection("agencyMonthlyCloses").doc(`${userId}_${yyyyMm}`);

  const preLog = buildAuditLogRecord({
    userId,
    actor: "user",
    action: "agency.month.abort_close",
    resourceType: "agencyMonthlyClose",
    resourceId: `${userId}_${yyyyMm}`,
    requestId: meta.requestId,
    channel: "web",
    status: "success",
    summary: `Aborted stuck month-close barrier for ${yyyyMm}`,
  });

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(closeRef);
    if (!snap.exists) {
      throw new AgencyServiceError(404, "month_close_not_found", `No close record for ${yyyyMm}.`);
    }
    const cur = snap.data() as AgencyMonthlyClose;
    if (cur.status === "closed") {
      throw new AgencyServiceError(
        409,
        "month_already_closed",
        `Month ${yyyyMm} is already permanently closed and cannot be reopened.`
      );
    }

    const updated: AgencyMonthlyClose = {
      id: cur.id,
      userId,
      month: yyyyMm,
      status: "open",
      updatedAt: nowIso,
    };
    tx.set(closeRef, {
      ...updated,
      closingRunId: FieldValue.delete(),
      closingStartedAt: FieldValue.delete(),
      closingLeaseExpiresAt: FieldValue.delete(),
    });
    writeAuditLogInTx(tx, db, preLog);
    return { close: updated };
  });
}

// ============================================================================
// Pure Read-Only WAT Cash-Basis Revenue Summary (v1.3 §4.2)
// ============================================================================

export async function getAgencyRevenueSummaryForUser(
  userId: string,
  month?: string
) {
  const db = getAdminDb();
  const todayLagos = getTodayInTimezone(AGENCY_TIMEZONE);
  const targetMonth = month || todayLagos.slice(0, 7);

  const [settings, closeSnap, paySnap, invSnap] = await Promise.all([
    getAgencySettingsForUser(userId),
    db.collection("agencyMonthlyCloses").doc(`${userId}_${targetMonth}`).get(),
    db
      .collection("agencyPayments")
      .where("userId", "==", userId)
      .where("paymentDate", ">=", `${targetMonth}-01`)
      .where("paymentDate", "<=", `${targetMonth}-31`)
      .orderBy("paymentDate", "asc")
      .get(),
    db
      .collection("agencyInvoices")
      .where("userId", "==", userId)
      .limit(200)
      .get(),
  ]);

  const closeData = closeSnap.exists ? (closeSnap.data() as AgencyMonthlyClose) : null;
  const monthStatus: AgencyMonthlyClose["status"] = closeData?.status || "open";
  const targetNgnKobo =
    settings.monthlyRevenueTargetNgnKobo || DEFAULT_MONTHLY_REVENUE_TARGET_NGN_KOBO;

  // Use immutable persisted snapshot for closed months; compute live otherwise
  const snapshot =
    monthStatus === "closed" && closeData?.snapshot
      ? closeData.snapshot
      : aggregateMonthlyCloseSnapshot({
          payments: paySnap.docs.map((d) => ({ ...(d.data() as AgencyPayment), id: d.id })),
          targetNgnKobo,
        });

  let outstandingArBookingNgnKobo = BigInt(0);
  let overdueArBookingNgnKobo = BigInt(0);
  let overdueInvoiceCount = 0;
  let openInvoiceCount = 0;
  let settledByCreditCount = 0;

  for (const doc of invSnap.docs) {
    const inv = doc.data() as AgencyInvoice;
    if (inv.docKind !== "invoice") continue;
    if (inv.status === "settled_by_credit") {
      settledByCreditCount++;
      continue;
    }
    if (inv.status === "issued" || inv.status === "partially_paid") {
      openInvoiceCount++;
      const balNgn =
        (BigInt(inv.balanceMinor) * BigInt(inv.fxSnapshot.fxRateMicros) + BigInt(500_000)) / BigInt(1_000_000);
      outstandingArBookingNgnKobo += balNgn;
      if (isInvoiceOverdue(inv, todayLagos)) {
        overdueInvoiceCount++;
        overdueArBookingNgnKobo += balNgn;
      }
    }
  }

  return {
    month: targetMonth,
    timezone: AGENCY_TIMEZONE,
    monthStatus,
    closedAt: closeData?.closedAt || null,
    cashBasis: {
      grossCollectedNgnKobo: snapshot.grossCollectedNgnKobo,
      refundsNgnKobo: snapshot.refundsNgnKobo,
      reversalsNgnKobo: snapshot.reversalsNgnKobo,
      netCollectedNgnKobo: snapshot.netCollectedNgnKobo,
      targetNgnKobo: snapshot.targetNgnKobo,
      targetAttainmentPct: snapshot.targetAttainmentPct,
      remainingToTargetNgnKobo: snapshot.targetNgnKobo - snapshot.netCollectedNgnKobo,
      realizedFxGainLossNgnKobo: snapshot.realizedFxGainLossNgnKobo,
      paymentCount: snapshot.paymentCount,
      refundCount: snapshot.refundCount,
      reversalCount: snapshot.reversalCount,
      sha256Checksum: snapshot.sha256Checksum,
    },
    accountsReceivable: {
      openInvoiceCount,
      overdueInvoiceCount,
      settledByCreditCount, // strictly separated from cash collections
      outstandingArBookingNgnKobo: toSafeInt(
        outstandingArBookingNgnKobo,
        "outstandingArBookingNgnKobo"
      ),
      overdueArBookingNgnKobo: toSafeInt(overdueArBookingNgnKobo, "overdueArBookingNgnKobo"),
    },
  };
}

