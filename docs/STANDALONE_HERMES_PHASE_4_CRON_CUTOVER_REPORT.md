# Phase 4 — Controlled Hermes Agency Cron Cutover Report (Option C1)

**Date:** 2026-12-29 (Africa/Lagos, WAT / UTC+1)  
**Target Host:** `ayo-vps` (`vmi3806623`, Ubuntu 24.04.5 LTS)  
**Standalone Package:** `/root/.hermes/standalone-leadgen/` (`v1.4.1`)  
**Skill:** `/root/.hermes/skills/agency-lead-generation-standalone/SKILL.md` (`v1.4.1`)

---

## 1. Preflight Findings

- **Phase 3.11 Baseline:** Verified `PASS` (`run_reval_v1_4_1_2026-12-29` completed cleanly; `50` prospects, `104` sources, `50` research-history rows, `7` runs, `PRAGMA integrity_check = ok`).
- **Hermes Cron CLI & Hot-Reload:** Inspected `hermes cron --help`, `hermes cron create --help`, `hermes cron edit --help`, `/root/.hermes/hermes-agent/cron/jobs.py`, and `/root/.hermes/hermes-agent/cron/scheduler.py`.
  - Official CLI commands are `hermes cron edit <job_id>` and `hermes cron create <schedule> <prompt>`.
  - `cron/jobs.py` uses `fcntl` advisory file locking and `load_jobs()` per tick; changes made via the CLI take effect on the next scheduler tick without restarting `hermes-gateway.service`.
  - `--deliver local` sets `deliver: "local"`, suppressing all outbound platform delivery and keeping execution local-only.
- **Standalone Package & Exclusions:** Unchanged `v1.4.1` (`SKILL.md` SHA-256 `d99a9cac394694126f73171c0af786f8c2416566f3f28d7a1d3c82e4ec50d6d1`; `personal_exclusions.json` SHA-256 `a9168e8c68321b31c64b4f54dae9d9d34364b8d3e1b541fc718d624354a82622`).

---

## 2. `do_not_contact` (`DNC`) Field Semantics & Findings

Read-only inspection of `hermes/standalone-leadgen/` (`db.py`, `scoring.py`, `backfill_legacy.py`, `reporting.py`, `exclusions.py`, `leadgen_cli.py`, `SKILL.md`) established:
1. **Schema Definition (`db.py:103`):** `do_not_contact INTEGER NOT NULL DEFAULT 1` on `prospects`.
2. **Fail-Closed Default (`scoring.py:139-145`, `db.py:605-620`):** Omitted/`null` values default to `True` (`1`). Passing `status="do_not_contact"` forces `do_not_contact = 1` even if `do_not_contact=False` is supplied.
3. **Update Protection (`db.py:875-876`):** Existing `do_not_contact = 1` is never silently cleared on re-research/update (`final_dnc = existing["do_not_contact"]`). Clearing `1 -> 0` requires explicit owner intervention.
4. **Effect on Workflow:** `do_not_contact = 1` does **not** block prospect discovery, HTTP research, scoring, or SQLite ingestion. It restricts **outreach/contact only** (rendered as `RESTRICTED (do not contact)` in Markdown reports via `reporting.py:47,302`).
5. **Why All 50 Prospects Have `do_not_contact = 1`:**
   - `36` legacy backfill records (`backfill_legacy.py:217,548`) were explicitly imported as restricted deduplication seeds (`do_not_contact = 1`).
   - All `14` newly discovered prospects across Phase 2–3.11 were ingested under fail-closed `do_not_contact = true` because automated outreach is prohibited.

---

## 3. Original Freelance Cron Configuration (`3580d445c8fa`)

- **ID:** `3580d445c8fa`
- **Name:** `Ayo — daily agency prospects`
- **Schedule:** `0 9 * * *` (`Africa/Lagos`)
- **Skill:** `ayo-chief-of-staff`
- **Delivery:** `origin` (WhatsApp `250143274229817@lid` / `Oluwaseun Snr`)
- **Catch-up:** `true`
- **Original Scope:** Combined **both** direct Lagos business prospects (`~/.hermes/agency-prospects.jsonl`) and freelance marketplace jobs (`~/.hermes/agency-freelance.jsonl`).

---

## 4. Updated Freelance Cron Configuration (`3580d445c8fa`)

- **ID:** `3580d445c8fa`
- **Name:** `Ayo — daily freelance prospects`
- **Schedule:** `0 9 * * *` (`Africa/Lagos`, preserved)
- **Skill:** `ayo-chief-of-staff` (preserved)
- **Delivery:** `local` (updated from `origin` so outbound delivery is disabled)
- **Catch-up:** `true` (preserved)
- **Next Run:** `2026-12-30T09:00:00+01:00`
- **Updated Scope:** Exclusively researches public freelance marketplace postings (Upwork, Freelancer, PeoplePerHour, Contra, and comparable sources) and appends only to `~/.hermes/agency-freelance.jsonl`. Explicitly prohibits researching local direct prospects, invoking standalone agency lead generation, reading/writing `~/.hermes/agency-prospects.jsonl`, or touching `/root/.hermes/standalone-leadgen/data/agency_leads.sqlite`.

---

## 5. New Agency Cron ID & Configuration

- **ID:** `339f88924c2a`
- **Name:** `Agency Lead Generation — daily standalone`
- **State:** `scheduled` (`enabled: true`)
- **Next Run:** `2026-12-30T09:15:00+01:00`
- **Catch-up:** `false` (`--catch-up off`)
- **Wrap Response:** `false` (`--no-wrap-response`)
- **Prompt Summary:** Runs one daily standalone agency lead-generation cycle for the current `Africa/Lagos` date using `run_cron_$(TZ=Africa/Lagos date +%Y-%m-%d_%H%M%S)` as the immutable `RUN_ID`, enforcing `check-duplicate`, `inspect_http.py` URL/location verification, `personal_exclusions.json`, `leadgen_cli.py ingest --require-research-complete`, local Markdown reporting under `/root/.hermes/standalone-leadgen/reports/`, and strict isolation from `agency-freelance.jsonl` and `agency-prospects.jsonl`.

---

## 6. Schedule & Timezone

| Job ID | Role | Schedule | Timezone | Next Run (WAT) |
|---|---|---|---|---|
| `3580d445c8fa` | Freelance-only prospecting | `0 9 * * *` | `Africa/Lagos` | `2026-12-30T09:00:00+01:00` |
| `339f88924c2a` | Standalone agency lead generation | `15 9 * * *` | `Africa/Lagos` | `2026-12-30T09:15:00+01:00` |

---

## 7. Skill & Package Paths

- **Freelance Cron (`3580d445c8fa`):** `skills: ["ayo-chief-of-staff"]`, `workdir: null` (writes only to `~/.hermes/agency-freelance.jsonl`).
- **Agency Cron (`339f88924c2a`):** `skills: ["agency-lead-generation-standalone"]` (`v1.4.1`), `workdir: "/root/.hermes/standalone-leadgen"`, SQLite DB `/root/.hermes/standalone-leadgen/data/agency_leads.sqlite`, exclusions `/root/.hermes/standalone-leadgen/config/personal_exclusions.json`, reports `/root/.hermes/standalone-leadgen/reports/`.

---

## 8. Delivery-Disabled Verification

- `3580d445c8fa`: `deliver = "local"` (outbound WhatsApp delivery disabled).
- `339f88924c2a`: `deliver = "local"`, `failure_deliver = "local"` (outbound delivery disabled for both success and failure).
- Zero outbound messages sent during cutover (`/root/.hermes/deliveries.db` absent; neither job was manually executed).

---

## 9. Database & JSONL Isolation Checks

- **Standalone SQLite (`/root/.hermes/standalone-leadgen/data/agency_leads.sqlite`):**
  - `PRAGMA integrity_check = ok`
  - `prospects = 50`, `sources = 104`, `research_history = 50`, `runs = 7`, `do_not_contact = 1` on `50/50`
  - Zero freelance records present.
- **Freelance JSONL (`/root/.hermes/agency-freelance.jsonl`):**
  - Pre-cutover SHA-256: `693c0617676ae2d666e6364f267c2b6336f8d1ea2c99c16df51e82a8ca8634cc`
  - Post-cutover SHA-256: `693c0617676ae2d666e6364f267c2b6336f8d1ea2c99c16df51e82a8ca8634cc` (unchanged)
- **Legacy Agency JSONL (`/root/.hermes/agency-prospects.jsonl`):**
  - Pre-cutover SHA-256: `5fa7d4b7af5c6f9054b1ccf1c6cb0585a22393ab0b1449d9eaefd76634377c81`
  - Post-cutover SHA-256: `5fa7d4b7af5c6f9054b1ccf1c6cb0585a22393ab0b1449d9eaefd76634377c81` (unchanged)

---

## 10. Before / After Cron Job Inventory

- **Before Cutover:** `43` total jobs (`19` enabled/active).
- **After Cutover:** `44` total jobs (`20` enabled/active).
- **Added:** `339f88924c2a` (`Agency Lead Generation — daily standalone`).
- **Modified:** `3580d445c8fa` (`Ayo — daily freelance prospects`).
- **Removed:** `[]` (none).
- **Unrelated Jobs Diff:** `[]` (0 diffs across `name`, `prompt`, `skills`, `skill`, `schedule`, `enabled`, `deliver`, `failure_deliver`, `timezone`, `workdir`, `catch_up` for all other 42 jobs).

---

## 11. Gateway PID Verification

- **Pre-Cutover:** `hermes-gateway.service` `active / running`, `MainPID=256926`.
- **Post-Cutover:** `hermes-gateway.service` `active / running`, `MainPID=256926` (unchanged; zero restarts).
- **`hermes cron status`:** `Scheduler host: the host gateway (PID 256926) serving profiles default`, `Gateway is running — cron jobs will fire automatically`, `20 active job(s)`.

---

## 12. Backup Locations

- **Pre-Phase 4 Cron Backup:** `/root/.hermes/cron/backups/pre-phase4-20261229-212401/jobs.json` (`SHA-256: f041ca16870c43bea4a63be2a2f1a558b3b9bba6daf080ad35128481913cdb40`, matches live `jobs.json` at backup time).

---

## 13. Rollback Status

- **Rollback Required:** No. Both cron operations succeeded cleanly and passed all post-change checks.
- **Rollback Procedure (if ever needed):** Copy `/root/.hermes/cron/backups/pre-phase4-20261229-212401/jobs.json` back to `/root/.hermes/cron/jobs.json` (preserving permissions) or run `hermes cron remove 339f88924c2a` and restore `3580d445c8fa`.

---

## 14. Unresolved Risks & Limitations

- Neither `3580d445c8fa` nor `339f88924c2a` was manually executed in Phase 4 (per cutover-only authorization); their first scheduled executions under the split configuration will occur on `2026-12-30` at `09:00` and `09:15` `Africa/Lagos`.
- Both jobs have `deliver = "local"`, so outputs are stored locally on the VPS and will not appear in WhatsApp unless delivery is separately authorized later.

---

**Final Status:** `PASS`

