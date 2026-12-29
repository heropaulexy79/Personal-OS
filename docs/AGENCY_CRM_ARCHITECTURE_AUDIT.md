# Personal OS — Agency CRM Architecture Audit (Read-Only)

**Audit Date:** 2026-12-29  
**Repository:** `c:/Users/HP/OneDrive/Documents/Personal-OS` (`origin/master` @ `bd62f0c`, working tree clean at audit time)  
**Scope:** Read-only architecture audit establishing how to extend Personal OS into an **Agency Business Development System (Agency CRM)** with **Hermes/Ayo** as an autonomous research and coordination agent.  
**Compliance:** No source code, Firebase config, Vercel deployment, secrets, `.env.local`, or Hermes VPS configs were modified during the audit.  
**Evidence Labeling:** Statements marked **[Verified]** come directly from inspected code or command output. **[Recommendation]** and **[Assumption]** mark proposed design choices or unverified external state.

---

## 1. Current Architecture Summary **[Verified]**

- **Stack & runtime:** Next.js `^15.3.1` App Router (`src/`), React `^19.1.0`, TypeScript `^5.8.3` (`strict: true`, `moduleResolution: "bundler"`), Tailwind CSS `^4.1.4`, Zod `^3.24.3`, `date-fns ^4.1.0`, `recharts ^2.15.3`, `lucide-react ^0.503.0`, Node `22.x` (`package.json:1-39`, `tsconfig.json:1-28`).
- **Next.js server packaging:** `serverExternalPackages: ["firebase-admin", "jwks-rsa", "jose"]` prevents Vercel `ERR_REQUIRE_ESM` failures on `firebase-admin` routes (`next.config.ts:3-5`).
- **Dual data-access model:**
  1. **Browser → Firestore (Client SDK `firebase ^11.6.0`):** Single React context (`OSProvider`) hydrates 17 top-level collections on login via one-time `getDocs(where("userId", "==", userId))` and attaches real-time `onSnapshot` listeners for `tasks`, `commitments`, `approvalRequests`, `agentActivityLogs`, `scheduledWorkflows`, and `dailyPlans` (`src/lib/firestore-service.ts:28-115`, `src/context/OSContext.tsx:270-337`).
  2. **Server APIs → Firestore (Admin SDK `firebase-admin ^13.2.0`):** Lazy-loaded Admin app (`personal-os-admin`) with `getAuth()` deferred via `require("firebase-admin/auth")` inside Firestore-only routes (`src/server/firebase-admin.ts:15-108`).
- **Existing API surfaces (20 route files total):**
  - 7 Firebase-user-authenticated (or Demo-mock) AI routes under `src/app/api/ai/*`
  - 1 owner-only approval decision route: `src/app/api/approvals/[id]/decide/route.ts`
  - 12 Hermes/Ayo HMAC-authenticated routes under `src/app/api/ayo/v1/*`
- **No CRM/agency code exists yet:** Repository search for `agency|invoice|proposal|crm|2,000,000|2000000` returned 0 matches in `src/` and `docs/`.
- **Deployment / config state:** No `firebase.json`, `vercel.json`, or CI workflow exists in the repo root; remote is `https://github.com/heropaulexy79/Personal-OS.git` (`master`).
- **Build & test status (verified read-only):**
  - `npx tsc --noEmit --incremental false` → **`TSC_EXIT=0`**.
  - 35 unit/integration tests across 4 files in `tests/` (`phase1`–`phase4`). No `test` script is defined in `package.json:8-14` (run via `npx tsx --test`).
  - `next build` was not re-run during the audit to avoid writing `.next/` artifacts.

---

## 2. Relevant Files & Responsibilities **[Verified]**

| Area | File Path | Responsibility |
|---|---|---|
| Types | `src/types/index.ts` | Single TypeScript schema for all 19 Firestore entities (`Task`, `Goal`, `Commitment`, `JournalEntry`, `ApprovalRequest`, `ScheduledWorkflow`, `AgentActivityLog`, `WorkspaceData`). |
| Firebase Client | `src/lib/firebase.ts` | Initializes client `app`, `auth`, `db`, `storage` from `NEXT_PUBLIC_FIREBASE_*`. `storage` is initialized but unused for uploads. |
| Firebase Admin | `src/server/firebase-admin.ts` | Server-only singleton Admin SDK (`FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`); window-import guard at line 11. |
| Client Firestore I/O | `src/lib/firestore-service.ts` | `loadUserWorkspaceFromFirestore`, `upsertDocument`, `removeDocument`, `deleteAllUserData`, real-time `subscribeToUser*` listeners, and transaction conflict guards (`upsertTaskWithConflictGuard`, `upsertCommitmentWithConflictGuard`). |
| Global State | `src/context/OSContext.tsx` | Auth listener, Demo Mode (`localStorage`), real-time sync subscriptions, optimistic CRUD, `decideApproval` owner call. |
| Client API Wrapper | `src/lib/api-client.ts` | `authFetch()` attaches Firebase ID token (with 1x refresh retry on 401) or `X-Demo-Mode: true` when unauthenticated in Demo Mode. |
| User Auth + Rate Limit | `src/server/auth/verify-user.ts` | `verifyUserRequest()` (`adminAuth.verifyIdToken(t, checkRevoked)`) and `authenticateAIRequest()` (live Groq only for verified users; Demo is mock-only + rate-limited). |
| Ayo HMAC Auth | `src/server/auth/verify-ayo.ts` | Timing-safe `AYO_API_KEY` (+ `_PREVIOUS` rotation), HMAC-SHA256 signature verification, ±5 min timestamp check, `ayoNonces` atomic `.create()` replay protection, scope check, `AYO_TARGET_USER_ID` server pinning, `AYO_AUTH_DISABLED` kill switch. |
| Rate Limiter | `src/server/rate-limit.ts` | In-memory sliding-window limiter (`globalThis.__personalOsRateBuckets`). Used **only** in `verify-user.ts` (lines 206, 243). |
| Audit Logging | `src/server/services/audit-service.ts` | Append-only writes to `agentActivityLogs` with regex secret redaction (`SENSITIVE_PATTERNS`, lines 39–44) and 280-char summary truncation. |
| Approval Workflow | `src/server/services/approval-service.ts` & `src/app/api/approvals/[id]/decide/route.ts` | SHA-256 `payloadHash` binding, expiry enforcement, atomic `decideAtomically` (owner Firebase ID token only), atomic single-use `consumeAtomically`. |
| Domain Services | `src/server/services/*.ts` | Repository-injected services (`task`, `goal`, `notes`, `commitment`, `executive`, `briefing`, `weekly-review`, `workflow`). |
| Timezone & Dates | `src/lib/recurrence.ts` & `src/lib/utils.ts` | `DEFAULT_TIMEZONE = "Africa/Lagos"`, `resolveTimezone()`, `getTodayInTimezone()`, `todayISO(tz)`, `daysAgoISO`, `daysFromNowISO`. |
| Security Rules & Indexes | `firestore.rules` & `firestore.indexes.json` | Per-user `userId == request.auth.uid` ownership; server-only writes (`allow write: if false`) on `approvalRequests`, `scheduledWorkflows`, `agentActivityLogs`; full lockdown on `ayoNonces`. Two composite indexes + TTL override on `ayoNonces.expiresAt`. |
| Navigation & Shell | `src/components/layout/AppShell.tsx` | Sidebar `NAV_ITEMS` (14 entries, lines 38–53) and 5-item `MOBILE_BOTTOM_NAV` (lines 55–61). |
| Key UI Pages | `src/app/executive/page.tsx`, `src/app/ayo/page.tsx`, `src/app/commitments/page.tsx`, `src/app/journal/page.tsx` | Executive Command Centre, Ayo Control Center (Approvals/Logs/Workflows), Commitments CRUD, and opt-in `ayoReadable` Journal toggle. |
| Auth Gate | `src/components/layout/AuthGate.tsx` | Firebase Auth entry screen (Email/Password, Google Sign-In) + isolated Demo Mode entry. |
| VPS / Hermes Docs | `docs/AYO_VPS_INFRASTRUCTURE_INSPECTION_REPORT.md` | Documents Contabo VPS (`Hermes Agent v0.23.5`), Telegram & WhatsApp channels, and stdio MCP integration (`/root/.hermes/tools/personal-os-mcp/server.py`, 18 tools) consuming `/api/ayo/v1/*`. |

### Existing Test Coverage Summary **[Verified]**
- `tests/phase1-security.test.ts`: 14 tests (Firebase Auth token verification, env checks, Ayo HMAC/timestamp/nonce/scope/rotation/revocation, audit redaction, `/api/ai/*` auth + Demo isolation).
- `tests/phase2-ayo-integration.test.ts`: 10 tests (recurrence, timezone including `Africa/Lagos` midnight boundary, task CRUD/idempotency/cross-user/recurrence, goal relations, route auth/scope/validation).
- `tests/phase3-ayo-integration.test.ts`: 5 tests (notes `ayoReadable` isolation & revocation, commitments lifecycle/transitions/idempotency, executive summary analytics & empty workspace, Phase 3 route security).
- `tests/phase4-command-centre.test.ts`: 6 tests (daily briefings, weekly review overwrite protection, approvals lifecycle/payload binding/single-use, workflow runs, timezone-aware execution score, Phase 4 route security).

---

## 3. Existing Infrastructure That Can Be Reused **[Verified]**

1. **Authentication & signing pipeline:** `verifyAyoRequest()` (`src/server/auth/verify-ayo.ts:244-429`) already implements Bearer key timing-safe check, rotation slots (`_PREVIOUS`), kill switch (`AYO_AUTH_DISABLED`), canonical HMAC-SHA256 (`METHOD\npathname\ntimestamp\nnonce\nsha256(rawBody)`), ±5 min clock skew check, atomic Firestore nonce claim (`ayoNonces`), scope allowlist (`AYO_ALLOWED_SCOPES`), and server-pinned `userId` (`AYO_TARGET_USER_ID`).
2. **Owner-only decision boundary:** `decideApprovalRequestForOwner()` + `/api/approvals/[id]/decide` strictly require a Firebase ID token (never Ayo keys), and `verifyAndConsumeApproval()` already enforces SHA-256 `payloadHash` binding + single-use atomic consumption (`src/server/services/approval-service.ts:39-47`, `167-213`, `325-343`).
3. **Repository injection pattern for testability:** Every service in `src/server/services/*` defines a clean repository interface (`TaskRepository`, `CommitmentRepository`, etc.) so all unit tests run in-memory via `npx tsx --test` with zero live Firestore writes.
4. **Idempotent document creation pattern:** `createTaskIfAbsent` (`src/server/services/task-service.ts:116`), `createCommitmentIfAbsent` (`src/server/services/commitment-service.ts:116`), and `createApprovalIfAbsent` (`src/server/services/approval-service.ts:98`) use deterministic SHA-256 IDs (`<prefix>_idem_<hash>`) + Firestore `.create()` to catch gRPC `ALREADY_EXISTS` (`code === 6`).
5. **Real-time sync & optimistic conflict guards:** `subscribeToUser*` + `runTransaction` `updatedAt` checks (`src/lib/firestore-service.ts:126-225`) prevent stale browser edits from overwriting server-side agent writes.
6. **Structured audit logging & strict Zod validation:** All `/api/ayo/v1/*` routes use `.strict()` Zod objects (rejecting injected `userId`/unknown fields) and record sanitized entries to `agentActivityLogs`.
7. **Timezone standard:** `Africa/Lagos` (WAT, UTC+1, no DST) is already canonical across server services and UI date helpers (`src/lib/recurrence.ts`, `src/lib/utils.ts`).
8. **Executive UI primitives & navigation:** `Card`, `Badge`, `Modal`, `Input`, `Select`, `EmptyState`, `ProgressBar`, `Recharts`, `/executive`, and `/ayo` are ready to extend cleanly.

---

## 4. Gaps & Risks **[Verified]**

| # | Severity | Finding & Code Location | Impact on Agency CRM |
|---|---|---|---|
| 1 | **High** | **No rate limiting on `/api/ayo/v1/*` or `/api/approvals/[id]/decide`.** `checkRateLimit()` is only called in `src/server/auth/verify-user.ts:206,243`, never in `verify-ayo.ts`. Moreover, `src/server/rate-limit.ts:21-29` is process-local memory (resets across Vercel serverless instances). | A runaway VPS cron loop or compromised key can exhaust Firestore reads/writes and create unbounded CRM records. |
| 2 | **High** | **Single shared `AYO_API_KEY` + `AYO_ALLOWED_SCOPES` credential.** `src/server/auth/verify-ayo.ts:170-209` supports only one active service identity (plus one rotation slot). | Research/scraping jobs cannot be isolated from CRM write or financial-read scopes without splitting credential identities. |
| 3 | **High** | **Destructive `deleteAllUserData()` wipes all `USER_COLLECTIONS` in single 500-op batches.** `src/lib/firestore-service.ts:313-327` has no chunking and would wipe financial/invoice/payment/audit history if CRM collections were naively added to `USER_COLLECTIONS`. | Violates financial auditability and silently fails past 500 documents per collection. |
| 4 | **Medium** | **Collection reads scan all user documents in memory.** Services (`task-service.ts:91`, `commitment-service.ts:94`, `executive-service.ts:57`) query `where("userId", "==", userId)` with no server-side pagination/date/status indexes. `subscribeToUserActivityLogs` (`firestore-service.ts:246`) fetches all logs then slices to 200 client-side (ignoring the existing `agentActivityLogs` composite index in `firestore.indexes.json`). | As CRM activities, events, and prospects grow into thousands of records, reads will become slow and expensive on Vercel/Firestore. |
| 5 | **Medium** | **Audit logging is best-effort and silently drops failures.** `src/server/services/audit-service.ts:64` returns early if Admin is unconfigured; every route appends `.catch(() => {})`. Also lacks `payloadHash` / `before`/`after` field-level change metadata needed for financial/pipeline auditing. | Financial mutations (invoices, payments, proposals) should fail-closed or write inside the **same Firestore transaction** as the domain write. |
| 6 | **Medium** | **Existing `tasks` vs proposed `agency_tasks` duplication.** Personal OS already has `tasks`, `commitments`, and `agentActivityLogs`. Proposed `agency_tasks` would fragment follow-ups between `/tasks` and CRM. | Dual task lists break daily briefings, overdue counts, and single-source-of-truth goals. |
| 7 | **Medium** | **Approval execution handler does not exist yet.** `approvalRequests` records and binds decisions cryptographically (`approval-service.ts:39-47`, `167-213`), but no route or worker consumes approved actions automatically. | Human approval for outreach/proposals/spending needs explicit CRM status gating (`approvalRequestId` verification) rather than free-form execution. |
| 8 | **Medium** | **No Firestore emulator / automated rules tests & no `test` npm script.** `package.json:8-14` lacks a `test` script, and no `firebase.json` exists in repo to track rules/index deployment from git. | Risk of rules/index drift between git and production Firebase Console. |
| 9 | **Low** | **Client-side `setDoc` writes bypass server validation.** CRM financial tables (`invoices`, `payments`) and server-owned event logs should **not** allow arbitrary client-side writes via `firestore.rules`. | Without server-only writes (`allow write: if false`) for ledgers/payments/invoices, a browser bug could corrupt collected-revenue totals. |
| 10 | **Low** | **Idempotency key not checked for payload mismatch.** `createTaskIfAbsent` / `createCommitmentIfAbsent` return the existing doc on key collision without verifying that the retry payload matches the original request hash. | Reusing an idempotency key with a different payload silently returns the stale record. |

---

## 5. Recommended Firestore Data Model **[Recommendation]**

**Naming convention alignment:** Verified existing collections are **camelCase** top-level collections (`userPreferences`, `habitEntries`, `dailyPlans`, `focusSessions`, `journalEntries`, `weeklyReviews`, `aiConversations`, `approvalRequests`, `scheduledWorkflows`, `agentActivityLogs`, `ayoNonces`). Use **`agency*` camelCase** to match the repo rather than mixing `snake_case`.

**Minimal architecture (avoiding duplication):**
Do **NOT** create `agency_tasks`. Reuse existing `tasks` (adding optional `opportunityId?: string`, `contactId?: string`) and `commitments` (adding optional `opportunityId?: string`) for follow-ups, deliverables, and promises so daily briefings, planner, overdue alerts, and executive scores automatically include agency execution.

Keep **6 new top-level collections**:

| Collection | Doc ID | Writer Rules (`firestore.rules`) | Purpose & Key Fields |
|---|---|---|---|
| `agencyOpportunities` | `opp_*` / `opp_idem_*` | Client read/write owner (or server API for Ayo) | Core pipeline entity covering direct prospects, freelance jobs, and referrals. `userId`, `sourceType: "direct" \| "freelance" \| "referral"`, `sourcePlatform?`, `externalRef?` (dedupe key), `companyName`, `title`, `stage: "lead" \| "qualified" \| "contacted" \| "discovery" \| "proposal" \| "negotiation" \| "won" \| "lost" \| "paused"`, `qualificationScore` (0–100), `buyingSignals: string[]`, `evidenceSummary`, `estimatedValueKobo` (**integer kobo**, never float), `currency: "NGN" \| "USD" \| "GBP"`, `expectedValueNgnKobo?`, `fxRateUsed?`, `probabilityPct` (0–100), `expectedCloseDate?` (`YYYY-MM-DD`), `nextFollowUpDate?` (`YYYY-MM-DD`), `primaryContactId?`, `linkedGoalId?`, `linkedProjectId?`, `lossReason?`, `ownerApprovedOutreach: boolean`, `createdBy: "user" \| "ayo" \| "migration"`, `archived: boolean`, `createdAt`, `updatedAt`, `stageChangedAt`. |
| `agencyContacts` | `cnt_*` / `cnt_idem_*` | Client read/write owner (server API for Ayo) | People & decision-makers (linked to 1+ opportunities via `opportunityIds: string[]`). `userId`, `fullName`, `companyName?`, `roleTitle?`, `isDecisionMaker: boolean`, `email?`, `phoneE164?`, `whatsappJid?`, `linkedinUrl?`, `preferredChannel`, `doNotContact: boolean`, `notes?`, `createdAt`, `updatedAt`. |
| `agencyActivities` | `act_*` / `act_idem_*` | Append-only via server API or owner create; **no client delete** | Interaction timeline (calls, emails, meetings, WhatsApp events, stage changes, notes). `userId`, `opportunityId`, `contactId?`, `type: "whatsapp_in" \| "whatsapp_out" \| "email" \| "call" \| "meeting" \| "proposal_sent" \| "stage_change" \| "note" \| "research_signal"`, `direction?: "inbound" \| "outbound" \| "internal"`, `channel`, `summary`, `externalMessageId?` (unique dedupe key for WhatsApp), `occurredAt` (ISO-8601), `actor: "user" \| "ayo" \| "system"`, `createdAt`. |
| `agencyProposals` | `prp_*` / `prp_idem_*` | Owner read/draft; status transitions to `sent`/`accepted` gated via approval/server | Proposals, contracts & negotiation revisions. `userId`, `opportunityId`, `version: number`, `parentProposalId?`, `type: "proposal" \| "contract" \| "sow"`, `title`, `scopeSummary`, `amountKobo`, `currency`, `amountNgnKobo?`, `status: "draft" \| "pending_approval" \| "approved_internal" \| "sent" \| "viewed" \| "negotiating" \| "accepted" \| "rejected" \| "expired"`, `approvalRequestId?` (links to existing `approvalRequests`), `documentUrl?` (Firebase Storage path, not public link), `validUntil?`, `sentAt?`, `respondedAt?`, `negotiationNotes?`, `createdAt`, `updatedAt`. |
| `agencyInvoices` | `inv_*` / `inv_idem_*` | **Owner read-only; writes strictly server/Admin SDK** | Authoritative billing ledger. `userId`, `opportunityId`, `proposalId?`, `invoiceNumber` (human-readable sequential ID e.g. `INV-2026-0001`), `status: "draft" \| "issued" \| "partially_paid" \| "paid" \| "overdue" \| "void"`, `issueDate`, `dueDate` (`YYYY-MM-DD`), `subtotalKobo`, `taxKobo`, `totalKobo`, `paidTotalKobo` (transactionally derived from `agencyPayments`), `balanceKobo`, `currency`, `fxRateToNgn?`, `totalNgnKobo`, `paidNgnKobo`, `lineItems[]`, `voidReason?`, `createdAt`, `updatedAt`. |
| `agencyPayments` | `pay_*` / `pay_idem_*` | **Owner read-only; append-only server/Admin SDK** | Partial/full payments & reversals (never deleted). `userId`, `invoiceId`, `opportunityId`, `amountKobo` (positive integer; reversals use `type: "reversal"`), `currency`, `fxRateToNgn`, `amountNgnKobo`, `type: "payment" \| "refund" \| "reversal"`, `paymentDate` (`YYYY-MM-DD` in `Africa/Lagos`), `method: "bank_transfer" \| "card" \| "crypto" \| "cash" \| "other"`, `reference`, `confirmedBy: "user"`, `recordedAt`. |

**Why merge `agency_events` into existing collections?**
- System/audit events already belong in **`agentActivityLogs`** (append-only, server-written, indexed by `userId + timestamp DESC`).
- Domain/WhatsApp/pipeline events belong in **`agencyActivities`** (indexed by `opportunityId + occurredAt DESC`).
- Revenue goal configuration (**₦2,000,000 / `200_000_000` kobo monthly target**) belongs in **`userPreferences.agencyMonthlyRevenueTargetKobo`** (or a dedicated `agencySettings/{userId}` singleton) rather than a new events collection.

**Small additive field extensions to existing types:**
- `Task` (`src/types/index.ts`): optional `opportunityId?: string`, `contactId?: string`.
- `Commitment` (`src/types/index.ts`): optional `opportunityId?: string`.
- `UserPreferences` (`src/types/index.ts`): optional `agencyMonthlyRevenueTargetKobo?: number` (default `200_000_000` for ₦2,000,000), `defaultCurrency?: "NGN"`.

**Minimal Composite Indexes Needed (only for real queries):**
- `agencyOpportunities`: `(userId ASC, archived ASC, stage ASC, nextFollowUpDate ASC)`
- `agencyContacts`: `(userId ASC, updatedAt DESC)`
- `agencyActivities`: `(userId ASC, opportunityId ASC, occurredAt DESC)` and `(userId ASC, occurredAt DESC)`
- `agencyProposals`: `(userId ASC, opportunityId ASC, version DESC)`
- `agencyInvoices`: `(userId ASC, status ASC, dueDate ASC)`
- `agencyPayments`: `(userId ASC, paymentDate DESC)` and `(userId ASC, invoiceId ASC)`

**Money & timezone invariants:**
- Store all monetary values as **integer minor units (kobo/cents)** — never JS floats.
- Store `amountNgnKobo` + `fxRateToNgn` snapshot at invoice/payment time so historical ₦2M monthly reports never shift when exchange rates change.
- Calendar dates (`dueDate`, `paymentDate`, `expectedCloseDate`, `nextFollowUpDate`) use `YYYY-MM-DD` in `Africa/Lagos` via existing `getTodayInTimezone()`.

---

## 6. Proposed API Contract **[Recommendation]**

Follow existing `/api/ayo/v1/*` conventions (Zod `.strict()`, `Idempotency-Key` header, atomic transactions, `Cache-Control: no-store`, structured `agentActivityLogs` audit entries). Add **two auth classes**:
- **Service API (`/api/ayo/v1/agency/*`)** — authenticated via extended service-identity HMAC auth.
- **Owner-only API (`/api/agency/*`)** — authenticated strictly via Firebase ID token (`verifyUserRequest()`), used by the browser for **invoices, payments, proposal approvals, and voids** (so even a compromised Hermes key cannot forge collected revenue or mark invoices paid).

### Service API (`/api/ayo/v1/agency/*` — Scoped for Hermes/Ayo)

| Method & Path | Scope | Purpose / Safeguard |
|---|---|---|
| `GET /api/ayo/v1/agency/opportunities` | `agency:opportunities:read` | Paginated (`limit`, `cursor`) filter by `stage`, `sourceType`, `followUpBefore`, `q`. |
| `POST /api/ayo/v1/agency/opportunities` | `agency:opportunities:write` | Idempotent lead/prospect creation. Dedupe via `externalRef` or `Idempotency-Key`. Cannot create directly as `won`. |
| `GET /api/ayo/v1/agency/opportunities/[id]` | `agency:opportunities:read` | Full detail with linked contacts, recent activities, tasks, proposals, invoice summary. |
| `PATCH /api/ayo/v1/agency/opportunities/[id]` | `agency:opportunities:write` | Strict transition matrix (`lead -> qualified -> ...`); writes `agencyActivities` (`stage_change`) inside same transaction. Moving to `won`/`proposal_sent` without approval is blocked or gated. |
| `GET / POST /api/ayo/v1/agency/contacts` | `agency:contacts:read` / `:write` | Lookup/dedupe by email, `phoneE164`, or `whatsappJid`. Never overwrites `doNotContact: true` from agent. |
| `GET / POST /api/ayo/v1/agency/activities` | `agency:activities:read` / `:write` | Log research signals & inbound WhatsApp/email events. Dedupe via `externalMessageId` + `Idempotency-Key`. **Append-only (no PATCH/DELETE).** |
| `GET / POST /api/ayo/v1/agency/proposals` | `agency:proposals:read` / `:write` | **Draft-only** creation (`status: "draft"`). Agent **cannot** mark `sent` or `accepted` — must call `POST /api/ayo/v1/approvals` (`actionType: "agency.proposal.send"`). |
| `GET /api/ayo/v1/agency/invoices` | `agency:finance:read` | Read-only status summary for overdue follow-up reminders. **No write endpoint for Ayo.** |
| `GET /api/ayo/v1/agency/revenue/summary` | `agency:finance:read` | Collected vs target (₦2,000,000 / month in `Africa/Lagos`), pipeline weighted value, overdue AR, stage counts. |

### Owner-Only API (`/api/agency/*` — Firebase ID Token Only)

| Method & Path | Purpose |
|---|---|
| `POST /api/agency/proposals/[id]/transition` | Send/accept/reject proposal (verifies & consumes `approvalRequests` token via `verifyAndConsumeApproval()` when sent via Ayo). |
| `POST /api/agency/invoices` | Create/issue invoice from won opportunity/accepted proposal (sequential invoice number via Firestore counter transaction). |
| `POST /api/agency/invoices/[id]/void` | Void an invoice with mandatory `voidReason` (no hard delete). |
| `POST /api/agency/invoices/[id]/payments` | Record partial/full payment (or reversal) inside a single Firestore transaction that atomically recomputes `paidTotalKobo`, `balanceKobo`, `paidNgnKobo`, and `status` (`partially_paid` / `paid`). |

---

## 7. Proposed Personal OS Interface Structure **[Recommendation]**

Extend existing `src/components/layout/AppShell.tsx:38-53` navigation with a compact Agency group (no redesign of existing pages):

- **`/agency`** — **Revenue & Pipeline Overview:** Monthly collected revenue vs **₦2,000,000 target** progress bar, weighted pipeline value, receivables/overdue invoices, follow-ups due today (`Africa/Lagos`), and conversion funnel (Recharts bar/area).
- **`/agency/pipeline`** — Kanban + Table view across stages, filter by `sourceType` (`direct` / `freelance` / `referral`), qualification score, and next follow-up date.
- **`/agency/opportunities/[id]`** — Unified deal room: buying signals & qualification evidence, linked decision-makers, interaction timeline (including WhatsApp events), linked `tasks`/`commitments`, proposal versions, invoices & payments.
- **`/agency/contacts`** — Searchable directory with decision-maker badge, `doNotContact` flag, WhatsApp/email links, and associated opportunities.
- **`/agency/finance`** — Proposals (draft/approve/version history), Invoices (`draft`/`issued`/`partially_paid`/`paid`/`overdue`), and Payment ledger (partial payment recording modal, monthly collections breakdown).
- **Cross-links into existing pages:**
  - `src/app/executive/page.tsx`: Add one compact "Agency Revenue & Pipeline" KPI card (collected MTD vs ₦2M, open deals, overdue invoices).
  - `src/app/ayo/page.tsx`: Approval Inbox automatically surfaces `agency.*` high-impact proposals/outreach requests (`payloadHash`-bound).
  - `src/app/settings/page.tsx`: Add `Monthly Revenue Target (₦)` field (defaults to `2,000,000`).
- **Demo Mode isolation:** Seed realistic Nigerian agency sample deals/invoices/payments inside `createDemoWorkspace()` (`src/lib/demo-data.ts`) while keeping live Firestore queries strictly gated by `shouldSyncFirestore` (`src/context/OSContext.tsx:268`).

---

## 8. Historical JSONL and SQLite Migration Strategy **[Recommendation]**

*(No VPS JSONL/SQLite files were inspected or modified; exact source schemas are an **[Assumption]** to confirm read-only before scripting.)*

1. **Snapshot & schema audit (read-only on VPS):** Export immutable copies of source SQLite DB(s) (`.backup`) and JSONL logs with SHA-256 checksums before writing any transformer.
2. **Deterministic ID mapping (idempotent re-runs):** Compute stable Firestore IDs from source keys, e.g., `opp_mig_<sha256(sourceName + ":" + sourceId).slice(0,20)>`, so running the importer twice never duplicates rows.
3. **Dry-run & reconciliation report first:** Build a local CLI script (`scripts/migrate-agency-crm.ts`) supporting `--dry-run` (default) that outputs:
   - Row counts (source vs valid vs skipped vs quarantined).
   - Deduplication matches (company/domain, email, `phoneE164`, `externalMessageId`).
   - Invalid currencies/dates/orphaned references moved to a quarantine JSONL report (never silently dropped).
   - Summed pipeline/invoice/payment totals in integer kobo vs source totals.
4. **Phased import order (respecting foreign keys):** `agencyContacts` → `agencyOpportunities` → `agencyActivities` → `agencyProposals` → `agencyInvoices` → `agencyPayments` (recomputing invoice paid balances transactionally from imported payments).
5. **Cutover & dual-read verification:** Run `--commit` against a staging Firebase project first, validate counts and revenue sums, then commit to production with an explicit approval gate. Keep VPS SQLite/JSONL read-only as a 30-day archive backup.

---

## 9. Hermes Integration Design **[Recommendation]**

- **Zero Firebase Admin credentials on VPS:** Keep `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY` exclusively on Vercel (matching `.env.example:21-27`).
- **Per-agent / service-identity auth upgrade in `src/server/auth/verify-ayo.ts`:**
  - Instead of widening the single `AYO_API_KEY`, support a `serviceIdentities` lookup (keyed by `X-Ayo-Key-Id`, hashed API key + separate HMAC signing secret + per-identity `allowedScopes`, `rateLimitPerMinute`, `enabled`, `revokedAt`).
  - Keep backward compatibility for existing `AYO_API_KEY` during rollout.
  - Create distinct identities such as:
    - `hermes_research` (`agency:opportunities:read/write`, `agency:contacts:read/write`, `agency:activities:write` — no finance/proposal send).
    - `hermes_coordinator` (adds `tasks:*`, `commitments:*`, `agency:proposals:read`, `agency:finance:read`, `approvals:write`).
- **Distributed rate limiting:** Move `checkRateLimit()` (`src/server/rate-limit.ts`) to a durable store (Upstash Redis or Firestore minute-bucket counter) and enforce it inside `verifyAyoRequest()` for **every** `/api/ayo/v1/*` call and `/api/agency/*` mutation.
- **Explicit human-approval gates (never bypassable by Hermes):**
  - Outbound WhatsApp/email outreach, marketplace applications, sending proposals/contracts, discounts, and spending must go through `POST /api/ayo/v1/approvals` (`payloadHash`-bound).
  - Server-side execution checks (`verifyAndConsumeApproval()`) verify exact `actionType` + payload hash + `status === "approved"` + `!consumedAt` atomically before marking sent/recording spend.
- **Idempotency hardening:** Store `requestBodyHash` alongside `idempotencyKey` records so retrying the same key with a **different** payload returns `409 idempotency_payload_mismatch` instead of silently returning the prior record.
- **Transactional audit logging:** For financial and stage-change writes, write the `agentActivityLogs` (and `agencyActivities`) document **inside the same Firestore transaction** (remove `.catch(() => {})` on financial mutations).
- **MCP extension on VPS (future Phase F):** Extend the existing `/root/.hermes/tools/personal-os-mcp/server.py` stdio wrapper (documented in `docs/AYO_VPS_INFRASTRUCTURE_INSPECTION_REPORT.md`) with typed `agency_*` tools once the API is deployed and approved.

---

## 10. Testing & Rollback Strategy **[Recommendation]**

### Testing Matrix
- **Unit & domain tests (`npx tsx --test`):** Add `tests/agency-crm.test.ts` using in-memory repository fakes (matching `phase1`–`phase4` style):
  - Opportunity stage transition rules & transactionally logged `stage_change`.
  - Contact/activity deduplication (`externalRef`, `externalMessageId`, `doNotContact` protection).
  - Integer-kobo math: partial payments, overpayment rejection, FX snapshot conversion, voided invoices excluded from AR/revenue, monthly ₦2,000,000 aggregation across `Africa/Lagos` month boundaries (`2026-12-31T23:30:00Z` counts in **January 2027 WAT**, not December 2026 UTC).
  - Security: `401` missing/bad HMAC/replayed nonce, `403` missing scope or Ayo attempting owner-only `/api/agency/*`, `409` idempotency payload mismatch, approval tampering/double-consume rejection.
- **Security rules & index tests:** Add `firebase.json` + Firebase Emulator rules tests verifying client SDK **cannot** write to `agencyInvoices` / `agencyPayments`, delete `agencyActivities`, or read/write another user's docs.
- **CI script:** Add `"test": "tsx --test tests/*.test.ts"` to `package.json` and run `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build` before deployment.

### Rollback Strategy
- **Code & API:** Vercel instant rollback to previous deployment; feature-flag `/agency` nav visibility (`NEXT_PUBLIC_AGENCY_CRM_ENABLED`).
- **Credentials:** Per-identity revocation flag (or existing `AYO_AUTH_DISABLED=true`) immediately cuts Hermes access without redeploy.
- **Data safety:** Additive collections only (`agency*`) — zero breaking changes to existing 19 collections. Existing `deleteAllUserData()` must **exclude** `agencyInvoices`, `agencyPayments`, and `agentActivityLogs` (require separate explicit export/archive flow). Migration scripts never delete source VPS SQLite/JSONL files.

---

## 11. Phased Implementation Plan & Dependencies **[Recommendation]**

| Phase | Scope | Key Dependencies | Exit Criteria |
|---|---|---|---|
| **Phase A — Foundation & Hardening** | Add `agency*` types (`src/types/index.ts`), `firestore.rules`, `firestore.indexes.json`, `firebase.json`, per-identity auth (`serviceIdentities`), durable rate limiter in `verify-ayo.ts`, idempotency payload-hash check, and `deleteAllUserData()` financial safeguard + chunking. | None | `npm test` + rules tests + `tsc` pass; financial collections locked server-write-only. |
| **Phase B — Core CRM Backend & APIs** | `agency-opportunity-service`, `agency-contact-service`, `agency-activity-service`, `/api/ayo/v1/agency/*` (opportunities, contacts, activities), linking `Task.opportunityId` / `Commitment.opportunityId`. | Phase A | Full CRUD/dedupe/stage transitions tested with transactional `agentActivityLogs`. |
| **Phase C — Proposals, Invoices, Payments & Revenue** | `agency-proposal-service`, `agency-finance-service` (integer kobo, FX snapshots, sequential invoice numbering, partial-payment ledger), owner-only `/api/agency/*` routes, approval binding via `verifyAndConsumeApproval()`, and ₦2,000,000 monthly revenue summary API. | Phase A, B | Atomic payment-balance recalculation + `Africa/Lagos` month-boundary tests pass. |
| **Phase D — Personal OS Agency UI** | `/agency`, `/agency/pipeline`, `/agency/opportunities/[id]`, `/agency/contacts`, `/agency/finance`, Executive dashboard KPI card, Settings ₦2M target, Demo Mode sample dataset, real-time `onSnapshot` listeners for active deals. | Phase B, C | Desktop + mobile UX verified; Demo Mode isolated from Firestore. |
| **Phase E — Historical Migration** | Read-only snapshot of VPS JSONL/SQLite → dry-run `--dry-run` importer with quarantine report → staging verification → production `--commit` after approval. | Phase B, C | Reconciled counts & kobo totals match source; 30-day archive preserved. |
| **Phase F — Hermes/Ayo Integration** | Issue scoped service identities (`hermes_research`, `hermes_coordinator`), extend VPS `personal-os-mcp/server.py` with `agency_*` tools, update `personal-os` skill with approval gates, smoke-test end-to-end. | Phase A–E + explicit approval | Live research signal → draft proposal → owner approval → invoice → payment verified end-to-end. |

---

## 12. Assumptions & Unverified External State

- **[Assumption]** The deployed Firebase project currently matches `firestore.rules` and `firestore.indexes.json` in git (no `firebase.json` or Console inspection was performed).
- **[Assumption]** Historical JSONL and SQLite schemas on the Hermes VPS were not inspected during this audit and must be read-only profiled before Phase E.
- **[Assumption]** Exact Vercel production env var values (`AYO_ALLOWED_SCOPES`, `FIREBASE_*`, `AYO_TARGET_USER_ID`) were not accessed, per audit restrictions.

