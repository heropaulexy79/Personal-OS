# Personal OS — Agency CRM Implementation Specification v1.2

**Document Status:** AUTHORITATIVE — **Supersedes** `AGENCY_CRM_V1_1_IMPLEMENTATION_SPEC.md`, `AGENCY_CRM_FINAL_SPECIFICATION.md`, and `AGENCY_CRM_IMPLEMENTATION_SPEC.md`.  
**Date:** 2026-12-29  
**Codebase Baseline:** `master` @ `bd62f0c4249158436707afbe000e82f77bd92036` (verified clean of tracked changes)  
**Mode:** Documentation-only contract — **zero** source, config, rule, index, env, VPS, or deployment changes made.  
**Canonical Timezone:** `Africa/Lagos` (WAT, UTC+1, no DST) via `src/lib/recurrence.ts`  
**Monthly Revenue Target:** **₦2,000,000** (`200_000_000` kobo) **cash-basis confirmed NGN net collections**

---

## 1. Change & Decision Register (v1.1 → v1.2)

| ID | Change from v1.1 | Reason | Risk Eliminated | Phases Affected |
|---|---|---|---|---|
| C-01 | **Disallow `reversal` after any `refund` on the same payment** (`409 cannot_reverse_refunded_payment`); track `originalNgnShareKobo` & `refundFxGainLossNgnKobo` on refunds; plug exact remainder on final reversal leg & final booking-value delta leg. | v1.1's mixed proportional reversal formula created ambiguous FX loss vs net-zero settlement when a refunded payment was later reversed. | Hidden FX loss, residual kobo drift, inconsistent native vs NGN balances | 2, 3, 4 |
| C-02 | **Explicitly enforce minor-unit exponent = 2** (`NGN`, `USD`, `GBP`: 100 minor units = 1 major unit) + **canonical `quantityMilli`** (qty × 1000 integer) + **`BigInt` `mulDivHalfUp`**. | v1.1 mixed float/int quantities and omitted currency exponent assumption. | Float rounding bugs, cross-currency scaling errors | 1, 2, 3, 4 |
| C-03 | **Single canonical document numbering policy:** ALL non-draft invoices, credit notes, and debit notes share `INV-YYYY-NNNN` allocated strictly at **issuance** from `agencyCounters/{userId}_{year}` (WAT year). Drafts carry `""`; voided numbers are permanently burned. | v1.1 contained conflicting wording ("invoices only on `/issue`" vs "`CN-`/`DN-` prefix alternative"). | Number collisions, audit gaps, duplicate sequences | 2, 3, 4 |
| C-04 | **Added `agencyMonthlyCloses/{userId}_{YYYY-MM}`** checked via 1 point read inside every payment/refund/reversal tx. Late items for a closed month MUST book into the current open WAT month with `effectiveDate` recording the historical event date. | v1.1 promised closed-month immutability (D-15) without an enforcement mechanism. | Silent mutation of closed historical revenue reports | 0, 2, 3, 4 |
| C-05 | **Fail-closed `doNotContact` rule:** Explicit `doNotContact: false` required on all new contacts; missing/`null`/non-boolean values on existing records are treated as **restricted (`true`)**; migration defaults unknown consent to `true`. | Prevents accidental outreach when a contact record lacks an explicit consent flag. | Unconsented outbound outreach | 1, 2, 4, 5 |
| C-06 | **Defined expired-lease watchdog + owner reconciliation endpoints** (`POST .../executions/sweep-expired` and `POST /api/agency/executions/[id]/reconcile`) + `manualConfirmationNote` rules separating manual email from automated WhatsApp. | v1.1 stated expired leases become `unknown_outcome` without specifying detection, auth, or owner closure workflow. | Stuck `executing` rows, duplicate outbound sends | 2, 3, 5 |
| C-07 | **Formalized credit/debit note lifecycle** (`draft` → `issued` → `void`), prohibited payments directly against adjustment notes (`409`), and defined safe void guards. | Prevents orphaned/over-adjusted invoice balances. | Inconsistent AR ledger states | 2, 3 |
| C-08 | **Explicitly verified codebase compatibility & additive hooks** (`src/server/auth/verify-ayo.ts`, `approval-service.ts`, `audit-service.ts`, `workflow-service.ts`, `firestore-service.ts`, Demo Mode rejection on `/api/agency/*`). | Eliminates unstated assumptions about existing helper signatures. | Regression of existing 35 tests & live Ayo integration | 0, 1, 2, 3, 5 |

*(All v1.1 adopted decisions D-01 through D-17 remain in force except where sharpened by C-01 through C-08 above.)*

---

## 2. Existing vs. Proposed Architecture Compatibility

### Currently Implemented (`master` @ `bd62f0c`, Verified Read-Only)
- **Auth & HMAC:** `src/server/auth/verify-user.ts` (`verifyUserRequest()`, `checkRevoked=true`), `src/server/auth/verify-ayo.ts` (single env-configured key, canonical HMAC-SHA256, ±5m window, `ayoNonces` atomic `.create()`, `AYO_AUTH_DISABLED`).
- **Approval Boundary:** `src/server/services/approval-service.ts` (`computeApprovalPayloadHash`, `decideAtomically`, `consumeAtomically`) & owner-only `src/app/api/approvals/[id]/decide/route.ts`.
- **Audit Logging:** `src/server/services/audit-service.ts` (`recordActivityLog`, `sanitizeAuditSummary`). Currently uses random `logId` (`crypto.randomBytes(4)`) and silently returns if Admin unconfigured.
- **Workflow Runs:** `src/server/services/workflow-service.ts` (4 keys: `daily_briefing`, `evening_checkin`, `weekly_executive_review`, `overdue_commitment_watchdog`; checks `lastRunId` only).
- **Client Sync & Safeguards:** `src/lib/firestore-service.ts` (`USER_COLLECTIONS`, `deleteAllUserData`, `subscribeToUser*`), `src/context/OSContext.tsx` (Demo Mode isolated in `localStorage`), `src/lib/api-client.ts` (`authFetch`).
- **Timezone:** `src/lib/recurrence.ts` (`DEFAULT_TIMEZONE = "Africa/Lagos"`, `resolveTimezone`, `getTodayInTimezone`).
- **Tests:** 35/35 in-memory tests passing (`phase1`–`phase4`); `tsc --noEmit --incremental false` exits `0`. No `firebase.json`, no `"test"` npm script, no Emulator suite, no outbound email/marketplace adapters.

### Proposed Additive Extensions (Not Yet Implemented)
- `ServiceIdentityStore` (`X-Ayo-Key-Id` + legacy fallback when header omitted) & `FirestoreRateLimiter` (`rateLimitBuckets`).
- `idempotency.ts` (5-dim tx helper), `writeAuditLogInTx(tx, record)` (pre-tx deterministic ID), optional `tx`/`onApprovedInTx` parameters on `approval-service.ts`.
- `agency_lead_generation` added to `WorkflowKey` & `ALLOWED_WORKFLOW_KEYS`.
- Optional `opportunityId`/`contactId` on `Task`, `opportunityId` on `Commitment`, `resourceType`/`resourceId`/`executionId` on `ApprovalRequest`.
- New `agency*` server-write-only collections (all client mutations strictly through `/api/agency/*` Firebase-ID-token APIs; **`X-Demo-Mode: true` is ALWAYS rejected with `401` on `/api/agency/*`**).
- `deleteAllUserData()` (`src/lib/firestore-service.ts:313-327`) excludes all `agency*` financial/activity collections and `agentActivityLogs`, and chunks remaining deletes at ≤ 450 ops/batch.
- `subscribeToUserActivityLogs` (`src/lib/firestore-service.ts:246-260`) updated to use `orderBy("timestamp", "desc"), limit(200)` (matches existing composite index).

---

## 3. Canonical Financial Model & Mathematical Proofs

### 3.1 Invariants & Helpers (`src/server/services/agency-money.ts`)
- **Supported currencies:** `CurrencyCode = "NGN" | "USD" | "GBP"` — **all share minor-unit exponent `2`** (100 minor units = 1 major unit). Reject any other currency code (`400 unsupported_currency`).
- **BigInt half-up rounding:**
  ```ts
  // Requires a >= 0n, b >= 0n, denom > 0n
  function mulDivHalfUp(a: bigint, b: bigint, denom: bigint): bigint {
    return (a * b + denom / 2n) / denom;
  }
  ```
- **FX snapshot:** Stores finite positive `fxRateToNgn: number` AND exact integer `fxRateMicros: number = Math.round(fxRateToNgn * 1_000_000)` (`1_000_000` for NGN). Always compute NGN conversions using `fxRateMicros` and `mulDivHalfUp(minor, BigInt(fxRateMicros), 1_000_000n)`.
- **Line-item quantity:** **ONE canonical field — `quantityMilli: number`** (positive integer = quantity × 1000; e.g., `1` = `1000`, `1.5` = `1500`, `2.25` = `2250`).
  - `lineTotalMinor = Number(mulDivHalfUp(BigInt(quantityMilli), BigInt(unitPriceMinor), 1000n))` *(server-computed; reject client mismatch `400`)*.
- **Invoice total (discount before tax):**
  - `subtotalMinor = sum(lineItem.lineTotalMinor)`
  - Reject (`400`) if `discountMinor < 0 || discountMinor > subtotalMinor`.
  - `taxableMinor = subtotalMinor - discountMinor`
  - `taxRateBps`: integer `0..5000` (default `0`; e.g., `750` = 7.5%). `taxLabel`: default `"VAT"` when `taxRateBps > 0`.
  - `taxMinor = Number(mulDivHalfUp(BigInt(taxableMinor), BigInt(taxRateBps), 10_000n))`
  - `totalMinor = taxableMinor + taxMinor`
  - `bookingTotalNgnKobo = Number(mulDivHalfUp(BigInt(totalMinor), BigInt(fxSnapshot.fxRateMicros), 1_000_000n))`

### 3.2 Exact Dual-Currency Payment, Reversal & Refund Formulas

Every `agencyPayments` row belongs to `userId`, links to `invoiceId` and `opportunityId`, and maintains independent **invoice-native currency** and **NGN cash-settlement** accounting:

1. **Payment (`type: "payment"`):**
   - Guard: `invoiceAppliedMinor > 0 && invoiceAppliedMinor <= invoice.balanceMinor` (else `409 overpayment_not_allowed`).
   - `bookingValueCoveredNgnKobo = mulDivHalfUp(invoiceAppliedMinor, invoice.fxSnapshot.fxRateMicros, 1_000_000)`
   - `fxVarianceNgnKobo = actualNgnKobo - bookingValueCoveredNgnKobo` *(positive = realized FX gain vs invoice booking rate; negative = loss; `0` for NGN invoices)*.
   - **Invoice updates:**
     - `netPaidInvoiceMinor += invoiceAppliedMinor`
     - `bookingValueCoveredNgnKobo += pay.bookingValueCoveredNgnKobo`
     - `netSettledNgnKobo += actualNgnKobo`
     - `realizedFxGainLossNgnKobo = netSettledNgnKobo - bookingValueCoveredNgnKobo`
     - `balanceMinor = totalMinor + debitAppliedMinor - creditAppliedMinor - netPaidInvoiceMinor`
     - `status = balanceMinor === 0 ? "paid" : "partially_paid"`

2. **Reversal (`type: "reversal"` — clerical/erroneous entry correction ONLY):**
   - **Hard guard (C-01):** Reject (`409 cannot_reverse_refunded_payment`) if `orig.refundedAppliedMinor > 0`. *(Once real cash has been refunded against a payment, further returns MUST be recorded as `type: "refund"` so true FX cash delta is never hidden.)*
   - Cumulative cap: `orig.reversedAppliedMinor + rev.invoiceAppliedMinor <= orig.invoiceAppliedMinor` (else `409 reversal_exceeds_payment`).
   - **Final-leg remainder plug:**
     - If `orig.reversedAppliedMinor + rev.invoiceAppliedMinor === orig.invoiceAppliedMinor`:
       - `rev.actualNgnKobo = orig.actualNgnKobo - orig.reversedNgnKobo`
       - `rev.bookingValueCoveredNgnKobo = orig.bookingValueCoveredNgnKobo - orig.reversedBookingNgnKobo`
     - Else (non-final partial reversal):
       - `rev.actualNgnKobo = mulDivHalfUp(rev.invoiceAppliedMinor, orig.actualNgnKobo, orig.invoiceAppliedMinor)`
       - `rev.bookingValueCoveredNgnKobo = mulDivHalfUp(rev.invoiceAppliedMinor, orig.bookingValueCoveredNgnKobo, orig.invoiceAppliedMinor)`
   - `rev.fxVarianceNgnKobo = -(rev.actualNgnKobo - rev.bookingValueCoveredNgnKobo)`.
   - **Result after full reversal (any number of partial legs):** `netPaidInvoiceMinor === 0`, `netSettledNgnKobo === 0`, `bookingValueCoveredNgnKobo === 0`, `realizedFxGainLossNgnKobo === 0` — **EXACTLY zero residual!**

3. **Refund (`type: "refund"` — actual cash returned to client):**
   - Cumulative cap: `orig.reversedAppliedMinor + orig.refundedAppliedMinor + ref.invoiceAppliedMinor <= orig.invoiceAppliedMinor` (else `409 refund_exceeds_payment`).
   - `ref.actualNgnKobo` = **actual NGN debited from the bank** on `ref.paymentDate` (WAT) — **never** derived from original FX rate.
   - `ref.bookingValueCoveredNgnKobo`:
     - If final leg (`orig.reversedAppliedMinor + orig.refundedAppliedMinor + ref.invoiceAppliedMinor === orig.invoiceAppliedMinor`):
       `orig.bookingValueCoveredNgnKobo - orig.reversedBookingNgnKobo - orig.refundedBookingNgnKobo`.
     - Else: `mulDivHalfUp(ref.invoiceAppliedMinor, orig.bookingValueCoveredNgnKobo, orig.invoiceAppliedMinor)`.
   - `ref.originalNgnShareKobo`:
     - If final leg: `orig.actualNgnKobo - orig.reversedNgnKobo - orig.refundedOriginalNgnShareKobo`.
     - Else: `mulDivHalfUp(ref.invoiceAppliedMinor, orig.actualNgnKobo, orig.invoiceAppliedMinor)`.
   - `ref.refundFxGainLossNgnKobo = ref.originalNgnShareKobo - ref.actualNgnKobo` *(negative if refund cost more NGN than originally collected on that slice)*.
   - `ref.fxVarianceNgnKobo = -(ref.actualNgnKobo - ref.bookingValueCoveredNgnKobo)`.
   - **Invoice updates:** Subtract `ref.invoiceAppliedMinor` from `netPaidInvoiceMinor`, subtract `ref.bookingValueCoveredNgnKobo` from `bookingValueCoveredNgnKobo`, subtract `ref.actualNgnKobo` from `netSettledNgnKobo`, recompute `realizedFxGainLossNgnKobo = netSettledNgnKobo - bookingValueCoveredNgnKobo`, recompute `balanceMinor` & `status` (`balanceMinor === total + debit - credit ? "issued" : "partially_paid"`).

### 3.3 Worked Verification Proof
Invoice **`$100.00`** (`10_000` cents) @ booking `₦1,500/$` (`bookingTotalNgnKobo = 15_000_000`).
- **Payment `$100.00`** @ `₦1,600/$` (`actualNgnKobo = 16_000_000`):
  - `netPaid=10000`, `balance=0`, `bookingCovered=15_000_000`, `netSettled=16_000_000`, `realizedFx=+1_000_000` (`+₦10,000`).
- **Case 1 — 3 Partial Reversals (`$33.33`, `$33.33`, `$33.34`):**
  - Leg 1: `actual=5_332_800`, `booking=4_999_500`.
  - Leg 2: `actual=5_332_800`, `booking=4_999_500`.
  - Leg 3 (final plug): `actual=16_000_000 - 10_665_600 = 5_334_400`, `booking=15_000_000 - 9_999_000 = 5_001_000`.
  - **Net after Leg 3:** `netPaid=0`, `balance=10000`, `bookingCovered=0`, `netSettled=0`, `realizedFx=0`. **EXACT.**
- **Case 2 — Reversal (`$40.00`) first, then Refund (`$60.00`) @ `₦1,700/$` (`actual=10_200_000`):**
  - After `$40` reversal: `actual=-6_400_000`, `booking=-6_000_000` → `netSettled=9_600_000`, `bookingCovered=9_000_000`, `realizedFx=+600_000`.
  - After `$60` refund (final leg): `actual=-10_200_000`, `booking=-9_000_000`, `originalNgnShare=9_600_000`, `refundFxGainLoss=-600_000`.
  - **Net:** `netPaid=0`, `bookingCovered=0`, `netSettled=-600_000` (`-₦6,000` exact cash FX loss), `realizedFx=-600_000`. **EXACT.**
- **Case 3 — 3 Partial Refunds (`$40` @ 1650 = `6_600_000`, `$30` @ 1700 = `5_100_000`, `$30` @ 1550 = `4_650_000`):**
  - **Net:** `netPaid=0`, `bookingCovered=0`, `netSettled=16_000_000 - 16_350_000 = -350_000` (`-₦3,500`), `realizedFx=-350_000`. **EXACT.**
- **Case 4 — Refund (`$40`) first, then Reversal (`$60`):**
  - Rejected with **`409 cannot_reverse_refunded_payment`**.

### 3.4 Canonical Numbering Policy (`INV-YYYY-NNNN`)
- **ONE shared sequence** per `(userId, WAT year of issueDate)` stored at `agencyCounters/{userId}_{year}` (`lastInvoiceSeq`).
- Applies to **all** issued financial documents: `invoice`, `credit_note`, and `debit_note`.
- Format: **`INV-YYYY-NNNN`** (4-digit zero-padded, expands naturally at 10,000+).
- Drafts ALWAYS have `invoiceNumber: ""` (counter never incremented on draft create or delete).
- Numbers are assigned atomically **only** on issuance and **permanently burned** even if the document is later voided.

### 3.5 Closed Months & Immutable Revenue Snapshots (`agencyMonthlyCloses/{userId}_{YYYY-MM}`)
- **Fields:** `id: "${userId}_${YYYY-MM}"`, `userId`, `month: "YYYY-MM"` (WAT), `status: "open" | "closed"`, `closedAt?`, `closedBy?`, `snapshot?: { grossCollectedNgnKobo, refundsNgnKobo, reversalsNgnKobo, netCollectedNgnKobo, targetNgnKobo, targetAttainmentPct, paymentCount, refundCount, reversalCount, realizedFxGainLossNgnKobo, sha256Checksum }`.
- **Enforcement in EVERY payment/refund/reversal transaction (1 point read):** Read `agencyMonthlyCloses/{userId}_{paymentMonth}`. If `status === "closed"` → **reject `409 period_closed`**.
- **Late items:** Record with `paymentDate` in the **current open WAT month**, storing the historical date in `effectiveDate?: string` (`YYYY-MM-DD`). Closed prior months are never rewritten.
- **Closing a month (`POST /api/agency/revenue/months/[yyyyMm]/close`, owner-only):** Allowed only when `yyyyMm < currentMonthInLagos`. Reads all `agencyPayments` for `yyyyMm` (outside lock if large, or writes `status: "closing"` barrier first via tx so no new payment can slip in while aggregating, computes snapshot + `sha256Checksum`, then atomically commits `status: "closed"`).
- **Reporting:** Closed months read `agencyMonthlyCloses.snapshot` directly (deterministic, immutable). Open months aggregate live `agencyPayments` indexed by `(userId, paymentDate DESC)`.

---

## 4. Final Data Contracts & Ownership (`userId` on Every Document)

Every user-owned document **MUST** carry required `userId: string` matching `firestore.rules` (`isOwner(userId)` / `isResourceOwner()`), every composite index's leading key (`userId ASC`), and every server query/tx ownership check (`doc.userId === authUserId`). Server APIs **never** accept `userId` in request payloads (`.strict()` Zod).

| Collection | `userId` Field | Client Rule | Key Additions vs v1.1 |
|---|---|---|---|
| `agencySettings/{userId}` | Required (`== docId`) | Read owner; `write: if false` | `defaultTaxLabel: "VAT"` |
| `agencyOpportunities/{id}` | Required | Read owner; `write: if false` | 100-pt `qualification` rubric + separate `evidence.confidence` |
| `agencyContacts/{id}` | Required | Read owner; `write: if false` | **`doNotContact: boolean`** required (default `false` on create; missing/non-bool on existing **fails closed as restricted!**) |
| `agencyActivities/{id}` | Required | Read owner; `write: if false` | `opportunityId \|\| contactId` required; every linked ID verified owned by `userId` |
| `agencyProposals/{id}` | Required | Read owner; `write: if false` | `version+1` supersedes prior `draft`/`negotiating`; `accepted` ≠ auto-`won` |
| `agencyInvoices/{id}` | Required | Read owner; `write: if false` | `quantityMilli`, `taxLabel`, persisted `status ∈ {draft, issued, partially_paid, paid, void}` (derived `isOverdue`), `bookingTotalNgnKobo`, `bookingValueCoveredNgnKobo`, `netSettledNgnKobo`, `realizedFxGainLossNgnKobo` |
| `agencyPayments/{id}` | Required | Read owner; `write: if false` | `effectiveDate?`, `bookingValueCoveredNgnKobo`, `originalNgnShareKobo?`, `refundFxGainLossNgnKobo?`, `reversedAppliedMinor`, `reversedNgnKobo`, `reversedBookingNgnKobo`, `refundedAppliedMinor`, `refundedOriginalNgnShareKobo`, `refundedBookingNgnKobo`, `refundedActualNgnKobo` |
| `agencyExecutions/{id}` | Required | Read owner; `write: if false` | `leaseId`, `leaseExpiresAt`, `manualConfirmationNote?`, `reconciledBy?`, `reconciledAt?` |
| `agencyMonthlyCloses/{userId}_{YYYY-MM}` | Required | Read owner; `write: if false` | `status: "open" \| "closing" \| "closed"`, immutable `snapshot` + `sha256Checksum` |
| `agencyCounters`, `serviceIdentities`, `idempotencyKeys`, `rateLimitBuckets`, `paymentRefs` | Required (except `serviceIdentities.targetUserId`) | `allow read, write: if false` | Strictly Admin SDK only |

**Cross-User Linked-Entity Guarantee:** Inside every mutation transaction, every referenced `opportunityId`, `contactId`, `proposalId`, `invoiceId`, `reversesPaymentId`, `adjustsInvoiceId`, `linkedGoalId`, `linkedProjectId`, or `approvalRequestId` is point-read and checked `doc.exists && doc.userId === authUserId` (otherwise `404` — never leaks existence across users).

---

## 5. Credit/Debit Note & Invoice Lifecycle Rules

- **Invoice:** `draft` (no `invoiceNumber`, editable/deletable by owner) → `issued` (number locked, immutable totals/lineItems/FX) → `partially_paid` → `paid`. Void allowed (`409` otherwise) **only** when `netPaidInvoiceMinor === 0 && creditAppliedMinor === 0 && debitAppliedMinor === 0` (must void/reverse adjustments first).
- **Credit Note (`docKind: "credit_note"`):** `draft` (no number) → `issued` (`INV-YYYY-NNNN` allocated; rejected `409` if `totalMinor > target.balanceMinor` or target is `draft`/`void`; increments `target.creditAppliedMinor` and recomputes `balanceMinor` & `status`). Voiding an issued credit note decrements `target.creditAppliedMinor` and safely re-opens `target.balanceMinor`.
- **Debit Note (`docKind: "debit_note"`):** `draft` (no number) → `issued` (`INV-YYYY-NNNN` allocated; rejected `409` if target is `draft`/`void`; increments `target.debitAppliedMinor`, can move `paid` → `partially_paid`). Voiding an issued debit note is **blocked (`409`)** if `target.balanceMinor < debitNote.totalMinor`.
- **Payments on adjustment notes:** Always rejected (`409 cannot_pay_adjustment_note`).

---

## 6. External Execution Lifecycle, Watchdog & Owner Reconciliation

1. **Atomic Approval → Queue (`POST /api/approvals/[id]/decide`):**
   - `onApprovedInTx` atomically updates `approvalRequests.status = "approved"`, creates `agencyExecutions` (`status: "pending_execution"`), moves opportunity `outreach_pending_approval` → **`outreach_approved_queued`** (never `contacted`!) or proposal `pending_approval` → `approved_internal`, writes `agencyActivities` (`execution_queued`), `agentActivityLogs`, and `idempotencyKeys`.
2. **Manual-Owner Email vs Automated WhatsApp:**
   - **Email (`executorMode: "manual_owner"`, `adapterKey: "email"`):** Agent `/claim` returns `409 manual_executor_only`. Owner sends email manually and confirms via `POST /api/agency/executions/[id]/confirm` (requires `manualConfirmationNote` ≥ 10 chars, optional `providerReceiptId`).
   - **WhatsApp (`executorMode: "automated_adapter"`, `adapterKey: "whatsapp"`):** Hermes calls `POST /api/ayo/v1/agency/executions/claim` (consumes `approvalRequests.consumedAt`, assigns `leaseId`, `leaseExpiresAt = now + 120s`), sends via VPS bridge, reports via `POST .../executions/[id]/report` (`succeeded` requires non-empty `providerReceiptId`; explicit pre-send refusal/429/503 reports `failed_retryable`; post-send timeout reports `unknown_outcome`). Owner can manually confirm fallback at any time.
3. **Expired Lease Detection & Watchdog (`POST .../executions/sweep-expired`):**
   - Authorized for owner Firebase ID token (`/api/agency/executions/sweep-expired`) or `hermes_coordinator` (`agency:executions:write` on `/api/ayo/v1/agency/executions/sweep-expired`).
   - Also runs lazily inside `/claim`, `/retry-claim`, and owner `GET /api/agency/executions`.
   - **Rule:** Any `status === "executing"` with `leaseExpiresAt <= nowIso` is **idempotently** converted to **`unknown_outcome`** (never requeued!), writes `execution_failed` activity + `agentActivityLogs` + triggers WhatsApp/Control Center alert banner.
4. **Retry Claim (`POST /api/ayo/v1/agency/executions/[id]/retry-claim`):**
   - **Only** allows `status === "failed_retryable"` with `attemptCount < maxAttempts` and `nowIso >= nextRetryAt` and `contact.doNotContact === false`. Rejects `unknown_outcome` and `failed_terminal` with **`409 retry_not_allowed`**.
5. **Owner Reconciliation (`POST /api/agency/executions/[id]/reconcile`, owner-only):**
   - `resolution: "confirmed_sent"` (+ `manualConfirmationNote` ≥ 10 chars) → `succeeded`, opportunity → `contacted` (or proposal → `sent`), logs outbound activity.
   - `resolution: "confirmed_not_sent"` (+ `manualConfirmationNote` ≥ 10 chars) → `cancelled`, opportunity returns to `qualified` (requires a **new** approval request to send again — consumed approval is never reused).

---

## 7. Transaction, Idempotency & Security Checklist

- **5-dim idempotency** (`idempotencyKeys/{sha256(actor + "\n" + userId + "\n" + key)}`): Compare `actor`, `userId`, `httpMethod`, `canonicalEndpoint`, `requestBodyHash`. Exact match → replay `{ responseStatus, responseSnapshot, idempotentReplay: true }`. Any mismatch → `409 idempotency_key_mismatch`.
- **HMAC retries:** Caller MUST generate a fresh `X-Ayo-Nonce` + `X-Ayo-Timestamp` (re-signed) while keeping the same `Idempotency-Key`.
- **Pre-tx deterministic audit IDs:** `logId = "log_" + sha256(requestId + ":" + action).slice(0, 20)` generated **outside** `runTransaction()` callback — zero duplicate audit rows on Firestore retry.
- **Read-before-write & zero tx collection queries:** Every `tx.get()` executes before any write; financial totals and reversal counters are point reads.
- **Uncached `ServiceIdentityStore`:** Strong Firestore read on `serviceIdentities/{keyId}` (`0s` revocation lag); `signingSecretRef` stores Vercel env var name only (missing → `503`). Legacy env fallback (`X-Ayo-Key-Id` omitted) retired after Phase 5 runs 7 clean days with zero legacy calls.
- **`firestore.rules` & `firestore.indexes.json`:** All `agency*` owner-read-only (`write: if false`); `agencyCounters`, `serviceIdentities`, `idempotencyKeys`, `rateLimitBuckets`, `paymentRefs` full lockdown (`read, write: if false`). Add `agencyMonthlyCloses` index/read rule + `agencyActivities (userId, contactId, occurredAt DESC)` + TTL on `idempotencyKeys.expiresAt` & `rateLimitBuckets.expiresAt`.

---

## 8. Mandatory Test Scenarios (Exit Gates)

1. **Financial reconciliation:** 3+ partial reversals (prime kobo remainder = exact `0`); 3+ partial refunds across varying FX rates; reversal-first then refund (exact cash FX loss); refund-first then reversal rejected (`409`); FX variance on subsequent-month refund; `quantityMilli` & discount-before-tax rounding; credit note > balance (`409`); void-with-payments/adjustments (`409`); debit note reopening `paid` → `partially_paid`; payment against credit/debit note (`409`).
2. **Closed-month immutability:** Closing month freezes `snapshot` + checksum; late payment/refund/reversal targeting closed month rejected (`409 period_closed`); booking with `effectiveDate` in current open month leaves closed snapshot untouched.
3. **Numbering concurrency:** Parallel issuance of invoices + credit/debit notes produces strictly unique `INV-YYYY-NNNN`; drafts consume none; voided numbers burned permanently.
4. **Ownership & `doNotContact`:** Cross-user linked entity (`opportunityId`, `contactId`, `proposalId`, `invoiceId`, `reversesPaymentId`) rejected (`404`); new contact defaults `doNotContact: false`; missing/null/malformed `doNotContact` fails closed as restricted; agents blocked from clearing `true`.
5. **Execution lifecycle:** Atomic approve → `outreach_approved_queued` + `pending_execution`; double claim (`409`); expired `executing` lease swept to `unknown_outcome`; retry blocked on `unknown_outcome` (`409`); owner reconciliation (`confirmed_sent` vs `confirmed_not_sent`); manual-owner email confirmation requires note ≥ 10 chars; WhatsApp automated report requires `providerReceiptId`.
6. **Idempotency, security & concurrency:** 5-dim mismatch (`409`); fresh-nonce retry replays cleanly; transaction contention retry yields 1 audit log row (deterministic ID); immediate revocation (`0s` lag); rotation overlap & cutoff; `hermes_research` vs `hermes_coordinator` scope isolation; Demo Mode rejected on `/api/agency/*` (`401`).
7. **Firestore rules Emulator:** Client cannot write any `agency*` collection, cannot read server-only collections, cannot read cross-user docs.
8. **Existing regression:** All 35 existing tests (`phase1`–`phase4`), `tsc --noEmit`, `npm run lint`, and `npm run build` pass.

---

## 9. Phase Sequence & Remaining Genuine Blockers

| Phase | Scope | Exit Gate |
|---|---|---|
| **0** | `firebase.json`, `package.json` `"test"` script, `firestore.rules` & indexes, `src/types/index.ts`, `workflow-service.ts` (`agency_lead_generation`), `ServiceIdentityStore`, `verify-ayo.ts` (`X-Ayo-Key-Id` + legacy fallback), `idempotency.ts`, `FirestoreRateLimiter`, tx-safe `audit-service.ts`, `approval-service.ts` tx hooks, `firestore-service.ts` safeguards & index query. | Existing 35 + security/idempotency/Emulator tests pass. |
| **1** | Settings, Opportunities (rubric + evidence), Contacts (fail-closed `doNotContact`), Activities (`opportunityId \|\| contactId`), `Task`/`Commitment` links, owner `/api/agency/*` & agent `/api/ayo/v1/agency/*`. | CRM, rubric, ownership & `doNotContact` tests pass. |
| **2** | `agency-money.ts`, Proposals (version supersede), Invoices/Notes (`INV-YYYY-NNNN`), Payments/Reversals/Refunds (C-01 rules), `agencyMonthlyCloses`, `agencyExecutions` + watchdog + reconcile, WAT revenue summary API. | All §8 financial, closed-month, concurrency & execution tests pass. |
| **3** | `/agency`, `/pipeline`, `/opportunities/[id]`, `/contacts`, `/finance`, Executive KPI card, Settings target/tax/close UI, `/ayo` alerts, Demo Mode seed, `NEXT_PUBLIC_AGENCY_CRM_ENABLED`. | Desktop/mobile verified; zero direct client Firestore writes; Demo isolated. |
| **4** | Separately authorized read-only VPS JSONL/SQLite inspection → dry-run importer (`*_mig_*`, unknown consent → `doNotContact: true`, quarantine JSONL) → staging commit → approved prod commit. | 0 unexplained variance; 30-day archive verified. |
| **5** | Issue `hermes_research` & `hermes_coordinator`, extend VPS `personal-os-mcp/server.py`, install `agency-lead-generation` skill, 09:00 AM WAT WhatsApp workflow, retire legacy key after 7 clean days. | End-to-end live verification complete. |

### Remaining Genuine Blockers (Require Owner Input Before Respective Phases)
1. **Before Phase 0 staging deploy:** Provision/confirm the separate staging Firebase project ID.
2. **Before Phase 5 cutover:** Verify active Vercel env var names (`AYO_TARGET_USER_ID`, `AYO_ALLOWED_SCOPES`) and provision distinct secrets for `hermes_research` and `hermes_coordinator`.
3. **Before Phase 4:** Provide VPS historical JSONL/SQLite paths + separate authorization for read-only profiling.
4. **Post-launch optional:** Email provider selection (Resend/SES/Postmark) and official WhatsApp Business Cloud API evaluation.

---

## 10. Final Verification & Documentation-Only Confirmation

- **No** application source code, TypeScript types, Firebase rules/indexes/config, package dependencies, scripts, env vars, deployments, VPS services, Hermes skills, MCP configs, cron jobs, branches, or commits were modified.
- Git baseline remains **`master` @ `bd62f0c4249158436707afbe000e82f77bd92036`** (zero tracked changes).
- Only `docs/AGENCY_CRM_V1_2_IMPLEMENTATION_SPEC.md` was created.
- **Recommended next step:** Owner reviews and explicitly authorizes **Phase 0**.

