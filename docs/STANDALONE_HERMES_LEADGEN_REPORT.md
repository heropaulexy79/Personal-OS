# Standalone Hermes Agency Lead-Generation Mode — Implementation Report

**Date:** 2026-12-29  
**Mode:** Temporary standalone SQLite mode on Contabo VPS (`ayo-vps`) — zero dependency on Personal OS, Firebase, Firestore, Vercel, or service identities.  
**Live VPS Status:** **NOT deployed or activated yet** (staged and verified locally in `hermes/standalone-leadgen/`).

---

## 1. Initial Architecture Audit (Local vs. Live VPS)

### Local Repository (`c:\Users\HP\OneDrive\Documents\Personal-OS`)
- **Reusable functionality:** Epistemic labeling rules (verified fact / observation / unverified / missing), 100-point scoring concept, strict dedupe by normalized domain/external ref, fail-closed `doNotContact` defaults, zero auto-outreach guardrails, and zero-fake-quota discipline from `hermes/skills/agency-lead-generation/SKILL.md` and `hermes/workflows/agency-crm-workflows.json`.
- **Personal OS dependencies (to bypass in standalone mode):**
  - `hermes/personal-os-mcp/server.py` (all 18 `agency_*` tools require `PERSONAL_OS_BASE_URL`, `HERMES_RESEARCH_*`, `HERMES_COORDINATOR_*`, HMAC signing, and Firestore `serviceIdentities`).
  - `record_workflow_run` calls `/api/ayo/v1/workflows/{key}/runs`.
  - `agency_lead_generation` skill v1.0.0 explicitly instructed calling MCP tools.
- **Missing standalone functionality (now built):** Structured SQLite persistence, non-destructive merge rules, append-only research history, normalized `sources` table, online backups + SHA-256 restore, automated 100-pt rubric & confidence capping, and date-based Markdown report generation (including useful 0-lead reports).

### Live VPS (`ayo-vps`, Read-Only Verified)
- **Environment:** Python **`3.12.3`**, SQLite **`3.45.1`** (supports WAL, foreign keys, `BEGIN IMMEDIATE`, partial unique indexes, online `Connection.backup()`).
- **Existing active files (NOT identical to local repo — updated today):**
  - `/root/.hermes/agency-prospects.jsonl` (`11,262` bytes, updated `Dec 29 09:16`)
  - `/root/.hermes/agency-freelance.jsonl` (`7,942` bytes, updated `Dec 29 09:16`)
  - `/root/.hermes/skills/ayo-chief-of-staff/references/lead-generation.md` (`23,456` bytes, updated `Dec 29 09:23`)
  - `/root/.hermes/prospect-monitor/events.db` (`12,288` bytes, SQLite)
- **CRITICAL CRON CONFLICT FOUND:**
  - Existing active job **`3580d445c8fa`** — `'Ayo — daily agency prospects'` — schedule **`0 9 * * *` `Africa/Lagos`**, **`enabled=True`** (writes to the JSONL files above).
  - Existing active 2-minute inbound watch jobs: `01e34f294da5` and `028ea0bae9ec` (do not touch).
  - **Action required when activating standalone cron later:** Either update `3580d445c8fa` in place or disable `3580d445c8fa` so two 09:00 WAT lead-gen jobs do not run simultaneously.

### Smallest Safe Implementation Plan (Completed Locally)
Keep **all** existing Personal OS integration files untouched, and add a self-contained zero-dependency Python package under `hermes/standalone-leadgen/`.

---

## 2. Implementation Summary

- **Zero external dependencies:** Pure Python 3 stdlib (`sqlite3`, `hashlib`, `json`, `urllib.parse`, `argparse`, `datetime`, `pathlib`, `shutil`).
- **Zero Personal OS / Firebase / Vercel / MCP calls.**
- **Zero network sends:** No `smtplib`, no `urllib.request`, no `requests`, no WhatsApp/email sending, no form submissions.
- **Exact 100-point rubric** (`scoring.py`):
  - `business_opportunity` (`0–25`)
  - `digital_presence_gap` (`0–25`)
  - `commercial_potential` (`0–20`)
  - `evidence_of_need` (`0–15`)
  - `accessibility` (`0–15`)
  - `total_score` = exact integer sum (mismatches rejected).
- **Separate `evidence_confidence` (`low | medium | high`):** Automatically capped to `low` when `0` valid `http(s)://` source URLs exist, and capped to `medium` when `< 2` valid URLs or `0` verified facts exist.
- **Strict duplicate detection (never fuzzy):** Matches by `external_ref`, `normalized_domain`, or exact `normalized_name` + exact `normalized_location` (only when domains don't conflict). Distinct businesses with similar names remain separate rows.
- **Non-destructive merges:** Never overwrites existing non-empty fields with empty/weaker values; never downgrades score/confidence on weaker repeat runs; never silently clears `do_not_contact = 1`.
- **Safe interrupted/repeated execution:** WAL mode + `busy_timeout=10000` + `BEGIN IMMEDIATE` atomic transactions + deterministic `run_id` + append-only `research_history`.
- **Draft-only outreach warnings:** Flags drafts containing pricing, guarantees, or delivery timelines for owner editing.

---

## 3. Files Created (No Existing Files Modified)

- `hermes/standalone-leadgen/scoring.py` — Rubric validation, confidence capping, URL/domain/name/location normalization, outreach commitment warning check.
- `hermes/standalone-leadgen/db.py` — `LeadStore` SQLite engine, schema, dedupe, non-destructive upsert, history, online backup & integrity-checked restore.
- `hermes/standalone-leadgen/reporting.py` — Date-based Markdown report renderer (`agency-leadgen-YYYY-MM-DD.md`), useful even with 0 qualified prospects.
- `hermes/standalone-leadgen/leadgen_cli.py` — Manual CLI (`init`, `status`, `check-duplicate`, `ingest`, `report`, `list`, `backup`, `restore`).
- `hermes/standalone-leadgen/SKILL.md` — Standalone Hermes skill instructions (zero MCP/Personal OS calls).
- `hermes/standalone-leadgen/test_standalone.py` — Offline `unittest` suite (9 tests).
- `docs/STANDALONE_HERMES_LEADGEN_REPORT.md` — This report.

*(Note: Personal OS `src/`, `firestore.rules`, `firestore.indexes.json`, `hermes/personal-os-mcp/server.py`, `hermes/skills/agency-lead-generation/SKILL.md`, and live VPS files were **not** modified.)*

---

## 4. Database Schema (SQLite WAL)

1. **`prospects`** — Core lead table with `id` (PK), `company_name`, `normalized_name`, `website_url`, `normalized_domain`, `location`, `normalized_location`, `industry`, `source_type`, `source_platform`, `external_ref`, `contact_*`, `do_not_contact` (default `1` = restricted), `status` (`new|qualified|review|disqualified|paused|do_not_contact`), `opportunity_summary`, `suggested_service`, `outreach_draft`, 5 rubric columns + `total_score`, `evidence_confidence`, `verified_facts_json`, `observations_json`, `unverified_json`, `missing_info_json`, `primary_source_url`, `discovered_at`, `last_researched_at`, `updated_at`, `last_run_id`, `version`.
   - Partial unique indexes: `idx_prospects_unique_domain`, `idx_prospects_unique_external_ref`.
   - Lookup indexes: `idx_prospects_name_loc`, `idx_prospects_status_score`.
2. **`sources`** — Normalized evidence URLs per prospect (`UNIQUE(prospect_id, url)`).
3. **`research_history`** — Append-only event log (`created`, `updated`, `duplicate_skipped`) preserving score & confidence snapshots.
4. **`runs`** — Idempotent daily run tracker (discovered, verified, new, updated, duplicate, qualified, rejected, limitations, `report_path`).

---

## 5. Storage, Backup & Restore Instructions

Default VPS directories (after deployment):
- Database: `/root/.hermes/standalone-leadgen/data/agency_leads.sqlite`
- Daily reports: `/root/.hermes/standalone-leadgen/reports/agency-leadgen-YYYY-MM-DD.md`
- Backups: `/root/.hermes/standalone-leadgen/backups/`

```bash
# Online atomic backup (safe while WAL is active) + SHA-256 checksum
python3 /root/.hermes/standalone-leadgen/leadgen_cli.py backup \
  --dest /root/.hermes/standalone-leadgen/backups

# Verify backup checksum
sha256sum -c /root/.hermes/standalone-leadgen/backups/<backup-file>.sqlite.sha256

# Restore (verifies PRAGMA integrity_check and creates .pre-restore.bak first)
python3 /root/.hermes/standalone-leadgen/leadgen_cli.py restore \
  --backup /root/.hermes/standalone-leadgen/backups/<backup-file>.sqlite \
  --confirm-restore=YES
```

---

## 6. Test Results

| Command | Passed | Failed | Notes |
|---|---:|---:|---|
| `python -m py_compile hermes/standalone-leadgen/*.py` | **OK** | **0** | Clean syntax across all 4 modules |
| `python hermes/standalone-leadgen/test_standalone.py` | **9** | **0** | DB persistence, non-destructive merge, history, non-fuzzy dedupe, rubric/confidence capping, invalid URLs, draft price warning, backup/restore, repeated CLI idempotency & 0-lead report, no network/outreach imports (`4.03s`) |
| `python hermes/personal-os-mcp/test_server.py` | **6** | **0** | Existing Phase 5 MCP regression (`3.40s`) |
| `npm test` | **74** | **0** | Full Personal OS regression (`20.9s`) |

*(All standalone tests used isolated temporary SQLite databases and synthetic fixtures — zero production or live VPS data touched.)*

---

## 7. Manual Execution Instructions (After VPS Copy)

```bash
# 1. Initialize database once
python3 /root/.hermes/standalone-leadgen/leadgen_cli.py init

# 2. Check for duplicates before saving a candidate
python3 /root/.hermes/standalone-leadgen/leadgen_cli.py check-duplicate \
  --company "Example Business" --website "https://example.com" --location "Lagos"

# 3. Ingest researched candidates JSON and generate today's report
python3 /root/.hermes/standalone-leadgen/leadgen_cli.py ingest \
  --input /root/.hermes/standalone-leadgen/tmp/candidates-$(date +%F).json

# 4. View stored prospects / stats / regenerate report
python3 /root/.hermes/standalone-leadgen/leadgen_cli.py list --min-score 60
python3 /root/.hermes/standalone-leadgen/leadgen_cli.py status
python3 /root/.hermes/standalone-leadgen/leadgen_cli.py report --date 2026-12-29
```

---

## 8. Sample Daily Report Status

No live web research was performed during this implementation task (to avoid inventing results or running unrequested VPS tasks). Once deployed to `ayo-vps`, run the first manual research pass using `SKILL.md` to generate a real `agency-leadgen-YYYY-MM-DD.md` report for owner review before enabling any schedule.

---

## 9. VPS Deployment Instructions (Separate From Repo Changes)

> **NOT executed yet — requires owner approval.**

1. Copy the standalone package to `ayo-vps` (leaving existing JSONL files, `events.db`, `personal-os-mcp`, and cron jobs untouched):
   ```powershell
   ssh ayo-vps "mkdir -p /root/.hermes/standalone-leadgen/data /root/.hermes/standalone-leadgen/reports /root/.hermes/standalone-leadgen/backups /root/.hermes/standalone-leadgen/tmp /root/.hermes/skills/agency-lead-generation-standalone"
   scp hermes/standalone-leadgen/scoring.py hermes/standalone-leadgen/db.py hermes/standalone-leadgen/reporting.py hermes/standalone-leadgen/leadgen_cli.py hermes/standalone-leadgen/test_standalone.py ayo-vps:/root/.hermes/standalone-leadgen/
   scp hermes/standalone-leadgen/SKILL.md ayo-vps:/root/.hermes/skills/agency-lead-generation-standalone/SKILL.md
   ```
2. Run verification & init on the VPS (Python 3.12.3 / SQLite 3.45.1):
   ```bash
   python3 /root/.hermes/standalone-leadgen/test_standalone.py
   python3 /root/.hermes/standalone-leadgen/leadgen_cli.py init
   ```
3. Run **one manual** research pass with Ayo and review the generated `agency-leadgen-YYYY-MM-DD.md` report.
4. **Only after reviewing that first report:** resolve the duplicate-schedule conflict with existing active cron job **`3580d445c8fa`** (`Ayo — daily agency prospects`, `0 9 * * *` `Africa/Lagos`) by updating or disabling `3580d445c8fa` — never run two overlapping 09:00 WAT jobs.

---

## 10. Outstanding Limitations & Recommended Next Steps

- **Not yet deployed to `ayo-vps`:** Everything is verified locally on Python 3.14; re-run `test_standalone.py` on `ayo-vps` Python 3.12.3 right after upload.
- **No automated backup cron yet:** Add a weekly/daily `leadgen_cli.py backup` job once standalone mode is activated.
- **Future Personal OS re-integration:** Because every prospect has a stable `id`, `external_ref`, `normalized_domain`, `sources`, and `research_history`, syncing back into Personal OS later (when Firebase billing/deployment is enabled) will be straightforward and lossless.
- **Existing Personal OS files intact:** All Phase 0–5 Personal OS work remains preserved untouched.

