# Phase 3.1 — Standalone Lead-Generation Hardening & Deployment Report

**Date:** 2026-12-29  
**Target:** Local repository (`c:\Users\HP\OneDrive\Documents\Personal-OS`) and `ayo-vps` (Python `3.12.3`, SQLite `3.45.1`)  
**Git Baseline / Current Commit:** `master` @ `869e6c3e8bbb77980a19f0ca66b20fb58d549fb7` (`git diff --stat` empty; `hermes/standalone-leadgen/` untracked)  
**Overall Phase Status:** **PASS**  
**Production Cutover:** **NOT PERFORMED** (not authorized)

---

## Completion Criteria Check

| Criterion | Status | Verified Evidence |
|---|---|---|
| Pre-migration backup bundle complete & verified | **PASS** | `/root/.hermes/standalone-leadgen/backups/pre-phase3-20261229-133907` (`0o700`, `14` artifacts, `manifest.json`, `integrity_check: ok`) |
| Local regression tests pass | **PASS** | `py_compile` OK; `20/20` standalone (`9.065s`); `6/6` MCP (`3.191s`); `74/74` `npm test` (`24.678s`) |
| VPS tests pass (`Python 3.12.3`) | **PASS** | `py_compile` OK; `20/20` standalone tests in `2.210s` |
| Approved code deployed & checksum-verified | **PASS** | `6/6` deployed SHA-256 checksums match local files byte-for-byte |
| Additive SQLite migration & integrity `ok` | **PASS** | `8` additive columns added to `runs`; `PRAGMA integrity_check: ok`; all `10` indexes untouched |
| All 8 existing prospects intact | **PASS** | Exact match on IDs, domains, statuses, scores, confidence, `do_not_contact=1`, `last_run_id`, `version=1` |
| Legacy files & historical reports unchanged | **PASS** | All `3` legacy file hashes and all `5` prior report hashes matched pre-change baseline |
| Cron jobs untouched | **PASS** | `43` total jobs; `3580d445c8fa`, `01e34f294da5`, `028ea0bae9ec` unchanged in definition/schedule/skill |
| No outreach sent & no legacy prospects imported | **PASS** | Zero outbound sends; `prospects` stayed `8 → 8`; `0` legacy records imported |

---

## 1. Implementation Summary

All owner-approved Phase 3.1 decisions were implemented strictly within `hermes/standalone-leadgen/`:

1. **Shared-Host Domain Protection (`scoring.py`, `db.py`):**
   - Added `SHARED_HOSTS` covering `cal.com`, `calendly.com`, `linktr.ee`, `instagram.com`, `facebook.com`, `fb.com`, and `wa.me` (subdomain-aware via `is_shared_host()`).
   - Added `normalize_unique_domain()` which returns `None` for shared booking/social hosts while preserving `website_url` and `sources.url` verbatim.
   - Left existing `idx_prospects_unique_domain` (`WHERE normalized_domain IS NOT NULL AND normalized_domain != ''`) **completely untouched** — zero index drops or rebuilds, zero existing rows rewritten.
   - Updated `LeadStore.find_duplicate()` to fall back to `shared_host_exact_url` (trailing-slash/case-insensitive) for shared hosts so multiple distinct businesses on `cal.com` store independently while exact duplicate profile URLs still deduplicate.
   - Normalized `sources` deduplication keys in `LeadStore.upsert_prospect()` using `.strip().lower().rstrip("/")` so trailing-slash-only differences cannot create false "new source" updates.

2. **Canonical 8-Stage Run-Funnel Accounting (`scoring.py`, `db.py`, `reporting.py`, `leadgen_cli.py`):**
   - Added `extract_batch_metadata()` to accept optional top-level `candidates_discovered`, `candidates_inspected`, `excluded_duplicates`, and `rejected_candidates` fields while remaining backward-compatible with older batch shapes.
   - Implemented exact accounting across all 8 canonical metrics without double-counting: `candidates_discovered`, `candidates_inspected`, `duplicates_excluded` (sum of `pre_ingest_duplicates` + `in_ingest_duplicates`), `created_count`, `updated_count`, `qualified_count`, `review_count`, and `rejected_count`.
   - Reconciled run-scoped report totals against `research_history WHERE run_id = ?`, preserving compatibility with historical pre-3.1 runs where new columns default to `0`/`[]`.
   - Updated `render_daily_report()` with the `Summary Metrics (8-Stage Funnel)` table, `stage` tags (`pre_ingest`/`in_ingest`) on duplicate rows, and a dedicated `Rejected Candidates in This Run` section.

3. **Failed-Run Handling & Secret Redaction (`scoring.py`, `db.py`, `leadgen_cli.py`, `reporting.py`):**
   - Added `sanitize_error_message()` to redact secret-like tokens (`Bearer ...`, `sk-...`, `AIza...`, `api_key=...`, `token=...`, `secret=...`, `password=...`) and truncate to 500 characters.
   - Added `LeadStore.mark_run_failed()` to persist explicit `status='failed'` runs with sanitized `error_message` and preserved `run_id` / partial counts (never marking failed runs `completed`).
   - Updated `cmd_ingest` to mark runs `failed` on invalid JSON, research-completion gate rejection, unexpected ingestion exceptions, or report-write failures (exit `2` on input/gate errors with zero prospect writes; exit `1` on runtime errors).
   - Updated `render_daily_report()` and `render_whatsapp_summary()` to display `Run Failure Details` / `FAILURE:` cleanly for failed runs.

4. **Concise `--format whatsapp` Summary Output (`reporting.py`, `leadgen_cli.py`):**
   - Added `render_whatsapp_summary()` producing a concise, capped (`<= 3500` chars) plain-text summary containing run status, date, `run_id`, authoritative Markdown report path, all 8 funnel counts, top ranked prospects (name, sector, score, confidence, status, explicit `DNC=RESTRICTED`), one-line opportunity observation, compact limitations, and `DRAFT ONLY — NO OUTREACH SENT.`
   - Added `--format {markdown,whatsapp}` to `leadgen_cli.py report` (prints to stdout only; never sends messages or imports any WhatsApp/HTTP client library).

5. **Skill Update (`SKILL.md` → `v1.1.0`):**
   - Documented shared-host handling, `--format whatsapp`, optional 8-stage funnel batch fields, and failed-run reporting.
   - Freelance workflow remains strictly separate (Option A); the 36 clean legacy direct prospects were **not** imported; all 5 unresolved Dec 29 prospects remain restricted.

---

## 2. Exact Files Modified & Deployed Checksums

Only these six files inside `hermes/standalone-leadgen/` were modified and deployed (`chmod 700` preserved on `leadgen_cli.py`):

| File | Bytes | Pre-3.1 SHA-256 | Phase 3.1 Local = Deployed VPS SHA-256 |
|---|---:|---|---|
| `scoring.py` | 11,969 | `2b8cd9d20a4b08b1997dfde9c69b3377045dd94b23ed0a2c3f1e45c361ae43f8` | `a39549cd2d42cf4bf0351e276ebdf0c590d667527b41ec7bdfdf574004eda329` |
| `db.py` | 48,393 | `52811e89b68cade074f8c6c7724d39163fded4edeab18387b428c86f12e2b0ce` | `278baa6ef6e918c9dfa21d28a51715014af53a877ad1d2c66e1a85302aeec865` |
| `reporting.py` | 14,100 | `3cc46a0458c80e15d2b98b41ffc2c67dd5903fbfde030a903a9eed7122ad422a` | `9a1f737efd930751b1fa0da5bac14baa42723c624f37d4c3ceb939f59425fe0e` |
| `leadgen_cli.py` | 15,673 | `edb0e44291662ddc349bf4728582fbb998fbc403a4cad44376cd57d9afbbd3d0` | `23fa3ae978669b2dbd91e99cff48aa93d3b4b700480e9b8f9f5aa09b214706d8` |
| `test_standalone.py` | 39,348 | `3b554f8ebc3326f155eaf3ea85567392ba673f1c4ab76f47f5d8b6c8ccd194de` | `19188ff7c6356f0ce2cee446a3da914a9552bc0dcdfd0d73fa54c506a5cf2987` |
| `SKILL.md` | 6,258 | `1a4cec30ab4e582894a5649031fdf0f529e905a180ac092d3819503951fc8782` | `0d2fffdf7ea3b353504539799aaf16a411604d50981854678bf68fb6310d4611` |

*(No Personal OS source files, `firestore.rules`, `firestore.indexes.json`, MCP files, or `ayo-chief-of-staff` skill files were touched.)*

---

## 3. Schema Changes & Migration Method

- **Method:** Strictly additive, idempotent `ALTER TABLE runs ADD COLUMN ...` inside `LeadStore._migrate_schema()`, inspecting `PRAGMA table_info(runs)` on startup. Executed on VPS via `leadgen_cli.py status` **only after** verifying the pre-migration backup bundle.
- **Columns added to `runs` (8):**
  1. `candidates_discovered INTEGER NOT NULL DEFAULT 0`
  2. `candidates_inspected INTEGER NOT NULL DEFAULT 0`
  3. `duplicates_excluded INTEGER NOT NULL DEFAULT 0`
  4. `review_count INTEGER NOT NULL DEFAULT 0`
  5. `pre_ingest_duplicates INTEGER NOT NULL DEFAULT 0`
  6. `in_ingest_duplicates INTEGER NOT NULL DEFAULT 0`
  7. `excluded_json TEXT NOT NULL DEFAULT '[]'`
  8. `rejected_json TEXT NOT NULL DEFAULT '[]'`
- **Existing tables/indexes/rows:** Zero tables dropped, zero indexes rebuilt (`idx_prospects_unique_domain` and all 9 other indexes intact), zero existing rows mutated.

---

## 4. Test Results (Local & VPS)

| Suite / Environment | Tests | Pass | Fail | Duration | Exit Code |
|---|---:|---:|---:|---:|---:|
| Local `py_compile` (5 `.py` files) | 5 | 5 | 0 | — | `0` |
| Local `test_standalone.py` | 20 | 20 | 0 | `9.065s` | `0` |
| Local `hermes/personal-os-mcp/test_server.py` | 6 | 6 | 0 | `3.191s` | `0` |
| Local `npm test` (`npx tsx --test tests/*.test.ts`) | 74 | 74 | 0 | `24.678s` | `0` |
| VPS `py_compile` (`Python 3.12.3`) | 5 | 5 | 0 | — | `0` |
| VPS `test_standalone.py` (`Python 3.12.3`) | 20 | 20 | 0 | `2.210s` | `0` |

**New tests added (`test_16`–`test_20` + expanded `test_09`):**
- `test_16_shared_host_protection_and_independent_records` *(caught & fixed a real trailing-slash `sources` dedupe edge case!)*
- `test_17_canonical_eight_stage_funnel_and_reconciliation`
- `test_18_failed_run_handling_and_secret_redaction`
- `test_19_backward_compatible_migration_from_pre_3_1_schema`
- `test_20_whatsapp_summary_format_zero_leads_and_failed_run`
- `test_09_no_network_or_outreach_code_in_standalone_modules` (expanded to block `httpx`, `aiohttp`, `twilio`)

---

## 5. Pre-Migration Backup Summary

Full details in `/root/.hermes/standalone-leadgen/reports/phase-3-pre-migration-backup.md`.
- **Bundle path:** `/root/.hermes/standalone-leadgen/backups/pre-phase3-20261229-133907` (`0o700`)
- **SQLite backup:** `agency_leads-20261229-123907Z.sqlite` (`90,112 B`, SHA-256 `455261a76ce4b653e296f09e39f90f06e952441d055a69c933da29c846e06780`, `integrity_check: ok`)
- **Verification:** `PASS` across all `14` artifacts in `manifest.json` (`live_db_summary == backup_db_summary`).

---

## 6. Before / After Database Counts & Prospect Integrity

| Metric | Before Phase 3.1 | After Phase 3.1 Migration |
|---|---:|---:|
| `PRAGMA integrity_check` | `ok` | `ok` |
| `journal_mode` | `wal` | `wal` |
| `prospects` | `8` | `8` |
| `sources` | `20` | `20` |
| `research_history` | `8` | `8` |
| `runs` | `3` | `3` |
| By status | `new: 1, qualified: 2, review: 5` | `new: 1, qualified: 2, review: 5` |

All 8 prospects (`Dentline Clinic`, `Ekesons Parcel Service Limited`, `Eventful Nigeria Limited`, `FC&I Nigeria Limited`, `Fav Fare The Clinic`, `Haven Lagos`, `L'ECOLE Consulting`, `Metro Property Management Limited`) retained their exact original IDs, domains, statuses, scores, confidence ratings, `do_not_contact = 1`, `last_run_id`, and `version = 1`.

**Read-only `--format whatsapp` smoke check** against `run_2026-12-29_2b1dce3984f3d18b` succeeded cleanly (`Funnel: Disc 3 | Insp 3 | DupEx 0 | New 3 | Upd 0 | Qual 0 | Rev 2 | Rej 0`, all 3 prospects tagged `DNC=RESTRICTED`, ending with `DRAFT ONLY — NO OUTREACH SENT.`).

---

## 7. Legacy Files, Historical Reports & Cron Verification

| File | Verified SHA-256 (Pre = Post) | Count / Status |
|---|---|---|
| `/root/.hermes/agency-prospects.jsonl` | `5fa7d4b7af5c6f9054b1ccf1c6cb0585a22393ab0b1449d9eaefd76634377c81` | `50` lines (unchanged) |
| `/root/.hermes/agency-freelance.jsonl` | `693c0617676ae2d666e6364f267c2b6336f8d1ea2c99c16df51e82a8ca8634cc` | `25` lines (unchanged) |
| `/root/.hermes/prospect-monitor/events.db` | `367a7e864a28df533df2d3ae898a573df27eb9f0770fce048be6eb0fd975431d` | Unchanged |
| `reports/agency-leadgen-2026-12-29.md` | `c12bbf5d798b9ff415952753113687dbd1c5d4264a6b4b39407c24bb5d2652ca` | Unchanged |
| `reports/autonomous-2026-12-29/agency-leadgen-2026-12-29.md` | `d03064c0865dfbd4824f9fac6b0ab2ce07832d3c98eeba8c5c2a22d7af91d74b` | Unchanged |
| `reports/agency-leadgen-2026-12-29-2b1dce3984f3.md` | `6dc7b0158fe6bf41ba9bc3293fa408869f8150737cb0202d4c20c7666fbac735` | Unchanged |
| `reports/agency-leadgen-2026-12-29-2b1dce3984f3-v2.md` | `6dc7b0158fe6bf41ba9bc3293fa408869f8150737cb0202d4c20c7666fbac735` | Unchanged |
| `reports/phase-3-migration-readiness.md` | `99dc2900da39256fa152d483e5a5fcfb2a9c8555f9bfc18138b7111f0c291b39` | Unchanged |

- **Hermes skill:** `agency-lead-generation-standalone` verified `local | local | enabled` (no gateway restart).
- **Cron jobs:** `43` total; `3580d445c8fa` (`ayo-chief-of-staff`, `0 9 * * *`, `Africa/Lagos`, `context_from: ["self"]`, `next_run_at: 2026-12-30T09:00:00+01:00`), `01e34f294da5`, and `028ea0bae9ec` unchanged in definition/schedule/enabled flags.
- **Outreach / legacy import:** Zero outreach sent; zero legacy prospects imported.

---

## 8. Unresolved Issues & Recommendations (Deferred to Next Authorized Phases)

1. **Phase 3.2 (Pending Approval):** Controlled import of the `36` approved clean legacy direct prospects as `new` / `low` confidence / `do_not_contact=1` dedupe seeds (keeping the 5 unresolved Dec 29 businesses restricted).
2. **Phase 3.3 (Pending Approval):** Unattended cron-equivalent `--oneshot` validation using the proposed Phase 3 prompt (confirming unattended SQLite write permissions + 8-stage funnel + `--format whatsapp` output).
3. **Phase 3.4 (Pending Approval):** In-place cutover of `3580d445c8fa` (and optional separate freelance cron job per Option A).
4. **Historical Run 1–3 back-values:** Existing 3 runs correctly display `0` in the new raw columns while `get_run_report_data()` derives backward-compatible values at read time; no backfill mutation of past runs was performed.
5. **Note on `reports-snapshot/` backup:** Because this phase wrote two new report files (`phase-3-pre-migration-backup.md` and `phase-3-1-hardening-deployment.md`), those two post-backup docs are not inside `pre-phase3-20261229-133907/reports-snapshot/` (all 5 pre-Phase-3.1 reports are!).

