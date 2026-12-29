# Personal OS — Agency CRM Implementation Specification v1.1

**Document Status:** AUTHORITATIVE — **Supersedes** `AGENCY_CRM_ARCHITECTURE_AUDIT.md` (recommendations), `AGENCY_CRM_IMPLEMENTATION_SPEC.md`, and `AGENCY_CRM_FINAL_SPECIFICATION.md`.  
**Date:** 2026-12-29  
**Codebase Baseline:** `master` @ `bd62f0c4249158436707afbe000e82f77bd92036`  
**Mode:** Documentation-only contract (zero code, config, Firebase, Vercel, VPS, skill, or cron changes made)  
**Canonical Timezone:** `Africa/Lagos` (WAT, UTC+1, no DST) via `src/lib/recurrence.ts`  
**Monthly Revenue Target:** **₦2,000,000** (`200_000_000` kobo) **cash-basis confirmed NGN net collections**

---

## 1. Decision Record (Adopted Defaults)

| ID | Topic | Adopted v1.1 Decision | Rationale / Operational Effect |
|---|---|---|---|
| D-01 | Outbound Email | **`manual_owner` confirmation at launch** | Zero vendor delay; add Resend/SES adapter behind `adapterKey: "email"` later. |
| D-02 | Outbound WhatsApp | **Hermes VPS bridge pull/report** with `manual_owner` fallback | Reuses existing VPS bridge without exposing loopback `:3000`; official Cloud API deferred. |
| D-03 | Rate Limiting | **Firestore minute-bucket counters** behind async `RateLimiter` interface | Zero new vendor/env vars for ≤ 30 RPM per identity; drop-in swap to Upstash Redis if contention arises. |
| D-04 | Non-Prod Testing | **Firebase Emulator Suite** + **separate staging Firebase project** | Emulator runs CI rules/transaction tests; staging validates preview deployments & Phase 4 migration. |
| D-05 | Historical Migration | **Deferred** until separately authorized read-only VPS inspection | No VPS access or importer scripting before schema profiling is explicitly approved. |
| D-06 | Invoice Tax Label | **Configurable `taxLabel`**, defaulting to `"VAT"` when `taxRateBps > 0` | `taxRateBps: 0` default hides tax line; supports 7.5% Nigeria VAT (`750` bps) or custom labels. |
| D-07 | Execution Alerts | **WhatsApp primary** + visible banner in `/ayo` Control Center | Matches existing 9 AM WAT transition channel; flags `failed_terminal` & `unknown_outcome`. |
| D-08 | Partial Reversals | **Exact final-leg remainder reconciliation** | Eliminates ±1–2 kobo rounding residue across multi-part reversals. |
| D-09 | Credit Notes | **Reject `creditNote.totalMinor > target.balanceMinor` in v1** (`409`) | Prevents hidden negative balances; cash returns require explicit `refund` entries. |
| D-10 | Invoice Math | **Integer minor units**, discount before tax, deterministic half-up rounding | Eliminates floating-point drift; validated server-side. |
| D-11 | Execution Lease Recovery | **Expired external-send leases → `unknown_outcome`** (never auto-retry) | Prevents duplicate outbound WhatsApp/email/proposal sends after worker crash. |
| D-12 | Proposal Versioning | **New `version + 1` supersedes prior `draft`/`negotiating`**; `accepted` does **not** auto-mark opportunity `won` | Clean version history; supports multi-proposal & retainer deals. |
| D-13 | Collection Naming | **`agency*` camelCase** top-level collections | Matches existing `firestore.rules` naming convention. |
| D-14 | Service Identity Registry | **Firestore `serviceIdentities/{keyId}`**; secrets strictly in **Vercel env vars** | Instant `0s`-lag revocation; zero plaintext secrets in Firestore. |
| D-15 | Revenue Recognition | **Cash-basis NGN net collections** on `paymentDate` (WAT) | Refunds/reversals deduct in month occurred; closed prior months stay immutable. |
| D-16 | Invoice Numbering | **`INV-YYYY-NNNN`** (assigned strictly on `/issue`, never on draft) | Sequential per user per WAT year via atomic counter; zero draft gaps. |
| D-17 | Workflow Key & Cron | **`agency_lead_generation`**; **09:00 AM WAT**, WhatsApp during transition | Aligns with existing schedule and allowlisted `WorkflowKey` design. |

---

## 2. Final Data Model & TypeScript Contracts (`src/types/index.ts`)

*(All monetary fields are positive **integer minor units** — kobo for NGN, cents for USD/GBP — never JS floats. Signed direction is determined strictly by `type` / `docKind`.)*

### 2.1 Additive Changes to Existing Entities
- `Task` (`src/types/index.ts:100-124`): add `opportunityId?: string; contactId?: string;`
- `Commitment` (`src/types/index.ts:11-26`): add `opportunityId?: string;`
- `ApprovalRequest` (`src/types/index.ts:272-286`): add `resourceType?: "agencyOpportunity" | "agencyContact" | "agencyProposal" | "agencyInvoice" | "agencyPayment" | "externalAction"; resourceId?: string; executionId?: string;`
- `WorkflowKey` (`src/types/index.ts:288-292`) & `ALLOWED_WORKFLOW_KEYS` (`src/server/services/workflow-service.ts:10-15`): add `"agency_lead_generation"`.

### 2.2 Core CRM & Governance Collections (All Server-Write-Only)

- **`agencySettings/{userId}`**: `id`, `userId`, `monthlyRevenueTargetNgnKobo` (default `200_000_000`), `defaultCurrency` (`"NGN"`), `invoicePrefix` (`"INV"`), `defaultTaxRateBps` (`0`), `defaultTaxLabel` (`"VAT"`), `defaultPaymentTermsDays` (`14`), `defaultFxRatesToNgn`, `updatedAt`, `updatedBy`.
- **`agencyOpportunities/{id}`** (`opp_*` | `opp_idem_*` | `opp_mig_*`):
  - `stage`: `"lead" | "qualified" | "outreach_pending_approval" | "outreach_approved_queued" | "contacted" | "discovery" | "proposal" | "negotiation" | "won" | "lost" | "disqualified" | "paused"`
  - `qualification` (weighted 100-pt rubric; **server computes & validates `totalScore`**):
    - `observableNeed` (`0..25`), `buyingIntent` (`0..25`), `budgetAbility` (`0..20`), `decisionMakerAccess` (`0..15`), `technicalCommercialFit` (`0..15`), `totalScore` (`0..100`), `rationale?`
  - `evidence` (strictly separate from `qualification.totalScore`):
    - `confidence: "low" | "medium" | "high"`, `evidenceSummary`, `evidenceUrls[]`, `buyingSignals[]`, `verifiedSourceCount`, `lastVerifiedAt`
  - `sourceType: "direct" | "freelance" | "referral"`, `sourcePlatform?`, `externalRef?`, `companyName`, `title`, `estimatedValueMinor?`, `fxSnapshot?`, `estimatedValueNgnKobo?`, `probabilityPct`, `expectedCloseDate?`, `nextFollowUpDate?`, `primaryContactId?`, `contactRoles`, `linkedGoalId?`, `linkedProjectId?`, `lossReason?`, `disqualificationReason?`, `activeApprovalId?`, `activeExecutionId?`, `createdBy`, `archived`, `version`, `stageChangedAt`, `createdAt`, `updatedAt`.
- **`agencyContacts/{id}`** (`cnt_*`): `fullName`, `companyName?`, `roleTitle?`, `isDecisionMaker`, `email?`, `emailLower?`, `phoneE164?`, `whatsappJid?`, `linkedinUrl?`, `preferredChannel?`, `doNotContact` *(agents cannot clear `true`)*, `doNotContactReason?`, `opportunityIds[]`, `notes?`, `createdBy`, `version`, `createdAt`, `updatedAt`.
- **`agencyActivities/{id}`** (`act_*`, **append-only**):
  - **Invariant:** `Boolean(opportunityId || contactId)` MUST be true; every provided ID must exist and belong to `userId`.
  - Fields: `opportunityId?`, `contactId?`, `type`, `direction`, `channel`, `summary`, `metadata?`, `externalMessageId?`, `approvalRequestId?`, `executionId?`, `occurredAt`, `actor`, `requestId`, `createdAt`.
- **`agencyProposals/{id}`** (`prp_*`):
  - `version` (monotonic per opportunity), `parentProposalId?`, `docType: "proposal" | "contract" | "sow"`, `title`, `scopeSummary`, `amountMinor`, `fxSnapshot`, `amountNgnKobo`, `status: "draft" | "pending_approval" | "approved_internal" | "sending" | "sent" | "send_failed" | "viewed" | "negotiating" | "accepted" | "rejected" | "expired" | "superseded" | "withdrawn"`, `approvalRequestId?`, `executionId?`, `storagePath?`, `validUntil?`, `sentAt?`, `respondedAt?`, `negotiationNotes?`, `createdBy`, `createdAt`, `updatedAt`.
- **`agencyInvoices/{id}`** (`inv_*`, **immutable once issued**):
  - **Persisted `status`:** `"draft" | "issued" | "partially_paid" | "paid" | "void"` — **`overdue` is NEVER persisted**; derive `isOverdue = (status === "issued" || status === "partially_paid") && dueDate < getTodayInTimezone("Africa/Lagos")` at read time.
  - `docKind: "invoice" | "credit_note" | "debit_note"`, `adjustsInvoiceId?` (required for notes), `invoiceNumber` (`""` on draft; `INV-YYYY-NNNN` assigned on `/issue`), `issueDate`, `dueDate`, `lineItems[]` (`quantity`, `unitPriceMinor`, `lineTotalMinor`), `subtotalMinor`, `discountMinor`, `taxRateBps` (default `0`), `taxLabel` (default `"VAT"` when `taxRateBps > 0`), `taxMinor`, `totalMinor`, `fxSnapshot`, `bookingTotalNgnKobo`.
  - **Running reconciliation totals (maintained strictly inside transactions):**
    - `netPaidInvoiceMinor` (`payments - reversals - refunds` in invoice currency)
    - `creditAppliedMinor` (sum of issued `credit_note` adjustments)
    - `debitAppliedMinor` (sum of issued `debit_note` adjustments)
    - `balanceMinor` (`totalMinor + debitAppliedMinor - creditAppliedMinor - netPaidInvoiceMinor`, invariant `>= 0`)
    - `netSettledNgnKobo` (`sum(payment.actualNgnKobo) - sum(reversal.actualNgnKobo) - sum(refund.actualNgnKobo)`)
    - `realizedFxGainLossNgnKobo` (`netSettledNgnKobo - bookingValueCoveredNgnKobo`)
    - `voidReason?`, `voidedAt?`, `voidedBy?`, `createdBy`, `createdAt`, `updatedAt`.
- **`agencyPayments/{id}`** (`pay_*`, **strictly append-only except original-row reversal/refund counters updated inside reversal/refund tx**):
  - `invoiceId`, `opportunityId`, `type: "payment" | "refund" | "reversal"`, `reversesPaymentId?` (required for `reversal`/`refund`), `status: "confirmed"`.
  - Dual-currency fields: `invoiceCurrency`, `invoiceAppliedMinor`, `settlementCurrency`, `settlementAmountMinor`, `actualNgnKobo`, `effectiveFxRateToNgn` (informational), `fxVarianceNgnKobo`.
  - **Reversal/refund tracking on original `type: "payment"` docs:** `reversedAppliedMinor` (default `0`), `reversedNgnKobo` (default `0`), `refundedAppliedMinor` (default `0`), `refundedActualNgnKobo` (default `0`). *(Prevents collection-wide scans inside financial transactions!)*
  - `paymentDate` (`YYYY-MM-DD`, WAT), `method`, `reference` (deduped via `paymentRefs`), `notes?`, `recordedBy`, `recordedAt`.
- **`agencyExecutions/{id}`** (`exec_*`):
  - `approvalRequestId`, `actionType` (`"agency.outreach.whatsapp" | "agency.outreach.email" | "agency.proposal.send" | "agency.application.submit" | "agency.spend.commit"`), `payloadHash`, `opportunityId?`, `contactId?`, `proposalId?`, `status: "pending_execution" | "executing" | "succeeded" | "failed_retryable" | "failed_terminal" | "unknown_outcome" | "cancelled"`, `executorMode: "manual_owner" | "automated_adapter"`, `adapterKey: "whatsapp" | "email" | "marketplace_manual"`, `attemptCount`, `maxAttempts`, `nextRetryAt?`, `leaseId?`, `leaseOwner?`, `leaseExpiresAt?`, `providerReceiptId?`, `manualConfirmationNote?`, `lastErrorCode?`, `lastErrorMessage?`, `confirmedBy?`, `createdAt`, `updatedAt`, `completedAt?`.
- **Server-only operational collections (`allow read, write: if false`):**
  - `agencyCounters/{userId}_{year}` (`lastInvoiceSeq`)
  - `serviceIdentities/{keyId}` (`actorName`, `targetUserId`, `apiKeyHashSha256`, `signingSecretRef`, `previousApiKeyHashSha256?`, `previousSigningSecretRef?`, `allowedScopes`, `rateLimitPerMinute`, `enabled`, `revokedAt?`, `createdAt`, `updatedAt`)
  - `idempotencyKeys/{sha256(actor + "\n" + userId + "\n" + key)}` (`actor`, `userId`, `key`, `httpMethod`, `canonicalEndpoint`, `requestBodyHash`, `resourceId`, `responseStatus`, `responseSnapshot?`, `createdAt`, `expiresAt` TTL 7d)
  - `rateLimitBuckets/{keyId}_{YYYYMMDDHHmm}` (`count`, `expiresAt` TTL 1h)
  - `paymentRefs/{sha256(userId + "\n" + method + "\n" + reference.toLowerCase())}` (`paymentId`, `createdAt`) — guarantees O(1) duplicate payment-reference rejection inside tx!

### 2.3 Canonical Financial Formulas (`src/server/services/agency-money.ts`)

1. **Integer Half-Up Multiplication/Division Helper (BigInt-safe):**
   - `mulDivHalfUp(a, b, denom)`: computes `Math.floor((a * b + denom / 2n) / denom)` using `BigInt` for zero IEEE-754 float drift.
2. **FX Snapshot Representation:**
   - Store `fxRateToNgn: number` (must be finite & `> 0`) **and** `fxRateMicros: number` (`Math.round(fxRateToNgn * 1_000_000)`; `1_000_000` for NGN).
   - `bookingTotalNgnKobo = mulDivHalfUp(totalMinor, fxRateMicros, 1_000_000)`.
3. **Invoice Calculation (discount before tax):**
   - For each line item: `lineTotalMinor === mulDivHalfUp(quantityScaled, unitPriceMinor, 1000)` (or integer qty `qty * unitPriceMinor`).
   - `subtotalMinor = sum(lineItem.lineTotalMinor)`.
   - Reject (`400`) if `discountMinor < 0 || discountMinor > subtotalMinor`.
   - `taxableMinor = subtotalMinor - discountMinor`.
   - `taxRateBps`: integer `0..5000` (default `0`; e.g., `750` = 7.5%).
   - `taxMinor = mulDivHalfUp(taxableMinor, taxRateBps, 10_000)`.
   - `totalMinor = taxableMinor + taxMinor`.
4. **Partial & Final-Leg Reversal Reconciliation:**
   - Cumulative guard: `orig.reversedAppliedMinor + orig.refundedAppliedMinor + rev.invoiceAppliedMinor <= orig.invoiceAppliedMinor` (else `409 reversal_exceeds_payment`).
   - If `orig.refundedAppliedMinor === 0` AND `(orig.reversedAppliedMinor + rev.invoiceAppliedMinor === orig.invoiceAppliedMinor)` (**final leg**):
     - `rev.actualNgnKobo = orig.actualNgnKobo - orig.reversedNgnKobo` *(exact zero net guaranteed in both currencies!)*.
   - Otherwise (non-final partial reversal):
     - `rev.actualNgnKobo = mulDivHalfUp(rev.invoiceAppliedMinor, orig.actualNgnKobo, orig.invoiceAppliedMinor)`.
   - If mixed refund + reversal reaches `0` remaining: plug remainder against proportional unrefunded share `orig.actualNgnKobo - mulDivHalfUp(orig.refundedAppliedMinor, orig.actualNgnKobo, orig.invoiceAppliedMinor) - orig.reversedNgnKobo` (clamped `>= 0`).
5. **Refund Reconciliation (cash basis):**
   - Same cumulative cap: `orig.reversedAppliedMinor + orig.refundedAppliedMinor + ref.invoiceAppliedMinor <= orig.invoiceAppliedMinor` (else `409 refund_exceeds_payment`).
   - `ref.actualNgnKobo` = **actual NGN debited from the bank** on `ref.paymentDate` (WAT) — **never** back-calculated from original FX rate!
   - Invoice `balanceMinor` increases by `ref.invoiceAppliedMinor`; `netSettledNgnKobo` decreases by `ref.actualNgnKobo`.
6. **Credit / Debit Notes:**
   - **Credit note:** Reject (`409 credit_exceeds_balance`) if `note.totalMinor > target.balanceMinor` (v1 rule D-09). Otherwise `target.creditAppliedMinor += note.totalMinor`; recompute `balanceMinor` & `status` (`paid` if `0`).
   - **Debit note:** Allowed on non-void target; `target.debitAppliedMinor += note.totalMinor`; recompute `balanceMinor` & `status` (`paid` → `partially_paid` if `balanceMinor > 0`).
7. **Monthly Cash-Basis Revenue Summary (`YYYY-MM` in `Africa/Lagos`):**
   - `grossCollectedNgnKobo = sum(payment.actualNgnKobo)` for `paymentDate` in `YYYY-MM`.
   - `refundsNgnKobo = sum(refund.actualNgnKobo)` for `paymentDate` in `YYYY-MM`.
   - `reversalsNgnKobo = sum(reversal.actualNgnKobo)` for `paymentDate` in `YYYY-MM`.
   - `netCollectedNgnKobo = grossCollectedNgnKobo - refundsNgnKobo - reversalsNgnKobo`.
   - `targetAttainmentPct = targetKobo > 0 ? Math.round((netCollectedNgnKobo / targetKobo) * 1000) / 10 : null`.
8. **Voided Invoice Number Handling:**
   - Drafts carry `invoiceNumber: ""` (never consume counter).
   - Once issued, `INV-YYYY-NNNN` is permanently burned on that invoice doc even if later voided (`status: "void"`). Numbers are **never** reused (preserves audit sequence).

---

## 3. Critical Operation Contracts (Atomic Transactions)

**Universal Firestore Transaction Rules:**
- **ALL `tx.get()` reads execute before ANY `tx.set()`/`tx.create()`/`tx.update()` write.**
- **Zero collection-wide queries inside transactions** — use running totals, `paymentRefs`, and point reads only.
- **Deterministic pre-tx audit ID:** Generate `logId = "log_" + sha256(requestId + ":" + action).slice(0, 20)` **outside** the `runTransaction()` callback so contention retries never duplicate `agentActivityLogs`.
- **Fail-closed audit:** Write `agentActivityLogs` inside the **same** transaction (no `.catch(() => {})`).
- **5-dim idempotency check** (inside every mutating tx): Doc `idempotencyKeys/{sha256(actor + "\n" + userId + "\n" + key)}`. Verify ALL 5 match: `actor`, `userId`, `httpMethod`, `canonicalEndpoint`, `requestBodyHash`. Exact match → replay cached `responseStatus`/`responseSnapshot` (`200`, `idempotentReplay: true`). Any mismatch → **`409 idempotency_key_mismatch`**.
- **HMAC Retry Rule:** Clients retrying a timed-out HTTP mutation MUST generate a **fresh `X-Ayo-Nonce` + fresh `X-Ayo-Timestamp` (re-signed)** while keeping the **same `Idempotency-Key`**.

### Contract 1 & 2 — Approval Decision + Atomic Execution Creation (`POST /api/approvals/[id]/decide`)
- **Auth:** Owner Firebase ID token only (`verifyUserRequest()`). Agents → `401/403`.
- **Preconditions:** `decision ∈ {"approved", "rejected"}`; `approval.status === "pending"`; `approval.expiresAt > nowIso`.
- **Tx Reads:** `idempotencyKeys`, `approvalRequests/{id}`, *(if `agency.*`)* linked `agencyOpportunities/{opportunityId}` or `agencyProposals/{proposalId}` + `agencyContacts/{contactId}` (verify `doNotContact === false`!).
- **Tx Writes (when `approved` & `actionType` starts with `agency.`):**
  - Update `approvalRequests/{id}` → `status: "approved"`, `decidedAt`, `decidedBy: ownerUid`, `decidedVia: "web"`, `executionId`.
  - **Create** `agencyExecutions/{execId}` → `status: "pending_execution"`, `payloadHash`, `executorMode` (`"automated_adapter"` for WhatsApp bridge; `"manual_owner"` for email/marketplace), `attemptCount: 0`, `maxAttempts: 3` (pre-send errors only).
  - If outreach: `agencyOpportunities.stage`: `outreach_pending_approval` → **`outreach_approved_queued`** (NEVER `contacted`!), set `activeExecutionId`.
  - If proposal: `agencyProposals.status`: `pending_approval` → **`approved_internal`**, set `executionId`.
  - Write `agencyActivities` (`execution_queued`) + `agentActivityLogs` (`approvals.approved`) + `idempotencyKeys`.
- **Tx Writes (when `rejected`):** Mark `approvalRequests.status = "rejected"`; revert opportunity `outreach_pending_approval` → `qualified` (or proposal `pending_approval` → `draft`); write audit log.
- **Failures:** `404` not found/cross-user, `409` already decided / `doNotContact` violation / idempotency mismatch, `410` expired.

### Contract 3 — Initial Execution Claim (`POST /api/ayo/v1/agency/executions/claim`)
- **Auth:** `hermes_coordinator` HMAC + scope `agency:executions:write`. (`hermes_research` → `403`.)
- **Preconditions:** Execution `status === "pending_execution"`, `executorMode === "automated_adapter"`, approval `status === "approved"`, `!consumedAt`, `payloadHash` matches, contact `doNotContact === false`.
- **Tx Reads:** `idempotencyKeys`, `agencyExecutions/{id}`, `approvalRequests/{approvalRequestId}`, optional `agencyContacts/{contactId}`, optional `agencyProposals/{proposalId}`.
- **Tx Writes:**
  - Atomically set `approvalRequests.consumedAt = nowIso` *(single-use consumption!)*.
  - Set `agencyExecutions`: `status: "executing"`, `attemptCount: 1`, `leaseId` (UUID), `leaseOwner: keyId`, `leaseExpiresAt: now + 120s`.
  - If proposal: set `agencyProposals.status = "sending"`.
  - Write `agencyActivities` (`execution_attempted`) + `agentActivityLogs` + `idempotencyKeys`.
- **Failures:** `403` approval not approved / payload mismatch / `doNotContact`, `409` already claimed / already consumed / not `pending_execution`.

### Contract 4 — Execution Retry Claim (`POST /api/ayo/v1/agency/executions/[id]/retry-claim`)
- **Auth:** `hermes_coordinator` HMAC + `agency:executions:write`.
- **Preconditions:** Execution `status === "failed_retryable"` *(ONLY explicit pre-send non-receipt errors; **never** `unknown_outcome` or `failed_terminal`!)*, `attemptCount < maxAttempts`, `nowIso >= nextRetryAt`, `approvalRequests.consumedAt` already set and matches original `payloadHash`, `doNotContact === false`.
- **Tx Reads:** `idempotencyKeys`, `agencyExecutions/{id}`, `approvalRequests/{approvalRequestId}`, optional `agencyContacts/{contactId}`.
- **Tx Writes:** Increment `attemptCount`, set `status: "executing"`, new `leaseId`, new `leaseExpiresAt = now + 120s`, clear `nextRetryAt`; write `agencyActivities` (`execution_attempted`) + `agentActivityLogs` + `idempotencyKeys`.
- **Failures:** `409` if `unknown_outcome` (duplicate-send guard!), `failed_terminal`, backoff not elapsed, or max attempts reached; `403` if contact became `doNotContact: true`.

### Contract 5 — Execution Report & Lease Expiry (`POST /api/ayo/v1/agency/executions/[id]/report` + Owner Manual Confirm)
- **Auth:** Automated report: `hermes_coordinator` (`agency:executions:write`) matching active `leaseId`. Manual confirm: Owner Firebase ID token (`/api/agency/executions/[id]/confirm`).
- **Preconditions:** `status === "executing"` (or `"pending_execution"`/`"unknown_outcome"`/`"failed_terminal"` for owner manual confirm).
  - For `outcome === "succeeded"`: automated requires non-empty `providerReceiptId`; manual owner requires `manualConfirmationNote` (≥ 10 chars) + optional `providerReceiptId`.
- **Tx Reads:** `idempotencyKeys`, `agencyExecutions/{id}`, linked `agencyOpportunities/{id}` / `agencyProposals/{id}`.
- **State Changes & Tx Writes:**
  - `succeeded`: Execution → `succeeded` (`completedAt`, `providerReceiptId`/`confirmedBy`); Opportunity `outreach_approved_queued` → **`contacted`**; Proposal `sending`/`approved_internal` → **`sent`** (`sentAt`); write outbound `agencyActivities` (`whatsapp_out` / `email_out` / `proposal_sent` / `marketplace_application_submitted`) + `execution_succeeded` + `agentActivityLogs`.
  - `failed_retryable` *(explicit pre-send error only)*: If `attemptCount < maxAttempts` → `failed_retryable` (`nextRetryAt = now + 2^attemptCount * 60s`); else → `failed_terminal` (alert owner). Proposal → `send_failed`. Opportunity stays `outreach_approved_queued`.
  - `failed_terminal`: Execution → `failed_terminal` (alert WhatsApp + `/ayo`); Proposal → `send_failed`; Opportunity stays `outreach_approved_queued`.
  - `unknown_outcome` *(timeout/ambiguous send OR expired `executing` lease swept by watchdog/read)*: Execution → `unknown_outcome`; **NO auto-retry**; alert WhatsApp + `/ayo` for owner reconciliation (owner later confirms `succeeded` or marks `cancelled`/`failed_terminal`).
- **Failures:** `409` lease mismatch or already terminal; `400` missing receipt/confirmation note.

### Contract 6 — Invoice Issuance (`POST /api/agency/invoices/[id]/issue`)
- **Auth:** Owner Firebase ID token only.
- **Preconditions:** `docKind === "invoice"`, `status === "draft"`, valid positive `lineItems`, `discountMinor <= subtotalMinor`, valid `fxSnapshot`.
- **Tx Reads:** `idempotencyKeys`, `agencyInvoices/{id}`, `agencyCounters/{userId}_{year}` (WAT year from `issueDate`).
- **Tx Writes:** Increment `lastInvoiceSeq`, assign `invoiceNumber = "INV-${year}-${pad4(seq)}"`, recompute & lock `subtotalMinor`/`taxMinor`/`totalMinor`/`bookingTotalNgnKobo`/`balanceMinor = totalMinor`, set `status: "issued"`, `netPaidInvoiceMinor = 0`, `netSettledNgnKobo = 0`, `creditAppliedMinor = 0`, `debitAppliedMinor = 0`, `realizedFxGainLossNgnKobo = 0`; write `agencyActivities` (`invoice_issued`) + `agentActivityLogs` + `idempotencyKeys`.
- **Failures:** `409` already issued / void / idempotency mismatch; `400` invalid line items/tax/FX.

### Contract 7 — Payment Recording (`POST /api/agency/invoices/[id]/payments`, `type="payment"`)
- **Auth:** Owner Firebase ID token only.
- **Preconditions:** Target invoice `status ∈ {"issued", "partially_paid"}`, `docKind === "invoice"`, `invoiceAppliedMinor > 0`, `invoiceAppliedMinor <= invoice.balanceMinor`, `actualNgnKobo > 0`, unique `(userId, method, reference)`.
- **Tx Reads:** `idempotencyKeys`, `agencyInvoices/{invoiceId}`, `paymentRefs/{refHash}`.
- **Tx Writes:**
  - Create `paymentRefs/{refHash}` (blocks duplicate bank/gateway refs).
  - Create `agencyPayments/{payId}` (`reversedAppliedMinor: 0`, `reversedNgnKobo: 0`, `refundedAppliedMinor: 0`, `refundedActualNgnKobo: 0`, `fxVarianceNgnKobo`).
  - Update `agencyInvoices`: `netPaidInvoiceMinor += invoiceAppliedMinor`, `balanceMinor -= invoiceAppliedMinor`, `netSettledNgnKobo += actualNgnKobo`, `realizedFxGainLossNgnKobo += fxVarianceNgnKobo`, `status = balanceMinor === 0 ? "paid" : "partially_paid"`.
  - Write `agencyActivities` (`payment_recorded`) + `agentActivityLogs` + `idempotencyKeys`.
- **Failures:** `409` overpayment / duplicate reference / invoice void or draft / already paid; `400` invalid FX or date.

### Contract 8 — Payment Reversal (`POST /api/agency/invoices/[id]/payments`, `type="reversal"`)
- **Auth:** Owner Firebase ID token only.
- **Preconditions:** `reversesPaymentId` points to existing `type === "payment"` on same invoice; `orig.reversedAppliedMinor + orig.refundedAppliedMinor + invoiceAppliedMinor <= orig.invoiceAppliedMinor`.
- **Tx Reads:** `idempotencyKeys`, `agencyInvoices/{invoiceId}`, `agencyPayments/{reversesPaymentId}`.
- **Tx Writes:**
  - Compute `reversal.actualNgnKobo` via **final-leg remainder plug formula** (§2.3 #4).
  - Create append-only `agencyPayments/{revId}` (`type: "reversal"`, `reversesPaymentId`).
  - Increment original payment counters: `orig.reversedAppliedMinor += invoiceAppliedMinor`, `orig.reversedNgnKobo += rev.actualNgnKobo`.
  - Update `agencyInvoices`: subtract from `netPaidInvoiceMinor` & `netSettledNgnKobo`, recompute `balanceMinor`, `realizedFxGainLossNgnKobo`, and `status` (`balanceMinor === totalMinor + debit - credit ? "issued" : "partially_paid"`).
  - Write `agencyActivities` (`payment_reversed`) + `agentActivityLogs` + `idempotencyKeys`.
- **Failures:** `409` exceeds unreversed balance / target not a payment; `404` missing original payment.

### Contract 9 — Refund Recording (`POST /api/agency/invoices/[id]/payments`, `type="refund"`)
- **Auth:** Owner Firebase ID token only.
- **Preconditions:** Same cumulative cap as Contract 8; caller supplies actual bank-debited `actualNgnKobo > 0` on `paymentDate` (WAT).
- **Tx Reads:** `idempotencyKeys`, `agencyInvoices/{invoiceId}`, `agencyPayments/{reversesPaymentId}`, `paymentRefs/{refundRefHash}`.
- **Tx Writes:**
  - Create `paymentRefs/{refundRefHash}` + append-only `agencyPayments/{refId}` (`type: "refund"`, `actualNgnKobo` = actual NGN debited).
  - Increment original payment: `orig.refundedAppliedMinor += invoiceAppliedMinor`, `orig.refundedActualNgnKobo += ref.actualNgnKobo`.
  - Update `agencyInvoices`: subtract `invoiceAppliedMinor` from `netPaidInvoiceMinor`, subtract `ref.actualNgnKobo` from `netSettledNgnKobo`, recompute `balanceMinor`, `realizedFxGainLossNgnKobo`, and `status`.
  - Write `agencyActivities` (`refund_recorded`) + `agentActivityLogs` + `idempotencyKeys`.
- **Failures:** `409` exceeds remaining refundable amount / duplicate refund ref.

### Contract 10 — Credit / Debit Note Issuance (`POST /api/agency/invoices/[id]/adjustments`)
- **Auth:** Owner Firebase ID token only.
- **Preconditions:** Target `docKind === "invoice"`, `status !== "draft"` and `status !== "void"`; for `credit_note`: `totalMinor <= target.balanceMinor` (D-09!).
- **Tx Reads:** `idempotencyKeys`, `agencyInvoices/{targetId}`, `agencyCounters/{userId}_{year}`.
- **Tx Writes:** Allocate `INV-YYYY-NNNN` (or `CN-`/`DN-` prefix if preferred; default shared `INV-YYYY-NNNN` sequence for unified audit trail), create immutable `agencyInvoices` doc with `docKind: "credit_note" | "debit_note"`, `adjustsInvoiceId: targetId`; update target `creditAppliedMinor`/`debitAppliedMinor`, recompute `balanceMinor` & `status`; write `agencyActivities` + `agentActivityLogs` + `idempotencyKeys`.
- **Failures:** `409 credit_exceeds_balance` / target void or draft.

### Supplementary Transitions
- **Void Invoice (`POST /api/agency/invoices/[id]/void`):** Owner only; requires `voidReason`; rejects `409` if `netPaidInvoiceMinor > 0`. Burns `invoiceNumber` permanently.
- **Proposal New Version (`POST /api/agency/proposals` with `parentProposalId`):** Atomically marks prior `draft`/`negotiating` proposal `superseded` and creates `version + 1` as `draft`.
- **Proposal Accept (`POST /api/agency/proposals/[id]/transition` → `accepted`):** Owner only; does **not** move opportunity to `won` unless `markOpportunityWon: true` is explicitly sent.

---

## 4. Security Architecture & Legacy Fallback Retirement

1. **`ServiceIdentityStore` (`src/server/auth/service-identity-store.ts`):**
   - Interface mirrors `NonceStore` in `src/server/auth/verify-ayo.ts:29-35`.
   - Default implementation performs **uncached, strongly consistent Firestore point read** on `serviceIdentities/{keyId}` (`0s` staleness = **instant revocation** across all Vercel instances).
   - Stores **only** `apiKeyHashSha256` and `signingSecretRef` (Vercel env var **name**). Missing env var at runtime → fail-closed **`503 secret_ref_missing`**.
2. **`X-Ayo-Key-Id` Header Auth + Rotation:**
   - Primary path: verify `X-Ayo-Key-Id` → load `ServiceIdentity` → reject `403 identity_revoked` if `!enabled || revokedAt` → timing-safe compare `sha256(bearerKey)` against primary/previous hash → verify HMAC with referenced Vercel secret → enforce `allowedScopes` + `RateLimiter.check()` → atomic `ayoNonces` claim.
   - **Legacy fallback retirement condition:** When `X-Ayo-Key-Id` header is omitted, fall back to existing `AYO_API_KEY` / `AYO_SIGNING_SECRET` env config (`actorName: "ayo_default"`) **only** until VPS `personal-os-mcp/server.py` is updated in Phase 5 and zero legacy calls appear in `agentActivityLogs` for 7 consecutive days — then remove legacy fallback env vars.
3. **Existing App Safeguards:**
   - Keep `agency*` financial/activity collections and `agentActivityLogs` **excluded** from `USER_COLLECTIONS` in `src/lib/firestore-service.ts:28-46` so `deleteAllUserData()` (`L313-327`) can never destroy financial/audit records.
   - Chunk `deleteAllUserData()` batches at **450 documents max** (Firestore hard cap is 500).
   - Update `subscribeToUserActivityLogs` (`src/lib/firestore-service.ts:246-260`) to use `orderBy("timestamp", "desc")` + `limit(200)` matching the existing composite index in `firestore.indexes.json:3-9`.
   - Existing `tasks`, `commitments`, `approvalRequests`, `agentActivityLogs`, Demo Mode (`localStorage`), and all 19 existing `/api/ai/*` + `/api/ayo/v1/*` routes remain intact.

---

## 5. Firestore Rules, Indexes & TTL Summary

- **`firestore.rules`:** `agencySettings/{userId}` owner read-only (`write: if false`); `agencyOpportunities`, `agencyContacts`, `agencyActivities`, `agencyProposals`, `agencyInvoices`, `agencyPayments`, `agencyExecutions` owner read-only (`write: if false`); `agencyCounters`, `serviceIdentities`, `idempotencyKeys`, `rateLimitBuckets`, `paymentRefs` full lockdown (`allow read, write: if false`).
- **`firestore.indexes.json`:**
  - `agencyOpportunities`: `(userId, archived, stage, nextFollowUpDate)`, `(userId, archived, updatedAt DESC)`, `(userId, externalRef)`
  - `agencyContacts`: `(userId, updatedAt DESC)`, `(userId, emailLower)`, `(userId, phoneE164)`, `(userId, whatsappJid)`
  - `agencyActivities`: `(userId, opportunityId, occurredAt DESC)`, `(userId, contactId, occurredAt DESC)`, `(userId, occurredAt DESC)`, `(userId, externalMessageId)`
  - `agencyProposals`: `(userId, opportunityId, version DESC)`
  - `agencyInvoices`: `(userId, status, dueDate ASC)`, `(userId, opportunityId, issueDate DESC)`
  - `agencyPayments`: `(userId, paymentDate DESC)`, `(userId, invoiceId)`
  - `agencyExecutions`: `(userId, status, nextRetryAt ASC)`, `(userId, approvalRequestId)`
  - TTL `fieldOverrides`: `idempotencyKeys.expiresAt` (`ttl: true`), `rateLimitBuckets.expiresAt` (`ttl: true`).
- **`firebase.json`:** Commit to repo root referencing `firestore.rules` and `firestore.indexes.json`.

---

## 6. Test Specification (Mandatory Exit Gates)

- **Financial (`tests/agency-finance.test.ts`):** Line-item/discount/tax rounding (incl. default `0` and `750` bps VAT label), concurrent `INV-YYYY-NNNN` uniqueness, voided number not reused, partial/full payment, overpayment `409`, duplicate ref `409`, USD→NGN variance, **final-leg 3-way partial reversal = exact `0`**, cash-basis refund in subsequent month (closed month untouched), credit note > balance `409`, debit note reopening `paid` → `partially_paid`, void-with-payments `409`, `2026-12-31T23:30:00.000Z` → January 2027 WAT bucket.
- **Execution (`tests/agency-executions.test.ts`):** Atomic approve → `pending_execution` + `outreach_approved_queued` (NOT `contacted`), single-use claim lease & double-claim `409`, expired lease → `unknown_outcome` (retry blocked `409`), `failed_retryable` backoff & max-attempts → `failed_terminal`, receipt/manual note validation, `succeeded` → `contacted`/`sent` + activity log, proposal `version+1` supersedes prior draft/negotiating, accept proposal without auto-`won`.
- **Security & Idempotency (`tests/agency-security.test.ts`):** Immediate revocation (`0s` lag), dual-slot rotation overlap & cutoff, scope isolation (`hermes_research` vs `hermes_coordinator`), missing `signingSecretRef` → `503`, 5-dim idempotency exact replay vs `409` mismatch on each dimension, fresh-nonce retry succeeds, Firestore rate limit `429`, transaction-retry deterministic audit ID (no duplicates).
- **CRM & Contacts (`tests/agency-crm.test.ts`):** 100-pt rubric server sum check & separate `evidence.confidence`, contact-only activity succeeds, neither ID → `400`, `doNotContact: true` immutable by agents.
- **Concurrency & Rules Emulator:** Parallel payment/claim/approval races; browser client denied all `agency*` writes and all server-only collection reads; cross-user reads denied.
- **Regression:** Existing **35/35** tests (`phase1`–`phase4`), `npm run typecheck`, `npm run lint`, and `npm run build` remain green.

---

## 7. Updated Phase-by-Phase Sequence & Remaining Blockers

| Phase | Scope | Exit Gate |
|---|---|---|
| **Phase 0** | `firebase.json`, `package.json` `"test"` script, `firestore.rules` & indexes, `src/types/index.ts`, `workflow-service.ts` (`agency_lead_generation`), `ServiceIdentityStore`, `verify-ayo.ts` (`X-Ayo-Key-Id` + legacy fallback), `idempotency.ts`, `FirestoreRateLimiter`, tx-safe `audit-service.ts`, `approval-service.ts` tx hooks, `firestore-service.ts` `deleteAllUserData()` safeguard & log query index. | Existing 35 + security/idempotency/rules Emulator tests pass. |
| **Phase 1** | Settings, Opportunities (rubric + evidence), Contacts (`doNotContact`), Activities (`opportunityId \|\| contactId`), `Task`/`Commitment` optional links, owner `/api/agency/*` & agent `/api/ayo/v1/agency/*` routes. | All CRM/contact/rubric/scope tests pass. |
| **Phase 2** | `agency-money.ts`, Proposals (versioning + supersede), Invoices (`INV-YYYY-NNNN`, immutable, void, credit/debit notes), Payments/Reversals/Refunds (dual-currency + final-leg plug), `agencyExecutions` lifecycle & atomic approval hook, WAT net-collections revenue summary API. | All finance, concurrency, execution & WAT boundary tests pass. |
| **Phase 3** | `/agency`, `/agency/pipeline`, `/agency/opportunities/[id]`, `/agency/contacts`, `/agency/finance`, Executive KPI card, Settings target/tax config, `/ayo` execution & `unknown_outcome` alerts, Demo Mode seed, feature flag `NEXT_PUBLIC_AGENCY_CRM_ENABLED`. | Desktop/mobile verified; zero direct client writes to `agency*`; Demo isolated. |
| **Phase 4** | Separately authorized read-only VPS JSONL/SQLite inspection → dry-run importer (`*_mig_*`, quarantine report) → staging commit → approved production commit. | 0 unexplained variance in counts & kobo totals; 30-day archive preserved. |
| **Phase 5** | Issue `hermes_research` & `hermes_coordinator`, extend VPS `personal-os-mcp/server.py`, install `agency-lead-generation` skill, configure 09:00 AM WAT WhatsApp workflow, retire legacy single-key fallback after 7 clean days. | Live end-to-end discovery → approval → send → invoice → payment verified. |

### Remaining Genuine Blockers (Before Their Respective Phases)
1. **Before Phase 0 deployment:** Staging Firebase project ID (separate from production) needs to be provisioned/confirmed.
2. **Before Phase 0 legacy fallback config:** Owner must verify active production env var names (`AYO_TARGET_USER_ID`, `AYO_ALLOWED_SCOPES`) on Vercel and generate distinct secrets for `hermes_research` and `hermes_coordinator`.
3. **Before Phase 4:** Exact VPS historical JSONL/SQLite file paths + separate authorization for read-only inspection.
4. **Future (post-launch):** Email provider selection (Resend vs SES vs Postmark) and official WhatsApp Business Cloud API evaluation if automated non-bridge delivery is later wanted.

---

## 8. Documentation-Only Confirmation

No source code, TypeScript types, Firebase config/rules/indexes, package dependencies, environment variables, deployments, VPS files, Hermes skills, MCP configs, cron jobs, or Git commits were modified. Only `docs/AGENCY_CRM_V1_1_IMPLEMENTATION_SPEC.md` was created.

**Waiting for explicit authorization before starting Phase 0.**

