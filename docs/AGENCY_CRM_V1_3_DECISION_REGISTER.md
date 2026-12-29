# Personal OS — Agency CRM v1.3 Decision Register

**Date:** 2026-12-29  
**Companion Specification:** `docs/AGENCY_CRM_V1_3_IMPLEMENTATION_SPEC.md`  
**Baseline:** `master` @ `bd62f0c4249158436707afbe000e82f77bd92036`  
**Mode:** Documentation-only record

---

## 1. v1.2 → v1.3 Consistency & Safety Changes

| ID | Change Introduced in v1.3 | Rationale | Risk Eliminated | Phases Affected |
|---|---|---|---|---|
| V13-01 | **Two-phase closed-month protocol** (`open` → `closing` w/ lease → deterministic aggregation → `closed` + SHA-256 checksum); `closing` & `closed` both reject payments (`409`); crash recovery via retry or `abort-close`. | Prevents concurrent payment commits during aggregation and makes mid-close crashes safely recoverable without unfreezing closed months. | Race conditions & corrupted closed-month snapshots | 0, 2, 3, 4 |
| V13-02 | **Execution lease fencing** (`fencingToken` + `leaseId` verified in report tx; expired/mismatched worker gets `409 stale_lease_fenced`); separate **`POST .../late-receipt`** (`202`) records evidence without altering status. | Guarantees a hung/expired worker can never overwrite `unknown_outcome`, `cancelled`, `succeeded`, or a newer retry while still capturing late delivery evidence. | Conflicting execution state & silent duplicate outreach | 2, 3, 5 |
| V13-03 | **Zero side effects in GET endpoints**; explicit bounded **`POST .../executions/sweep-expired`** watchdog (max 50/batch, per-doc tx, deterministic IDs). | Ensures HTTP GET remains strictly idempotent/read-only and makes watchdog runs safe under concurrent invocation. | Hidden state mutations on reads & watchdog contention | 2, 5 |
| V13-04 | **Complete 6-endpoint adjustment-note contract** (draft/issue credit note, draft/issue debit note, void adjustment w/ balance guard, delete draft only); notes inherit parent `fxSnapshot` and share `INV-YYYY-NNNN` at issuance only. | Removes all ambiguity on adjustment creation, numbering, voiding, and balance impact. | Negative invoice balances, orphaned notes, numbering gaps | 2, 3 |
| V13-05 | **Hard integer/BigInt safety bounds** (`quantityMilli` max `100_000_000`, `NGN` max ₦1B, `USD`/`GBP` max $1M/£1M, `fxRateMicros` `1..10^10`, `toSafeInt()` throwing `400 monetary_overflow`) + explicit list of signed fields. | Eliminates silent JS overflow, float drift, and negative unsigned amounts. | Overflow corruption & precision loss | 1, 2, 3, 4 |
| V13-06 | **Separated `settled_by_credit` from `paid` status** + reiterated cash KPIs read `agencyPayments` only. | Calling a 100%-credited invoice `"paid"` conflates AR write-off with cash received. | Overstated cash collection KPIs | 2, 3 |
| V13-07 | **Explicit 5-date event semantics** (`issueDate`, `paymentDate`, `effectiveDate`, `recordedAt`, `closedAt`). | Eliminates ambiguity on which date governs WAT monthly revenue, FX variance, aging, and closed-month locking. | Late-recorded payments rewriting closed periods | 2, 3, 4 |
| V13-08 | **Added `agencyPayments (userId ASC, paymentDate ASC)` index** & `agencyExecutions (userId ASC, status ASC, leaseExpiresAt ASC)` index. | Required for deterministic ascending month-close aggregation and bounded watchdog sweep without full scans. | Missing index failures in production | 0, 2 |

---

## 2. Prior Decisions Preserved (v1.0–v1.2 → v1.3)

- **D-01 / D-02:** Email `manual_owner` at launch; WhatsApp via Hermes VPS bridge pull/report with `manual_owner` fallback.
- **D-03:** Firestore minute-bucket rate limiter behind replaceable `RateLimiter` interface (Upstash swap-ready).
- **D-04:** Firebase Emulator Suite + separate staging Firebase project.
- **D-05:** Historical VPS JSONL/SQLite migration deferred until separately authorized read-only inspection.
- **D-06:** Configurable `taxLabel` (default `"VAT"` when `taxRateBps > 0`; default `taxRateBps: 0`).
- **D-07:** Execution alerts via WhatsApp primary + `/ayo` Control Center banner.
- **D-08 / C-01:** Pure partial reversals use exact final-leg remainder plug (`net = 0`); reversals blocked (`409`) once any real cash refund exists on that payment.
- **D-09:** Credit notes exceeding `target.balanceMinor` rejected (`409`) in v1.
- **D-10 / C-02:** Integer minor units (`exponent = 2`: `NGN`, `USD`, `GBP`), canonical `quantityMilli`, discount before tax, BigInt half-up rounding.
- **D-11:** Expired external-send leases become `unknown_outcome` (never auto-retried).
- **D-12:** Proposal `version + 1` supersedes prior `draft`/`negotiating`; `accepted` does not auto-mark opportunity `won`.
- **D-13 / D-14:** `agency*` camelCase collections; Firestore `serviceIdentities/{keyId}` (uncached `0s` lag) with secrets exclusively in Vercel env vars (`signingSecretRef`).
- **D-15 / D-16 / D-17:** Cash-basis NGN net collections; shared `INV-YYYY-NNNN` allocated strictly on issuance (voids permanently burned); `agency_lead_generation` workflow key on 09:00 AM WAT WhatsApp schedule.
- **C-05:** Explicit `doNotContact: false` on new contacts; missing/malformed fails closed as restricted; migration defaults unknown consent to `true`.
- **C-08:** Preserve existing `tasks`, `commitments`, `approvalRequests`, `agentActivityLogs`, Demo Mode (`X-Demo-Mode` rejected `401` on `/api/agency/*`), and legacy HMAC fallback until 7 clean days post-Phase 5.

---

## 3. Classification Summary

- **Existing Verified Functionality:** Next.js 15 App Router, Firebase Client + lazy Admin SDK, `verify-user.ts`, `verify-ayo.ts`, `approval-service.ts`, `audit-service.ts`, `workflow-service.ts`, `recurrence.ts` (`Africa/Lagos`), 35/35 in-memory tests, `tsc --noEmit` green.
- **Proposed Future Functionality:** Everything listed under Phases 0–5 in `docs/AGENCY_CRM_V1_3_IMPLEMENTATION_SPEC.md`.
- **Remaining Owner Decisions (Non-Blocking):** Post-launch email provider (Resend/SES/Postmark) and official WhatsApp Business Cloud API evaluation.
- **External Infrastructure Prerequisites:**
  1. Separate staging Firebase project ID (before Phase 0 staging deploy).
  2. Active Vercel env var verification + distinct `hermes_research` / `hermes_coordinator` secrets (before Phase 5).
  3. VPS historical JSONL/SQLite file paths + separate read-only inspection authorization (before Phase 4).

---

## 4. Verdict & Stop Confirmation

- **Verdict:** **CONDITIONAL GO** (no unresolved critical or high-severity architectural contradictions).
- **Compliance:** Documentation-only. Zero application, config, Firebase, Vercel, VPS, Hermes, MCP, cron, or Git changes made.

