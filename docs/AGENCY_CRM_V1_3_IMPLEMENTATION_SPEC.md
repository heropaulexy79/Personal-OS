# Personal OS — Agency CRM Implementation Specification v1.3

**Document Status:** AUTHORITATIVE — **Supersedes** v1.2, v1.1, `AGENCY_CRM_FINAL_SPECIFICATION.md`, and `AGENCY_CRM_IMPLEMENTATION_SPEC.md`.  
**Date:** 2026-12-29  
**Codebase Baseline:** `master` @ `bd62f0c4249158436707afbe000e82f77bd92036` (verified clean of tracked changes)  
**Mode:** Documentation-only contract — **zero** application, config, rule, index, env, VPS, or deployment changes made.  
**Companion Register:** `docs/AGENCY_CRM_V1_3_DECISION_REGISTER.md`  
**Canonical Timezone:** `Africa/Lagos` (WAT, UTC+1, no DST) via `src/lib/recurrence.ts`  
**Monthly Revenue Target:** **₦2,000,000** (`200_000_000` kobo) **cash-basis confirmed NGN net collections**  
**Implementation Readiness Verdict:** **CONDITIONAL GO** (see §11)

---

## 1. Existing Verified Functionality vs. Proposed Functionality

### Existing Verified (`master` @ `bd62f0c`, Read-Only Verified)
- Next.js `15.3.1` App Router, React `19.1.0`, TS `5.8.3` strict, Zod `3.24.3`, `firebase 11.6.0`, `firebase-admin 13.2.0` (`serverExternalPackages` configured in `next.config.ts:4`).
- `src/server/auth/verify-user.ts`: `verifyUserRequest()` (`checkRevoked = true`) + Demo Mode mock-only isolation for `/api/ai/*`.
- `src/server/auth/verify-ayo.ts`: single env-configured HMAC-SHA256 (`METHOD\npathname\ntimestamp\nnonce\nsha256(rawBody)`), ±5m window, `ayoNonces` atomic `.create()`, `AYO_AUTH_DISABLED` kill switch.
- `src/server/services/approval-service.ts` + `src/app/api/approvals/[id]/decide/route.ts`: owner-only Firebase ID token decision, `payloadHash` SHA-256 binding, atomic single-use `consumeAtomically()`.
- `src/server/services/audit-service.ts`: `recordActivityLog()`, `sanitizeAuditSummary()` (currently random `logId` + non-tx write).
- `src/server/services/workflow-service.ts`: 4 allowlisted keys + `lastRunId` dedupe.
- `src/lib/firestore-service.ts`: `USER_COLLECTIONS`, `deleteAllUserData()` (currently single unchunked batch), `subscribeToUser*`.
- `src/lib/recurrence.ts`: `DEFAULT_TIMEZONE = "Africa/Lagos"`, `resolveTimezone()`, `getTodayInTimezone()`.
- Existing test suite: **35/35 passing** (`tests/phase1`–`phase4`, pure in-memory fakes); `npx tsc --noEmit --incremental false` exits `0`.
- Missing today: `firebase.json`, `"test"` script in `package.json`, Emulator rules tests, distributed rate limiter, `ServiceIdentityStore`, outbound email/marketplace adapters.

### Proposed Additive Functionality (Not Yet Implemented)
- All `agency*` server-write-only collections + `serviceIdentities`, `idempotencyKeys`, `rateLimitBuckets`, `paymentRefs`, `agencyCounters`, `agencyMonthlyCloses`.
- `ServiceIdentityStore` (`X-Ayo-Key-Id` + temporary legacy fallback), `FirestoreRateLimiter` (`RateLimiter` interface), 5-dim `idempotency.ts`, `writeAuditLogInTx()` (pre-tx deterministic ID), optional `tx`/`onApprovedInTx` hooks on `approval-service.ts`.
- `agency_lead_generation` added to `WorkflowKey` & `ALLOWED_WORKFLOW_KEYS`.
- Optional `opportunityId`/`contactId` on `Task`, `opportunityId` on `Commitment`, `resourceType`/`resourceId`/`executionId` on `ApprovalRequest`.
- Owner-only `/api/agency/*` (rejects `X-Demo-Mode: true` with `401` and agent keys with `401/403`) and scoped agent `/api/ayo/v1/agency/*`.
- `deleteAllUserData()` excludes all `agency*` financial/activity collections and `agentActivityLogs`, chunking remaining deletes at **450 ops/batch**.
- `subscribeToUserActivityLogs` adds `orderBy("timestamp", "desc"), limit(200)` matching existing `firestore.indexes.json:3-9`.

---

## 2. Canonical Financial Event Dates

| Date Field | Type / Zone | Meaning | Controls |
|---|---|---|---|
| **`issueDate`** | `YYYY-MM-DD` (`Africa/Lagos`) | Date an invoice, credit note, or debit note is formally issued. | `INV-YYYY-NNNN` year counter; `dueDate` baseline; AR aging (`isOverdue`). |
| **`paymentDate`** | `YYYY-MM-DD` (`Africa/Lagos`) | **Authoritative accounting posting date** for a payment, refund, or reversal. Must fall in an **`open`** WAT month. | **Monthly cash collections**, **refund/reversal deductions**, **FX gain/loss reporting**, and **closed-month protection (`agencyMonthlyCloses`)**. |
| **`effectiveDate`** | `YYYY-MM-DD` (`Africa/Lagos`, optional) | Historical economic/bank date recorded **only** when booking a late entry whose original month is already closed. | Informational audit trail only — **never** alters which month receives the cash impact or rewrites closed snapshots. |
| **`recordedAt`** | ISO-8601 UTC | Immutable server timestamp when Personal OS committed the transaction. | Audit log ordering & forensics only. |
| **`closedAt`** | ISO-8601 UTC | Immutable server timestamp when the owner finalized a month to `status: "closed"`. | Period-close audit evidence only. |

---

## 3. Integer, Currency & Precision Safety (`src/server/services/agency-money.ts`)

1. **Supported currencies:** `CurrencyCode = "NGN" | "USD" | "GBP"` — **all enforce minor-unit exponent `2`** (`100` minor units = `1` major unit). Any other currency → `400 unsupported_currency`.
2. **Safe bounds (validated by Zod AND inside `agency-money.ts`):**
   - `quantityMilli`: integer `1 .. 100_000_000` (`0.001` to `100,000.000` units).
   - `unitPriceMinor` / `subtotalMinor` / `discountMinor` / `taxMinor` / `totalMinor` / `invoiceAppliedMinor` / `actualNgnKobo`:
     - **`NGN`:** `0 .. 100_000_000_000` kobo (`₦1,000,000,000` max per doc/tx) — strictly positive (`>= 1`) where non-zero required.
     - **`USD` / `GBP`:** `0 .. 100_000_000` cents/pence (`$1,000,000` / `£1,000,000` max per doc/tx).
   - `fxRateMicros`: integer `1 .. 10_000_000_000` (`0.000001` to `10,000.000000` NGN per foreign unit; `1_000_000` exact for NGN). `fxRateToNgn` must be finite & match `fxRateMicros / 1_000_000`.
   - `taxRateBps`: integer `0 .. 5_000` (`0%` to `50.00%`; default `0`). `taxLabel`: default `"VAT"` when `taxRateBps > 0`.
   - `discountMinor`: integer `0 .. subtotalMinor`.
3. **BigInt half-up arithmetic & overflow guard:**
   ```ts
   export function mulDivHalfUp(a: bigint, b: bigint, denom: bigint): bigint {
     if (a < 0n || b < 0n || denom <= 0n) throw new Error("invalid_money_operands");
     return (a * b + denom / 2n) / denom;
   }
   export function toSafeInt(value: bigint, field: string): number {
     const max = BigInt(Number.MAX_SAFE_INTEGER);
     if (value < -max || value > max) {
       throw new AgencyFinanceError(400, "monetary_overflow", `${field} exceeds safe integer bounds.`);
     }
     return Number(value);
   }
   ```
   No monetary calculation uses raw JS floats; exceeding bounds throws `400 monetary_overflow` (never silent wrap/loss).
4. **Signed vs Unsigned Monetary Fields:**
   - **Strictly unsigned (`>= 0`):** all line-item, subtotal, discount, tax, total, balance, `netPaidInvoiceMinor`, `creditAppliedMinor`, `debitAppliedMinor`, `invoiceAppliedMinor`, `settlementAmountMinor`, `actualNgnKobo`, `grossCollectedNgnKobo`, `refundsNgnKobo`, `reversalsNgnKobo`, `reversed*`, `refunded*`.
   - **Explicitly signed (may be negative):** **ONLY** `fxVarianceNgnKobo`, `realizedFxGainLossNgnKobo`, `refundFxGainLossNgnKobo`, `netSettledNgnKobo` (if refunds exceed gross payments on an invoice), and `agencyMonthlyCloses.snapshot.netCollectedNgnKobo` (if refunds+reversals exceed gross collections in a month).

---

## 4. Invoice, Adjustment & Settlement Semantics

### 4.1 Line-Item Calculation (Discount Before Tax)
- `lineTotalMinor = toSafeInt(mulDivHalfUp(BigInt(quantityMilli), BigInt(unitPriceMinor), 1000n), "lineTotalMinor")` (server-computed; client mismatch → `400`).
- `subtotalMinor = sum(lineItem.lineTotalMinor)`.
- `taxableMinor = subtotalMinor - discountMinor`.
- `taxMinor = toSafeInt(mulDivHalfUp(BigInt(taxableMinor), BigInt(taxRateBps), 10_000n), "taxMinor")`.
- `totalMinor = taxableMinor + taxMinor`.
- `bookingTotalNgnKobo = toSafeInt(mulDivHalfUp(BigInt(totalMinor), BigInt(fxSnapshot.fxRateMicros), 1_000_000n), "bookingTotalNgnKobo")`.

### 4.2 Persisted Status & Cash-vs-AR Separation
**Cash collection KPIs (`netCollectedNgnKobo`) ONLY sum confirmed `agencyPayments.actualNgnKobo` — NEVER inferred from `invoice.status`.**

| Persisted `Invoice.status` | Exact Definition | `balanceMinor` | Cash Received? |
|---|---|---|---|
| `draft` | Editable, no `invoiceNumber`. | `totalMinor` (projected) | No |
| `issued` | Issued, `balanceMinor > 0 && netPaidInvoiceMinor === 0` (may have partial credit note applied). | `> 0` | No |
| `partially_paid` | Issued, `balanceMinor > 0 && netPaidInvoiceMinor > 0`. | `> 0` | Partial |
| `paid` | Issued, `balanceMinor === 0 && netPaidInvoiceMinor > 0` (full cash, OR partial cash + partial credit note). | `0` | Yes (check `netPaidInvoiceMinor` vs `creditAppliedMinor` for split) |
| **`settled_by_credit`** | Issued, `balanceMinor === 0 && netPaidInvoiceMinor === 0 && creditAppliedMinor > 0` (**100% credited / zero cash!**). | `0` | **No** |
| `void` | Cancelled (allowed only when `netPaid === 0 && creditApplied === 0 && debitApplied === 0`). Number permanently burned. | `0` (frozen) | No |

- **Derived `isOverdue`** *(never persisted)*: `(status === "issued" || status === "partially_paid") && dueDate < getTodayInTimezone("Africa/Lagos")`.
- **Debit note reopening:**
  - `paid` + debit note → `balanceMinor > 0 && netPaidInvoiceMinor > 0` → **`partially_paid`**.
  - `settled_by_credit` + debit note → `balanceMinor > 0 && netPaidInvoiceMinor === 0` → **`issued`**.
- **Shared Numbering Policy:** ALL issued `invoice`, `credit_note`, and `debit_note` docs share **`INV-YYYY-NNNN`** from `agencyCounters/{userId}_{year}` (WAT year of `issueDate`). Drafts carry `invoiceNumber: ""`. Voided numbers are permanently burned.

### 4.3 Dual-Currency Payment, Reversal & Refund Rules
*(All proven in v1.2 worked examples — preserved verbatim:)*
- **Payment:** `bookingValueCovered = mulDivHalfUp(invoiceAppliedMinor, inv.fxRateMicros, 1_000_000)`; `fxVarianceNgnKobo = actualNgnKobo - bookingValueCovered`.
- **Reversal (clerical error only):**
  - Blocked (`409 cannot_reverse_refunded_payment`) if `orig.refundedAppliedMinor > 0`.
  - Cap: `orig.reversedAppliedMinor + rev.invoiceAppliedMinor <= orig.invoiceAppliedMinor`.
  - Final leg (`orig.reversedAppliedMinor + rev.invoiceAppliedMinor === orig.invoiceAppliedMinor`): `rev.actualNgnKobo = orig.actualNgnKobo - orig.reversedNgnKobo` and `rev.bookingValueCoveredNgnKobo = orig.bookingValueCoveredNgnKobo - orig.reversedBookingNgnKobo` (**exact zero net in both currencies!**).
  - Non-final leg: proportional `mulDivHalfUp` against `orig.actualNgnKobo` / `orig.bookingValueCoveredNgnKobo`.
- **Refund (actual cash returned):**
  - Cap: `orig.reversedAppliedMinor + orig.refundedAppliedMinor + ref.invoiceAppliedMinor <= orig.invoiceAppliedMinor`.
  - `ref.actualNgnKobo` = **actual bank debit NGN** on `paymentDate` (WAT).
  - `ref.originalNgnShareKobo` & `ref.bookingValueCoveredNgnKobo` use proportional `mulDivHalfUp` (with final-leg plug).
  - `ref.refundFxGainLossNgnKobo = ref.originalNgnShareKobo - ref.actualNgnKobo`.
  - Invoice `netSettledNgnKobo -= ref.actualNgnKobo`; `realizedFxGainLossNgnKobo = netSettledNgnKobo - bookingValueCoveredNgnKobo`.

---

## 5. Closed-Month Transaction Protocol (`agencyMonthlyCloses/{userId}_{YYYY-MM}`)

**States:** `open` *(absent doc or `status: "open"`)* → `closing` → `closed`.

1. **Write Barrier Rule:** EVERY payment, refund, and reversal tx performs a point read on `agencyMonthlyCloses/{userId}_{paymentDate.slice(0, 7)}`:
   - Proceed **ONLY** if `!snap.exists || snap.data().status === "open"`.
   - If `status === "closing"` → reject **`409 period_closing_retry_later`**.
   - If `status === "closed"` → reject **`409 period_closed`** (owner must book in current open WAT month with `effectiveDate` set to the historical date).
2. **Step 1 — Establish Barrier (Tx 1, `POST /api/agency/revenue/months/[yyyyMm]/close`, owner-only):**
   - Reject `400` if `yyyyMm >= currentMonthInLagos`.
   - If `status === "closed"` → return existing immutable snapshot (`200`, idempotent).
   - If `status === "closing" && closingLeaseExpiresAt > nowIso` → `409 close_in_progress`.
   - Write `status: "closing"`, `closingRunId` (UUID), `closingStartedAt`, `closingLeaseExpiresAt = now + 120s`, `closedBy: ownerUid`.
   - *Serializable guarantee:* Any concurrent payment tx either commits strictly before Tx 1 (included in Step 2) OR retries, sees `closing`, and aborts with `409`.
3. **Step 2 — Deterministic Snapshot Aggregation (Non-Tx Read):**
   - Query `agencyPayments` where `userId == userId && paymentDate >= "${yyyyMm}-01" && paymentDate <= "${yyyyMm}-31"`, ordered **`(paymentDate ASC, id ASC)`**.
   - Aggregate using `BigInt` math (`grossCollectedNgnKobo`, `refundsNgnKobo`, `reversalsNgnKobo`, `netCollectedNgnKobo`, `realizedFxGainLossNgnKobo`, counts).
   - Compute `sha256Checksum` over canonical JSON of sorted payment IDs + amounts + summary totals.
4. **Step 3 — Commit Final Snapshot (Tx 2):**
   - Verify `status === "closing" && closingRunId === runId`.
   - Write `status: "closed"`, `closedAt: nowIso`, `snapshot`, delete `closingLeaseExpiresAt`, plus deterministic `agentActivityLogs` (`agency.month.closed`).
5. **Crash Recovery:**
   - If crashed mid-close (`status === "closing"` and `closingLeaseExpiresAt <= nowIso`):
     - Re-running `POST .../close` re-executes Steps 1–3 with a fresh `closingRunId` (yields identical checksum because zero writes were allowed during `closing`).
     - Or owner calls `POST /api/agency/revenue/months/[yyyyMm]/abort-close` (`closing` → `open`; **blocked `409` if already `closed`**).

---

## 6. Execution Lease Fencing & Watchdog Protocol

### 6.1 Monotonic Fencing Token + Lease ID
- Every `agencyExecutions` doc initializes `fencingToken: 0`.
- **Initial claim** (`pending_execution` → `executing`) increments `fencingToken` to `1`, assigns UUID `leaseId`, sets `leaseExpiresAt = now + 120s`.
- **Retry claim** (`failed_retryable` → `executing`) increments `fencingToken` (`fencingToken + 1`), assigns new `leaseId`, sets `leaseExpiresAt = now + 120s`.
- **Every automated report (`POST /api/ayo/v1/agency/executions/[id]/report`) MUST supply `{ leaseId, fencingToken, outcome, ... }`.**
  - Tx verifies: `status === "executing" && exec.leaseId === leaseId && exec.fencingToken === fencingToken && exec.leaseExpiresAt > nowIso`.
  - Any mismatch or expired lease → **`409 stale_lease_fenced`** (stale worker CANNOT overwrite `unknown_outcome`, `cancelled`, `succeeded`, or a newer retry!).

### 6.2 Late Provider Receipt Handling
- If an expired/fenced worker actually obtained a `providerReceiptId`, it calls `POST /api/ayo/v1/agency/executions/[id]/late-receipt` (`agency:executions:write`).
- **Does NOT** change `execution.status` or transition opportunity/proposal!
- Stores `lateProviderReceiptId`, `lateReceiptReceivedAt`, `lateReceiptFencingToken`; appends `agencyActivities` (`execution_late_receipt`) + `agentActivityLogs`; returns **`202 accepted_for_reconciliation`**.
- Surfaces alert in `/ayo` + WhatsApp so owner clicks **Reconcile → `confirmed_sent`** in one click.

### 6.3 Pure Read-Only GETs & Explicit Watchdog POST
- **ZERO side effects in ANY `GET` endpoint.** UI computes `isLeaseExpired: status === "executing" && leaseExpiresAt <= nowIso` purely for display.
- **Explicit Watchdog Endpoints:**
  - `POST /api/ayo/v1/agency/executions/sweep-expired` (`hermes_coordinator`, scope `agency:executions:write`).
  - `POST /api/agency/executions/sweep-expired` (owner Firebase ID token).
- **Bounded & Concurrent-Safe Processing:**
  - Query `agencyExecutions` where `userId == userId && status == "executing" && leaseExpiresAt <= nowIso`, ordered `leaseExpiresAt ASC`, `limit(maxBatch)` (`default 25`, `max 50`).
  - Process **each candidate in its own atomic `db.runTransaction()`**: re-read doc, verify `status === "executing" && leaseExpiresAt <= nowIso`, set `status: "unknown_outcome"`, record `lastLeaseId`, clear `leaseId`/`leaseExpiresAt`, preserve `fencingToken`, write deterministic `agencyActivities` (`act_exp_${execId}_ft${fencingToken}`) + deterministic `agentActivityLogs` (`log_exp_${execId}_ft${fencingToken}`).
  - Concurrent watchdog vs worker-report race: Firestore serializes both on the same `agencyExecutions/{id}` doc — strictly one wins!
  - Returns `{ sweptCount, skippedCount, failedIds, hasMore }`.

### 6.4 Owner Reconciliation for `unknown_outcome`
- `POST /api/agency/executions/[id]/reconcile` (owner-only Firebase ID token):
  - `resolution: "confirmed_sent"` (`manualConfirmationNote` ≥ 10 chars, optional `providerReceiptId` — can pre-fill `lateProviderReceiptId`) → `execution.status = "succeeded"`, opportunity → `contacted` (or proposal → `sent`), logs outbound activity.
  - `resolution: "confirmed_not_sent"` (`manualConfirmationNote` ≥ 10 chars) → `execution.status = "cancelled"`, opportunity → `qualified` (requires a **new** approval request to send again).
- **`unknown_outcome` can NEVER be auto-retried** (`/retry-claim` rejects `409 retry_not_allowed`).

---

## 7. Complete Adjustment Document Endpoints (Owner-Only, Firebase ID Token)

All 5 endpoints enforce: owner auth (`401/403`), `.strict()` Zod, 5-dim idempotency (`Idempotency-Key`), pre-tx deterministic `logId`, all reads before writes, and zero collection-wide tx queries. Notes inherit `target.fxSnapshot`.

| Endpoint | Preconditions | Tx Reads | Tx Writes & State Changes | Failure Codes |
|---|---|---|---|---|
| `POST /api/agency/invoices/[id]/credit-notes` | Target `docKind === "invoice"`, `status ∈ {"issued", "partially_paid"}`, `totalMinor <= target.balanceMinor` | `idempotencyKeys`, `agencyInvoices/{id}` | Create `draft` credit note (`invoiceNumber: ""`, `adjustsInvoiceId: id`, no counter increment) + `agentActivityLogs` + `idempotencyKeys`. | `400`, `404`, `409 credit_exceeds_balance` / `invalid_target_status` |
| `POST /api/agency/invoices/[id]/credit-notes/[noteId]/issue` | Note `status === "draft"`, `docKind === "credit_note"`, `adjustsInvoiceId === id`, `note.totalMinor <= target.balanceMinor` | `idempotencyKeys`, `agencyInvoices/{id}`, `agencyInvoices/{noteId}`, `agencyCounters/{userId}_{year}` | Increment counter → `INV-YYYY-NNNN`; lock note `issued`; `target.creditAppliedMinor += note.totalMinor`; recompute `balanceMinor` & `status` (`paid` if `netPaid > 0`, `settled_by_credit` if `netPaid === 0`); write `agencyActivities` + `agentActivityLogs` + `idempotencyKeys`. | `404`, `409 credit_exceeds_balance` / `already_issued` |
| `POST /api/agency/invoices/[id]/debit-notes` | Target `docKind === "invoice"`, `status ∈ {"issued", "partially_paid", "paid", "settled_by_credit"}` | `idempotencyKeys`, `agencyInvoices/{id}` | Create `draft` debit note (`invoiceNumber: ""`, `adjustsInvoiceId: id`) + `agentActivityLogs` + `idempotencyKeys`. | `400`, `404`, `409 invalid_target_status` |
| `POST /api/agency/invoices/[id]/debit-notes/[noteId]/issue` | Note `status === "draft"`, `docKind === "debit_note"`, `adjustsInvoiceId === id` | `idempotencyKeys`, `agencyInvoices/{id}`, `agencyInvoices/{noteId}`, `agencyCounters/{userId}_{year}` | Increment counter → `INV-YYYY-NNNN`; lock note `issued`; `target.debitAppliedMinor += note.totalMinor`; recompute `balanceMinor` & `status` (`paid` → `partially_paid`; `settled_by_credit` → `issued`); write `agencyActivities` + `agentActivityLogs` + `idempotencyKeys`. | `404`, `409 already_issued` |
| `POST /api/agency/invoices/[id]/adjustments/[noteId]/void` | Note `status === "issued"`, `voidReason` ≥ 5 chars; if `debit_note`, **`target.balanceMinor >= note.totalMinor`** | `idempotencyKeys`, `agencyInvoices/{id}`, `agencyInvoices/{noteId}` | Mark note `void` (number permanently burned); reverse `creditAppliedMinor`/`debitAppliedMinor` on target; recompute `balanceMinor` & `status`; write `agencyActivities` + `agentActivityLogs` + `idempotencyKeys`. | `404`, `409 debit_void_would_overpay` / `already_void` |
| `DELETE /api/agency/invoices/[id]/adjustments/[noteId]` | Note `status === "draft"` only | `idempotencyKeys`, `agencyInvoices/{noteId}` | Delete draft note (no number consumed) + `agentActivityLogs` + `idempotencyKeys`. | `404`, `409 cannot_delete_issued_note` |

*(Direct payments against credit/debit notes always return `409 cannot_pay_adjustment_note`. Parent invoice void blocked `409` whenever `netPaidInvoiceMinor > 0 || creditAppliedMinor > 0 || debitAppliedMinor > 0`.)*

---

## 8. Collection Schemas, Ownership, Rules & Indexes Summary

- **Required `userId: string` on EVERY user-owned document** (`agencySettings`, `agencyOpportunities`, `agencyContacts`, `agencyActivities`, `agencyProposals`, `agencyInvoices`, `agencyPayments`, `agencyExecutions`, `agencyMonthlyCloses`, `agencyCounters`, `idempotencyKeys`, `rateLimitBuckets`, `paymentRefs`).
- **`serviceIdentities/{keyId}`:** holds `targetUserId`, `apiKeyHashSha256`, `signingSecretRef` (env var **name** only), rotation slots `previous*`, `allowedScopes`, `rateLimitPerMinute`, `enabled`, `revokedAt?`. Uncached strongly consistent read (`0s` lag). Missing env var → `503`. Legacy env fallback (when `X-Ayo-Key-Id` omitted) retired after 7 clean days post-Phase 5.
- **`doNotContact` safety:** Explicit `false` on new contacts; missing/`null`/non-bool fails closed as restricted; migration defaults unknown consent to `true`; agents can never clear `true`.
- **`agencyActivities`:** Requires `opportunityId || contactId`, every provided ID verified owned by `userId`.
- **`firestore.rules`:** Owner read-only (`write: if false`) on all 9 user-facing `agency*` collections; `allow read, write: if false` on `agencyCounters`, `serviceIdentities`, `idempotencyKeys`, `rateLimitBuckets`, `paymentRefs`.
- **`firestore.indexes.json` additions:**
  - `agencyOpportunities`: `(userId, archived, stage, nextFollowUpDate)`, `(userId, archived, updatedAt DESC)`, `(userId, externalRef)`
  - `agencyContacts`: `(userId, updatedAt DESC)`, `(userId, emailLower)`, `(userId, phoneE164)`, `(userId, whatsappJid)`
  - `agencyActivities`: `(userId, opportunityId, occurredAt DESC)`, `(userId, contactId, occurredAt DESC)`, `(userId, occurredAt DESC)`, `(userId, externalMessageId)`
  - `agencyProposals`: `(userId, opportunityId, version DESC)`
  - `agencyInvoices`: `(userId, status, dueDate ASC)`, `(userId, opportunityId, issueDate DESC)`
  - `agencyPayments`: `(userId, paymentDate ASC)` *(supports deterministic month-close ascending order!)*, `(userId, paymentDate DESC)`, `(userId, invoiceId)`
  - `agencyExecutions`: `(userId, status, leaseExpiresAt ASC)` *(watchdog sweep!)*, `(userId, status, nextRetryAt ASC)`, `(userId, approvalRequestId)`
  - TTL `fieldOverrides`: `idempotencyKeys.expiresAt`, `rateLimitBuckets.expiresAt`.

---

## 9. Updated Mandatory Test Matrix

1. **Closed-month protocol:** Write rejected on `closing` (`409`) and `closed` (`409`); concurrent close vs payment serialization; crash mid-close recovery via retry & `abort-close`; `abort-close` rejected on `closed` (`409`); deterministic SHA-256 checksum reproducibility; late item booked in open month w/ `effectiveDate`.
2. **Lease fencing & watchdog:** Stale `leaseId` / `fencingToken` rejected (`409 stale_lease_fenced`); concurrent watchdog vs report race (exactly one wins); late receipt stored (`202`) without changing status; GET endpoints mutate zero state; bounded batch (`limit <= 50`) & idempotent repeated sweeps; `unknown_outcome` retry blocked (`409`); owner reconcile (`confirmed_sent` / `confirmed_not_sent`).
3. **Adjustment notes:** Draft creates no number; issue allocates `INV-YYYY-NNNN` atomically; credit note > balance (`409`); full credit sets `settled_by_credit` (NOT `paid`!) and cash KPI stays `0`; debit note reopens `paid` → `partially_paid` and `settled_by_credit` → `issued`; debit void blocked if `balance < debitTotal` (`409`); payment against note (`409`); parent void blocked when adjustments exist (`409`).
4. **Integer/currency safety:** `quantityMilli`, `unitPriceMinor`, `fxRateMicros`, `taxRateBps` bounds & overflow (`400 monetary_overflow`); non-exponent-2 currency rejected (`400`); 3+ partial reversals (prime remainder = exact `0`); 3+ partial refunds across FX rates; refund-first then reversal (`409`); reversal-first then refund exact cash FX loss; signed negative `netCollectedNgnKobo` month edge case.
5. **Security, ownership, idempotency & compatibility:** Cross-user linked entity (`404`); missing/malformed `doNotContact` fails closed; 5-dim idempotency mismatch (`409`); fresh-nonce retry succeeds; pre-tx deterministic `logId` prevents duplicate logs on contention retry; `0s` immediate revocation; dual-slot rotation overlap/cutoff; `hermes_research` vs `hermes_coordinator` isolation; `X-Demo-Mode` rejected on `/api/agency/*` (`401`); Firestore Emulator rules lock; all 35 existing tests (`phase1`–`phase4`) + `tsc` + `lint` + `build` green.

---

## 10. Phase Sequence & External Prerequisites

- **Phase 0:** `firebase.json`, `package.json` `"test"`, `firestore.rules`, `firestore.indexes.json`, `src/types/index.ts`, `workflow-service.ts`, `ServiceIdentityStore`, `verify-ayo.ts`, `idempotency.ts`, `FirestoreRateLimiter`, tx-safe `audit-service.ts`, `approval-service.ts` hooks, `firestore-service.ts` safeguards & log index.
- **Phase 1:** Settings, Opportunities (100-pt rubric + separate evidence), Contacts (fail-closed `doNotContact`), Activities (`opportunityId || contactId`), `Task`/`Commitment` optional links.
- **Phase 2:** `agency-money.ts`, Proposals (version supersede), Invoices & Credit/Debit Notes (`INV-YYYY-NNNN`), Payments/Reversals/Refunds, `agencyMonthlyCloses`, `agencyExecutions` + lease fencing + watchdog + reconcile, WAT cash-basis revenue summary API.
- **Phase 3:** `/agency`, `/pipeline`, `/opportunities/[id]`, `/contacts`, `/finance`, Executive KPI card, Settings target/tax/close UI, `/ayo` alerts (`unknown_outcome`, late receipts), Demo Mode seed, `NEXT_PUBLIC_AGENCY_CRM_ENABLED`.
- **Phase 4:** Separately authorized read-only VPS JSONL/SQLite inspection → dry-run importer → staging commit → prod commit.
- **Phase 5:** Provision `hermes_research`/`hermes_coordinator` secrets, extend VPS `personal-os-mcp/server.py`, install `agency-lead-generation` skill, 09:00 AM WAT WhatsApp workflow + watchdog cron, retire legacy key after 7 clean days.

### Remaining External Infrastructure Prerequisites (Not Architectural Ambiguities)
1. Provision/confirm the **separate staging Firebase project ID** before Phase 0 staging deploy.
2. Owner verification of Vercel env vars + distinct secrets for `hermes_research` & `hermes_coordinator` before Phase 5.
3. VPS historical JSONL/SQLite paths + separate authorization before Phase 4.
4. *(Post-launch optional)* Email provider (Resend/SES/Postmark) & official WhatsApp Business Cloud API evaluation.

---

## 11. Final Implementation-Readiness Verdict

### **VERDICT: CONDITIONAL GO**

- **Zero unresolved critical or high-severity architectural, financial, concurrency, or security contradictions remain in v1.3.**
  - Closed-month barrier (`open` → `closing` → `closed`), execution lease fencing (`fencingToken` + `leaseId` + `/late-receipt`), pure read-only GETs + bounded POST watchdog, full credit/debit note lifecycle, integer/BigInt overflow bounds, `settled_by_credit` vs `paid` cash separation, and explicit 5-date event semantics are all mutually consistent.
- **Condition:** Only the external infrastructure prerequisites in §10 (staging Firebase project, Phase 4 VPS read-only authorization, Phase 5 Vercel secrets) remain outside this specification.

### Documentation-Only Verification
- **Zero** source code, TypeScript types, Firebase rules/indexes/config, dependencies, scripts, env vars, deployments, VPS services, Hermes skills, MCP configs, cron jobs, branches, or commits were modified.
- Git baseline unchanged: **`master` @ `bd62f0c4249158436707afbe000e82f77bd92036`**.
- **Only** `docs/AGENCY_CRM_V1_3_IMPLEMENTATION_SPEC.md` and `docs/AGENCY_CRM_V1_3_DECISION_REGISTER.md` were created.
- **Waiting for explicit owner authorization before beginning Phase 0.**

