# Personal OS — Agency CRM Revised Implementation Specification

**Date:** 2026-12-29  
**Status:** Planning specification only (no source code, config, Firebase, Vercel, VPS, skill, or cron changes made)  
**Baseline Audit:** `docs/AGENCY_CRM_ARCHITECTURE_AUDIT.md` (`master` @ `bd62f0c`)  
**Canonical Timezone:** `Africa/Lagos` (WAT, UTC+1, no DST) via `src/lib/recurrence.ts`  
**Monthly Revenue Target:** **₦2,000,000** (`200_000_000` kobo) **confirmed net collections**

---

## 1. Key Architectural Decisions Enforced

1. **Single Source of Truth:** Personal OS owns `agencyOpportunities`, `agencyContacts`, `agencyActivities`, `agencyProposals`, `agencyInvoices`, `agencyPayments`, `agencySettings`, and revenue reporting. No separate `agency_tasks` or `agency_events` collections — reuse existing `tasks`, `commitments`, `approvalRequests`, and `agentActivityLogs` (`src/types/index.ts`).
2. **All CRM Mutations Through Authenticated Server APIs:** Browser clients **read** CRM collections via Firestore `onSnapshot` (real-time sync), but **never** write directly to any `agency*` collection (`allow write: if false` in `firestore.rules`). Every browser create/update/transition goes through `authFetch()` (`src/lib/api-client.ts`) → `/api/agency/*` verified by `verifyUserRequest()` (`src/server/auth/verify-user.ts:63-138`).
3. **Least-Privilege Service Identities:** Replace single-key-only auth in `src/server/auth/verify-ayo.ts:170-210` with multi-identity lookup (`serviceIdentities` registry) keyed by `X-Ayo-Key-Id`, separating:
   - `hermes_research` (discovery, qualification, logging research signals)
   - `hermes_coordinator` (follow-ups, tasks/commitments, read-only pipeline/finance, drafting proposals, submitting approval requests)
   - Existing legacy `ayo_default` preserved temporarily during cutover only.
4. **Payload-Bound Human Approvals:** Every external action (outbound outreach, marketplace application, sending proposals/contracts, issuing discounts, refunds/reversals requested by agent, spending) requires an approved, unexpired, single-use record in `approvalRequests` bound via `computeApprovalPayloadHash()` and consumed atomically via `verifyAndConsumeApproval()` (`src/server/services/approval-service.ts:39-47`, `167-213`, `325-343`). Owner decisions remain strictly Firebase-ID-token only via `src/app/api/approvals/[id]/decide/route.ts`.
5. **Revenue Definition & Refund/Reversal Treatment:**
   - **Gross Collected (month `YYYY-MM` WAT):** Sum of `agencyPayments.amountNgnKobo` where `type === "payment"` and `status === "confirmed"` and `paymentDate` falls in `YYYY-MM`.
   - **Deductions (month `YYYY-MM` WAT):** Sum of `agencyPayments.amountNgnKobo` where `type` is `"refund"` or `"reversal"` and `status === "confirmed"` and `paymentDate` falls in `YYYY-MM` (cash-basis: deducted in the month the refund/reversal actually occurs, preserving prior closed months' figures unchanged).
   - **Confirmed Net Collections = Gross Collected − Refunds − Reversals.**
   - **Excluded from target attainment:** Pipeline value, accepted proposals, draft/issued/overdue invoices, and unconfirmed/pending payments.
   - **Adjustments:** Never mutate or delete an issued invoice or payment. Use explicit `void` (pre-payment / full cancellation with `voidReason`), `adjustment` credit/debit note (`agencyInvoices` docKind `"credit_note"` or `"debit_note"` referencing `adjustsInvoiceId`), `reversal` (erroneous entry), or `refund` (money returned to client).
6. **Preservation Guarantees:** Existing `tasks`, `commitments`, `approvalRequests`, `agentActivityLogs`, Demo Mode (`localStorage` isolation in `src/context/OSContext.tsx:250-269`), and historical VPS JSONL/SQLite archives remain intact. `deleteAllUserData()` (`src/lib/firestore-service.ts:313-327`) must **exclude** all `agency*` financial/activity collections and `agentActivityLogs`, and chunk remaining deletes at ≤ 450 docs per batch.

---

## 2. Resolved Data Model & TypeScript Interfaces

*(Extends `src/types/index.ts`. All money values are positive **integer minor units** — kobo for NGN, cents for USD/GBP — never floats.)*

### 2.1 Additive Extensions to Existing Types

```ts
// Add to Task (src/types/index.ts)
opportunityId?: string;
contactId?: string;

// Add to Commitment (src/types/index.ts)
opportunityId?: string;

// Add to ApprovalRequest (optional UI linkage; payloadHash remains authoritative)
resourceType?: "agencyOpportunity" | "agencyProposal" | "agencyInvoice" | "agencyPayment" | "externalAction";
resourceId?: string;
```

### 2.2 Resolved Enums & State Machines

**Opportunity Stages (`AgencyOpportunityStage`):**
- `lead` → `qualified`, `disqualified`, `paused`
- `qualified` → `outreach_pending_approval`, `contacted`, `disqualified`, `paused`
- `outreach_pending_approval` → `contacted` *(requires approved outreach token or owner action)*, `qualified`, `paused`, `disqualified`
- `contacted` → `discovery`, `proposal`, `lost`, `paused`
- `discovery` → `proposal`, `negotiation`, `lost`, `paused`
- `proposal` → `negotiation`, `won` *(owner-only)*, `lost`, `paused`
- `negotiation` → `proposal`, `won` *(owner-only)*, `lost`, `paused`
- `paused` → prior active stage (or `qualified` / `contacted` / `lost` / `disqualified`)
- `won` → terminal *(reopening requires owner-only override + reason logged)*
- `lost` / `disqualified` → `qualified` *(owner-only reopen)*

**Proposal States (`AgencyProposalStatus`):**
- `draft` → `pending_approval`, `superseded`, `withdrawn`
- `pending_approval` → `approved_internal` *(owner approval via `approvalRequests`)*, `draft` *(rejected/rework)*, `withdrawn`
- `approved_internal` → `sent` *(consumes approval token once if sent by agent, or owner sends directly)*, `draft`, `withdrawn`
- `sent` → `viewed`, `negotiating`, `accepted` *(owner-only)*, `rejected`, `expired`, `superseded`
- `viewed` → `negotiating`, `accepted` *(owner-only)*, `rejected`, `expired`, `superseded`
- `negotiating` → `superseded` *(new `version + 1` draft created)*, `accepted` *(owner-only)*, `rejected`, `expired`
- `accepted` / `rejected` / `expired` / `superseded` / `withdrawn` → terminal

**Contact Relationships:**
- Normalized M:N via **`agencyContacts.opportunityIds: string[]`** plus **`agencyOpportunities.primaryContactId?: string`** and **`agencyOpportunities.contactRoles?: Record<string, "decision_maker" | "champion" | "influencer" | "billing" | "technical" | "other">`** (avoids an extra join collection at agency scale while tracking role-per-deal cleanly).
- Deduplication keys on `agencyContacts`: normalized `emailLower`, `phoneE164`, and `whatsappJid`.

**FX-Rate Snapshot Rules:**
- Every monetary document (`agencyProposals`, `agencyInvoices`, `agencyPayments`) stores an **immutable snapshot** at creation/confirmation:
  - `currency: "NGN" | "USD" | "GBP"`
  - `fxRateToNgn: number` (`1` for NGN)
  - `fxRateSource: "manual_owner" | "cbn" | "bank_settlement" | "provider_quote"`
  - `fxRateAsOfDate: string` (`YYYY-MM-DD`)
  - `amountNgnKobo: number` (computed once via `Math.round(amountMinorUnits * fxRateToNgn)` for NGN kobo — never recomputed retroactively).
- **Payment Settlement FX Rule:** Invoices in USD/GBP track `paidTotalMinor` / `balanceMinor` in the **invoice's native currency**. Each `agencyPayments` row records both `invoiceAppliedMinor` (reduces invoice balance) and actual NGN `amountNgnKobo` settled (`fxRateToNgn` = actual bank settlement rate when received).

### 2.3 Final Collection Schemas (New Collections, All Server-Write-Only)

```ts
export type CurrencyCode = "NGN" | "USD" | "GBP";
export type AgencySourceType = "direct" | "freelance" | "referral";
export type AgencyOpportunityStage =
  | "lead"
  | "qualified"
  | "outreach_pending_approval"
  | "contacted"
  | "discovery"
  | "proposal"
  | "negotiation"
  | "won"
  | "lost"
  | "disqualified"
  | "paused";

export interface FxSnapshot {
  currency: CurrencyCode;
  fxRateToNgn: number; // 1 for NGN; stored at write time, never mutated retroactively
  fxRateSource: "manual_owner" | "cbn" | "bank_settlement" | "provider_quote";
  fxRateAsOfDate: string; // YYYY-MM-DD (Africa/Lagos)
}

/** Collection: agencySettings/{userId} */
export interface AgencySettings {
  id: string; // == userId
  userId: string;
  monthlyRevenueTargetNgnKobo: number; // default 200_000_000 (₦2,000,000)
  defaultCurrency: CurrencyCode; // "NGN"
  invoicePrefix: string; // e.g. "INV"
  defaultPaymentTermsDays: number; // e.g. 14
  defaultFxRatesToNgn: Partial<Record<CurrencyCode, { rate: number; asOfDate: string }>>;
  updatedAt: string;
  updatedBy: string;
}

/** Collection: agencyOpportunities/{id} */
export interface AgencyOpportunity {
  id: string; // opp_* | opp_idem_* | opp_mig_*
  userId: string;
  sourceType: AgencySourceType;
  sourcePlatform?: string; // e.g. "upwork", "linkedin", "google_maps", "referral"
  externalRef?: string; // dedupe key (platform:listingId or normalized domain)
  companyName: string;
  title: string;
  stage: AgencyOpportunityStage;
  previousStage?: AgencyOpportunityStage;
  qualificationScore: number; // 0..100
  buyingSignals: string[];
  evidenceSummary: string;
  evidenceUrls: string[];
  estimatedValueMinor?: number; // integer kobo/cents
  fxSnapshot?: FxSnapshot;
  estimatedValueNgnKobo?: number;
  probabilityPct: number; // 0..100
  expectedCloseDate?: string; // YYYY-MM-DD
  nextFollowUpDate?: string; // YYYY-MM-DD (Africa/Lagos)
  primaryContactId?: string;
  contactRoles: Record<string, "decision_maker" | "champion" | "influencer" | "billing" | "technical" | "other">;
  linkedGoalId?: string;
  linkedProjectId?: string;
  lossReason?: string;
  disqualificationReason?: string;
  outreachApprovalId?: string; // links to approvalRequests
  createdBy: "user" | "hermes_research" | "hermes_coordinator" | "migration";
  archived: boolean;
  version: number; // optimistic concurrency counter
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
  emailLower?: string; // dedupe index
  phoneE164?: string; // dedupe index
  whatsappJid?: string; // dedupe index
  linkedinUrl?: string;
  preferredChannel?: "whatsapp" | "email" | "phone" | "linkedin" | "meeting";
  doNotContact: boolean; // agent can NEVER clear true -> false
  doNotContactReason?: string;
  opportunityIds: string[];
  notes?: string;
  createdBy: "user" | "hermes_research" | "hermes_coordinator" | "migration";
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** Collection: agencyActivities/{id} (APPEND-ONLY) */
export type AgencyActivityType =
  | "research_signal"
  | "qualification_update"
  | "stage_change"
  | "whatsapp_in"
  | "whatsapp_out"
  | "email_in"
  | "email_out"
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
  | "note";

export interface AgencyActivity {
  id: string; // act_* | act_idem_* | act_mig_*
  userId: string;
  opportunityId: string;
  contactId?: string;
  type: AgencyActivityType;
  direction: "inbound" | "outbound" | "internal";
  channel: "whatsapp" | "email" | "phone" | "linkedin" | "meeting" | "web" | "system";
  summary: string;
  metadata?: Record<string, string | number | boolean | null>; // sanitized, no secrets
  externalMessageId?: string; // dedupe key for WhatsApp/email webhooks
  approvalRequestId?: string; // required for outbound external actions by agents
  occurredAt: string; // ISO-8601
  actor: "user" | "hermes_research" | "hermes_coordinator" | "system" | "migration";
  requestId: string;
  createdAt: string;
}

/** Collection: agencyProposals/{id} */
export type AgencyProposalStatus =
  | "draft"
  | "pending_approval"
  | "approved_internal"
  | "sent"
  | "viewed"
  | "negotiating"
  | "accepted"
  | "rejected"
  | "expired"
  | "superseded"
  | "withdrawn";

export interface AgencyProposal {
  id: string; // prp_* | prp_idem_* | prp_mig_*
  userId: string;
  opportunityId: string;
  version: number; // monotonically increasing per opportunity
  parentProposalId?: string;
  docType: "proposal" | "contract" | "sow";
  title: string;
  scopeSummary: string;
  amountMinor: number; // integer minor units
  fxSnapshot: FxSnapshot;
  amountNgnKobo: number;
  status: AgencyProposalStatus;
  approvalRequestId?: string; // required before pending_approval -> approved_internal -> sent
  storagePath?: string; // private Firebase Storage path (never public URL)
  validUntil?: string; // YYYY-MM-DD
  sentAt?: string;
  respondedAt?: string;
  negotiationNotes?: string;
  createdBy: "user" | "hermes_coordinator" | "migration";
  createdAt: string;
  updatedAt: string;
}

/** Collection: agencyInvoices/{id} (IMMUTABLE AFTER ISSUED; ADJUST VIA CREDIT/DEBIT NOTE OR VOID) */
export type AgencyInvoiceStatus =
  | "draft"
  | "issued"
  | "partially_paid"
  | "paid"
  | "overdue" // computed or materialized
  | "void";

export interface AgencyInvoiceLineItem {
  id: string;
  description: string;
  quantity: number; // integer or decimal qty; lineTotalMinor is authoritative integer
  unitPriceMinor: number;
  lineTotalMinor: number;
}

export interface AgencyInvoice {
  id: string; // inv_* | inv_idem_* | inv_mig_*
  userId: string;
  opportunityId: string;
  proposalId?: string;
  docKind: "invoice" | "credit_note" | "debit_note";
  adjustsInvoiceId?: string; // required for credit_note / debit_note
  invoiceNumber: string; // e.g. INV-2026-0001 (transactional counter)
  status: AgencyInvoiceStatus;
  issueDate: string; // YYYY-MM-DD (Africa/Lagos)
  dueDate: string; // YYYY-MM-DD (Africa/Lagos)
  lineItems: AgencyInvoiceLineItem[];
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number; // immutable once issued
  fxSnapshot: FxSnapshot;
  totalNgnKobo: number; // immutable once issued
  // Derived fields maintained strictly inside agencyPayments transactions:
  paidTotalMinor: number; // payments - reversals - refunds (applied to this invoice)
  creditAppliedMinor: number; // linked credit_notes applied
  balanceMinor: number; // max(0, totalMinor - paidTotalMinor - creditAppliedMinor)
  paidNgnKobo: number; // sum of confirmed net NGN settled against this invoice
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
  id: string; // pay_* | pay_idem_* | pay_mig_*
  userId: string;
  invoiceId: string;
  opportunityId: string;
  type: AgencyPaymentType;
  reversesPaymentId?: string; // required when type === "reversal" | "refund"
  status: "confirmed"; // unconfirmed bank alerts stay in agencyActivities, never here
  invoiceAppliedMinor: number; // positive integer in invoice.fxSnapshot.currency
  fxSnapshot: FxSnapshot; // settlement-day FX rate
  amountNgnKobo: number; // positive integer; sign derived strictly from `type`
  paymentDate: string; // YYYY-MM-DD (Africa/Lagos) — governs monthly revenue bucket
  method: "bank_transfer" | "card" | "paystack" | "flutterwave" | "crypto" | "cash" | "other";
  reference: string; // bank/gateway reference (deduped per userId+method+reference)
  notes?: string;
  recordedBy: string; // strictly owner UID (or "migration")
  recordedAt: string;
}

/** Collection: agencyCounters/{userId}_{year} (server-only sequential invoice numbering) */
export interface AgencyCounter {
  id: string;
  userId: string;
  year: number;
  lastInvoiceSeq: number;
  updatedAt: string;
}

/** Collection: serviceIdentities/{keyId} (server-only multi-agent auth registry) */
export interface ServiceIdentity {
  keyId: string; // sent in X-Ayo-Key-Id header
  actorName: "ayo_default" | "hermes_research" | "hermes_coordinator";
  targetUserId: string;
  apiKeyHashSha256: string; // never store plaintext keys
  signingSecretRef: string; // env var name holding HMAC secret (never store secret in Firestore)
  previousApiKeyHashSha256?: string;
  previousSigningSecretRef?: string;
  allowedScopes: string[];
  rateLimitPerMinute: number;
  enabled: boolean;
  revokedAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** Collection: idempotencyKeys/{sha256(actor:userId:key)} (server-only TTL) */
export interface IdempotencyRecord {
  id: string;
  userId: string;
  actor: string;
  key: string;
  endpoint: string;
  requestBodyHash: string; // SHA-256 of canonical JSON body — mismatch => HTTP 409
  resourceId: string;
  responseStatus: number;
  createdAt: string;
  expiresAt: Date; // Firestore TTL (7 days)
}
```

**Payment Reconciliation Rule:**
- Every `agencyPayments` write executes in a single Firestore transaction that reads the target `agencyInvoice` and **recomputes** `paidTotalMinor`, `creditAppliedMinor`, `balanceMinor`, `paidNgnKobo`, and `status` (`paid` when `balanceMinor === 0`, `partially_paid` when `0 < balanceMinor < totalMinor`, `issued` when `balanceMinor === totalMinor`).
- Overpayments are **rejected with `409 overpayment_not_allowed`** (must be explicitly handled as a separate credit note/deposit invoice).
- A `reversal` or `refund` **must** specify `reversesPaymentId`, and total reversed/refunded against a payment cannot exceed the original payment's `invoiceAppliedMinor`.

---

## 3. Final API Route & Authorization Matrix

*(All mutation endpoints require `Idempotency-Key`, `.strict()` Zod validation, `Cache-Control: no-store`, and durable per-identity rate limiting.)*

### 3.1 Owner-Only API (`/api/agency/*` — Firebase ID Token via `verifyUserRequest()` Only)

Agents (`X-Ayo-Key-Id` / `AYO_API_KEY`) are **always rejected with `401/403`** on `/api/agency/*`.

| Method & Route | Purpose / Safeguard |
|---|---|
| `GET / PATCH /api/agency/settings` | Read/update `monthlyRevenueTargetNgnKobo`, `defaultPaymentTermsDays`, FX defaults. |
| `GET / POST /api/agency/opportunities` | List (paginated) or create opportunity. |
| `PATCH /api/agency/opportunities/[id]` | Full stage edits (incl. `won`, reopen `lost`/`disqualified`), archive, `expectedCloseDate`. |
| `GET / POST /api/agency/contacts` | List or create contact. |
| `PATCH /api/agency/contacts/[id]` | Update contact, including setting/clearing `doNotContact`. |
| `GET / POST /api/agency/activities` | List timeline or log manual call/meeting/note (append-only). |
| `POST /api/agency/proposals` | Create draft proposal or new revision (`version + 1`). |
| `POST /api/agency/proposals/[id]/transition` | Move `draft -> pending_approval -> approved_internal -> sent -> accepted/rejected/withdrawn`. |
| `GET / POST /api/agency/invoices` | List invoices or create `draft` / `credit_note` / `debit_note`. |
| `POST /api/agency/invoices/[id]/issue` | Assigns sequential `invoiceNumber` from `agencyCounters`, locks totals & `fxSnapshot` immutably. |
| `POST /api/agency/invoices/[id]/void` | Requires `voidReason`; blocked (`409`) if `paidTotalMinor > 0` (must refund/reverse payments first). |
| `POST /api/agency/invoices/[id]/payments` | Records `payment` (owner confirms bank receipt), `refund`, or `reversal` transactionally. |
| `GET /api/agency/revenue/summary` | Returns gross collected, refunds, reversals, **net collections vs ₦2M target**, AR aging, weighted pipeline (`Africa/Lagos` period boundaries). |

### 3.2 Agent Service API (`/api/ayo/v1/agency/*` — HMAC + `serviceIdentities` Only)

| Method & Route | Required Scope | `hermes_research` | `hermes_coordinator` | Restrictions |
|---|---|:---:|:---:|---|
| `GET /api/ayo/v1/agency/opportunities` | `agency:opportunities:read` | YES | YES | Paginated; excludes `archived` by default. |
| `POST /api/ayo/v1/agency/opportunities` | `agency:opportunities:write` | YES | YES | Initial stage restricted to `lead` or `qualified`; deduped by `externalRef`. |
| `GET /api/ayo/v1/agency/opportunities/[id]` | `agency:opportunities:read` | YES | YES | Read-only detail. |
| `PATCH /api/ayo/v1/agency/opportunities/[id]` | `agency:opportunities:write` | YES *(limited)* | YES *(limited)* | `hermes_research` may only update `qualificationScore`, `buyingSignals`, `evidenceSummary`, `evidenceUrls`, `lead -> qualified/paused/disqualified`. Neither identity can set `won` or bypass `outreach_pending_approval`. |
| `GET /api/ayo/v1/agency/contacts` | `agency:contacts:read` | YES | YES | Lookup by email/phone/JID for dedupe. |
| `POST / PATCH /api/ayo/v1/agency/contacts` | `agency:contacts:write` | YES | YES | Cannot clear `doNotContact: true`. |
| `GET /api/ayo/v1/agency/activities` | `agency:activities:read` | YES | YES | Filter by `opportunityId` / date range. |
| `POST /api/ayo/v1/agency/activities` | `agency:activities:write` | YES | YES | Append-only; outbound types (`whatsapp_out`, `email_out`, `proposal_sent`) **require** valid unconsumed `approvalRequestId`. Deduped by `externalMessageId`. |
| `GET /api/ayo/v1/agency/proposals` | `agency:proposals:read` | NO | YES | Read-only status/drafts. |
| `POST /api/ayo/v1/agency/proposals` | `agency:proposals:write` | NO | YES | **Draft-only (`status: "draft"`).** |
| `POST /api/ayo/v1/agency/proposals/[id]/send` | `agency:proposals:send_approved` | NO | YES *(gated)* | **Must** supply approved `approvalRequestId` matching `actionType: "agency.proposal.send"` + exact `payloadHash` (`proposalId`, `version`, `amountMinor`, `currency`, `recipientContactId`). Consumes token atomically. |
| `GET /api/ayo/v1/agency/invoices` | `agency:finance:read` | NO | YES | Read-only for overdue reminders. **No write/void/payment endpoints.** |
| `GET /api/ayo/v1/agency/revenue/summary` | `agency:finance:read` | NO | YES | Net collections vs ₦2M target for briefings/reviews. |

*(Existing `/api/ayo/v1/tasks*`, `/commitments*`, `/approvals*`, `/briefings*`, `/reviews*`, `/workflows*` remain untouched for `hermes_coordinator`, while `hermes_research` gets **none** of those scopes.)*

---

## 4. Firestore Security Rules Changes (`firestore.rules`)

Extend `firestore.rules:129-152` following the existing `approvalRequests` / `agentActivityLogs` server-only write pattern:

```javascript
// All Agency CRM collections: authenticated owner read-only; ALL writes strictly via server API (Admin SDK)
match /agencySettings/{userId} {
  allow read: if isOwner(userId);
  allow write: if false;
}
match /agencyOpportunities/{opportunityId} {
  allow read: if isResourceOwner();
  allow write: if false;
}
match /agencyContacts/{contactId} {
  allow read: if isResourceOwner();
  allow write: if false;
}
match /agencyActivities/{activityId} {
  allow read: if isResourceOwner();
  allow write: if false;
}
match /agencyProposals/{proposalId} {
  allow read: if isResourceOwner();
  allow write: if false;
}
match /agencyInvoices/{invoiceId} {
  allow read: if isResourceOwner();
  allow write: if false;
}
match /agencyPayments/{paymentId} {
  allow read: if isResourceOwner();
  allow write: if false;
}

// Strictly server/Admin SDK only (no browser read or write)
match /agencyCounters/{counterId} {
  allow read, write: if false;
}
match /serviceIdentities/{keyId} {
  allow read, write: if false;
}
match /idempotencyKeys/{idemId} {
  allow read, write: if false;
}
```

Existing `tasks` and `commitments` rules (`firestore.rules:59-64`, `122-127`) remain compatible with optional `opportunityId` / `contactId` fields.

---

## 5. Required Composite Indexes & TTL (`firestore.indexes.json`)

Extend `firestore.indexes.json` with **only** indexes backed by real queries:

| Collection | Composite Fields | Query Served |
|---|---|---|
| `agencyOpportunities` | `(userId ASC, archived ASC, stage ASC, nextFollowUpDate ASC)` | Pipeline Kanban & follow-ups due today |
| `agencyOpportunities` | `(userId ASC, archived ASC, updatedAt DESC)` | Paginated overview list |
| `agencyOpportunities` | `(userId ASC, externalRef ASC)` | Dedupe lookup on ingest |
| `agencyContacts` | `(userId ASC, updatedAt DESC)` | Paginated contact directory |
| `agencyContacts` | `(userId ASC, emailLower ASC)` / `(userId ASC, phoneE164 ASC)` / `(userId ASC, whatsappJid ASC)` | Exact dedupe lookup scoped to `userId` |
| `agencyActivities` | `(userId ASC, opportunityId ASC, occurredAt DESC)` | Deal room interaction timeline |
| `agencyActivities` | `(userId ASC, occurredAt DESC)` | Global recent agency activity feed |
| `agencyActivities` | `(userId ASC, externalMessageId ASC)` | WhatsApp/email dedupe |
| `agencyProposals` | `(userId ASC, opportunityId ASC, version DESC)` | Proposal version history |
| `agencyInvoices` | `(userId ASC, status ASC, dueDate ASC)` | Overdue/unpaid AR list |
| `agencyInvoices` | `(userId ASC, opportunityId ASC, issueDate DESC)` | Deal room invoice list |
| `agencyPayments` | `(userId ASC, paymentDate DESC)` | Monthly net collections report (WAT) |
| `agencyPayments` | `(userId ASC, invoiceId ASC)` | Payment reconciliation per invoice |

**TTL fieldOverride addition:**
- `idempotencyKeys.expiresAt`: `ttl: true, indexes: []` (mirrors existing `ayoNonces.expiresAt` override in `firestore.indexes.json:19-26`).

Also recommended: add `firebase.json` in repo root pointing to `firestore.rules` and `firestore.indexes.json` so deployments are version-controlled.

---

## 6. Transaction & Audit-Write Design

Every state-changing CRM operation executes in a **single Firestore `runTransaction()`** with fail-closed auditing (removing `.catch(() => {})` on financial/approval/stage writes):

1. **Pre-transaction:** Auth (`verifyUserRequest` or `verifyAyoRequest`) → durable rate limit check (Firestore minute-bucket or Upstash Redis; replaces in-memory `src/server/rate-limit.ts`) → Zod `.strict()` validation → compute `requestBodyHash`.
2. **Inside `db.runTransaction()`:**
   - **Idempotency check:** Read `idempotencyKeys/{sha256(actor:userId:key)}`. If exists:
     - If `requestBodyHash` matches → return cached resource (`200`, `idempotentReplay: true`).
     - If `requestBodyHash` differs → throw `409 idempotency_payload_mismatch`.
   - **Domain reads & guards:** Read entity, verify `userId` ownership, check `expectedVersion` (optimistic concurrency → `409 version_conflict`), validate state-machine transition and scope restrictions.
   - **Approval consumption (if required):** Perform `approvalRequests` read/hash check/set `consumedAt` inside the **same transaction** (extend `src/server/services/approval-service.ts:167-213` to accept an optional `tx`).
   - **Domain write(s):** Write entity (e.g., `agencyPayments`), recompute derived parent (`agencyInvoices.paidTotalMinor`, `balanceMinor`, `paidNgnKobo`, `status`), or increment `agencyCounters.lastInvoiceSeq`.
   - **Timeline + Audit writes:** Write `agencyActivities` record (when opportunity-scoped) AND `agentActivityLogs` record (sanitized via `sanitizeAuditSummary()` from `src/server/services/audit-service.ts:48-57`, storing `actor`, `action`, `resourceType`, `resourceId`, `requestId`, `channel`, `status`, `summary`).
   - **Commit idempotency record:** Write `idempotencyKeys` doc (`expiresAt = now + 7d`).
3. **Failure behavior:** If audit write or balance recalculation fails, the **entire transaction rolls back** — zero orphaned payments or unaudited stage changes.

---

## 7. Migration & Reconciliation Specification

*(No historical files on the VPS were inspected — exact column/field names remain an open prerequisite before scripting.)*

1. **Read-Only Extraction:** Take consistent backups of VPS SQLite DB(s) (via `.backup`) and copy JSONL files to an isolated staging directory. Compute and record SHA-256 checksums.
2. **Deterministic IDs:** Prefix every migrated doc with `*_mig_<sha256(sourceSystem:sourceTable:sourceId).slice(0,20)>` so reruns are 100% idempotent.
3. **CLI Script (`scripts/migrate-agency-crm.ts`):**
   - Modes: `--dry-run` (default, zero writes), `--commit --env=staging`, `--commit --env=production` (requires explicit owner approval flag).
   - **Quarantine file:** Any row failing Zod validation, unknown currency, unparseable date, negative amount, or missing parent FK is written to `migration-quarantine-<ts>.jsonl` with reason — **never** silently skipped or coerced.
   - **Deduplication rules:** Contacts match on `(emailLower | phoneE164 | whatsappJid)`; opportunities match on `externalRef` or normalized `(companyName + title)`; activities match on `externalMessageId`. Duplicates are logged to `migration-dedupe-<ts>.jsonl`.
4. **Import Order:** `agencySettings` → `agencyContacts` → `agencyOpportunities` → `agencyActivities` → `agencyProposals` → `agencyInvoices` → `agencyPayments` (recomputing invoice paid balances from imported payments).
5. **Reconciliation Sign-off Report (must show 0 unexplained variance):**
   - Row counts: `source == imported + deduped + quarantined`.
   - Financial totals in integer kobo/cents: sum of invoices, payments, refunds, reversals, open balances, and monthly net collections per `YYYY-MM` (`Africa/Lagos`).
   - Archive source SQLite/JSONL read-only for 30 days post-cutover.

---

## 8. Test Cases & Rollback Plan

### Required Test Suites (`npm test` = `tsx --test tests/*.test.ts` + Firebase Emulator)
- **Auth & Service Identity (`tests/agency-security.test.ts`):**
  - Missing/bad Bearer key, invalid HMAC, expired timestamp, replayed nonce → `401`.
  - `hermes_research` calling `proposals`, `invoices`, `revenue`, `approvals`, or `won` stage → `403`.
  - `hermes_coordinator` calling any `/api/agency/*` owner route or `invoices`/`payments` write → `403`.
  - Idempotency key reused with same payload → `200 replay`; reused with different payload → `409`.
  - Distributed rate limiter blocks requests exceeding per-identity `rateLimitPerMinute` → `429`.
- **Pipeline, Contacts & Approvals (`tests/agency-crm.test.ts`):**
  - Valid/invalid opportunity stage transitions + transactional `agencyActivities` (`stage_change`) write.
  - `doNotContact: true` cannot be cleared by either agent identity.
  - Outbound activity / proposal send rejected without approved `approvalRequestId`, rejected on `payloadHash` mismatch, rejected on expired token, rejected on second use.
- **Financial Integrity & Revenue (`tests/agency-finance.test.ts`):**
  - Sequential invoice numbering under concurrent issuance (no duplicates/gaps within transaction).
  - Partial payment → `partially_paid`; final payment → `paid`; overpayment → `409`.
  - Void blocked (`409`) when payments exist; credit note reduces `balanceMinor`; reversal/refund restores balance and deducts from **refund/reversal month** net collections (prior closed month untouched).
  - FX snapshot immutability: updating `agencySettings.defaultFxRatesToNgn` does **not** alter historical invoice/payment `amountNgnKobo`.
  - `Africa/Lagos` month-boundary test: `2026-12-31T23:30:00.000Z` (`2027-01-01 00:30 WAT`) counts toward **January 2027**, not December 2026.
- **Firestore Rules Emulator Test:** Verify browser client **cannot** write/update/delete any `agency*` collection, cannot read `agencyCounters`/`serviceIdentities`/`idempotencyKeys`, and cannot read another user's docs.
- **Existing Regression:** All 35 existing tests (`phase1`–`phase4`), `npm run typecheck`, `npm run lint`, and `npm run build` remain green.

### Rollback Plan
- **API / UI:** Vercel instant rollback to prior deployment; gate `/agency` sidebar nav in `src/components/layout/AppShell.tsx:38-53` behind `NEXT_PUBLIC_AGENCY_CRM_ENABLED`.
- **Agent Access:** Set `enabled: false` / `revokedAt` on an individual `serviceIdentities` doc (instant per-agent kill switch) or `AYO_AUTH_DISABLED=true` globally.
- **Data Safety:** All new collections are additive (`agency*`); `deleteAllUserData()` (`src/lib/firestore-service.ts:313-327`) explicitly excludes `agencyInvoices`, `agencyPayments`, `agencyProposals`, `agencyActivities`, and `agentActivityLogs`.

---

## 9. Revised Phased Implementation Plan & Dependencies

| Phase | Scope | Dependencies | Exit Criteria |
|---|---|---|---|
| **Phase 0 — Security & Rules Prerequisite** | Add `firebase.json`, update `firestore.rules` & `firestore.indexes.json`, add `"test"` script to `package.json`, exclude financial/audit collections & chunk `deleteAllUserData()`, implement `serviceIdentities` lookup + durable rate limiter + `idempotencyKeys` payload-hash check in `verify-ayo.ts`. | Decisions in §11 approved | Existing 35 tests + new auth/rate-limit/idempotency tests + rules emulator tests pass. |
| **Phase 1 — Pipeline, Contacts & Activities API** | Types in `src/types/index.ts`, `agency-opportunity-service`, `agency-contact-service`, `agency-activity-service`, `/api/agency/*` (owner) + `/api/ayo/v1/agency/*` (research/coordinator), optional `Task.opportunityId` / `Commitment.opportunityId`. | Phase 0 | Full CRUD, dedupe, stage machine, `doNotContact` guard, and transactional audit writes pass tests. |
| **Phase 2 — Proposals, Invoices, Payments & Revenue API** | `agency-proposal-service`, `agency-finance-service` (immutable invoices, sequential numbering, partial payments, refunds/reversals, credit notes, FX snapshots), approval consumption in same tx, `Africa/Lagos` net-collections summary API vs ₦2M target. | Phase 1 | All financial, FX immutability, reversal, and WAT month-boundary tests pass. |
| **Phase 3 — Personal OS Agency UI** | `/agency`, `/agency/pipeline`, `/agency/opportunities/[id]`, `/agency/contacts`, `/agency/finance`, Executive KPI card, Settings ₦2M target, `onSnapshot` read-only sync, Demo Mode sample CRM dataset (all writes via `/api/agency/*`). | Phase 1, 2 | Desktop/mobile verified; zero direct client Firestore writes to `agency*`; Demo Mode isolated. |
| **Phase 4 — Historical Migration** | Read-only VPS SQLite/JSONL schema profile → dry-run importer → quarantine review → staging commit → approved production commit. | Phase 1, 2 | 0 unexplained variance in counts & kobo totals; 30-day archive verified. |
| **Phase 5 — Hermes Identities, MCP, Skill & Cron** | Issue `hermes_research` & `hermes_coordinator` credentials, extend `/root/.hermes/tools/personal-os-mcp/server.py`, install dedicated `agency-lead-generation` skill, update daily cron prompt, smoke-test end-to-end. | Phase 0–4 + owner approval | Live discovery → qualification → approval request → owner approve → send → invoice → payment verified. |

---

## 10. Separate Specification: `agency-lead-generation` Hermes Skill & Daily Cron Prompt

*(Planning spec only — do NOT modify VPS files or cron jobs yet.)*

### 10.1 Skill Design (`/root/.hermes/skills/agency-lead-generation/SKILL.md`)
**Why a separate skill:** As documented in `docs/AYO_VPS_INFRASTRUCTURE_INSPECTION_REPORT.md`, Hermes's self-improvement curator automatically patches `/root/.hermes/skills/ayo-chief-of-staff/`. Keeping Agency CRM protocol in a dedicated `agency-lead-generation` skill prevents automated edits from drifting API contracts or approval rules.

**Sections to include in `SKILL.md`:**
1. **Identity & Boundaries:** Use `hermes_research` tools for discovery/qualification and `hermes_coordinator` tools for follow-ups/briefings/drafts. Never bypass Personal OS APIs, never write to local SQLite/JSONL as source of truth, never touch secrets, never claim an invoice is paid or revenue is collected unless returned by `agency_get_revenue_summary`.
2. **Canonical Qualification Rubric (0–100):** Evidence-backed scoring (budget/revenue fit, urgency/buying signal, decision-maker reachability, service fit, competition/timeline). Store exact evidence URLs and concise summaries in `evidenceSummary` and `buyingSignals`.
3. **Deduplication Protocol (Read-Before-Write):** Always query `agency_list_opportunities` / `agency_list_contacts` before creating records; supply deterministic `externalRef` and `Idempotency-Key`. Respect `doNotContact: true` unconditionally.
4. **Hard Human-Approval Gates:** Never send outbound WhatsApp/email outreach, submit Upwork/freelance applications, send proposals/contracts, quote discounts, or commit spend directly. Always submit an approval request via `create_approval_request` with exact `actionType`, `summary`, `rationale`, and complete `payload`, then notify Oluwaseun to approve inside Personal OS (`/ayo`).
5. **Timezone & Formatting:** All dates in `Africa/Lagos` (`YYYY-MM-DD`). Human personal-assistant tone (matching existing `personal-os` skill voice).

### 10.2 Revised Daily Agency Lead-Generation Cron Prompt (`Africa/Lagos`)
*(Target schedule TBD — see §11. Runs separately from the 07:00 Morning Briefing so research noise doesn't bloat the executive brief.)*

```text
Run the Daily Agency Lead Generation & Pipeline Hygiene cycle for today in Africa/Lagos (WAT) using the agency-lead-generation skill and Personal OS MCP tools.

1. Revenue & Pipeline Check:
   - Call agency_get_revenue_summary (current WAT month vs ₦2,000,000 confirmed net collections target).
   - Call agency_list_opportunities(archived=false) to review open stages, follow-ups due today, and overdue follow-ups.
   - Check list_approvals(status="pending") for any outreach or proposal approvals waiting on Oluwaseun.

2. Research & Qualification (no external outreach or applications):
   - Identify up to 5 high-fit direct prospects, freelance opportunities, or referral leads with verifiable buying signals.
   - Before saving each candidate, deduplicate via agency_list_opportunities / agency_list_contacts.
   - Create qualified leads via agency_create_opportunity (stage="lead" or "qualified", deterministic externalRef and idempotencyKey) and log evidence via agency_create_activity (type="research_signal").
   - Never contact anyone, never apply to jobs, and never clear doNotContact flags.

3. Drafts & Approval Requests (for top 1-3 ready leads only):
   - If a qualified lead is ready for outreach, propose the exact message/application via create_approval_request (actionType="agency.outreach.send" or "agency.application.submit") and wait for approval in Personal OS (/ayo).
   - Do not mark any proposal as sent or any opportunity as won.

4. Summary & Audit:
   - Record workflow status via record_workflow_run (if agency workflow key is added to allowlist).
   - Deliver a concise human-style summary starting with: "Good morning, Oluwaseun, here is today's agency pipeline update..." covering: MTD confirmed net collections vs ₦2,000,000, new qualified leads added, follow-ups due today, pending approvals needing your click, and any blocked items.
```

---

## 11. Unresolved Questions & Decisions Requiring Approval

1. **Collection Naming:** Confirm **`agency*` camelCase** (`agencyOpportunities`, `agencyContacts`, `agencyActivities`, `agencyProposals`, `agencyInvoices`, `agencyPayments`, `agencySettings`, `agencyCounters`) to match existing collections in `firestore.rules`, rather than `snake_case`.
2. **Distributed Rate Limiter Backend:** Choose **Firestore minute-bucket counters** (zero new vendor/env vars, slightly higher write cost) vs **Upstash Redis** (faster, separate free-tier account & env vars on Vercel).
3. **Service Identity Secret Storage:** Confirm whether `serviceIdentities` keys/scopes live in **Vercel env vars** (zero extra Firestore reads, redeploy to change scopes) or **Firestore `serviceIdentities` collection + secret env refs** (instant revocation/scope editing without redeploy).
4. **Revenue Recognition on Multi-Currency Invoices:** Confirm **actual NGN settled amount on payment date** (`amountNgnKobo`) counts toward the ₦2,000,000 monthly target, and refunds/reversals deduct in the **month refunded/reversed** (cash basis) rather than restating closed prior months.
5. **Sequential Invoice Number Format & Tax:** Confirm format (e.g., `INV-2026-0001` resetting yearly) and whether VAT (`7.5%` Nigeria standard) should be an optional per-invoice line/field (default `0`).
6. **Workflow Key Allowlist:** Confirm whether to add `agency_lead_generation` to `WorkflowKey` (`src/types/index.ts:288-292`) and `ALLOWED_WORKFLOW_KEYS` (`src/server/services/workflow-service.ts:10-15`), plus your preferred daily cron schedule & delivery channel (Telegram, WhatsApp, or both).
7. **Historical Data Profiling:** Before Phase 4, confirm paths of the historical JSONL and SQLite files on `ayo-vps` and approve a strictly read-only schema inspection of them.
8. **Firebase Config Source of Truth:** Confirm whether to introduce `firebase.json` in Phase 0 and whether staging uses a separate Firebase project or the production project with Emulator tests.

