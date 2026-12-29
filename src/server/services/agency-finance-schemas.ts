import { z } from "zod";
import { DATE_REGEX, FX_SNAPSHOT_SCHEMA } from "@/server/services/agency-schemas";

export const MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

export const INVOICE_LINE_ITEM_SCHEMA = z
  .object({
    id: z.string().min(1).max(80),
    description: z.string().min(1).max(400),
    quantityMilli: z.number().int().min(1).max(100_000_000),
    unitPriceMinor: z.number().int().min(0).max(100_000_000_000),
    lineTotalMinor: z.number().int().min(0).max(100_000_000_000).optional(),
  })
  .strict();

// ---------------------------------------------------------------------------
// Proposals
// ---------------------------------------------------------------------------

export const CREATE_PROPOSAL_BODY_SCHEMA = z
  .object({
    opportunityId: z.string().min(1).max(128),
    docType: z.enum(["proposal", "contract", "sow"]).optional().default("proposal"),
    title: z.string().min(1).max(240),
    scopeSummary: z.string().min(1).max(5000),
    amountMinor: z.number().int().min(1).max(100_000_000_000),
    fxSnapshot: FX_SNAPSHOT_SCHEMA,
    validUntil: z.string().regex(DATE_REGEX).optional(),
    storagePath: z.string().min(1).max(500).optional(),
    negotiationNotes: z.string().max(4000).optional(),
  })
  .strict();

export const UPDATE_PROPOSAL_BODY_SCHEMA = z
  .object({
    title: z.string().min(1).max(240).optional(),
    scopeSummary: z.string().min(1).max(5000).optional(),
    amountMinor: z.number().int().min(1).max(100_000_000_000).optional(),
    fxSnapshot: FX_SNAPSHOT_SCHEMA.optional(),
    validUntil: z.string().regex(DATE_REGEX).nullable().optional(),
    storagePath: z.string().min(1).max(500).nullable().optional(),
    negotiationNotes: z.string().max(4000).nullable().optional(),
    status: z
      .enum([
        "draft",
        "pending_approval",
        "viewed",
        "negotiating",
        "accepted",
        "rejected",
        "expired",
        "withdrawn",
      ])
      .optional(),
  })
  .strict()
  .refine((d) => Object.keys(d).length > 0, {
    message: "At least one updatable field must be provided.",
  });

export const NEW_PROPOSAL_VERSION_BODY_SCHEMA = z
  .object({
    title: z.string().min(1).max(240).optional(),
    scopeSummary: z.string().min(1).max(5000).optional(),
    amountMinor: z.number().int().min(1).max(100_000_000_000).optional(),
    fxSnapshot: FX_SNAPSHOT_SCHEMA.optional(),
    validUntil: z.string().regex(DATE_REGEX).nullable().optional(),
    storagePath: z.string().min(1).max(500).nullable().optional(),
    negotiationNotes: z.string().max(4000).nullable().optional(),
  })
  .strict();

// ---------------------------------------------------------------------------
// Invoices & Adjustments
// ---------------------------------------------------------------------------

export const CREATE_INVOICE_BODY_SCHEMA = z
  .object({
    opportunityId: z.string().min(1).max(128),
    proposalId: z.string().min(1).max(128).optional(),
    issueDate: z.string().regex(DATE_REGEX).optional(),
    dueDate: z.string().regex(DATE_REGEX),
    lineItems: z.array(INVOICE_LINE_ITEM_SCHEMA).min(1).max(100),
    discountMinor: z.number().int().min(0).max(100_000_000_000).optional().default(0),
    taxRateBps: z.number().int().min(0).max(5000).optional().default(0),
    taxLabel: z.string().min(1).max(40).optional(),
    fxSnapshot: FX_SNAPSHOT_SCHEMA,
  })
  .strict();

export const ISSUE_INVOICE_BODY_SCHEMA = z
  .object({
    issueDate: z.string().regex(DATE_REGEX).optional(),
  })
  .strict();

export const VOID_REASON_BODY_SCHEMA = z
  .object({
    voidReason: z.string().min(5).max(500),
  })
  .strict();

export const CREATE_ADJUSTMENT_NOTE_BODY_SCHEMA = z
  .object({
    issueDate: z.string().regex(DATE_REGEX).optional(),
    dueDate: z.string().regex(DATE_REGEX).optional(),
    lineItems: z.array(INVOICE_LINE_ITEM_SCHEMA).min(1).max(100),
    discountMinor: z.number().int().min(0).max(100_000_000_000).optional().default(0),
    taxRateBps: z.number().int().min(0).max(5000).optional().default(0),
    taxLabel: z.string().min(1).max(40).optional(),
  })
  .strict();

// ---------------------------------------------------------------------------
// Payments, Reversals & Refunds
// ---------------------------------------------------------------------------

export const PAYMENT_METHOD_SCHEMA = z.enum([
  "bank_transfer",
  "card",
  "paystack",
  "flutterwave",
  "crypto",
  "cash",
  "other",
]);

export const RECORD_PAYMENT_BODY_SCHEMA = z
  .object({
    invoiceAppliedMinor: z.number().int().min(1).max(100_000_000_000),
    actualNgnKobo: z.number().int().min(1).max(100_000_000_000),
    settlementCurrency: z.enum(["NGN", "USD", "GBP"]).optional(),
    settlementAmountMinor: z.number().int().min(1).max(100_000_000_000).optional(),
    paymentDate: z.string().regex(DATE_REGEX),
    effectiveDate: z.string().regex(DATE_REGEX).optional(),
    method: PAYMENT_METHOD_SCHEMA,
    reference: z.string().min(2).max(160),
    notes: z.string().max(1000).optional(),
  })
  .strict();

export const REVERSE_PAYMENT_BODY_SCHEMA = z
  .object({
    invoiceAppliedMinor: z.number().int().min(1).max(100_000_000_000),
    paymentDate: z.string().regex(DATE_REGEX),
    effectiveDate: z.string().regex(DATE_REGEX).optional(),
    reference: z.string().min(2).max(160),
    notes: z.string().min(5).max(1000),
  })
  .strict();

export const REFUND_PAYMENT_BODY_SCHEMA = z
  .object({
    invoiceAppliedMinor: z.number().int().min(1).max(100_000_000_000),
    actualNgnKobo: z.number().int().min(1).max(100_000_000_000),
    paymentDate: z.string().regex(DATE_REGEX),
    effectiveDate: z.string().regex(DATE_REGEX).optional(),
    method: PAYMENT_METHOD_SCHEMA.optional().default("bank_transfer"),
    reference: z.string().min(2).max(160),
    notes: z.string().min(5).max(1000),
  })
  .strict();

// ---------------------------------------------------------------------------
// Executions & Lease Fencing
// ---------------------------------------------------------------------------

export const EXECUTION_REPORT_BODY_SCHEMA = z
  .object({
    leaseId: z.string().min(1).max(128),
    fencingToken: z.number().int().min(1),
    outcome: z.enum(["succeeded", "failed_retryable", "failed_terminal"]),
    providerReceiptId: z.string().min(1).max(200).optional(),
    errorCode: z.string().max(120).optional(),
    errorMessage: z.string().max(1000).optional(),
    retryAfterSeconds: z.number().int().min(30).max(86400).optional(),
  })
  .strict();

export const EXECUTION_LATE_RECEIPT_BODY_SCHEMA = z
  .object({
    providerReceiptId: z.string().min(1).max(200),
    fencingToken: z.number().int().min(1),
    notes: z.string().max(1000).optional(),
  })
  .strict();

export const EXECUTION_SWEEP_BODY_SCHEMA = z
  .object({
    maxBatch: z.number().int().min(1).max(50).optional().default(25),
  })
  .strict();

export const EXECUTION_RECONCILE_BODY_SCHEMA = z
  .object({
    resolution: z.enum(["confirmed_sent", "confirmed_not_sent"]),
    manualConfirmationNote: z.string().min(10).max(1000),
    providerReceiptId: z.string().min(1).max(200).optional(),
  })
  .strict();

export const EXECUTION_MANUAL_CONFIRM_BODY_SCHEMA = z
  .object({
    outcome: z.enum(["confirmed_sent", "cancelled"]),
    manualConfirmationNote: z.string().min(10).max(1000),
    providerReceiptId: z.string().min(1).max(200).optional(),
  })
  .strict();

export const EXECUTION_CLAIM_BODY_SCHEMA = z
  .object({
    leaseOwner: z.string().min(1).max(120).optional(),
    leaseSeconds: z.number().int().min(30).max(600).optional().default(120),
  })
  .strict();

