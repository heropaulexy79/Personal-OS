# Phase 3.5 — Standalone Hermes Lead-Generation `v1.4.0` Implementation & Verification Report

**Date:** 2026-12-29  
**Repository:** `c:\Users\HP\OneDrive\Documents\Personal-OS`  
**Authoritative Specification:** `docs/AGENCY_LEADGEN_PHASE_3_4_CORRECTED_CUTOVER_SPEC.md`  
**Target Version:** **`v1.4.0`**  
**Execution Scope:** **LOCAL IMPLEMENTATION & VERIFICATION ONLY** — zero VPS connections, zero VPS deployments, zero live SQLite writes, zero cron edits, zero gateway restarts, zero unattended Hermes runs, zero Git commits, zero Personal OS (`src/` / Firebase / Vercel) modifications, zero outbound communications.

---

## 1. Files Created and Modified

| File | Action | Purpose |
|---|---|---|
| `hermes/standalone-leadgen/exclusions.py` | **Created** | Deterministic, fail-closed `ExclusionPolicy` loader, normalizer, multi-surface matcher (`INSERT` + post-merge `UPDATE`), and redacted rejection formatter (`Correction A`). |
| `hermes/standalone-leadgen/db.py` | **Modified** | Integrated fail-closed `exclusions.py` enforcement, removed `ON CONFLICT(run_id) DO UPDATE`, added atomic `claim_run()` / `claim_authorized_retry_run()`, added single-transaction `ingest_batch()`, added decoupled `finalize_run_reporting()`, and added backward-compatible additive `runs` migrations (`Corrections A, B, D`). |
| `hermes/standalone-leadgen/reporting.py` | **Modified** | Added `overall_status` (`COMPLETED`, `COMPLETED_WITH_WARNINGS`, `FAILED`), pipeline-stage summary line, `Reporting Warning Details`, and `write_local_digest()` for local-only `.txt` digests (`Correction D`). |
| `hermes/standalone-leadgen/leadgen_cli.py` | **Modified** | Added `--exclusions-config`, `--scheduled-daily`, `--authorize-retry`, `--parent-run-id`, `--write-local-digest`, `--digest-dir`; decoupled DB batch commit from report writes; added exit codes `4` (duplicate/unauthorized retry) and `5` (ingestion succeeded, reporting failed); enforced read-only SQLite reconstruction in `report --run-id` (`Corrections A, B, D`). |
| `hermes/standalone-leadgen/SKILL.md` | **Modified** | Updated to **`v1.4.0`** documenting deterministic exclusions, `run_daily_YYYY-MM-DD` / `--scheduled-daily`, `--authorize-retry`, exit code `5` report recovery, `15 9 * * *` proposed schedule, and local-only delivery policy. |
| `hermes/standalone-leadgen/test_standalone.py` | **Modified** | Added **`23` new mandatory unit tests** (`test_25`–`test_47`: `10` exclusion, `6` run-ID/retry, `7` split ingestion/reporting status) using synthetic-only fixtures; updated `setUp` to provide a synthetic `LEADGEN_EXCLUSIONS_CONFIG` temp file. |
| `.gitignore` | **Modified** | Added `hermes/standalone-leadgen/config/` and `**/personal_exclusions.json`. |
| `docs/AGENCY_CRM_V1_3_DECISION_REGISTER.md` | **Modified** | Updated §5.2 (`SLG-C1`, `SLG-C2`, `SLG-C4`) to reflect local `v1.4.0` implementation & test pass while preserving VPS/Stage 3/Stage 4 pending gates. |
| `docs/AGENCY_LEADGEN_PHASE_3_4_CORRECTED_CUTOVER_SPEC.md` | **Modified** | Added Phase 3.5 local implementation status note clarifying local `v1.4.0` completion vs. un-deployed VPS `v1.3.0` state. |
| `docs/STANDALONE_HERMES_PHASE_3_5_V1_4_0_REPORT.md` | **Created** | This implementation report. |

*(Unchanged package files: `scoring.py`, `inspect_http.py`, `backfill_legacy.py`, `test_inspect_http.py`, `test_backfill_legacy.py`.)*

---

## 2. Safeguards Implemented

### 2.1 Correction A — Deterministic Personal Exclusions (`exclusions.py`, `db.py`, `leadgen_cli.py`, `.gitignore`)
- **Fail-closed loader (`ExclusionPolicy.load()`):** Raises `ExclusionConfigError` (`EXCLUSION_CONFIG_MISSING`, `EXCLUSION_CONFIG_UNREADABLE`, `EXCLUSION_CONFIG_EMPTY`, `EXCLUSION_CONFIG_MALFORMED`, `EXCLUSION_CONFIG_INVALID`) if `personal_exclusions.json` is absent, a directory/unreadable, empty, invalid JSON, wrong `schema_version` (`!= 1`), missing `fail_closed: true`, contains disabled rules (`enabled: false`), has empty match lists, or places a bare shared host (`cal.com`) in `domains`.
- **Multi-surface normalization:** Applies Unicode `NFKC`, `.casefold()`, `&`/`+` → `and`, apostrophe/punctuation stripping, corporate-suffix stripping (`ltd`, `limited`, `plc`, `inc`, `nigeria`, `ng`, etc.), IDNA domain canonicalization, path-scoped shared-host URL normalization (`cal.com/slug`), email + email-domain extraction, Nigerian `0[789][01]XXXXXXXX` ↔ `+234...` phone/WhatsApp (`wa.me/`) normalization, and social-handle normalization.
- **Full payload & post-merge coverage:** Checks structured fields, unknown/raw payload fields (e.g. `founder`), embedded URLs/emails/phones/handles/phrases in free-text fields (`observations`, `verified_facts`, `opportunity_summary`, `outreach_draft`), and **post-merge projections** (`merged_projection`) inside `LeadStore._upsert_prospect_in_tx()` **before** any `INSERT` or `UPDATE` to `prospects`, `sources`, or `research_history`.
- **Zero-leakage redaction:** Rejections emit only `PersonalExclusionMatch.to_redacted_rejection()` (`company_name: "[REDACTED_PERSONAL_EXCLUSION]"`, `rule_id`, `category`, `matched_field`) — zero private exclusion identifiers appear in SQLite `runs`, Markdown reports, local digests, or CLI stdout/stderr.
- **Git protection:** `git check-ignore -v` confirmed `.gitignore` blocks both `hermes/standalone-leadgen/config/personal_exclusions.json` and any nested `**/personal_exclusions.json`.

### 2.2 Correction B — Immutable Run IDs and Authorized Retries (`db.py`, `leadgen_cli.py`)
- **Removed `ON CONFLICT(run_id) DO UPDATE`:** `LeadStore.record_run()` now raises `DuplicateRunIdError` if `run_id` already exists.
- **Atomic claiming:** `LeadStore.claim_run()` runs inside `BEGIN IMMEDIATE` to claim `run_daily_YYYY-MM-DD` (via `--scheduled-daily` or `--run-id`). Re-claiming any `running`, `completed`, `completed_with_warnings`, or `failed` run raises `DuplicateRunIdError` (CLI exit code `4`, `0` DB writes).
- **Scheduled vs. retry separation:** `--scheduled-daily` + `--authorize-retry` is rejected (`exit 4`). Direct spoofing of `--run-id run_daily_YYYY-MM-DD_retry_01` without `--authorize-retry` is rejected (`exit 4`).
- **Authorized sequential retries:** `LeadStore.claim_authorized_retry_run(authorize_retry=True)` requires an existing base `run_daily_YYYY-MM-DD`, zero `running` attempts, and zero attempts with `ingestion_status == 'succeeded'`, then atomically allocates `run_daily_YYYY-MM-DD_retry_01`, `_retry_02`, ... preserving `parent_run_id`, `attempt_number`, `trigger_mode='manual_retry'`, and every prior failed row untouched.

### 2.3 Correction D — Separate Ingestion and Reporting Status (`db.py`, `reporting.py`, `leadgen_cli.py`)
- **Single atomic batch transaction:** `LeadStore.ingest_batch()` executes all prospect/source/history writes and funnel metrics in **one** `BEGIN IMMEDIATE ... COMMIT` transaction. Any mid-batch failure rolls back `100%` of candidate writes and transitions `ingestion_status = 'failed'`, `overall_status = 'failed'`.
- **Decoupled reporting:** After `ingest_batch()` commits (`ingestion_status = 'succeeded'`), `_generate_reports_for_committed_run()` writes Markdown and optional local digest `.txt` independently via `finalize_run_reporting()`.
  - Markdown failure or digest failure sets `overall_status = 'completed_with_warnings'` (`reporting_status = 'failed'` or `'partial_failed'`), preserves `ingestion_status = 'succeeded'`, and returns CLI exit code **`5`** (never marks ingestion failed).
- **Report-only retry:** `python3 leadgen_cli.py report --run-id <RUN_ID>` reconstructs missing Markdown/digest files strictly from committed SQLite state (`0` mutations to `prospects`, `sources`, `research_history`, or `ingested_at`), promoting `overall_status` to `'completed'` when all requested artifacts succeed, and refusing (`exit 3`) runs whose `ingestion_status != 'succeeded'`.

---

## 3. Database Migration Details & Rollback Implications

- **Additive `runs` columns added in `LeadStore._migrate_schema()` (`ALTER TABLE runs ADD COLUMN ...`):**
  - `research_status` (`TEXT NOT NULL DEFAULT 'succeeded'`)
  - `ingestion_status` (`TEXT NOT NULL DEFAULT 'not_started'`)
  - `markdown_report_status` (`TEXT NOT NULL DEFAULT 'not_started'`)
  - `digest_report_status` (`TEXT NOT NULL DEFAULT 'not_requested'`)
  - `reporting_status` (`TEXT NOT NULL DEFAULT 'not_started'`)
  - `overall_status` (`TEXT NOT NULL DEFAULT 'running'`)
  - `ingested_at` (`TEXT`), `reported_at` (`TEXT`), `ingestion_error` (`TEXT`), `report_error` (`TEXT`), `digest_path` (`TEXT`)
  - `trigger_mode` (`TEXT NOT NULL DEFAULT 'manual'`), `attempt_number` (`INTEGER NOT NULL DEFAULT 0`), `parent_run_id` (`TEXT`)
  - Index `idx_runs_date_attempt ON runs(research_date, attempt_number)` (created **after** `ALTER TABLE` completes so pre-v1.4.0 databases open cleanly).
- **Historical backfill on first open:** Existing `status = 'completed'` rows are mapped to `research_status='succeeded'`, `ingestion_status='succeeded'`, `reporting_status='succeeded'` (when `report_path` is set), `overall_status='completed'`; existing `status = 'failed'` rows map to `overall_status='failed'`. Zero `prospects`, `sources`, `research_history`, or `do_not_contact` values are altered.
- **Rollback implications:** All migrations are strictly additive (`ALTER TABLE ADD COLUMN` + `CREATE INDEX IF NOT EXISTS`). If code rollback to `v1.3.0` is ever required, `v1.3.0` continues reading the original columns cleanly, and verified pre-deployment manual SQLite backups allow full byte-level restoration via `leadgen_cli.py restore --confirm-restore=YES`.

---

## 4. Test Results (Local Disposable Temp SQLite Databases Only)

| Suite | Tests | Passed | Failed | Duration | Scope Covered |
|---|---:|---:|---:|---:|---|
| `test_standalone.py` | **47** | **47** | **0** | `149.69s` | `24` existing tests + `10` personal-exclusion tests (`test_25`–`test_34`) + `6` run-ID/retry & concurrency tests (`test_35`–`test_40`) + `7` split ingestion/reporting, rollback & `v1.3.0` migration tests (`test_41`–`test_47`) |
| `test_inspect_http.py` | **10** | **10** | **0** | `3.71s` | Stdlib loopback HTTP inspection regression |
| `test_backfill_legacy.py` | **5** | **5** | **0** | `0.56s` | Legacy backfill partition, DNC, hash guard & atomic rollback |
| `hermes/personal-os-mcp/test_server.py` | **6** | **6** | **0** | `3.31s` | MCP server regression (unrelated to standalone mode, verified intact) |
| **Total Python Tests** | **68** | **68** | **0** | — | **100% PASS** |

---

## 5. Compilation & `.gitignore` Verification Results

- **`py_compile` (`10/10` `.py` files in `hermes/standalone-leadgen/`):** `PY_COMPILE_OK` (exit code `0`).
- **`git check-ignore -v`:** Confirmed `hermes/standalone-leadgen/config/personal_exclusions.json` matches `.gitignore:36:hermes/standalone-leadgen/config/` and nested `personal_exclusions.json` matches `.gitignore:37:**/personal_exclusions.json`.

---

## 6. Git Diff Summary & Boundary Confirmation

- **Tracked files modified (`git diff --stat`):**
  - `.gitignore` (`+4` lines)
  - `docs/AGENCY_CRM_V1_3_DECISION_REGISTER.md` (`+26` lines)
- **Untracked files created/updated:** `hermes/standalone-leadgen/` (`exclusions.py`, `db.py`, `reporting.py`, `leadgen_cli.py`, `SKILL.md`, `test_standalone.py`) and `docs/` (`AGENCY_LEADGEN_PHASE_3_4_CORRECTED_CUTOVER_SPEC.md`, `STANDALONE_HERMES_PHASE_3_5_V1_4_0_REPORT.md`).
- **Boundaries confirmed:** Zero VPS connections, zero VPS deployments, zero production SQLite modifications, zero cron changes, zero gateway restarts, zero unattended Hermes runs, zero Personal OS (`src/` / Firebase / Vercel) edits, zero Git commits, and zero outbound communications.

---

## 7. Outstanding Defects or Limitations

1. **Not yet deployed or validated on `ayo-vps`:** Live VPS still runs `v1.3.0`; `v1.4.0` has not yet been tested under VPS `Python 3.12.3` or an unattended Hermes session.
2. **Real `personal_exclusions.json` not yet populated on VPS:** Because `ExclusionPolicy.load()` fails closed when the file is missing, `/root/.hermes/standalone-leadgen/config/personal_exclusions.json` (`chmod 600`, populated from verified VPS exclusions + owner-supplied aliases without guessing) must be created on `ayo-vps` alongside/before activating `v1.4.0` ingestion.
3. **Schedule contention (`15 9 * * *`) not yet remotely verified:** Pending separately authorized Stage 3 remote inspection.
4. **Legacy `backfill_legacy.py` not modified:** `backfill_legacy.py` already completed its one-time Phase 3.2 run and remains untouched.

---

## 8. Exact Local File Hashes (Ready for Future Authorized Deployment)

| File | Bytes | Local SHA-256 | Deploy Required for `v1.4.0`? |
|---|---:|---|---|
| `exclusions.py` | 33,903 | `74523fd133c25df7582e2ca18d01e81f32608530477b9bc677a3f0e25264816b` | **Yes (New)** |
| `db.py` | 91,712 | `d7ab017fa6c11d5cdd2f7aed0b39819ffa88b64ff609daa89a5c40623e91198a` | **Yes (Updated)** |
| `reporting.py` | 17,068 | `b35a3cdf8d957453beaccc11524a09c5605cce72de30c0ee0b90123cb565c0e2` | **Yes (Updated)** |
| `leadgen_cli.py` | 27,809 | `b3f3e768b0262297f6761bae038d39696cb5e1ee3850cc6cb27ba8abaef93565` | **Yes (Updated)** |
| `SKILL.md` | 12,049 | `ee6b9fc1843d0e46ca9762416d85a14fe59de2396d5963e954c6a704349bc2ad` | **Yes (Updated → `/root/.hermes/skills/agency-lead-generation-standalone/SKILL.md`)** |
| `test_standalone.py` | 104,192 | `6d9b3d2b6bb4e3d23e0782402b9a10fc530ff355e8d7018287a603aedcb02ccb` | **Yes (Updated)** |
| `scoring.py` | 19,194 | `fe2a903b36c44019b5e84204f66fbc7abd7e1a42d64308646d01a0f5367e572d` | Unchanged (`v1.3.0`) |
| `inspect_http.py` | 17,023 | `d86fd4efbbb407e18514debf510267129d5153044b353b8e6bfa9a760d8e0075` | Unchanged |
| `backfill_legacy.py` | 31,648 | `27a32fd33645a5189d064e259d8674fb5c4e9a1e2e720a6bfab89b9b7a20e264` | Unchanged |
| `test_inspect_http.py` | 9,319 | `4bb6e24e9e7d4ee0b10b22d7c1c666879d31a164d1efd8a6a08b54af981cc1f9` | Unchanged |
| `test_backfill_legacy.py` | 7,743 | `5543f6762eba805c18ca1630c2cdf657c4a6a4b65b1c01437f3aaa948f2edfc4` | Unchanged |

---

## 9. Recommended VPS Deployment Sequence (Requires Separate Authorization)

1. **Stage 3 Read-Only Remote Verification & Exclusion Prep:** Inspect all 43 cron jobs, `executions.db` durations, `/root/.hermes/config.yaml` model quotas, `01e34f294da5` / `028ea0bae9ec`, and `ayo-chief-of-staff` read-only; verify `15 9 * * *` contention safety; create `/root/.hermes/standalone-leadgen/config/personal_exclusions.json` (`0700` dir / `0600` file, `root:root`) from verified exclusions.
2. **Controlled `v1.4.0` VPS Deployment:** Create & verify a fresh manual SQLite + file-hash backup (`leadgen_cli.py backup`), stage and SHA-256-verify the `6` updated/new `v1.4.0` files (`exclusions.py`, `db.py`, `reporting.py`, `leadgen_cli.py`, `SKILL.md`, `test_standalone.py`), replace atomically, run `py_compile` + all `62` standalone Python tests (`47 + 10 + 5`) on VPS `Python 3.12.3`, and confirm `agency_leads.sqlite` (`47` rows, `47/47` `DNC=1`, additive `runs` migration) passes `PRAGMA integrity_check = ok`.
3. **Controlled Unattended Validation:** Run **1** explicitly authorized non-cron one-shot Hermes session against `v1.4.0` behind a fresh manual backup.
4. **Stage 4–6 Option C1 Cron Cutover & 3-Day Monitoring:** Only after Steps 1–3 pass, narrow `3580d445c8fa` to freelance-only, create the dedicated standalone agency cron (`deliver: null`), verify the first scheduled execution, and monitor for 3 consecutive days.

**Stopped here as instructed. Zero VPS deployments or live changes performed.**

