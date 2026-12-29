# Agency CRM — Deployment Readiness Report

**Date:** 2026-12-29  
**Scope:** Private, single-owner Agency CRM on existing production Firebase + Vercel (no staging project, no historical migration, CRM starts empty).  
**Status:** Ready for controlled deployment — **zero** production mutations, deployments, VPS edits, or cron activations performed.

---

## 1. Exact Git State (Conflict Resolved)

The earlier Phase 5 report contained stale lines claiming Phases 0–3 were uncommitted. Actual Git output resolves this definitively:

- **Branch:** `master`
- **HEAD Commit:** `869e6c3e8bbb77980a19f0ca66b20fb58d549fb7` (`0` ahead / `0` behind `origin/master` — already pushed)
- **Modified tracked files:** **0**
- **Staged files:** **0**
- **Commit history since `bd62f0c`:**
  - `1209404` — `some changes to the rules`
  - `32b7e8b` — `phase 2 changes`
  - `077da39` — `phase 3 changes`
  - `869e6c3` — `phase 4 chnages` *(note: contains committed Phase 3/foundation work; Phase 4 migration files themselves are untracked)*

### Are Phases 0–3 committed on `master`? **YES.**
Verified via `git ls-files`:
- **47** tracked files under `src/app/agency/**`, `src/app/api/agency/**`, and `src/app/api/ayo/v1/agency/**`.
- All core Phase 0–3 server & config files are tracked and clean: `firebase.json`, `firestore.rules`, `firestore.indexes.json`, `src/server/auth/service-identity-store.ts`, `src/server/rate-limit.ts`, `src/server/services/idempotency.ts`, and all 12 `src/server/services/agency-*.ts` services.
- **No required Phase 0–3 application files are missing from `master`.**

### All Untracked Files (11 total)

| Category | Path | Action |
|---|---|---|
| **Phase 5 (complete, commit)** | `hermes/personal-os-mcp/server.py` | Keep & commit (VPS MCP v2.0.0) |
| **Phase 5 (complete, commit)** | `hermes/personal-os-mcp/test_server.py` | Keep & commit |
| **Phase 5 (complete, commit)** | `hermes/skills/agency-lead-generation/SKILL.md` | Keep & commit |
| **Phase 5 (complete, commit)** | `hermes/workflows/agency-crm-workflows.json` | Keep & commit (`enabled: false`) |
| **Phase 5 (complete, commit)** | `scripts/provision-service-identity.ts` | Keep & commit |
| **Phase 5 (complete, commit)** | `tests/phase5-agency-integration.test.ts` | Keep & commit |
| **Phase 5 (complete, commit)** | `docs/AGENCY_CRM_PHASE_5_IMPLEMENTATION_REPORT.md` | Keep & commit |
| **New report** | `docs/AGENCY_CRM_DEPLOYMENT_READINESS.md` | Keep & commit |
| **Python cache (DO NOT commit)** | `hermes/personal-os-mcp/__pycache__/server.cpython-314.pyc` | Exclude (`.gitignore` has no `__pycache__`/`*.pyc` rule) |
| **Unused Phase 4 (out of scope)** | `src/server/services/agency-migration.ts` | Do not commit or delete without owner confirmation |
| **Unused Phase 4 (out of scope)** | `scripts/migrate-agency-history.ts` | Do not commit or delete without owner confirmation |
| **Unused Phase 4 (out of scope)** | `tests/phase4-agency-migration.test.ts` | Do not commit or delete without owner confirmation |

---

## 2. Vercel Deployment Readiness

- **Included in Vercel build from `master`:** All Next.js 15 App Router pages (`/agency`, `/agency/pipeline`, `/agency/opportunities/[id]`, `/agency/contacts`, `/agency/finance`), all owner routes (`/api/agency/*`), all agent routes (`/api/ayo/v1/agency/*`), and existing Personal OS pages/APIs.
- **Not Vercel runtime dependencies:** `hermes/` (Python MCP server, skill, staged JSON), `scripts/` (CLI utilities), `tests/`, and `docs/`. Nothing in `package.json` or `next.config.ts` imports them.
- **Dark-launch flag:** Setting `NEXT_PUBLIC_AGENCY_CRM_ENABLED=false` in Vercel hides the Agency CRM sidebar link, Executive KPI card, Settings section, and Ayo Executions tab while deploying all API routes dormant. Omit or set `true` when ready to show the UI.
- **No accidental activation:** Neither `master` nor the staged Phase 5 files contain any Vercel cron, background worker, auto-outreach trigger, or auto-enabled schedule. `agency-crm-workflows.json` has `"activated": false` and both workflows `"enabled": false`.
- **Required Vercel Production Environment Variables:**
  - *Existing (keep unchanged):* `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`, plus existing `AYO_*` vars during transition.
  - *New (add before provisioning identities):*
    - `HERMES_RESEARCH_SIGNING_SECRET`
    - `HERMES_COORDINATOR_SIGNING_SECRET`
  - *Optional dark-launch flag:* `NEXT_PUBLIC_AGENCY_CRM_ENABLED=false`

---

## 3. Firebase Rules & Indexes Verification

### `firestore.rules` (220 lines in repo)
Intended production structure matches the repository file:
- Existing Personal OS collections preserved verbatim.
- **9 owner-read-only Agency collections** (`allow read: if isOwner/isResourceOwner(); allow write: if false;`): `agencySettings`, `agencyOpportunities`, `agencyContacts`, `agencyActivities`, `agencyProposals`, `agencyInvoices`, `agencyPayments`, `agencyExecutions`, `agencyMonthlyCloses`.
- **5 locked server-only collections** (`allow read, write: if false;`): `agencyCounters`, `serviceIdentities`, `idempotencyKeys`, `rateLimitBuckets`, `paymentRefs` (plus existing `ayoNonces`).
- **Action:** **Do NOT redeploy `firestore.rules` blindly.** Open Firebase Console → Firestore → Rules and confirm those 14 collection blocks match [firestore.rules](file:///c:/Users/HP/OneDrive/Documents/Personal-OS/firestore.rules). Update manually only if any collection is missing.

### `firestore.indexes.json` (22 composite indexes + 3 TTL field overrides)
Live production index status **cannot be confirmed from this workspace** because no `.firebaserc` file exists locally (no project ID configured for `firebase` CLI).

Check **Firebase Console → Firestore → Indexes** (or run read-only `firebase firestore:indexes --project <YOUR_PROJECT_ID>`) for:
- **Existing (2):** `agentActivityLogs (userId, timestamp DESC)`, `journalEntries (userId, ayoReadable)`.
- **Agency CRM composite indexes (20):**
  - `agencyOpportunities` (3): `(userId, archived, stage, nextFollowUpDate)`, `(userId, archived, updatedAt DESC)`, `(userId, externalRef)`
  - `agencyContacts` (4): `(userId, updatedAt DESC)`, `(userId, emailLower)`, `(userId, phoneE164)`, `(userId, whatsappJid)`
  - `agencyActivities` (4): `(userId, opportunityId, occurredAt DESC)`, `(userId, contactId, occurredAt DESC)`, `(userId, occurredAt DESC)`, `(userId, externalMessageId)`
  - `agencyProposals` (1): `(userId, opportunityId, version DESC)`
  - `agencyInvoices` (2): `(userId, status, dueDate ASC)`, `(userId, opportunityId, issueDate DESC)`
  - `agencyPayments` (3): `(userId, paymentDate ASC)`, `(userId, paymentDate DESC)`, `(userId, invoiceId)`
  - `agencyExecutions` (3): `(userId, status, leaseExpiresAt ASC)`, `(userId, status, nextRetryAt ASC)`, `(userId, approvalRequestId)`
- **TTL field overrides (3):** `ayoNonces.expiresAt`, `idempotencyKeys.expiresAt`, `rateLimitBuckets.expiresAt`.

If any are missing, deploy **indexes only** (never overwriting rules):
```powershell
firebase deploy --only firestore:indexes --project <YOUR_FIREBASE_PROJECT_ID>
```

---

## 4. Exact Controlled Deployment Sequence

> **Never paste API keys or HMAC secrets into chat or commit them to Git.**

### Step 1 — Commit explicit Phase 5 files (avoid `git add -A` so `__pycache__` and unused Phase 4 files stay out)
```powershell
git add hermes/personal-os-mcp/server.py hermes/personal-os-mcp/test_server.py hermes/skills/agency-lead-generation/SKILL.md hermes/workflows/agency-crm-workflows.json scripts/provision-service-identity.ts tests/phase5-agency-integration.test.ts docs/AGENCY_CRM_PHASE_5_IMPLEMENTATION_REPORT.md docs/AGENCY_CRM_DEPLOYMENT_READINESS.md
git commit -m "chore: stage Phase 5 Agency CRM MCP server, skill, provisioning script, and docs"
```

### Step 2 — Push `master`
```powershell
git push origin master
```

### Step 3 — Deploy to existing Vercel production project
- Push to `origin/master` triggers your Vercel production deployment automatically (if auto-deploy doesn't fire, trigger **Deploy** from the Vercel dashboard on `master` commit).
- Optional dark launch: set `NEXT_PUBLIC_AGENCY_CRM_ENABLED=false` in Vercel **before** triggering deploy.
- Add the two new Vercel Production env vars (generate locally, ≥32 random bytes each):
  - `HERMES_RESEARCH_SIGNING_SECRET`
  - `HERMES_COORDINATOR_SIGNING_SECRET`
- Trigger one redeploy after adding env vars so the running Lambda sees them.

### Step 4 — Verify Vercel deployment
- Confirm existing Personal OS login & dashboard still work normally.
- Confirm unauthenticated `GET https://<your-vercel-url>/api/ayo/v1/agency/opportunities` returns `401` (not `500` or `404`).
- Confirm unauthenticated `GET https://<your-vercel-url>/api/agency/revenue/summary` returns `401`.
- Confirm Demo Mode header `X-Demo-Mode: true` against `/api/agency/revenue/summary` returns `401`.

### Step 5 — Provision the two Firestore service identities
Run locally with `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY` set in your shell (never printed). First dry-run, then commit:
```powershell
# 1. Research identity (dry-run first, then add --commit --confirm-provision=YES_PROVISION_IDENTITY)
$env:RESEARCH_API_KEY = "<generated-research-api-key>"
npx tsx scripts/provision-service-identity.ts --profile hermes_research --key-id hermes_research_v1 --target-user-id <OWNER_FIREBASE_UID> --api-key-env RESEARCH_API_KEY --signing-secret-ref HERMES_RESEARCH_SIGNING_SECRET

# 2. Coordinator identity (dry-run first, then add --commit --confirm-provision=YES_PROVISION_IDENTITY)
$env:COORD_API_KEY = "<generated-coordinator-api-key>"
npx tsx scripts/provision-service-identity.ts --profile hermes_coordinator --key-id hermes_coordinator_v1 --target-user-id <OWNER_FIREBASE_UID> --api-key-env COORD_API_KEY --signing-secret-ref HERMES_COORDINATOR_SIGNING_SECRET
```
Clear temporary shell vars immediately afterward:
```powershell
Remove-Item Env:RESEARCH_API_KEY, Env:COORD_API_KEY
```

### Step 6 — Connect updated MCP server & skill to Hermes (`ayo-vps`)
1. Add matching variables to `/root/.hermes/.env` on `ayo-vps` (keeping existing `AYO_*` vars):
   - `HERMES_RESEARCH_KEY_ID=hermes_research_v1`
   - `HERMES_RESEARCH_API_KEY=<matching-key>`
   - `HERMES_RESEARCH_SIGNING_SECRET=<matching-vercel-secret>`
   - `HERMES_COORDINATOR_KEY_ID=hermes_coordinator_v1`
   - `HERMES_COORDINATOR_API_KEY=<matching-key>`
   - `HERMES_COORDINATOR_SIGNING_SECRET=<matching-vercel-secret>`
2. Back up & install updated files:
   ```bash
   cp /root/.hermes/tools/personal-os-mcp/server.py /root/.hermes/tools/personal-os-mcp/server.py.bak.$(date +%Y%m%d-%H%M%S)
   # Upload hermes/personal-os-mcp/server.py -> /root/.hermes/tools/personal-os-mcp/server.py (chmod 700)
   # Upload hermes/skills/agency-lead-generation/SKILL.md -> /root/.hermes/skills/agency-lead-generation/SKILL.md
   systemctl --user restart hermes-gateway.service
   ```
3. Run read-only smoke checks via MCP: `list_tasks` (legacy), `agency_list_opportunities` (`hermes_research_v1`), `agency_get_revenue_summary` (`hermes_coordinator_v1`).
4. **Separate final approval:** Enable `agency_lead_generation` (`0 9 * * *` `Africa/Lagos`) and `agency_execution_watchdog` (`*/5 * * * *` `Africa/Lagos`, `maxBatch: 25`) only after Step 3 succeeds.

---

## Exact First Action

Open **Firebase Console → Firestore → Rules & Indexes** for your existing production project and confirm:
1. Your manually deployed rules already include the 9 owner-read-only `agency*` blocks and 5 locked server-only blocks from [firestore.rules](file:///c:/Users/HP/OneDrive/Documents/Personal-OS/firestore.rules).
2. Whether the 20 new Agency CRM composite indexes and 3 TTL overrides from [firestore.indexes.json](file:///c:/Users/HP/OneDrive/Documents/Personal-OS/firestore.indexes.json) are already present (or need `firebase deploy --only firestore:indexes --project <YOUR_PROJECT_ID>`).

Reply once checked (or share your decision on the 3 unused Phase 4 files) and authorize Step 1–2 when ready.

