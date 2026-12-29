# Personal OS — Agency CRM Phase 5 Implementation Report

**Date:** 2026-12-29  
**Deployment Strategy:** Production-only controlled rollout (no separate staging Firebase project)  
**Authoritative Spec:** `docs/AGENCY_CRM_V1_3_IMPLEMENTATION_SPEC.md` + `docs/AGENCY_CRM_V1_3_DECISION_REGISTER.md`  
**Historical Prospect Migration:** **Permanently out of scope** (CRM starts empty; zero historical records imported)  
**Production Automation Status:** **READY FOR CONTROLLED DEPLOYMENT / INACTIVE** — awaiting explicit owner actions below

---

## 0. Pre-Deployment Review Findings & Fixes (2026-12-29)

1. **API Authentication — Verified across all 12 `/api/ayo/v1/agency/*` route files:**
   - Every single route (including all `[id]` dynamic routes) calls `verifyAyoRequest(req, "<scope>")` with canonical HMAC-SHA256 signing, ±5m timestamp validation, atomic replay-safe nonce claims (`ayoNonces`), per-identity rate limiting, and uncached `serviceIdentities/{keyId}` reads.
   - Zero `X-Demo-Mode` handling exists in `verify-ayo.ts` (Demo Mode cannot bypass `/api/ayo/v1/agency/*` or `/api/agency/*`).
   - Owner-only `/api/approvals/[id]/decide` verifies Firebase ID tokens strictly — neither `hermes_research` nor `hermes_coordinator` can approve its own requests.
   - Legacy `AYO_API_KEY` (no `X-Ayo-Key-Id`) only receives scopes listed in `AYO_ALLOWED_SCOPES` (returns `403` on Agency routes unless explicitly granted).
2. **Two Real MCP↔API Payload Bugs Fixed (carried over from VPS `server.py` v1.0.0):**
   - **`create_approval_request`:** API (`src/app/api/ayo/v1/approvals/route.ts`) is `.strict()` and requires `{ actionType, summary, rationale, payload, expiresInMinutes }`. Updated `hermes/personal-os-mcp/server.py` to send those exact keys (supporting legacy aliases `title`, `description`, `proposedPayload`, `ttlMinutes`) and route `agency.*` requests via `hermes_coordinator`.
   - **`record_workflow_run`:** API (`src/app/api/ayo/v1/workflows/[key]/runs/route.ts`) is `.strict()`, rejects `channel` in the body, requires `summary`, and expects `deliveryChannel` (`telegram | whatsapp | web`). Updated `hermes/personal-os-mcp/server.py` to send `deliveryChannel` (passing `cron` via the `X-Ayo-Channel` header), require `summary`, and route `agency_lead_generation` via `hermes_research`.
3. **Firestore Rules & Indexes Status (Verified via Git):**
   - Phases 0–3 (including `firebase.json`, `firestore.rules` +67 lines, `firestore.indexes.json` +182 lines) are **already committed** on `master` (HEAD `869e6c3`, commits `1209404`..`869e6c3`). Zero uncommitted local edits exist to `firestore.rules` or `firestore.indexes.json`.
   - **Do NOT blindly redeploy `firestore.rules`** since you already manually deployed them — simply verify in Firebase Console that the deployed rules match `firestore.rules` in this repo (9 owner-read-only `agency*` + 5 server-only locked collections). Verify/deploy `firestore.indexes.json` (composite indexes on `agencyOpportunities`, `agencyContacts`, `agencyActivities`, `agencyProposals`, `agencyInvoices`, `agencyPayments`, `agencyExecutions`, plus TTL on `idempotencyKeys`/`rateLimitBuckets`) if not already created.
4. **Exact Environment Variable Matrix:**
   - **Vercel (Production):**
     - `HERMES_RESEARCH_SIGNING_SECRET` *(new — HMAC secret for `hermes_research_v1`)*
     - `HERMES_COORDINATOR_SIGNING_SECRET` *(new — HMAC secret for `hermes_coordinator_v1`)*
     - Existing vars retained unchanged (`FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`, legacy `AYO_*` vars during transition).
     - Optional dark-launch flag: `NEXT_PUBLIC_AGENCY_CRM_ENABLED=false` (omit or set `true` when ready to show UI).
   - **Hermes VPS (`/root/.hermes/.env`):**
     - `PERSONAL_OS_BASE_URL` *(existing)*
     - `HERMES_RESEARCH_KEY_ID` (`hermes_research_v1`)
     - `HERMES_RESEARCH_API_KEY` *(matching plaintext key hashed in Firestore)*
     - `HERMES_RESEARCH_SIGNING_SECRET` *(exact match to Vercel)*
     - `HERMES_COORDINATOR_KEY_ID` (`hermes_coordinator_v1`)
     - `HERMES_COORDINATOR_API_KEY` *(matching plaintext key hashed in Firestore)*
     - `HERMES_COORDINATOR_SIGNING_SECRET` *(exact match to Vercel)*
     - Existing `AYO_API_KEY` / `AYO_SIGNING_SECRET` retained during transition for the 18 existing Personal OS tools.
5. **Uncommitted Files Ready to Commit/Push to Vercel:**
   - Untracked: `hermes/`, `scripts/`, `docs/AGENCY_CRM_PHASE_5_IMPLEMENTATION_REPORT.md`, `tests/phase5-agency-integration.test.ts` (plus unused Phase 4 files `src/server/services/agency-migration.ts`, `scripts/migrate-agency-history.ts`, `tests/phase4-agency-migration.test.ts`, which you can delete or leave unused).
   - Note: `hermes/`, `scripts/`, `tests/`, and `docs/` do not affect the Vercel runtime bundle; all Next.js app/API changes from Phases 0–3 are already committed on `master`.

---

## 1. Architecture Implemented (Staged Locally)

Phase 5 connects Hermes/Ayo to the Personal OS Agency CRM APIs (`/api/ayo/v1/agency/*`) strictly through:
- Dedicated, least-privilege service identities (`hermes_research`, `hermes_coordinator`) authenticated with `X-Ayo-Key-Id`, Bearer API key, canonical HMAC-SHA256 signature, ±5m timestamp window, atomic replay-safe nonces, and `Idempotency-Key` headers.
- **Fail-closed isolation:** Agency CRM MCP tools refuse to execute if their dedicated identity environment variables are missing — they **never** silently fall back to the legacy Personal OS key.
- **Backward compatibility:** All 18 existing Personal OS MCP tools remain unchanged and continue using legacy env vars until retired cleanly after 7 days of clean post-activation operation.
- **Zero production mutations:** All Phase 5 code, skills, and workflow definitions are staged inside this repository and tested locally without touching the live VPS, production Firestore, Vercel env vars, or cron schedules.

---

## 2. Files Created or Modified

### Created
- `hermes/personal-os-mcp/server.py` — Drop-in v2.0.0 stdio MCP server preserving all 18 existing tools and adding 18 scoped Agency CRM tools (36 total).
- `hermes/personal-os-mcp/test_server.py` — Offline Python `unittest` suite using an ephemeral `127.0.0.1` mock HTTP server verifying HMAC signing, nonce uniqueness, `Idempotency-Key`, identity routing, fail-closed missing-env behavior, and client-side validation guards.
- `scripts/provision-service-identity.ts` — Dry-run-by-default provisioning CLI for `serviceIdentities/{keyId}` metadata (hashes keys via SHA-256, stores env var **name** only in `signingSecretRef`, never prints secrets, blocks `--commit` without `--confirm-provision=YES_PROVISION_IDENTITY`).
- `hermes/skills/agency-lead-generation/SKILL.md` — Disciplined prospecting skill enforcing epistemic labeling, dedupe-first checks, fail-closed DNC handling, zero auto-outreach, and zero fake quotas.
- `hermes/workflows/agency-crm-workflows.json` — Staged, **`enabled: false`** workflow definitions for `agency_lead_generation` (`0 9 * * *` `Africa/Lagos`) and `agency_execution_watchdog` (`*/5 * * * *` `Africa/Lagos`, bounded `maxBatch: 25`).
- `tests/phase5-agency-integration.test.ts` — Unit/integration tests for identity least-privilege profiles, instant revocation, HMAC/timestamp/replay enforcement, workflow config safety gates, and synthetic qualification/DNC checks.
- `docs/AGENCY_CRM_PHASE_5_IMPLEMENTATION_REPORT.md` — This report.

### Modified
- **None** on the live VPS (`/root/.hermes/tools/personal-os-mcp/server.py`, skills, `.env`, `config.yaml`, and cron jobs were **not** modified).
- **None** on production Firestore, `firestore.rules`, `firestore.indexes.json`, or Vercel environment variables.

*(Note: Phases 0–3 changes remain uncommitted in the local workspace.)*

---

## 3. MCP Tools Added (18 New Tools — 36 Total)

All 18 existing Personal OS tools are preserved verbatim (`record_workflow_run` enum extended with `"agency_lead_generation"`).

### `hermes_research` Profile
| MCP Tool | Method & Endpoint | Required Scope | Mutating / Idempotent |
|---|---|---|---|
| `agency_list_opportunities` | `GET /api/ayo/v1/agency/opportunities` | `agency:opportunities:read` | Read-only |
| `agency_get_opportunity` | `GET /api/ayo/v1/agency/opportunities/{id}` | `agency:opportunities:read` | Read-only |
| `agency_create_opportunity` | `POST /api/ayo/v1/agency/opportunities` | `agency:opportunities:write` | Yes (`Idempotency-Key`) |
| `agency_update_opportunity` | `PATCH /api/ayo/v1/agency/opportunities/{id}` | `agency:opportunities:write` | Yes (`Idempotency-Key`) |
| `agency_list_contacts` | `GET /api/ayo/v1/agency/contacts` | `agency:contacts:read` | Read-only |
| `agency_create_contact` | `POST /api/ayo/v1/agency/contacts` | `agency:contacts:write` | Yes (`Idempotency-Key`) |
| `agency_update_contact` | `PATCH /api/ayo/v1/agency/contacts` | `agency:contacts:write` | Yes (`Idempotency-Key`) |
| `agency_list_activities` | `GET /api/ayo/v1/agency/activities` | `agency:activities:read` | Read-only |
| `agency_create_activity` | `POST /api/ayo/v1/agency/activities` | `agency:activities:write` | Yes (`Idempotency-Key`) |

### `hermes_coordinator` Profile
| MCP Tool | Method & Endpoint | Required Scope | Mutating / Idempotent |
|---|---|---|---|
| `agency_list_proposals` | `GET /api/ayo/v1/agency/proposals` | `agency:proposals:read` | Read-only |
| `agency_create_proposal_draft` | `POST /api/ayo/v1/agency/proposals` | `agency:proposals:write` | Yes (`Idempotency-Key`) |
| `agency_get_revenue_summary` | `GET /api/ayo/v1/agency/revenue/summary` | `agency:finance:read` | Read-only |
| `agency_list_executions` | `GET /api/ayo/v1/agency/executions` | `agency:executions:read` | Read-only (zero mutations) |
| `agency_claim_execution` | `POST /api/ayo/v1/agency/executions/{id}/claim` | `agency:executions:write` | Yes (`Idempotency-Key`) |
| `agency_retry_claim_execution` | `POST /api/ayo/v1/agency/executions/{id}/retry-claim` | `agency:executions:write` | Yes (`Idempotency-Key`) |
| `agency_report_execution` | `POST /api/ayo/v1/agency/executions/{id}/report` | `agency:executions:write` | Yes (`leaseId` + `fencingToken`) |
| `agency_record_late_receipt` | `POST /api/ayo/v1/agency/executions/{id}/late-receipt` | `agency:executions:write` | Yes (`202`, status unchanged) |
| `agency_sweep_expired_executions` | `POST /api/ayo/v1/agency/executions/sweep-expired` | `agency:executions:write` | Yes (`maxBatch <= 50`) |

---

## 4. Service Identity Implementation

Implemented via `scripts/provision-service-identity.ts` matching `src/server/auth/service-identity-store.ts` and `src/server/auth/verify-ayo.ts`:
- **`hermes_research`** (`30 req/min` default): `agency:opportunities:{read,write}`, `agency:contacts:{read,write}`, `agency:activities:{read,write}`, `workflows:write`. Explicitly **excluded** from finance, proposals, executions, and approvals.
- **`hermes_coordinator`** (`60 req/min` default): `agency:opportunities:read`, `agency:contacts:read`, `agency:activities:{read,write}`, `agency:proposals:{read,write}`, `agency:finance:read`, `agency:executions:{read,write}`, `approvals:{read,write}`, `workflows:write`. Explicitly **excluded** from modifying opportunities/contacts.
- **Zero-secret storage:** Firestore stores only `apiKeyHashSha256` and `signingSecretRef` (Vercel env var name). Plaintext secrets stay exclusively in Vercel and `/root/.hermes/.env`.
- **Uncached revocation:** `verify-ayo.ts` performs strongly consistent reads on `serviceIdentities/{keyId}` (`0s` revocation lag).

---

## 5. Skill Implementation and Location

- Staged at: `hermes/skills/agency-lead-generation/SKILL.md` (`status: staged-inactive`)
- Target VPS path (pending approval): `/root/.hermes/skills/agency-lead-generation/SKILL.md`
- Enforces:
  - Explicit epistemic labels: **Verified fact**, **Reasonable assessment**, **Unverified information**, **Missing information**.
  - Dedupe-first via `agency_list_opportunities` / `agency_list_contacts`.
  - Exact 100-point rubric (`25/25/20/15/15`) + separate `evidence.confidence`.
  - Fail-closed `doNotContact` enforcement.
  - Zero fabricated contacts, zero fake quotas, zero autonomous outreach.

---

## 6. Workflow Configuration (`agency_lead_generation`)

- Staged at: `hermes/workflows/agency-crm-workflows.json`
- Schedule: `0 9 * * *`
- Timezone: `Africa/Lagos`
- Status: **`"activated": false`**, **`"enabled": false`**
- Safety gates: `autoOutreach: false`, `requireOwnerApprovalForExternalActions: true`, `allowFakeFallbackLeads: false`, `recordWorkflowRunKey: "agency_lead_generation"`.

---

## 7. Watchdog Configuration (`agency_execution_watchdog`)

- Staged at: `hermes/workflows/agency-crm-workflows.json`
- Schedule: `*/5 * * * *` (`Africa/Lagos`), calls `agency_sweep_expired_executions` with `maxBatch: 25` (hard-capped at `50`).
- Status: **`"enabled": false`**
- Safety gates: `neverAutoRetryUnknownOutcome: true`, `respectLeaseFencingTokens: true`, `alertOnlyWhenSweptCountGtZero: true`, `noExternalCommunications: true`, `noFinancialOperations: true`.

---

## 8. Test Results

| Command | Passed | Failed | Notes |
|---|---:|---:|---|
| `python -m py_compile hermes/personal-os-mcp/server.py` | **OK** | **0** | Clean syntax check |
| `python hermes/personal-os-mcp/test_server.py` | **6** | **0** | Offline ephemeral `127.0.0.1` HTTP mock server (6.64s) — includes strict payload checks for `create_approval_request` & `record_workflow_run` |
| `npm run typecheck` | **OK** | **0** | `tsc --noEmit` clean |
| `npm test` | **74** | **0** | Full regression + Phases 0–5 suite (`38.6s`) |
| `npm run lint` | N/A | N/A | No ESLint config exists in repository (`next lint` prompts interactively) |
| Firebase Firestore Emulator Suite | **NOT RUN** | — | `firebase` CLI `15.20.0` is installed, but **no JDK/JRE (`java.exe`) is installed** locally (required by Firestore Emulator) |

**Untested locally (require emulator or controlled live verification):**
- Multi-client concurrent Firestore transactions (month-close barrier vs payment write, watchdog vs worker-report race, concurrent `INV-YYYY-NNNN` counter allocation).
- Live `firestore.rules` evaluation against an emulator.
- End-to-end live HTTPS round-trip from `ayo-vps` to Vercel using the new `hermes_research` / `hermes_coordinator` credentials (pending provisioning).

---

## 9. Security Controls Implemented

- Canonical HMAC-SHA256 signing (`METHOD\npathname\ntimestamp\nnonce\nsha256(rawBody)`).
- Replay-safe unique UUID nonces regenerated on every idempotent retry.
- `Idempotency-Key` headers attached on every mutating `POST` and `PATCH`.
- Global `userId` override rejection both client-side (MCP) and server-side (`verify-ayo.ts` + Zod `.strict()`).
- Path traversal guard (`/` rejected) on all MCP entity ID arguments.
- Client-side + server-side rubric sum validation, stage restriction, activity forgery block, and `maxBatch <= 50` watchdog cap.
- Fail-closed `missing_identity_config` when dedicated identity env vars are unset.
- Strict separation from legacy `AYO_API_KEY` and Demo Mode (`X-Demo-Mode: true` rejected `401` on `/api/agency/*`).

---

## 10. Production Configuration Still Required

1. Deploy Personal OS application changes (Phases 0–3 + Phase 5 scripts) to Vercel **after** owner review.
2. Deploy `firestore.rules` and `firestore.indexes.json` to the production Firebase project (**requires explicit owner authorization**).
3. Generate two distinct API keys and two distinct HMAC signing secrets (minimum 32 random bytes each) and set them in **Vercel Production Environment Variables**:
   - `HERMES_RESEARCH_SIGNING_SECRET`
   - `HERMES_COORDINATOR_SIGNING_SECRET`
4. Run `scripts/provision-service-identity.ts` twice (first dry-run, then with `--commit --confirm-provision=YES_PROVISION_IDENTITY`) to create:
   - `serviceIdentities/hermes_research_v1`
   - `serviceIdentities/hermes_coordinator_v1`
5. Install the matching env vars in `/root/.hermes/.env` on `ayo-vps` (`HERMES_RESEARCH_KEY_ID`, `HERMES_RESEARCH_API_KEY`, `HERMES_RESEARCH_SIGNING_SECRET`, `HERMES_COORDINATOR_KEY_ID`, `HERMES_COORDINATOR_API_KEY`, `HERMES_COORDINATOR_SIGNING_SECRET`).
6. Back up `/root/.hermes/tools/personal-os-mcp/server.py`, deploy `hermes/personal-os-mcp/server.py`, copy `hermes/skills/agency-lead-generation/SKILL.md` to `/root/.hermes/skills/agency-lead-generation/SKILL.md`, and restart `hermes-gateway.service`.
7. Verify read-only MCP calls (`agency_list_opportunities`, `agency_get_revenue_summary`) before enabling schedules.
8. Only after explicit final activation approval, register and enable the `0 9 * * *` `Africa/Lagos` lead-generation cron and `*/5 * * * *` watchdog cron.

---

## 11. Known Limitations

- **Local Java missing:** Installing Temurin/OpenJDK 21 locally will unblock Firestore Emulator rules & transaction concurrency tests before production rules deployment.
- **No historical migration executed:** Per owner decision, historical prospect migration is permanently out of scope (note: earlier Phase 4 dry-run files remain unused and can be removed if desired).
- **Credit/debit note UI modals:** Server APIs exist (Phase 2); Finance page UI currently exposes direct Draft/Issue/Void invoice, Payment, Reverse, Refund, and Period Close modals.
- **Uncommitted workspace changes:** Phases 0–5 files are local and uncommitted awaiting owner review.

---

## 12. Exact Owner Actions Required Before Production Activation

1. Review this report and local diff.
2. Decide whether to install JDK 21 locally to run Firestore Emulator tests before deploying rules/indexes.
3. Explicitly authorize **Step 1–2** (Vercel deploy + Firestore rules/indexes deploy) — keeping `NEXT_PUBLIC_AGENCY_CRM_ENABLED=false` initially if you want a dark launch.
4. Generate and configure the `hermes_research` and `hermes_coordinator` secrets in Vercel and `/root/.hermes/.env`.
5. Explicitly authorize **Step 4–6** (provisioning `serviceIdentities`, updating VPS `server.py` and skill).
6. Explicitly authorize **Step 8** (activating the 09:00 WAT `agency_lead_generation` cron and watchdog cron) as the final step.

---

## Safety Gate Verification Confirmation

- **Existing Personal OS data reset or deleted:** **NO**
- **Historical prospect migration performed:** **NO**
- **Production CRM records written:** **NO**
- **Production `serviceIdentities` provisioned or Vercel secrets modified:** **NO**
- **Firestore rules/indexes deployed:** **NO**
- **Unauthorized WhatsApp/email messages sent:** **NO**
- **Production 09:00 WAT cron or watchdog activated:** **NO**

