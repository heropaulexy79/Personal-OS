# Personal OS — Agency CRM Final Implementation Readiness Audit

**Audit Date:** 2026-12-29  
**Mode:** Strictly Read-Only Engineering Audit (zero source/config/database/VPS/deployment changes)  
**Target Specification:** `docs/AGENCY_CRM_FINAL_SPECIFICATION.md` (dated 2026-12-29)  
**Auditor Verification:** Code-level inspection + safe in-memory test run + read-only `tsc --noEmit --incremental false`

---

## 1. Executive Assessment

**Readiness Verdict: CONDITIONAL GO — Ready for Phase 0 after resolving 6 targeted specification ambiguities documented in §5.**

The existing Personal OS foundation (`master` @ `bd62f0c`) is unusually well-aligned with the Agency CRM specification:
- Next.js 15 App Router, React 19, TypeScript strict mode, Zod `.strict()`, lazy-loaded Firebase Admin SDK (`serverExternalPackages` already configured), and `Africa/Lagos` timezone standardization are already proven in production.
- Existing `verifyAyoRequest()`, `verifyUserRequest()`, `approval-service.ts`, `audit-service.ts`, and repository-injected service modules give us battle-tested patterns to extend **without** replacing existing tasks, commitments, approvals, or audit logs.
- All **35/35** existing unit/integration tests pass and `tsc --noEmit --incremental false` exits `0`.

**Why Conditional (not Immediate) Go:**
1. Six concrete technical edge cases in the specification need exact formulas/rules locked before coding (final-leg partial reversal rounding, over-credit note guard, atomic `decideAtomically` → `agencyExecutions` creation, expired-lease → `unknown_outcome` rule, transaction-safe deterministic audit IDs, and `X-Ayo-Key-Id` backward compatibility).
2. Existing repo has **no** `firebase.json`, **no** Firestore Emulator / rules test suite, **no** `test` npm script, **no** distributed rate limiter, and **no** outbound WhatsApp/email/marketplace execution adapters on Vercel.

---

## 2. Verified Repository Baseline

| Check | Command / Source | Observed Result |
|---|---|---|
| Current branch | `git branch --show-current` | `master` |
| Current HEAD commit | `git rev-parse HEAD` | `bd62f0c4249158436707afbe000e82f77bd92036` |
| Tracked diff vs `bd62f0c` | `git diff --stat bd62f0c` | Empty — **0 tracked files modified** |
| Untracked files | `git status -s` | `docs/AGENCY_CRM_ARCHITECTURE_AUDIT.md`, `docs/AGENCY_CRM_IMPLEMENTATION_SPEC.md`, `docs/AGENCY_CRM_FINAL_SPECIFICATION.md` |
| Prior baseline docs | `Get-ChildItem docs` | `AYO_INTEGRATION_TECHNICAL_AUDIT.md`, `AYO_INTEGRATION_IMPLEMENTATION_REPORT.md`, `AYO_VPS_INFRASTRUCTURE_INSPECTION_REPORT.md` all present |
| Read-only typecheck | `npx tsc --noEmit --incremental false` | **`TSC_EXIT=0`** (0 errors) |
| In-memory tests | `npx tsx --test tests/phase*.test.ts` | **`TEST_EXIT=0` — 35/35 passed** (21.5s; zero live Firebase/network calls) |
| `next build` / `npm run lint` | *Not executed* | Skipped to avoid writing `.next/` or cache artifacts during read-only audit |

**Baseline Conclusion:** Tracked source code matches commit `bd62f0c` verbatim with zero drift.

---

## 3. Existing Architecture Inventory

| Subsystem | Exact File Path(s) | Existing Responsibility | Reusable Functions / Types | Missing Functionality | Compatibility Risks |
|---|---|---|---|---|---|
| **Next.js App Router & Config** | `next.config.ts:1-19`, `package.json:1-39`, `tsconfig.json:1-28` | App Router (`src/app`), `serverExternalPackages: ["firebase-admin", "jwks-rsa", "jose"]`, strict TS | Bundled external deps; `@/*` alias | No `"test"` script in `package.json`; no `firebase.json` or `vercel.json` | None — stays compatible |
| **Firebase Client & Admin** | `src/lib/firebase.ts:1-37`, `src/server/firebase-admin.ts:1-117` | Client `app`/`auth`/`db`/`storage`; server singleton Admin App (`personal-os-admin`) with lazy `require("firebase-admin/auth")` | `isFirebaseConfigured`, `isFirebaseAdminConfigured()`, `getAdminDb()`, `getAdminAuth()` | `storage` initialized but unused for proposal uploads | Keep `firebase-admin/auth` lazy-loaded so Firestore-only routes avoid `ERR_REQUIRE_ESM` |
| **Owner Auth & Rate Limit** | `src/server/auth/verify-user.ts:1-273`, `src/server/rate-limit.ts:1-94`, `src/lib/api-client.ts:1-51` | Verifies Firebase ID tokens (`checkRevoked = true`); `authenticateAIRequest()` isolates Demo Mode as mock-only; `authFetch()` auto-refreshes expired tokens | `verifyUserRequest()`, `unauthorizedResponse()`, `authFetch()`, `RateLimitConfig` | `rate-limit.ts` is process-local memory (`globalThis.__personalOsRateBuckets`) and unused on `/api/ayo/v1/*` or `/api/approvals/*` | Demo Mode calls `X-Demo-Mode: true` on `/api/ai/*`; `/api/agency/*` must **never** accept Demo header for live writes |
| **HMAC Agent Auth** | `src/server/auth/verify-ayo.ts:1-445` | Timing-safe Bearer key + `_PREVIOUS` rotation, `AYO_AUTH_DISABLED`, HMAC-SHA256 canonical payload (`METHOD\npathname\ntimestamp\nnonce\nsha256(rawBody)`), ±5m window, `ayoNonces` atomic `.create()` replay store, scopes, server-pinned `AYO_TARGET_USER_ID` | `verifyAyoRequest()`, `ayoAuthErrorResponse()`, `buildCanonicalAyoPayload()`, `computeAyoSignature()`, `NonceStore`, `MemoryNonceStore`, `FirestoreNonceStore` | Only supports **one** env-configured credential; no `X-Ayo-Key-Id`, no `ServiceIdentityStore`, no rate limiting | Existing tests call `verifyAyoRequest()` without `X-Ayo-Key-Id`; must keep clean injection / backward-compatible legacy path |
| **Firestore Rules & Indexes** | `firestore.rules:1-153`, `firestore.indexes.json:1-28` | Strict owner rules; `allow write: if false` on `approvalRequests`, `scheduledWorkflows`, `agentActivityLogs`; full lockdown on `ayoNonces`; 2 composite indexes + TTL on `ayoNonces.expiresAt` | `isSignedIn()`, `isOwner()`, `isResourceOwner()`, `isIncomingOwner()` | No rules/indexes for `agency*`, `serviceIdentities`, `idempotencyKeys`, `rateLimitBuckets`; no `firebase.json` | Console deployment drift risk until `firebase.json` + Emulator tests exist |
| **Client Firestore Data Layer** | `src/lib/firestore-service.ts:1-342`, `src/context/OSContext.tsx:1-1467` | Hydrates 17 collections; `onSnapshot` listeners for 6 collections; transaction conflict guards (`updatedAt`); Demo Mode isolated in `localStorage` | `subscribeToUser*`, `upsertTaskWithConflictGuard`, `upsertCommitmentWithConflictGuard`, `stripUndefined` | `deleteAllUserData()` (`L313-327`) uses single unchunked `writeBatch` (500-op cap); `subscribeToUserActivityLogs` (`L246-260`) fetches all logs without `orderBy`/`limit` (ignores index) | Adding `agency*` financial collections to `USER_COLLECTIONS` would let users wipe invoices/payments! |
| **Audit Logging** | `src/server/services/audit-service.ts:1-111` | Append-only writes to `agentActivityLogs` with regex secret redaction (`SENSITIVE_PATTERNS`, `L39-44`) and 280-char summary cap | `recordActivityLog()`, `sanitizeAuditSummary()`, `AuditWriter` | Returns silently when Admin unconfigured (`L64`); routes append `.catch(() => {})`; random ID (`crypto.randomBytes(4)` at `L91`) breaks idempotency inside retried transactions | Need `writeAuditLogInTx(tx, record)` with caller-supplied deterministic ID for fail-closed transactional writes |
| **Approval Workflow** | `src/server/services/approval-service.ts:1-343`, `src/app/api/approvals/[id]/decide/route.ts:1-86` | `payloadHash` SHA-256 binding, expiry check, atomic `decideAtomically()` (owner Firebase ID token only), atomic single-use `consumeAtomically()` | `computeApprovalPayloadHash()`, `decideApprovalRequestForOwner()`, `verifyAndConsumeApproval()`, `ApprovalRepository` | `decideAtomically()` does **not** accept a post-decision callback/tx to queue `agencyExecutions` or update `agencyOpportunities.stage`; `consumeAtomically()` opens its own `db.runTransaction()` instead of accepting an outer `tx` | Cannot compose `verifyAndConsumeApproval()` inside an outer execution/proposal transaction until refactored to accept optional `tx` |
| **Workflow Runs** | `src/server/services/workflow-service.ts:1-146`, `src/app/api/ayo/v1/workflows/[key]/runs/route.ts:1-108` | Allowlisted keys (`ALLOWED_WORKFLOW_KEYS`), atomic `runTransaction`, tracks `lastRunId`/`lastRunAt`/`runCount` | `isAllowedWorkflowKey()`, `recordWorkflowRunForUser()` | Missing `agency_lead_generation` key; only checks `existing.lastRunId === params.runId` (replaying an older `runId` after another run succeeds could double-count) | Phase 0 `idempotencyKeys` closes older-`runId` replay gap |
| **Tasks, Commitments & Notes** | `src/server/services/task-service.ts:1-501`, `src/server/services/commitment-service.ts:1-393`, `src/server/services/notes-service.ts:1-115` | Repo-injected CRUD, deterministic SHA-256 idem IDs (`createIfAbsent`), `ayoReadable` query enforcement, timezone-aware dates | `createTaskForUser()`, `completeTaskForUser()`, `createCommitmentForUser()`, `isValidCommitmentTransition()` | No `opportunityId`/`contactId` link fields; `tasks/[id]/complete/route.ts` doesn't accept `Idempotency-Key` (relies on status=`done`); `create*IfAbsent` doesn't verify payload hash on collision | `listUserTasks` / `listUserCommitments` scan all user docs (acceptable now, avoid repeating pattern in CRM lists) |
| **Timezone & Dates** | `src/lib/recurrence.ts:1-177`, `src/lib/utils.ts:1-172` | `DEFAULT_TIMEZONE = "Africa/Lagos"`, `resolveTimezone()`, `getTodayInTimezone()`, `todayISO(tz)`, `daysAgoISO`, `daysFromNowISO` | All date/timezone helpers + `calculateDailyExecutionScore()` | No `getMonthBoundsInTimezone(yearMonth, tz)` helper yet | Reuse `getTodayInTimezone("Africa/Lagos")` for all `paymentDate` / `issueDate` / `dueDate` defaults |
| **Existing UI & Nav** | `src/components/layout/AppShell.tsx:1-423`, `src/app/executive/page.tsx:1-706`, `src/app/ayo/page.tsx:1-376`, `src/app/commitments/page.tsx:1-578` | Clean Tailwind v4 + `primitives.tsx` design system; 14 sidebar items; real-time Ayo Control Center | `Card`, `Badge`, `Modal`, `Input`, `Select`, `EmptyState`, `ProgressBar`, `Recharts` | No `/agency/*` routes; `NAV_ITEMS` is already 14 items tall | Consider collapsible section header in sidebar (and `NEXT_PUBLIC_AGENCY_CRM_ENABLED` flag) so sidebar stays calm |

---

## 4. Reusable Services & Components

1. **Auth & Error Shaping:** `verifyUserRequest()`, `unauthorizedResponse()`, `verifyAyoRequest()`, `ayoAuthErrorResponse()`, `buildCanonicalAyoPayload()`, `computeAyoSignature()`, `NonceStore` (`src/server/auth/`).
2. **Approval Binding:** `computeApprovalPayloadHash()`, `ApprovalServiceError`, `decideApprovalRequestForOwner()`, `ApprovalRepository` (`src/server/services/approval-service.ts`).
3. **Audit Redaction:** `sanitizeAuditSummary()`, `AuditLogRecord`, `AuditWriter` (`src/server/services/audit-service.ts`).
4. **Timezone & Formatting:** `DEFAULT_TIMEZONE`, `resolveTimezone()`, `getTodayInTimezone()`, `todayISO()`, `daysAgoISO()`, `daysFromNowISO()`, `formatFriendlyDate()` (`src/lib/recurrence.ts`, `src/lib/utils.ts`).
5. **UI Primitives:** `src/components/ui/primitives.tsx` + `authFetch()` (`src/lib/api-client.ts`) + real-time listener pattern in `src/lib/firestore-service.ts`.
6. **Existing Task/Commitment/Goal/Log Systems:** **Reuse directly** via optional `opportunityId` / `contactId` foreign keys — zero duplicate `agencyTasks` or `agencyEvents`.

---

## 5. Specification Inconsistencies & Unresolved Technical Risks

### A. Financial Correctness
| # | Severity | Issue / Ambiguity | Concrete Resolution Required Before Phase 2 |
|---|---|---|---|
| F1 | **High** | **Final-leg partial reversal FX rounding:** Naive `Math.round(partialApplied * originalRate)` across 3 partial reversals (e.g., `$33.33`, `$33.33`, `$33.34` on `$100.00` = `₦160,000`) can drift by `±1–2 kobo`, leaving non-zero NGN after full reversal. | Enforce: when `remainingUnreversedMinor - reversal.invoiceAppliedMinor === 0`, set `reversal.actualNgnKobo = original.actualNgnKobo - sum(priorReversals.actualNgnKobo)` ("plug exact remainder on final leg"). |
| F2 | **High** | **Credit note exceeding invoice `balanceMinor`:** The formula `max(0, total + debit - credit - netPaid)` silently clamps negative balances to `0` if a credit note is applied to an already-paid invoice, hiding client credit owed. | Reject (`409 credit_exceeds_balance`) unless either paired with a `refund` OR explicitly stored as `unappliedCreditMinor` (recommend **rejecting** in v1 for clean auditability). |
| F3 | **Medium** | **Line-item tax & discount rounding undefined:** Spec states `taxRateBps` (default `0`) and `discountMinor`, but does not specify order of operations or rounding rule. | Lock formula: `subtotalMinor = sum(lineItem.lineTotalMinor)`, reject `discountMinor > subtotalMinor`, `taxableMinor = subtotalMinor - discountMinor`, `taxMinor = Math.round((taxableMinor * taxRateBps) / 10000)`, `totalMinor = taxableMinor + taxMinor`. Require `lineTotalMinor === Math.round(quantity * unitPriceMinor)` (validated server-side). |
| F4 | **Medium** | **`overdue` invoice status staleness:** Spec lists `"overdue"` as a stored `AgencyInvoiceStatus` value, but no cron updates Firestore status at midnight WAT. | Store persisted status strictly as `draft | issued | partially_paid | paid | void`; compute `isOverdue = status in ("issued", "partially_paid") && dueDate < todayInLagos` at read time (prevents stale `overdue` badges and avoids nightly bulk-write jobs). |
| F5 | **Low** | **JS float precision on `fxRateToNgn`:** Large FX rates multiplied as floats can introduce edge-case `.5` rounding differences. | Validate `fxRateToNgn > 0 && Number.isFinite(fxRateToNgn)` and store integer `fxRateMicros` (`Math.round(rate * 1_000_000)`) or document `Math.round(minor * rate)` with BigInt fallback in financial helper. |
| F6 | **Low** | **Concurrent `INV-YYYY-NNNN` counter:** Works safely via Firestore `runTransaction()` on `agencyCounters/{userId}_{year}` (only 1 owner issuing invoices, negligible contention). | Document gap-free expectation: if a draft invoice is created and deleted before issue, do **not** allocate `invoiceNumber` until `/issue`. |

### B. External Execution
| # | Severity | Issue / Ambiguity | Concrete Resolution Required Before Phase 2 |
|---|---|---|---|
| E1 | **Critical** | **`decideAtomically()` (`approval-service.ts:122-165`) does not queue `agencyExecutions` or update `agencyOpportunities.stage`:** If owner approves an outreach request, the opportunity stays stranded in `outreach_pending_approval` with no execution row! | Extend `decideAtomically()` to accept an optional `onApprovedInTx(tx, approval)` hook so approval decision + `agencyExecutions` (`pending_execution`) creation + opportunity move (`outreach_approved_queued`) commit **atomically in one transaction**. |
| E2 | **Critical** | **Expired `executing` lease could cause duplicate outbound outreach:** If a worker leases `executing`, sends WhatsApp/email, then crashes before reporting receipt, blindly reclaiming the expired lease and re-sending duplicates outreach! | Rule: an expired `executing` lease for external sends (`whatsapp`, `email`, `proposal.send`, `application.submit`) **must** transition to `unknown_outcome` (never back to `pending_execution`), requiring owner reconciliation. |
| E3 | **High** | **No provider receipt schema / validation for `manual_owner` vs `automated_adapter`:** `providerReceiptId` is an unconstrained optional string. | Require non-empty `providerReceiptId` (or explicit `manualConfirmationNote` ≥ 10 chars when `executorMode === "manual_owner"`) before allowing `succeeded` → `contacted`/`sent`. |
| E4 | **High** | **Proposal version superseding & `accepted` → `won` linkage unspecified:** Spec does not state whether creating `version + 1` supersedes prior drafts/negotiations or whether accepting a proposal updates the opportunity. | Creating `version + 1` atomically transitions prior `draft`/`negotiating` proposal to `superseded`. Accepting a proposal does **not** auto-close `won` unless owner explicitly checks `markOpportunityWon: true` (supports multi-proposal / retainer deals cleanly). |

### C. Authentication & Security
| # | Severity | Issue / Ambiguity | Concrete Resolution Required Before Phase 0 |
|---|---|---|---|
| S1 | **High** | **Audit ID randomness inside retried transactions:** `audit-service.ts:91` generates `log_${now}_${randomBytes(4)}`. If Firestore retries a transaction due to contention, calling that inside the callback can create duplicate audit rows. | Generate the deterministic/pre-allocated `logId` **outside** the `runTransaction` callback (or derive from `idempotencyKey`/`requestId`). |
| S2 | **High** | **Missing `ServiceIdentityStore` abstraction & `X-Ayo-Key-Id` fallback:** `verify-ayo.ts:244` currently loads directly from `process.env`. | Add injectable `ServiceIdentityStore` (default: strongly consistent Firestore point read on `serviceIdentities/{keyId}`, `0s` cache). Keep legacy env-var fallback **only** when `X-Ayo-Key-Id` header is omitted during migration. |
| S3 | **Medium** | **Idempotency retry vs HMAC nonce:** Clients retrying a failed mutation must send a **new** `X-Ayo-Nonce` + fresh `X-Ayo-Timestamp` (re-signed) with the **same** `Idempotency-Key`. | Document explicitly in API contract & MCP wrapper (`personal-os-mcp/server.py`) so retries don't trip `401 reused_nonce`. |
| S4 | **Medium** | **Firestore `rateLimitBuckets` contention:** Single doc `rateLimitBuckets/{keyId}_{YYYYMMDDHHmm}` sustains ~1 write/sec reliably; bursty parallel calls from Hermes can trigger transaction retries. | Acceptable for ≤ 30 RPM transition; keep behind `RateLimiter` interface so Upstash Redis is a 1-file drop-in if contention appears. |

### D. Firestore Transactions (Limits & Ordering)
- **All reads before writes:** Firestore Admin transactions strictly require every `tx.get()` before any `tx.set()`/`tx.create()`. Our proposed payment/execution/issue transactions touch **4–6 documents max** (idempotency record + parent invoice/opportunity/proposal + counter/approval + new payment/activity/audit log) — well within Firestore's **500-write** and **10 MiB** limits.
- **No full-collection queries inside transactions:** Never sum all prior `agencyPayments` inside a write transaction if an invoice could accumulate many payments. Store running totals (`netPaidInvoiceMinor`, `netSettledNgnKobo`, `creditAppliedMinor`, `debitAppliedMinor`, `realizedFxGainLossNgnKobo`) directly on `agencyInvoices` and for reversal cap checks store `reversedAppliedMinor` & `reversedNgnKobo` on each original `agencyPayments` doc (point read!).

### E. Existing-System Compatibility
- **Preserved intact:** `tasks`, `commitments`, `approvalRequests`, `agentActivityLogs`, Demo Mode (`localStorage`), all 7 `/api/ai/*` routes, all 12 existing `/api/ayo/v1/*` routes, and existing VPS cron/Telegram/WhatsApp setup.
- **Required safeguard:** Keep `agency*` financial/activity collections **out** of `USER_COLLECTIONS` in `src/lib/firestore-service.ts:28-46` so `deleteAllUserData()` (`L313-327`) can never wipe financial ledgers, and chunk remaining deletes at 450 ops/batch.

---

## 6. Exact File-Level Implementation Map

| Phase | File path | Action | Existing functionality | Required change | Dependencies | Risk |
|---|---|---|---|---|---|---|
| **0** | `firebase.json` | CREATE | Does not exist | Point Firestore config to `firestore.rules` & `firestore.indexes.json` | None | Low |
| **0** | `package.json` | MODIFY | No `"test"` script | Add `"test": "tsx --test tests/*.test.ts"` (optional devDep `tsx` if desired) | None | Low |
| **0** | `firestore.rules` | MODIFY | Rules for 19 existing collections | Add owner read-only / `allow write: if false` for 8 `agency*` collections + full lockdown for `agencyCounters`, `serviceIdentities`, `idempotencyKeys`, `rateLimitBuckets` | None | High |
| **0** | `firestore.indexes.json` | MODIFY | 2 indexes + `ayoNonces` TTL | Add Agency composite indexes (incl. `contactId` on `agencyActivities`) + TTL overrides for `idempotencyKeys`, `rateLimitBuckets` | None | Med |
| **0** | `src/types/index.ts` | MODIFY | Existing 19 entity types | Add optional `opportunityId`/`contactId` on `Task`, `opportunityId` on `Commitment`, `resourceType`/`resourceId`/`executionId` on `ApprovalRequest`, `agency_lead_generation` on `WorkflowKey`, and all `Agency*` interfaces | None | Low |
| **0** | `src/server/services/workflow-service.ts` | MODIFY | 4 allowed workflow keys | Add `agency_lead_generation` to `ALLOWED_WORKFLOW_KEYS` | `src/types/index.ts` | Low |
| **0** | `src/server/rate-limit.ts` | MODIFY | In-memory limiter only | Add async `RateLimiter` interface + `FirestoreRateLimiter` (`rateLimitBuckets`) preserving existing sync helper for `/api/ai/*` until migrated | `firestore.rules` | Med |
| **0** | `src/server/auth/service-identity-store.ts` | CREATE | Does not exist | `ServiceIdentityStore` interface + uncached Firestore impl + secret-ref resolver (`signingSecretRef` → `process.env`) + dual-slot rotation | `src/types/index.ts` | High |
| **0** | `src/server/auth/verify-ayo.ts` | MODIFY | Single-key env HMAC auth | Support `X-Ayo-Key-Id` + `ServiceIdentityStore` + durable rate limiter; keep legacy fallback when header omitted | `service-identity-store.ts`, `rate-limit.ts` | High |
| **0** | `src/server/services/idempotency.ts` | CREATE | Does not exist | 5-dim (`actor`, `userId`, `httpMethod`, `canonicalEndpoint`, `requestBodyHash`) check/write helpers for `db.runTransaction()` | `src/types/index.ts` | Med |
| **0** | `src/server/services/audit-service.ts` | MODIFY | Non-tx `recordActivityLog()` | Add `buildAuditLogRecord()` (pre-tx ID) + `writeAuditLogInTx(tx, record)`; keep existing `recordActivityLog()` intact | None | Low |
| **0** | `src/server/services/approval-service.ts` | MODIFY | Standalone tx approve/consume | Accept optional `tx` in `consumeAtomically()` and optional `onApprovedInTx` hook in `decideAtomically()` | None | High |
| **0** | `src/lib/firestore-service.ts` | MODIFY | Client CRUD & listeners | Chunk `deleteAllUserData()` at 450 ops (exclude `agency*` financial/activity + `agentActivityLogs`); optimize `subscribeToUserActivityLogs` w/ `orderBy`+`limit(200)`; add read-only `subscribeToAgency*` | `src/types/index.ts` | Med |
| **0** | `src/lib/recurrence.ts` | REUSE | `DEFAULT_TIMEZONE`, `getTodayInTimezone` | Reuse directly; add `getMonthDateRangeInTimezone(yearMonth, tz)` helper if needed | None | Low |
| **1** | `src/server/services/agency-settings-service.ts` | CREATE | Does not exist | Read/update `agencySettings/{userId}` (defaults: ₦2M target, NGN, `INV`, `taxRateBps: 0`) | Phase 0 | Low |
| **1** | `src/server/services/agency-opportunity-service.ts` | CREATE | Does not exist | Stage machine, weighted 100-pt rubric server sum check, separate `evidence.confidence`, dedupe, tx audit | Phase 0 | Med |
| **1** | `src/server/services/agency-contact-service.ts` | CREATE | Does not exist | Contact CRUD, email/phone/JID dedupe, `doNotContact` guard for agents | Phase 0 | Low |
| **1** | `src/server/services/agency-activity-service.ts` | CREATE | Does not exist | Append-only timeline enforcing `opportunityId \|\| contactId` + ownership + `externalMessageId` dedupe | Phase 0 | Low |
| **1** | `src/app/api/agency/settings/route.ts`, `opportunities/route.ts`, `opportunities/[id]/route.ts`, `contacts/route.ts`, `contacts/[id]/route.ts`, `activities/route.ts` | CREATE | Does not exist | Owner-only Firebase-ID-token API routes (`.strict()` Zod, 5-dim idem, tx audit) | Phase 1 services | Med |
| **1** | `src/app/api/ayo/v1/agency/opportunities/route.ts`, `opportunities/[id]/route.ts`, `contacts/route.ts`, `activities/route.ts` | CREATE | Does not exist | Scoped HMAC agent routes (`hermes_research` / `hermes_coordinator` enforced) | Phase 0 + 1 services | Med |
| **1** | `src/server/services/task-service.ts`, `commitment-service.ts` | MODIFY | Existing CRUD | Accept optional `opportunityId` / `contactId` on create/update with ownership check | Phase 0 | Low |
| **2** | `src/server/services/agency-money.ts` | CREATE | Does not exist | Pure integer-kobo math: line-item validation, discount/tax rounding, FX booking/settlement variance, final-leg reversal remainder | None | High |
| **2** | `src/server/services/agency-proposal-service.ts` | CREATE | Does not exist | Versioned draft proposals, atomic `superseded` on `version+1`, approval hook | Phase 0, 1 | Med |
| **2** | `src/server/services/agency-finance-service.ts` | CREATE | Does not exist | Immutable invoices, `INV-YYYY-NNNN` counter tx, void/credit/debit notes, partial payments, refunds/reversals, cash-basis WAT revenue summary | `agency-money.ts`, Phase 0, 1 | High |
| **2** | `src/server/services/agency-execution-service.ts` | CREATE | Does not exist | `agencyExecutions` lifecycle: queue on approve, atomic lease+consume, expired-lease → `unknown_outcome`, report w/ receipt, manual owner confirm | `approval-service.ts`, Phase 1, 2 | High |
| **2** | `src/app/api/agency/proposals/**`, `invoices/**`, `executions/**`, `revenue/summary/route.ts` | CREATE | Does not exist | Owner-only finance/proposal/execution confirmation routes | Phase 2 services | High |
| **2** | `src/app/api/ayo/v1/agency/proposals/route.ts`, `invoices/route.ts`, `revenue/summary/route.ts`, `executions/claim/route.ts`, `executions/[id]/report/route.ts` | CREATE | Does not exist | Agent draft/read/claim/report routes (no invoice/payment write!) | Phase 2 services | High |
| **2** | `src/app/api/approvals/[id]/decide/route.ts` | MODIFY | Calls `decideApprovalRequestForOwner()` | Wire `onApprovedInTx` for `agency.*` actionTypes so approval atomically queues `agencyExecutions` | `agency-execution-service.ts` | High |
| **3** | `src/lib/demo-data.ts` | MODIFY | Personal OS demo workspace | Add realistic Nigerian Agency CRM sample records (isolated in `localStorage`) | Phase 0 | Low |
| **3** | `src/context/OSContext.tsx` | MODIFY | Syncs existing collections | Add read-only `onSnapshot` sync for `agency*` + API-backed mutation wrappers using `authFetch()` (zero direct client Firestore writes!) | Phase 1, 2, `firestore-service.ts` | Med |
| **3** | `src/components/layout/AppShell.tsx` | MODIFY | 14 `NAV_ITEMS` | Add collapsible Agency nav group behind `NEXT_PUBLIC_AGENCY_CRM_ENABLED` | Phase 3 pages | Low |
| **3** | `src/app/agency/page.tsx`, `pipeline/page.tsx`, `opportunities/[id]/page.tsx`, `contacts/page.tsx`, `finance/page.tsx` | CREATE | Does not exist | Revenue vs ₦2M target, Kanban/table pipeline, deal room, contacts, proposals/invoices/payments UI | Phase 1, 2, `OSContext.tsx` | Med |
| **3** | `src/app/executive/page.tsx`, `src/app/ayo/page.tsx`, `src/app/settings/page.tsx` | MODIFY | Executive, Control Center, Settings | Add compact Agency KPI card, execution queue visibility, and ₦2M target / tax settings | Phase 2 | Low |
| **3** | `src/components/ui/primitives.tsx` | REUSE | Existing design tokens & components | Reuse as-is | None | Low |
| **4** | `scripts/migrate-agency-crm.ts` | CREATE (Phase 4) | Does not exist | Dry-run-first deterministic importer (`*_mig_*`), dedupe, quarantine JSONL, reconciliation report | Phase 1, 2 + VPS schema audit | High |
| **5** | `/root/.hermes/tools/personal-os-mcp/server.py` *(VPS)* | DEFER | Existing 18-tool MCP server | Add typed `agency_*` tools + `X-Ayo-Key-Id` + fresh-nonce retry semantics | Phase 0–4 + owner approval | Med |
| **5** | `/root/.hermes/skills/agency-lead-generation/SKILL.md` *(VPS)* | DEFER | Does not exist | Dedicated Agency CRM skill (isolated from auto-curated `ayo-chief-of-staff`) | Phase 5 | Low |
| **5** | Hermes daily cron (`0 9 * * *` WAT) *(VPS)* | DEFER | Existing scheduled jobs | Update prompt to use `agency_lead_generation` + WhatsApp delivery | Phase 5 | Low |

---

## 7. Phase-by-Phase Dependencies

```text
Phase 0 (Security, Rules, Idempotency, Service Identities, Approval Hook)
   └──► Phase 1 (Opportunities, Contacts, Activities, Task/Commitment Links)
           └──► Phase 2 (Proposals, Invoices, Dual-Currency Payments, Executions, Revenue API)
                   ├──► Phase 3 (Personal OS Agency UI + Executive KPI + Demo Mode)
                   └──► Phase 4 (VPS Read-Only Profile → Dry-Run Migration → Staging → Prod)
                           └──► Phase 5 (Hermes Identities, MCP Extension, Skill, 9 AM WAT Cron)
```

---

## 8. Test Coverage & Test Gaps

### Already Covered & Verified Today (`35/35` passing via `npx tsx --test`)
- Firebase ID token auth (`phase1`: 4 tests) + env checks (1 test)
- Legacy single-key HMAC, timestamp skew, nonce replay, scope, rotation, revocation (`phase1`: 6 tests)
- Audit log secret redaction (`phase1`: 1 test) + `/api/ai/*` auth & Demo Mode isolation (`phase1`: 2 tests)
- Recurrence, `Africa/Lagos` midnight boundary, task/goal/notes/commitment/executive/briefing/weekly-review/approval/workflow unit coverage (`phase2`–`phase4`: 21 tests)

### Missing Tests Required Across Phases 0–5
1. **Security regression:** `X-Ayo-Key-Id` lookup, uncached immediate revocation (`0s` lag), dual-slot rotation overlap & cutoff, missing `signingSecretRef` → `503`, `hermes_research` vs `hermes_coordinator` scope isolation, 5-dim idempotency mismatch (`409`), distributed rate limit (`429`).
2. **Financial reconciliation:** Integer line-item/discount/tax rounding, concurrent `INV-YYYY-NNNN` numbering, partial payments, overpayment (`409`), USD→NGN settlement + FX variance, **final-leg partial reversal remainder plug**, cash-basis refund month deduction, credit/debit note > balance guard (`409`), void-with-payments (`409`), `Africa/Lagos` Dec 31 `23:30Z` → Jan 1 WAT month boundary.
3. **Execution lifecycle:** Atomic `approve` → `pending_execution` + `outreach_approved_queued` (NOT `contacted`), single-use claim lease, expired lease → `unknown_outcome` (no auto-retry!), `failed_retryable` backoff & max attempts, `succeeded` receipt validation → `contacted`/`sent`.
4. **Concurrency:** Double-claim race on same execution, concurrent payment race on same invoice, concurrent approval decision race, transaction retry audit-ID stability (no duplicate `agentActivityLogs`).
5. **Firestore Rules Emulator:** Verify browser cannot write any `agency*` doc, cannot read server-only collections (`agencyCounters`, `serviceIdentities`, `idempotencyKeys`, `rateLimitBuckets`), and cannot read cross-user docs.

---

## 9. Security & Financial Risk Register

| ID | Category | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|---|
| R1 | Execution | Duplicate outbound WhatsApp/email after worker timeout | Med | High | Expired send leases transition to `unknown_outcome` (never auto-retry); require owner check. |
| R2 | Auth | Compromised `hermes_research` key attempts financial/proposal write | Low | Critical | Separate `serviceIdentities` scopes + owner-only `/api/agency/*` Firebase ID token gate. |
| R3 | Finance | FX rounding residue or silent negative balance on credit note | Med | High | Final-leg reversal remainder plug + reject `credit_note > balanceMinor` in v1. |
| R4 | Data | `deleteAllUserData()` wipes invoices/payments or fails > 500 docs | Med | Critical | Exclude all `agency*` financial/activity & `agentActivityLogs` from `USER_COLLECTIONS`; chunk remaining at 450. |
| R5 | Security | Stale revocation lag across Vercel serverless instances | Low | High | Default to uncached strongly consistent Firestore point read on `serviceIdentities/{keyId}`. |
| R6 | Ops | Rate-limit hot-document contention on Firestore minute bucket | Low | Med | Keep behind `RateLimiter` interface; swap to Upstash Redis if RPM exceeds ~30/min/identity. |
| R7 | Migration | Double-counted historical payments during re-run | Med | High | Deterministic `*_mig_*` IDs + dry-run reconciliation report (0 unexplained variance gate). |
| R8 | Compliance | Production Firestore rules drift from git | Med | High | Commit `firebase.json` + run rules Emulator tests before every deploy. |

---

## 10. Recommended Defaults for Outstanding Decisions

1. **Email provider:** **`manual_owner` confirmation at launch** (zero external vendor delay; add Resend adapter once email volume justifies it).
2. **WhatsApp execution:** **Hermes-executed pull/report pattern** for approved messages via existing VPS bridge (`manual_owner` fallback toggle on failure); plan official WhatsApp Business Cloud API later.
3. **Rate limiting:** **Firestore minute-bucket counters** for launch (≤ 30 RPM per identity), abstracted behind `RateLimiter` interface for drop-in Upstash swap if contention appears.
4. **Staging vs Emulator:** **Firebase Emulator Suite** for automated CI rules/transaction tests + **separate staging Firebase project** for end-to-end Vercel preview & Phase 4 migration rehearsal.
5. **Historical JSONL/SQLite paths:** **Defer to authorized Phase 4 read-only VPS inspection** (do not guess paths).
6. **Tax label:** Default `taxLabel: "VAT"` when `taxRateBps > 0` (editable per invoice; `taxRateBps: 0` default hides tax line).
7. **Alert routing (`failed_terminal` / `unknown_outcome`):** **WhatsApp** primary (matches 9 AM transition channel) + visible banner in `/ayo` Control Center; optional Telegram mirror toggle later.
8. **Partial reversal accounting:** **Exact mirror** of original payment rate, with **final-leg remainder plug** ensuring payment + reversals = exact `0` in both invoice-native currency and NGN.
9. **Credit/debit note allocation:** **Reject credit notes exceeding `balanceMinor` in v1** (require explicit `refund` when cash is returned to client).
10. **Invoice calculation & rounding:** Line-item integers (`lineTotalMinor = Math.round(qty * unitPriceMinor)`), discount before tax, `taxMinor = Math.round((subtotal - discount) * taxRateBps / 10000)`.
11. **Execution lease recovery:** **Expired external-send lease → `unknown_outcome`** (never auto-requeue!). Only explicit non-receipt `429`/`5xx`/connect errors enter `failed_retryable`.
12. **Proposal state transitions:** `version + 1` supersedes prior `draft`/`negotiating` atomically; `accepted` does **not** force `opportunity.stage = "won"` without explicit owner flag.

---

## 11. Implementation Blockers

1. **Owner sign-off on §10 defaults** (specifically F1–F4, E1–E2, email/WhatsApp launch mode, and tax/credit-note rules).
2. **No `firebase.json` / staging project ID confirmed** (blocks automated Emulator & staging deployment verification).
3. **Production `AYO_TARGET_USER_ID` and existing `AYO_ALLOWED_SCOPES` env vars** must be verified by owner before adding `serviceIdentities` (not read during this audit).
4. **Phase 4 only:** Separate authorization for read-only inspection of VPS historical SQLite/JSONL paths.

---

## 12. Recommended Implementation Sequence

1. **Approve §10 defaults** (short reply confirming any overrides).
2. **Implement Phase 0** in an isolated PR/branch (`firebase.json`, rules, indexes, `test` script, `ServiceIdentityStore`, 5-dim `idempotency.ts`, `FirestoreRateLimiter`, tx-safe `audit-service.ts`, `approval-service.ts` hooks, `deleteAllUserData()` safeguard) and verify Emulator + unit tests.
3. **Implement Phase 1 → Phase 2** (core CRM APIs, financial ledger, `agencyExecutions`, WAT revenue summary) with full financial/concurrency/security tests.
4. **Implement Phase 3** (Personal OS Agency UI behind `NEXT_PUBLIC_AGENCY_CRM_ENABLED`, Executive KPI card, Demo Mode seed).
5. **Authorize & execute Phase 4** (read-only VPS profile → dry-run importer → staging commit → production commit).
6. **Authorize & execute Phase 5** (issue `hermes_research` + `hermes_coordinator`, extend VPS MCP server, install `agency-lead-generation` skill, switch 9 AM WAT cron).

---

## 13. Read-Only Confirmation

I explicitly confirm that during this audit:
- **Zero** source files, configuration files, `firestore.rules`, `firestore.indexes.json`, or `package.json` entries were modified, created, deleted, renamed, or moved (the **only** file written is this requested report, `docs/AGENCY_CRM_IMPLEMENTATION_READINESS_AUDIT.md`).
- **Zero** environment variables or secrets were read or changed.
- **Zero** database writes, migrations, or deployments to Firebase or Vercel occurred.
- **Zero** connections or modifications were made to the VPS, Hermes skills, MCP configuration, or cron jobs.
- **Zero** dependencies were installed, upgraded, or removed in the workspace.
- **Zero** Git branches or commits were changed (`HEAD` remains `bd62f0c4249158436707afbe000e82f77bd92036` on `master`).

