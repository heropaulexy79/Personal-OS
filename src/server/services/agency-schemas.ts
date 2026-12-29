import { z } from "zod";

export const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
export const CURRENCY_SCHEMA = z.enum(["NGN", "USD", "GBP"]);

export const FX_SNAPSHOT_SCHEMA = z
  .object({
    currency: CURRENCY_SCHEMA,
    fxRateToNgn: z.number().finite().positive().max(10_000),
    fxRateMicros: z.number().int().min(1).max(10_000_000_000),
    fxRateSource: z.enum(["manual_owner", "cbn", "bank_settlement", "provider_quote"]),
    fxRateAsOfDate: z.string().regex(DATE_REGEX, "fxRateAsOfDate must be YYYY-MM-DD"),
  })
  .strict();

export const QUALIFICATION_RUBRIC_SCHEMA = z
  .object({
    observableNeed: z.number().int().min(0).max(25),
    buyingIntent: z.number().int().min(0).max(25),
    budgetAbility: z.number().int().min(0).max(20),
    decisionMakerAccess: z.number().int().min(0).max(15),
    technicalCommercialFit: z.number().int().min(0).max(15),
    totalScore: z.number().int().min(0).max(100).optional(),
    rationale: z.string().max(1000).optional(),
  })
  .strict();

export const EVIDENCE_ASSESSMENT_SCHEMA = z
  .object({
    confidence: z.enum(["low", "medium", "high"]),
    evidenceSummary: z.string().min(1).max(2000),
    evidenceUrls: z.array(z.string().url().max(500)).max(20).optional(),
    buyingSignals: z.array(z.string().min(1).max(240)).max(20).optional(),
    verifiedSourceCount: z.number().int().min(0).max(100).optional(),
    lastVerifiedAt: z.string().datetime().optional(),
  })
  .strict();

export const OPPORTUNITY_STAGE_SCHEMA = z.enum([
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
]);

export const SOURCE_TYPE_SCHEMA = z.enum(["direct", "freelance", "referral"]);

export const CONTACT_ROLE_SCHEMA = z.enum([
  "decision_maker",
  "champion",
  "influencer",
  "billing",
  "technical",
  "other",
]);

export const CREATE_OPPORTUNITY_BODY_SCHEMA = z
  .object({
    sourceType: SOURCE_TYPE_SCHEMA,
    sourcePlatform: z.string().min(1).max(80).optional(),
    externalRef: z.string().min(1).max(200).optional(),
    companyName: z.string().min(1).max(160),
    title: z.string().min(1).max(240),
    stage: OPPORTUNITY_STAGE_SCHEMA.optional(),
    qualification: QUALIFICATION_RUBRIC_SCHEMA,
    evidence: EVIDENCE_ASSESSMENT_SCHEMA,
    estimatedValueMinor: z.number().int().min(0).max(100_000_000_000).optional(),
    fxSnapshot: FX_SNAPSHOT_SCHEMA.optional(),
    estimatedValueNgnKobo: z.number().int().min(0).max(100_000_000_000).optional(),
    probabilityPct: z.number().int().min(0).max(100).optional(),
    expectedCloseDate: z.string().regex(DATE_REGEX).optional(),
    nextFollowUpDate: z.string().regex(DATE_REGEX).optional(),
    primaryContactId: z.string().min(1).max(128).optional(),
    contactRoles: z.record(z.string(), CONTACT_ROLE_SCHEMA).optional(),
    linkedGoalId: z.string().min(1).max(128).optional(),
    linkedProjectId: z.string().min(1).max(128).optional(),
  })
  .strict();

export const UPDATE_OPPORTUNITY_BODY_SCHEMA = z
  .object({
    expectedVersion: z.number().int().min(1).optional(),
    companyName: z.string().min(1).max(160).optional(),
    title: z.string().min(1).max(240).optional(),
    stage: OPPORTUNITY_STAGE_SCHEMA.optional(),
    reopenReason: z.string().min(3).max(500).optional(),
    qualification: QUALIFICATION_RUBRIC_SCHEMA.optional(),
    evidence: EVIDENCE_ASSESSMENT_SCHEMA.optional(),
    estimatedValueMinor: z.number().int().min(0).max(100_000_000_000).nullable().optional(),
    fxSnapshot: FX_SNAPSHOT_SCHEMA.nullable().optional(),
    estimatedValueNgnKobo: z.number().int().min(0).max(100_000_000_000).nullable().optional(),
    probabilityPct: z.number().int().min(0).max(100).optional(),
    expectedCloseDate: z.string().regex(DATE_REGEX).nullable().optional(),
    nextFollowUpDate: z.string().regex(DATE_REGEX).nullable().optional(),
    primaryContactId: z.string().min(1).max(128).nullable().optional(),
    contactRoles: z.record(z.string(), CONTACT_ROLE_SCHEMA).optional(),
    linkedGoalId: z.string().min(1).max(128).nullable().optional(),
    linkedProjectId: z.string().min(1).max(128).nullable().optional(),
    lossReason: z.string().max(500).nullable().optional(),
    disqualificationReason: z.string().max(500).nullable().optional(),
    archived: z.boolean().optional(),
  })
  .strict()
  .refine((d) => Object.keys(d).length > 0, {
    message: "At least one updatable field must be provided.",
  });

export const CREATE_CONTACT_BODY_SCHEMA = z
  .object({
    fullName: z.string().min(1).max(160),
    companyName: z.string().max(160).optional(),
    roleTitle: z.string().max(120).optional(),
    isDecisionMaker: z.boolean().optional(),
    email: z.string().email().max(180).optional(),
    phoneE164: z.string().min(7).max(24).optional(),
    whatsappJid: z.string().min(5).max(120).optional(),
    linkedinUrl: z.string().url().max(300).optional(),
    preferredChannel: z.enum(["whatsapp", "email", "phone", "linkedin", "meeting"]).optional(),
    doNotContact: z.boolean().optional(),
    doNotContactReason: z.string().max(500).optional(),
    opportunityIds: z.array(z.string().min(1).max(128)).max(50).optional(),
    notes: z.string().max(2000).optional(),
  })
  .strict();

const UPDATE_CONTACT_FIELDS = {
  expectedVersion: z.number().int().min(1).optional(),
  fullName: z.string().min(1).max(160).optional(),
  companyName: z.string().max(160).nullable().optional(),
  roleTitle: z.string().max(120).nullable().optional(),
  isDecisionMaker: z.boolean().optional(),
  email: z.string().email().max(180).nullable().optional(),
  phoneE164: z.string().min(7).max(24).nullable().optional(),
  whatsappJid: z.string().min(5).max(120).nullable().optional(),
  linkedinUrl: z.string().url().max(300).nullable().optional(),
  preferredChannel: z
    .enum(["whatsapp", "email", "phone", "linkedin", "meeting"])
    .nullable()
    .optional(),
  doNotContact: z.boolean().optional(),
  doNotContactReason: z.string().max(500).nullable().optional(),
  opportunityIds: z.array(z.string().min(1).max(128)).max(50).optional(),
  notes: z.string().max(2000).nullable().optional(),
};

export const UPDATE_CONTACT_BODY_SCHEMA = z
  .object(UPDATE_CONTACT_FIELDS)
  .strict()
  .refine((d) => Object.keys(d).length > 0, {
    message: "At least one updatable field must be provided.",
  });

export const AGENT_PATCH_CONTACT_BODY_SCHEMA = z
  .object({
    contactId: z.string().min(1).max(128),
    ...UPDATE_CONTACT_FIELDS,
  })
  .strict()
  .refine((d) => Object.keys(d).length > 1, {
    message: "At least one updatable field must be provided.",
  });

export const ACTIVITY_TYPE_SCHEMA = z.enum([
  "research_signal",
  "qualification_update",
  "stage_change",
  "execution_queued",
  "execution_attempted",
  "execution_succeeded",
  "execution_failed",
  "execution_late_receipt",
  "whatsapp_in",
  "whatsapp_out",
  "email_in",
  "email_out",
  "marketplace_application_submitted",
  "call",
  "meeting",
  "proposal_drafted",
  "proposal_sent",
  "proposal_status_change",
  "invoice_issued",
  "invoice_voided",
  "credit_note_issued",
  "debit_note_issued",
  "adjustment_voided",
  "payment_recorded",
  "payment_reversed",
  "refund_recorded",
  "note",
]);

export const CREATE_ACTIVITY_BODY_SCHEMA = z
  .object({
    opportunityId: z.string().min(1).max(128).optional(),
    contactId: z.string().min(1).max(128).optional(),
    type: ACTIVITY_TYPE_SCHEMA,
    direction: z.enum(["inbound", "outbound", "internal"]).optional(),
    channel: z.enum([
      "whatsapp",
      "email",
      "marketplace",
      "phone",
      "linkedin",
      "meeting",
      "web",
      "system",
    ]),
    summary: z.string().min(1).max(2000),
    metadata: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
      .optional(),
    externalMessageId: z.string().min(1).max(200).optional(),
    occurredAt: z.string().datetime().optional(),
  })
  .strict()
  .refine((d) => Boolean(d.opportunityId || d.contactId), {
    message: "At least one of opportunityId or contactId is required.",
  });

export const UPDATE_SETTINGS_BODY_SCHEMA = z
  .object({
    monthlyRevenueTargetNgnKobo: z.number().int().min(1).max(100_000_000_000).optional(),
    defaultCurrency: CURRENCY_SCHEMA.optional(),
    defaultTaxRateBps: z.number().int().min(0).max(5000).optional(),
    defaultTaxLabel: z.string().min(1).max(40).optional(),
    defaultPaymentTermsDays: z.number().int().min(0).max(365).optional(),
    defaultFxRatesToNgn: z
      .object({
        NGN: z
          .object({
            rate: z.literal(1),
            fxRateMicros: z.literal(1_000_000),
            asOfDate: z.string().regex(DATE_REGEX),
          })
          .strict()
          .optional(),
        USD: z
          .object({
            rate: z.number().finite().positive().max(10_000),
            fxRateMicros: z.number().int().min(1).max(10_000_000_000),
            asOfDate: z.string().regex(DATE_REGEX),
          })
          .strict()
          .optional(),
        GBP: z
          .object({
            rate: z.number().finite().positive().max(10_000),
            fxRateMicros: z.number().int().min(1).max(10_000_000_000),
            asOfDate: z.string().regex(DATE_REGEX),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((d) => Object.keys(d).length > 0, {
    message: "At least one setting field must be provided.",
  });
