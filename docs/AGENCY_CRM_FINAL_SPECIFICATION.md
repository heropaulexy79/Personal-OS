# Personal OS — Agency CRM Final Implementation Specification (Consistency-Reviewed)

**Date:** 2026-12-29  
**Status:** Final planning specification — **no source code, config, Firebase, Vercel, VPS, skill, or cron changes made**  
**Supersedes:** `docs/AGENCY_CRM_IMPLEMENTATION_SPEC.md` (baseline audit: `docs/AGENCY_CRM_ARCHITECTURE_AUDIT.md`, `master` @ `bd62f0c`)  
**Canonical Timezone:** `Africa/Lagos` (WAT, UTC+1, no DST) via `src/lib/recurrence.ts`  
**Monthly Revenue Target:** **₦2,000,000** (`200_000_000` kobo) **confirmed cash-basis NGN net collections**

---

## 1. Confirmed Provisional Decisions

| Area | Decision | Status / Validation Gate |
|---|---|---|
| Collection naming | `agency*` **camelCase** matching existing `firestore.rules` | Confirmed |
| Rate limiter backend | **Firestore minute-bucket counters** (zero new vendor) | **Provisional** — validate hot-document contention & write cost vs Upstash Redis before Phase 0 lock (see §7.4) |
| Service identity registry | **Firestore `serviceIdentities/{keyId}`**; HMAC secrets stay strictly in **Vercel env vars** (`signingSecretRef` stores env var *name* only) | Confirmed |
| Revenue recognition | **Cash-basis NGN net collections** (`actualNgnKobo` settled on `paymentDate` WAT; refunds/reversals deducted in month occurred) | Confirmed |
| Invoice numbering | **`INV-YYYY-NNNN`** (sequential per user per WAT year via transactional counter) | Confirmed |
| Tax | Configurable per invoice (`taxRateBps` / `taxMinor`), **default `0`** | Confirmed |
| Workflow key | **`agency_lead_generation`** added to `WorkflowKey` & `ALLOWED_WORKFLOW_KEYS` | Confirmed |
| Daily schedule & channel | **09:00 AM WAT (`0 9 * * *`, `Africa/Lagos`)**, **WhatsApp** delivery retained during transition | Confirmed |
| Non-prod environment | **Separate staging Firebase project** where available (+ Firebase Emulator for rules/tx tests) | Confirmed |
| Historical migration input | **Read-only VPS JSONL/SQLite schema inspection** prior to writing importer | Confirmed (not yet executed) |

---

## 2. Consistency Fixes Applied (vs. Prior Revision)

1. **Separated Approval from External Execution:** Approving an `approvalRequests` record **never** transitions an opportunity to `contacted` or a proposal to `sent`. Introduced an explicit `agencyExecutions` lifecycle with claim lease, execution receipt confirmation, bounded retries, failure states, and missing-adapter inventory (§4 & §6).
2. **5-Dimensional Idempotency Validation:** Idempotency lookup now checks **`actor` + `userId` + `httpMethod` + `canonicalEndpoint` + `requestBodyHash`** (keyed strictly on `actor + userId + key` so cross-endpoint key reuse explicitly fails with `409 idempotency_key_mismatch`) (§7.1).
3. **Restored Weighted 100-Point Qualification Rubric + Separate Evidence Confidence:** Server validates and computes `qualificationScore` from the 5 fixed sub-scores (25/25/20/15/15) and tracks `evidenceConfidence` (`low`/`medium`/`high`) independently (§3.2).
4. **Dual-Currency Reconciliation (Invoice-Native + Actual NGN Settlement):** Defined exact formulas for partial/full payments, realized FX gain/loss, exact-mirror reversals, and cash-basis partial/full refunds across both currencies (§3.3).
5. **Contact-Only Activities Permitted:** `agencyActivities` accepts `opportunityId` only, `contactId` only, or both — enforcing `opportunityId || contactId` server-side with ownership verification and a dedicated `contactId` index (§3.2 & §5).
6. **Service-Identity Revocation Consistency Guarantee:** Defaulted to strongly consistent uncached Firestore point reads (`0s` revocation lag), documented dual-slot zero-downtime key rotation, and specified revocation/cache tests (§7.3 & §9).

---

## 3. Corrected Final Data Model (`src/types/index.ts`)

*(All monetary values are positive **integer minor units** — kobo for NGN, cents for USD/GBP — never JS floats. Signed directions come strictly from document `type`/`docKind`.)*

### 3.1 Additive Extensions to Existing Types

```ts
// Task (src/types/index.ts:100-124)
opportunityId?: string;
contactId?: string;

// Commitment (src/types/index.ts:11-26)
opportunityId?: string;

// ApprovalRequest (src/types/index.ts:272-286)
resourceType?: "agencyOpportunity" | "agencyContact" | "agencyProposal" | "agencyInvoice" | "agencyPayment" | "externalAction";
resourceId?: string;
executionId?: string; // links to agencyExecutions once queued (never auto-executes on approve)

// WorkflowKey (src/types/index.ts:288-292) & ALLOWED_WORKFLOW_KEYS (src/server/services/workflow-service.ts:10-15)
// Add: | "agency_lead_generation"
```

### 3.2 Qualification Rubric, Opportunities, Contacts & Activities

```ts
export type CurrencyCode = "NGN" | "USD" | "GBP";
export type AgencySourceType = "direct" | "freelance" | "referral";
export type EvidenceConfidence = "low" | "medium" | "high";

export type AgencyOpportunityStage =
  | "lead"
  | "qualified"
  | "outreach_pending_approval"
  | "outreach_approved_queued" // approval granted; waiting for confirmed external execution
  | "contacted"                // ONLY after confirmed execution receipt or owner confirmation
  | "discovery"
  | "proposal"
  | "negotiation"
  | "won"
  | "lost"
  | "disqualified"
  | "paused";

/** Weighted 100-point rubric — server computes totalScore and rejects mismatched totals. */
export interface QualificationRubric {
  observableNeed: number;         // 0..25 (documented business pain / gap)
  buyingIntent: number;           // 0..25 (active hiring, RFP, expansion, urgent signal)
  budgetAbility: number;          // 0..20 (estimated revenue/funding/pricing signal)
  decisionMakerAccess: number;    // 0..15 (reachable buyer/founder/head of dept)
  technicalCommercialFit: number; // 0..15 (match to agency capabilities & delivery scope)
  totalScore: number;             // server-computed sum: 0..100
  rationale?: string;
}

/** Kept strictly separate from totalScore so speculative high scores stay visibly unverified. */
export interface EvidenceAssessment {
  confidence: EvidenceConfidence; // "low" | "medium" | "high"
  evidenceSummary: string;
  evidenceUrls: string[];
  buyingSignals: string[];
  verifiedSourceCount: number;
  lastVerifiedAt: string; // ISO-8601
}

export interface FxSnapshot {
  currency: CurrencyCode;
  fxRateToNgn: number; // 1 for NGN; immutable snapshot captured at write time
  fxRateSource: "manual_owner" | "cbn" | "bank_settlement" | "provider_quote";
  fxRateAsOfDate: string; // YYYY-MM-DD (Africa/Lagos)
}

/** Collection: agencySettings/{userId} */
export interface AgencySettings {
  id: string; // == userId
  userId: string;
  monthlyRevenueTargetNgnKobo: number; // default 200_000_000 (₦2,000,000)
  defaultCurrency: CurrencyCode;       // "NGN"
  invoicePrefix: string;               // "INV" -> INV-YYYY-NNNN
  defaultTaxRateBps: number;           // basis points; default 0 (750 = 7.5% VAT)
  defaultPaymentTermsDays: number;     // e.g. 14
  defaultFxRatesToNgn: Partial<Record<CurrencyCode, { rate: number; asOfDate: string }>>;
  updatedAt: string;
  updatedBy: string;
}

/** Collection: agencyOpportunities/{id} */
export interface AgencyOpportunity {
  id: string; // opp_* | opp_idem_* | opp_mig_*
  userId: string;
  sourceType: AgencySourceType;
  sourcePlatform?: string;
  externalRef?: string; // dedupe key
  companyName: string;
  title: string;
  stage: AgencyOpportunityStage;
  previousStage?: AgencyOpportunityStage;
  qualification: QualificationRubric; // server-summed 0..100
  evidence: EvidenceAssessment;       // separate confidence indicator
  estimatedValueMinor?: number;       // integer minor units
  fxSnapshot?: FxSnapshot;
  estimatedValueNgnKobo?: number;
  probabilityPct: number;             // 0..100
  expectedCloseDate?: string;         // YYYY-MM-DD (Africa/Lagos)
  nextFollowUpDate?: string;          // YYYY-MM-DD (Africa/Lagos)
  primaryContactId?: string;
  contactRoles: Record<string, "decision_maker" | "champion" | "influencer" | "billing" | "technical" | "other">;
  linkedGoalId?: string;
  linkedProjectId?: string;
  lossReason?: string;
  disqualificationReason?: string;
  activeApprovalId?: string;          // pending/approved outreach approval
  activeExecutionId?: string;         // tracks execution attempt until confirmed
  createdBy: "user" | "hermes_research" | "hermes_coordinator" | "migration";
  archived: boolean;
  version: number;                    // optimistic concurrency counter
  stageChangedAt: string;
  createdAt: string;
  updatedAt: string;
}

/** Collection: agencyContacts/{id} */
export interface AgencyContact {
  id: string; // cnt_* | cnt_idem_* | cnt_mig_*
  userId: string;
  fullName: string;
  companyName?: string;
  roleTitle?: string;
  isDecisionMaker: boolean;
  email?: string;
  emailLower?: string;
  phoneE164?: string;
  whatsappJid?: string;
  linkedinUrl?: string;
  preferredChannel?: "whatsapp" | "email" | "phone" | "linkedin" | "meeting";
  doNotContact: boolean; // agents can NEVER clear true -> false
  doNotContactReason?: string;
  opportunityIds: string[];
  notes?: string;
  createdBy: "user" | "hermes_research" | "hermes_coordinator" | "migration";
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** Collection: agencyActivities/{id} (STRICTLY APPEND-ONLY)
 *  INVARIANT: At least one of `opportunityId` or `contactId` MUST be present and owned by `userId`.
 */
export type AgencyActivityType =
  | "research_signal"
  | "qualification_update"
  | "stage_change"
  | "execution_queued"
  | "execution_attempted"
  | "execution_succeeded"
  | "execution_failed"
  | "whatsapp_in"
  | "whatsapp_out"
  | "email_in"
  | "email_out"
  | "marketplace_application_submitted"
  | "call"
  | "meeting"
  | "proposal_drafted"
  | "proposal_sent"
  | "proposal_status_change"
  | "invoice_issued"
  | "invoice_voided"
  | "payment_recorded"
  | "payment_reversed"
  | "refund_recorded"
  | "credit_note_issued"
  | "debit_note_issued"
  | "note";

export interface AgencyActivity {
  id: string;
  userId: string;
  opportunityId?: string; // optional when contact-only
  contactId?: string;     // optional when opportunity-only
  // Server Zod .refine(): Boolean(opportunityId || contactId)
  type: AgencyActivityType;
  direction: "inbound" | "outbound" | "internal";
  channel: "whatsapp" | "email" | "marketplace" | "phone" | "linkedin" | "meeting" | "web" | "system";
  summary: string;
  metadata?: Record<string, string | number | boolean | null>;
  externalMessageId?: string; // dedupe key for WhatsApp/email events
  approvalRequestId?: string;
  executionId?: string;
  occurredAt: string; // ISO-8601
  actor: "user" | "hermes_research" | "hermes_coordinator" | "system" | "migration";
  requestId: string;
  createdAt: string;
}
```

### 3.3 Proposals, Dual-Currency Invoices, Payments & Executions

```ts
/** Collection: agencyProposals/{id} */
export type AgencyProposalStatus =
  | "draft"
  | "pending_approval"
  | "approved_internal"
  | "sending"     // execution leased; awaiting delivery receipt
  | "sent"        // ONLY after confirmed send receipt or owner confirmation
  | "send_failed" // failed execution; retryable or owner intervenes
  | "viewed"
  | "negotiating"
  | "accepted"    // owner-only
  | "rejected"
  | "expired"
  | "superseded"
  | "withdrawn";

export interface AgencyProposal {
  id: string;
  userId: string;
  opportunityId: string;
  version: number;
  parentProposalId?: string;
  docType: "proposal" | "contract" | "sow";
  title: string;
  scopeSummary: string;
  amountMinor: number;
  fxSnapshot: FxSnapshot;
  amountNgnKobo: number;
  status: AgencyProposalStatus;
  approvalRequestId?: string;
  executionId?: string;
  storagePath?: string; // private Firebase Storage path
  validUntil?: string;  // YYYY-MM-DD
  sentAt?: string;
  respondedAt?: string;
  negotiationNotes?: string;
  createdBy: "user" | "hermes_coordinator" | "migration";
  createdAt: string;
  updatedAt: string;
}

/** Collection: agencyInvoices/{id} (IMMUTABLE ONCE ISSUED; ADJUST VIA CREDIT/DEBIT NOTE OR VOID) */
export type AgencyInvoiceStatus = "draft" | "issued" | "partially_paid" | "paid" | "overdue" | "void";

export interface AgencyInvoiceLineItem {
  id: string;
  description: string;
  quantity: number;
  unitPriceMinor: number; // integer in invoice currency
  lineTotalMinor: number; // integer in invoice currency
}

export interface AgencyInvoice {
  id: string;
  userId: string;
  opportunityId: string;
  proposalId?: string;
  docKind: "invoice" | "credit_note" | "debit_note";
  adjustsInvoiceId?: string; // required for credit_note / debit_note
  invoiceNumber: string;     // INV-YYYY-NNNN (assigned atomically on issue)
  status: AgencyInvoiceStatus;
  issueDate: string;         // YYYY-MM-DD (Africa/Lagos)
  dueDate: string;           // YYYY-MM-DD (Africa/Lagos)
  lineItems: AgencyInvoiceLineItem[];
  subtotalMinor: number;
  discountMinor: number;
  taxRateBps: number;        // default 0 (configurable per invoice, e.g. 750 = 7.5%)
  taxMinor: number;          // default 0
  totalMinor: number;        // immutable once issued (invoice-native currency)
  fxSnapshot: FxSnapshot;    // booking-date rate for AR valuation
  bookingTotalNgnKobo: number; // Math.round(totalMinor * fxSnapshot.fxRateToNgn)
  // --- Derived strictly inside agencyPayments / note transactions ---
  // Invoice-native reconciliation:
  netPaidInvoiceMinor: number;   // payments - reversals - refunds (in invoice currency)
  creditAppliedMinor: number;    // linked credit_note totals applied
  debitAppliedMinor: number;     // linked debit_note totals applied
  balanceMinor: number;          // max(0, totalMinor + debitAppliedMinor - creditAppliedMinor - netPaidInvoiceMinor)
  // Cash-basis NGN settlement reconciliation:
  netSettledNgnKobo: number;     // sum(payment.actualNgnKobo) - sum(reversal.actualNgnKobo) - sum(refund.actualNgnKobo)
  realizedFxGainLossNgnKobo: number; // netSettledNgnKobo - bookingValueCoveredNgnKobo (0 for NGN invoices)
  voidReason?: string;
  voidedAt?: string;
  voidedBy?: string;
  createdBy: string; // owner UID or "migration"
  createdAt: string;
  updatedAt: string;
}

/** Collection: agencyPayments/{id} (STRICTLY APPEND-ONLY; NEVER EDITED OR DELETED) */
export type AgencyPaymentType = "payment" | "refund" | "reversal";

export interface AgencyPayment {
  id: string;
  userId: string;
  invoiceId: string;
  opportunityId: string;
  type: AgencyPaymentType;
  reversesPaymentId?: string;    // required when type === "reversal" | "refund"
  status: "confirmed";           // unconfirmed alerts live in agencyActivities only
  // Dual-currency reconciliation fields:
  invoiceCurrency: CurrencyCode; // mirrors invoice.fxSnapshot.currency
  invoiceAppliedMinor: number;   // positive int; amount applied to/removed from invoice balance
  settlementCurrency: CurrencyCode; // currency actually moved at bank/PSP
  settlementAmountMinor: number; // positive int; actual amount received/returned
  actualNgnKobo: number;         // positive int; ACTUAL NGN credited (payment) or debited (refund).
                                 // For type === "reversal": MUST EXACTLY MIRROR original payment's actualNgnKobo.
  effectiveFxRateToNgn: number;  // actualNgnKobo / invoiceAppliedMinor (1 for NGN)
  fxVarianceNgnKobo: number;     // actualNgnKobo - Math.round(invoiceAppliedMinor * invoice.fxSnapshot.fxRateToNgn)
  paymentDate: string;           // YYYY-MM-DD (Africa/Lagos) — governs monthly cash-basis revenue bucket
  method: "bank_transfer" | "card" | "paystack" | "flutterwave" | "crypto" | "cash" | "other";
  reference: string;             // bank/gateway reference (deduped per userId+method+reference)
  notes?: string;
  recordedBy: string;            // strictly owner UID (or "migration")
  recordedAt: string;
}

/** Collection: agencyExecutions/{id} (tracks approved external action execution lifecycle) */
export type AgencyExecutionStatus =
  | "pending_execution"
  | "executing"         // leased by executor with leaseExpiresAt
  | "succeeded"         // confirmed by provider receipt or owner manual confirmation
  | "failed_retryable"  // transient 429/5xx/network; eligible for backoff retry
  | "failed_terminal"   // 4xx/permanent reject/max retries exceeded; owner alerted
  | "unknown_outcome"   // timeout after send attempt — DO NOT auto-retry (avoid duplicate outreach)
  | "cancelled";

export interface AgencyExecution {
  id: string; // exec_*
  userId: string;
  approvalRequestId: string; // MUST be status === "approved" & payloadHash matched
  actionType:
    | "agency.outreach.whatsapp"
    | "agency.outreach.email"
    | "agency.proposal.send"
    | "agency.application.submit"
    | "agency.spend.commit";
  payloadHash: string; // exact copy of approvalRequests.payloadHash
  opportunityId?: string;
  contactId?: string;
  proposalId?: string;
  status: AgencyExecutionStatus;
  executorMode: "manual_owner" | "automated_adapter";
  adapterKey?: "whatsapp" | "email" | "marketplace_manual";
  attemptCount: number;
  maxAttempts: number; // default 3 for retryable errors; 1 when outcome could duplicate send
  nextRetryAt?: string;
  leaseOwner?: string;
  leaseExpiresAt?: string;
  providerReceiptId?: string; // WhatsApp message ID / email message ID / platform confirmation ID
  lastErrorCode?: string;
  lastErrorMessage?: string;
  confirmedBy?: string; // owner UID when manual_owner
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

/** Collection: agencyCounters/{userId}_{year} (server-only sequential INV-YYYY-NNNN) */
export interface AgencyCounter {
  id: string;
  userId: string;
  year: number;
  lastInvoiceSeq: number;
  updatedAt: string;
}

/** Collection: serviceIdentities/{keyId} (server-only; strong uncached read on every request) */
export interface ServiceIdentity {
  keyId: string; // sent in X-Ayo-Key-Id header
  actorName: "ayo_default" | "hermes_research" | "hermes_coordinator";
  targetUserId: string;
  apiKeyHashSha256: string;         // SHA-256 of Bearer key (never plaintext)
  signingSecretRef: string;         // Vercel env var NAME only (e.g. "HERMES_RESEARCH_SIGNING_SECRET")
  previousApiKeyHashSha256?: string;// populated ONLY during active rotation overlap
  previousSigningSecretRef?: string;// populated ONLY during active rotation overlap
  allowedScopes: string[];
  rateLimitPerMinute: number;
  enabled: boolean;
  revokedAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** Collection: idempotencyKeys/{sha256(actor + "\n" + userId + "\n" + key)} (server-only TTL) */
export interface IdempotencyRecord {
  id: string;
  actor: string;
  userId: string;
  key: string;
  httpMethod: string;        // e.g. "POST", "PATCH"
  canonicalEndpoint: string; // normalized pathname + sorted query params
  requestBodyHash: string;   // SHA-256 of canonical JSON body
  resourceId: string;
  responseStatus: number;
  responseSnapshot?: Record<string, unknown>; // safe minimal replay body
  createdAt: string;
  expiresAt: Date;           // Firestore TTL (7 days)
}
```

### 3.4 Multi-Currency Payment, Refund & Reversal Reconciliation Rules

1. **Booking vs Settlement:** Invoice balance is **always** reconciled in `invoice.fxSnapshot.currency` (`balanceMinor = totalMinor + debitAppliedMinor - creditAppliedMinor - netPaidInvoiceMinor`). Target attainment (₦2,000,000/month) is **always** reconciled in **`actualNgnKobo`** on `paymentDate` (`Africa/Lagos`).
2. **Payment (`type: "payment"`):**
   - Reject (`409 overpayment_not_allowed`) if `invoiceAppliedMinor > invoice.balanceMinor`.
   - `fxVarianceNgnKobo = actualNgnKobo - Math.round(invoiceAppliedMinor * invoice.fxSnapshot.fxRateToNgn)`.
   - `netSettledNgnKobo += actualNgnKobo`; invoice transitions to `partially_paid` or `paid`.
3. **Reversal (`type: "reversal"`, erroneous entry correction):**
   - Requires `reversesPaymentId` referencing an existing `type: "payment"` on the same invoice.
   - `invoiceAppliedMinor` and `actualNgnKobo` **must exactly mirror** the remaining unreversed portion (full mirror or exact partial correction); net invoice & NGN effect of payment + reversal = `0`.
   - Recorded on the correction `paymentDate` (deducts from that month's cash-basis net collections so closed prior months remain immutable).
4. **Refund (`type: "refund"`, money actually sent back to client):**
   - Requires `reversesPaymentId`. Cumulative `refund + reversal` `invoiceAppliedMinor` against a payment cannot exceed the original payment's `invoiceAppliedMinor`.
   - `actualNgnKobo` is the **actual NGN debited from the bank** on refund date (may differ from original payment NGN due to FX movement; realized FX delta is captured naturally in `fxVarianceNgnKobo` and `realizedFxGainLossNgnKobo`).
   - Re-opens invoice `balanceMinor` by `refund.invoiceAppliedMinor` unless accompanied by a matching `credit_note` (recommended when deal is cancelled/partially discounted).
5. **Voiding an invoice:** Allowed (`409` otherwise) only when `netPaidInvoiceMinor === 0`.

---

## 4. Corrected State Machines

### 4.1 Opportunity Lifecycle
- `lead` → `qualified` *(requires `qualification` rubric & `evidence`)* | `disqualified` | `paused`
- `qualified` → `outreach_pending_approval` | `contacted` *(owner-only direct)* | `disqualified` | `paused`
- `outreach_pending_approval` → `outreach_approved_queued` *(when `approvalRequests` approved)* | `qualified` | `paused` | `disqualified`
- `outreach_approved_queued` → `contacted` *(**ONLY** when `agencyExecutions.status === "succeeded"` with receipt OR owner manually confirms send)* | `qualified` *(if execution `failed_terminal`/`cancelled`)* | `paused`
- `contacted` → `discovery` | `proposal` | `lost` | `paused`
- `discovery` → `proposal` | `negotiation` | `lost` | `paused`
- `proposal` → `negotiation` | `won` *(owner-only)* | `lost` | `paused`
- `negotiation` → `proposal` | `won` *(owner-only)* | `lost` | `paused`
- `paused` → `previousStage` | `qualified` | `contacted` | `lost` | `disqualified`
- `won` → terminal *(owner-only reopen with mandatory reason)*
- `lost` / `disqualified` → `qualified` *(owner-only reopen)*

### 4.2 Approval vs. Execution Lifecycle (Strictly Decoupled)

```text
approvalRequests:  pending ──► approved ──(consumed inside execution lease tx)──► consumedAt set
                     ├──► rejected
                     └──► expired

agencyExecutions:  (created ONLY after approval is approved)
                   pending_execution ──► executing (lease + consumedAt)
                                            ├──► succeeded ──► updates opportunity=contacted / proposal=sent
                                            │                  + logs execution_succeeded + outbound activity
                                            ├──► failed_retryable (429/5xx, attempts < maxAttempts) ──► backoff ──► executing
                                            ├──► failed_terminal (4xx / maxAttempts exhausted) ──► opportunity stays queued; owner alerted
                                            └──► unknown_outcome (timeout after send) ──► NO auto-retry; owner reconciles manually
```

**Approval never implies contact:** While `approvalRequests.status === "approved"` and `agencyExecutions.status` is `pending_execution`, `executing`, `failed_retryable`, `failed_terminal`, or `unknown_outcome`, the opportunity **remains** in `outreach_approved_queued` (and proposal **remains** in `approved_internal`/`sending`/`send_failed`).

---

## 5. Firestore Rules & Composite Indexes

### 5.1 `firestore.rules` Changes
All `agency*` domain collections are **owner read-only, server write-only** (`allow write: if false`):
- `agencySettings/{userId}` → `allow read: if isOwner(userId); allow write: if false;`
- `agencyOpportunities`, `agencyContacts`, `agencyActivities`, `agencyProposals`, `agencyInvoices`, `agencyPayments`, `agencyExecutions` → `allow read: if isResourceOwner(); allow write: if false;`
- `agencyCounters`, `serviceIdentities`, `idempotencyKeys`, `rateLimitBuckets` → `allow read, write: if false;` (strictly Admin SDK only)

### 5.2 `firestore.indexes.json` Additions
- `agencyOpportunities`: `(userId ASC, archived ASC, stage ASC, nextFollowUpDate ASC)`, `(userId ASC, archived ASC, updatedAt DESC)`, `(userId ASC, externalRef ASC)`
- `agencyContacts`: `(userId ASC, updatedAt DESC)`, `(userId ASC, emailLower ASC)`, `(userId ASC, phoneE164 ASC)`, `(userId ASC, whatsappJid ASC)`
- `agencyActivities`: `(userId ASC, opportunityId ASC, occurredAt DESC)`, **`(userId ASC, contactId ASC, occurredAt DESC)`** *(supports contact-only timelines)*, `(userId ASC, occurredAt DESC)`, `(userId ASC, externalMessageId ASC)`
- `agencyProposals`: `(userId ASC, opportunityId ASC, version DESC)`
- `agencyInvoices`: `(userId ASC, status ASC, dueDate ASC)`, `(userId ASC, opportunityId ASC, issueDate DESC)`
- `agencyPayments`: `(userId ASC, paymentDate DESC)`, `(userId ASC, invoiceId ASC)`
- `agencyExecutions`: `(userId ASC, status ASC, nextRetryAt ASC)`, `(userId ASC, approvalRequestId ASC)`
- **TTL `fieldOverrides`:** `idempotencyKeys.expiresAt` (`ttl: true`), `rateLimitBuckets.expiresAt` (`ttl: true`).

---

## 6. External Execution Architecture & Missing Integrations Inventory

### Missing Integrations (Must NOT Be Assumed Available)

| Channel | Current Repo/VPS State **[Verified]** | Gap for Automated Execution | Recommended Transition Path |
|---|---|---|---|
| **WhatsApp Outbound** | Hermes VPS runs `scripts/whatsapp-bridge/bridge.js` on loopback `127.0.0.1:3000` (`docs/AYO_VPS_INFRASTRUCTURE_INSPECTION_REPORT.md`); no WhatsApp Business Cloud API credentials or adapter exist in Personal OS Vercel app. | Vercel cannot reach VPS loopback `127.0.0.1:3000`; unofficial bridge is not a transactional webhook API. | Phase 1–4: **`manual_owner` or Hermes-confirmed execution** (owner approves → Hermes pulls `pending_execution` with valid approval token → sends via bridge → calls `POST /executions/[id]/report` with message receipt). Long-term: evaluate official WhatsApp Business Cloud API. |
| **Email Outbound** | No email provider (Resend, SES, Postmark, SMTP) in `package.json` or `.env.example`. | Personal OS cannot send emails directly. | Add Resend/SES adapter behind `adapterKey: "email"` in Phase 5+ after owner selects provider; until then use `manual_owner` confirmation. |
| **Marketplace Applications (Upwork / Freelancer / LinkedIn)** | No OAuth/submission APIs exist in Personal OS or VPS docs. | Platforms prohibit/restrict automated submissions via third-party APIs. | Permanently **`marketplace_manual`**: owner approves draft text → submits manually → clicks "Mark Submitted" with confirmation URL/ref (`providerReceiptId`). |

---

## 7. Final API Matrix, Idempotency, Revocation & Rate Limiting

### 7.1 5-Dimensional Idempotency Enforcement
Key doc ID: `idempotencyKeys/{sha256(actor + "\n" + userId + "\n" + key)}`.
On hit inside `db.runTransaction()`, compare **all five**:
1. `existing.actor === actor`
2. `existing.userId === userId`
3. `existing.httpMethod === req.method.toUpperCase()`
4. `existing.canonicalEndpoint === normalizeEndpoint(url)` *(lowercase host stripped, pathname normalized, query params sorted)*
5. `existing.requestBodyHash === sha256(canonicalJson(rawBody))`

- **All 5 match:** Return cached status/resource (`idempotentReplay: true`).
- **Any mismatch:** Reject immediately with **`409 idempotency_key_mismatch`** (prevents cross-endpoint replay and silent stale-payload returns).

### 7.2 Authorization Matrix

| Route Group | Auth | Allowed Identities / Scopes | Hard Guard |
|---|---|---|---|
| `/api/agency/*` (settings, opportunities, contacts, activities, proposals, invoices, issue, void, payments, credit/debit notes, executions manual confirm, revenue summary) | Firebase ID token (`verifyUserRequest()`) | **Owner only** | All `X-Ayo-Key-Id` / `AYO_API_KEY` calls rejected (`401/403`). |
| `/api/approvals/[id]/decide` | Firebase ID token (`verifyUserRequest()`) | **Owner only** | Existing boundary (`src/app/api/approvals/[id]/decide/route.ts`). |
| `GET/POST/PATCH /api/ayo/v1/agency/opportunities` | HMAC + `serviceIdentities` | `hermes_research`, `hermes_coordinator` (`agency:opportunities:read/write`) | Research can update rubric/evidence & `lead -> qualified/paused/disqualified` only. Neither can set `won` or `contacted` directly. |
| `GET/POST/PATCH /api/ayo/v1/agency/contacts` | HMAC + `serviceIdentities` | `hermes_research`, `hermes_coordinator` (`agency:contacts:read/write`) | Cannot clear `doNotContact: true`. |
| `GET/POST /api/ayo/v1/agency/activities` | HMAC + `serviceIdentities` | `hermes_research`, `hermes_coordinator` (`agency:activities:read/write`) | Requires `opportunityId \|\| contactId`. Agent cannot directly log `whatsapp_out`/`email_out`/`proposal_sent`/`payment_*` — those are written strictly by the execution/finance transaction. |
| `GET/POST /api/ayo/v1/agency/proposals` | HMAC + `serviceIdentities` | `hermes_coordinator` only (`agency:proposals:read/write`) | Draft-only (`status: "draft"`). |
| `GET /api/ayo/v1/agency/invoices`, `/revenue/summary` | HMAC + `serviceIdentities` | `hermes_coordinator` only (`agency:finance:read`) | Strictly read-only. |
| `POST /api/ayo/v1/agency/executions/claim` | HMAC + `serviceIdentities` | `hermes_coordinator` only (`agency:executions:write`) | Atomically leases `pending_execution`, verifies & consumes `approvalRequests` token + `payloadHash`. |
| `POST /api/ayo/v1/agency/executions/[id]/report` | HMAC + `serviceIdentities` | `hermes_coordinator` only (`agency:executions:write`) | Reports `succeeded` (+ `providerReceiptId`), `failed_retryable`, `failed_terminal`, or `unknown_outcome`. **Only `succeeded` transitions opportunity → `contacted` / proposal → `sent`.** |

### 7.3 Service-Identity Revocation, Cache Behaviour & Key Rotation
- **Cache Policy:** **Uncached strongly consistent Firestore point read** (`serviceIdentities/{keyId}`) on **every request** (`0s` staleness). Rationale: at agency volume (hundreds–thousands of calls/day), 1 extra point read costs fractions of a cent while guaranteeing **instant revocation** across all Vercel serverless instances. *(If volume later exceeds ~50 req/s, introduce a ≤ 15s cache only with explicit owner approval and documented revocation SLO.)*
- **Secret Handling:** `serviceIdentities/{keyId}` stores **only** `apiKeyHashSha256` and `signingSecretRef` (the Vercel env var **name**). If the env var is missing at runtime → fail-closed **`503 secret_ref_missing`**.
- **Zero-Downtime Key Rotation:**
  1. Add new signing secret env var in Vercel (e.g., `HERMES_RESEARCH_SIGNING_SECRET_V2`).
  2. Atomically move current `apiKeyHashSha256`/`signingSecretRef` into `previous*` fields and write new hash + `_V2` ref into primary fields.
  3. Update VPS `.env` and restart `personal-os-mcp`.
  4. Confirm requests authenticate on primary slot.
  5. Clear `previous*` fields and remove old Vercel env var.
- **Emergency Revocation:** Set `enabled: false` and `revokedAt` on `serviceIdentities/{keyId}` → **next request returns `403 identity_revoked`** across every instance immediately. Global `AYO_AUTH_DISABLED=true` overrides all identities.

### 7.4 Rate Limiting Comparison (Provisional Gate for Phase 0)

| Option | Pros | Cons / Cost |
|---|---|---|
| **Firestore minute-bucket counter** (`rateLimitBuckets/{keyId}_{YYYYMMDDHHmm}`) | Zero new vendor/env vars; native transactions; TTL cleanup. | 1 write per API call inside transaction; potential hot-doc contention above ~1 write/sec per single identity. |
| **Upstash Redis** | Sub-10ms atomic `INCR`/`EXPIRE`; zero Firestore write cost; handles bursts easily. | New external account + 2 Vercel env vars (`UPSTASH_REDIS_REST_URL`, `TOKEN`). |

*Phase 0 recommendation:* Benchmark expected peak agent RPM; use Firestore buckets while per-identity rate stays ≤ 30 RPM, with clean `RateLimiter` interface so swapping to Upstash requires zero route changes.

---

## 8. Updated Transaction & Fail-Closed Audit Design

Every mutation runs inside a single `db.runTransaction()` (no `.catch(() => {})` on financial, approval, execution, or stage writes):
1. Pre-tx: Auth (`verifyUserRequest` or `verifyAyoRequest` w/ uncached `serviceIdentities` read) → `RateLimiter.check()` → Zod `.strict()` validation (incl. rubric sum check & `opportunityId || contactId` check).
2. Inside `tx`:
   - 5-dimensional `idempotencyKeys` check (`409` on mismatch, replay on exact match).
   - Ownership + `version` optimistic lock + state-machine transition check.
   - Approval consumption (for execution claims) or payment/reversal/credit-note balance recomputation (`paid`, `partially_paid`, `issued`) or sequential `INV-YYYY-NNNN` counter increment.
   - Domain write + `agencyActivities` timeline write + sanitized `agentActivityLogs` write (`sanitizeAuditSummary()` from `src/server/services/audit-service.ts:48-57`).
   - Write `idempotencyKeys` doc (`expiresAt = now + 7d`).
3. If **any** step fails, Firestore aborts the entire transaction — zero orphaned payments, unlogged transitions, or double-consumed approvals.

---

## 9. Updated Testing Matrix

- **Idempotency (`tests/agency-security.test.ts`):**
  - Exact 5-field match replays `200`.
  - Same key with different `actor`, `userId`, `httpMethod`, `canonicalEndpoint`, or `requestBodyHash` → `409 idempotency_key_mismatch`.
- **Service Identity & Revocation (`tests/agency-security.test.ts`):**
  - `enabled: false` / `revokedAt` takes effect immediately on the very next request (`403 identity_revoked`).
  - Rotation overlap: both primary and `previous*` succeed; clearing `previous*` immediately rejects old key (`401`).
  - Scope downgrade immediately blocks restricted route on next request (`403`).
  - Missing `signingSecretRef` env var fails closed (`503`).
  - `hermes_research` blocked from proposals/finance/approvals/executions (`403`); `hermes_coordinator` blocked from `/api/agency/*` (`403`).
- **Qualification Rubric & Activities (`tests/agency-crm.test.ts`):**
  - Sub-scores clamped (25/25/20/15/15); client mismatched `totalScore` rejected (`400`); `evidence.confidence` stored separately from `totalScore`.
  - Contact-only activity (`contactId` set, `opportunityId` omitted) succeeds; neither set → `400`; cross-user `contactId` → `404`.
  - `doNotContact: true` cannot be cleared by agents.
- **Approval vs Execution Separation (`tests/agency-executions.test.ts`):**
  - Approving outreach moves opportunity to `outreach_approved_queued` (**NOT** `contacted`).
  - `executing` lease consumes approval atomically; second claim rejected (`409`).
  - `failed_retryable` increments `attemptCount` & sets `nextRetryAt`; `failed_terminal` alerts owner without setting `contacted`.
  - `unknown_outcome` halts auto-retry (`409` if executor retries) to prevent duplicate outreach.
  - `succeeded` with `providerReceiptId` transitions opportunity → `contacted` (or proposal → `sent`) and writes outbound activity in same tx.
- **Dual-Currency Finance & Revenue (`tests/agency-finance.test.ts`):**
  - Sequential `INV-YYYY-NNNN` under concurrent issuance (no duplicates).
  - USD invoice paid in NGN: native `balanceMinor` hits `0`, `netSettledNgnKobo` equals actual bank NGN credit, `realizedFxGainLossNgnKobo` exact.
  - Exact reversal mirrors original `invoiceAppliedMinor` & `actualNgnKobo` (net effect = `0`).
  - Partial/full refund in a later month deducts actual NGN debited from the **refund month** (closed prior month unchanged) and re-opens native balance.
  - Overpayment (`409`), void-with-payments (`409`), credit/debit note balance math, default `taxMinor === 0`, configurable `taxRateBps` (e.g., `750` = 7.5%).
  - `Africa/Lagos` boundary: `2026-12-31T23:30:00.000Z` (`2027-01-01 00:30 WAT`) counts toward **January 2027**.
- **Rules Emulator:** Confirm browser client cannot write any `agency*` doc or read `agencyCounters`/`serviceIdentities`/`idempotencyKeys`/`rateLimitBuckets`.

---

## 10. Genuinely Unresolved Decisions (Require Owner Input Before Implementation)

1. **Outbound Email Provider:** Which email provider (e.g., Resend, AWS SES, Postmark, or `manual_owner` only at launch) should back `adapterKey: "email"`?
2. **WhatsApp Outbound Execution Path:** During launch, should approved WhatsApp outreach be **Hermes-executed via existing VPS bridge** (using `/executions/claim` + `/executions/[id]/report`) or strictly **`manual_owner` click-to-send** until official WhatsApp Business Cloud API is evaluated?
3. **Final Rate Limiter Selection:** Confirm whether expected peak RPM justifies staying on **Firestore minute-buckets** or setting up **Upstash Redis** before Phase 0 merge.
4. **Staging Firebase Project Details:** Confirm whether a dedicated staging Firebase project already exists (or needs to be created) vs running Emulator-only until staging is ready.
5. **VPS Historical Data Paths:** Provide the exact paths of historical SQLite/JSONL files on `ayo-vps` when ready to authorize read-only profiling for Phase 4.
6. **Optional Tax Label:** When non-zero `taxRateBps` is set on an invoice, should the PDF/UI label default to `"VAT"` (7.5% Nigeria standard) or a customizable `taxLabel`?
7. **`unknown_outcome` Notification Channel:** Confirm whether `failed_terminal` and `unknown_outcome` execution alerts should notify you via **WhatsApp**, **Telegram**, or **both** (in addition to `/ayo`).

