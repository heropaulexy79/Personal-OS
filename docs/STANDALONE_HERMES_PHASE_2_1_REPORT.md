# Phase 2.1 — Standalone Hermes Lead-Generation Quality Hardening Report

**Date:** 2026-12-29  
**Repository:** `c:\Users\HP\OneDrive\Documents\Personal-OS`  
**Git Baseline:** `master` @ `869e6c3e8bbb77980a19f0ca66b20fb58d549fb7` (`hermes/standalone-leadgen/` remains untracked)  
**Scope:** Local quality-hardening updates only — **no production VPS changes, no cron modifications, no Personal OS / Firebase / Vercel / MCP changes**

---

## 1. Files Changed

All changes were confined to the standalone Hermes lead-generation package under `hermes/standalone-leadgen/`:

| File | Local Size (bytes) | Local SHA-256 | Summary |
|---|---:|---|---|
| `hermes/standalone-leadgen/scoring.py` | 8,914 | `2b8cd9d20a4b08b1997dfde9c69b3377045dd94b23ed0a2c3f1e45c361ae43f8` | Added HTML comment / hidden-markup stripping, comment-evidence warning detection, and research-completion batch gate helper |
| `hermes/standalone-leadgen/db.py` | 39,384 | `52811e89b68cade074f8c6c7724d39163fded4edeab18387b428c86f12e2b0ce` | Recorded comment/hidden-markup cautions inside `unverified_json`; added `get_run()` and `get_run_report_data(run_id)` for strict run-isolated reporting |
| `hermes/standalone-leadgen/reporting.py` | 8,817 | `3cc46a0458c80e15d2b98b41ffc2c67dd5903fbfde030a903a9eed7122ad422a` | Separated created, legitimately updated, duplicate-skipped, qualified/review, rejected, and run-source sections; switched to run-suffixed non-overwriting report filenames |
| `hermes/standalone-leadgen/leadgen_cli.py` | 10,994 | `edb0e44291662ddc349bf4728582fbb998fbc403a4cad44376cd57d9afbbd3d0` | Added `--require-research-complete` on `ingest` and `--run-id` on `report`; wired `ingest` to strictly run-isolated report generation |
| `hermes/standalone-leadgen/SKILL.md` | 5,163 | `1a4cec30ab4e582894a5649031fdf0f529e905a180ac092d3819503951fc8782` | Enforced the mandatory 11-step research-before-ingestion sequence and all 8 explicit evidence-quality rules |
| `hermes/standalone-leadgen/test_standalone.py` | 22,854 | `3b554f8ebc3326f155eaf3ea85567392ba673f1c4ab76f47f5d8b6c8ccd194de` | Added 6 Phase 2.1 regression tests (`test_10`–`test_15`) and aligned `test_08` with the run-specific report format |

No files under `src/`, `firestore.rules`, `firestore.indexes.json`, `hermes/personal-os-mcp/`, `hermes/skills/`, `hermes/workflows/`, or `.env*` were modified.

---

## 2. Exact Changes Made

### A. HTML-Comment & Hidden-Markup Evidence Hardening (`scoring.py`, `db.py`)
- Added `HTML_COMMENT_RE`, `HIDDEN_TAG_BLOCK_RE`, and `COMMENT_EVIDENCE_CLAIM_RE` in `scoring.py`.
- Added `strip_html_comments_and_hidden_markup(html: str)` to remove `<!-- ... -->` comments and `<script>`, `<style>`, `<noscript>`, and `<template>` container blocks before extracting visible page evidence.
- Added `detect_comment_or_hidden_evidence_warnings(verified_facts, observations)` to flag claims referencing HTML comments, commented-out content, hidden markup, `display: none`, or `aria-hidden`.
- In `db.py` (`LeadStore.upsert_prospect`), called `detect_comment_or_hidden_evidence_warnings(...)` and appended any cautions to `unverified` (`unverified_json`) so they are visibly marked as caution/unverified rather than treated as confirmed customer-facing defects.

### B. Research-Before-Ingestion Gate (`scoring.py`, `leadgen_cli.py`, `SKILL.md`)
- Added `validate_research_batch_ready(raw_batch, *, require_flag=False)` in `scoring.py`:
  - Rejects any dict batch where `"research_completed": false` (even without `--require-research-complete`).
  - When `require_flag=True`, requires a dict batch with `"research_completed": true` (rejects missing flag or bare JSON array).
  - Returns `(candidates, limitations)` cleanly when valid.
- In `leadgen_cli.py` (`cmd_ingest` / `build_parser`):
  - Added `--require-research-complete` flag to `ingest`.
  - Runs `validate_research_batch_ready(...)` **before** opening or writing to SQLite. On failure, prints `{"ok": false, "error": "..."}` to `stderr` and exits with code `2` with zero database writes.
- In `SKILL.md`:
  - Added the mandatory **11-Step Research-Before-Ingestion Workflow** (`check-duplicate` → exclude duplicates → finish all HTTP inspections → inspect relevant routes → strip comments/hidden markup & verify evidence → score & assign confidence → prepare batch JSON with `"research_completed": true` → validate → `ingest --require-research-complete` → verify run-specific report & `status`).
  - Added all 8 mandatory **Evidence-Quality Rules**:
    1. HTML comments do not count as visible website content or defects.
    2. Hidden markup (`<script>`, `<style>`, `<noscript>`, `<template>`, `aria-hidden`, `display:none`) does not establish a customer-facing problem.
    3. A missing static HTML `<form>` does not prove a website lacks a booking or enquiry mechanism.
    4. HTTP 404 responses must be recorded accurately with the exact tested URL.
    5. JavaScript-rendered functionality must be classified as unverified when browser inspection is unavailable.
    6. Strictly distinguish verified facts, observations, and hypotheses / unverified.
    7. Never invent contact details, budgets, buying intent, or business needs.
    8. Do not increase scores simply because a website appears old or unattractive.

### C. Run-Specific Report Isolation & Non-Overwriting Output (`db.py`, `reporting.py`, `leadgen_cli.py`)
- In `db.py`:
  - Added `get_run(run_id)` to fetch metadata from `runs`.
  - Added `get_run_report_data(run_id)` joining `runs` + `research_history WHERE run_id = ? ORDER BY researched_at ASC` (never using `last_researched_at` as the selection criterion).
  - Separates `created_prospects`, `updated_prospects`, `duplicate_events`, and per-prospect `sources_by_prospect` strictly scoped to `run_id`, plus `run_stats` including `new_count`, `updated_count`, `duplicate_count`, `qualified_count`, `review_count`, and `rejected_count`.
  - Excludes untouched pre-existing prospects from created and updated lists.
- In `reporting.py`:
  - Refactored `render_daily_report(...)` with `_render_prospect_block(...)` and optional keyword arguments `run_id`, `updated_prospects`, and `duplicate_events`.
  - Summary table explicitly tracks: discovered, verified, new prospects created in this run, existing prospects legitimately updated, duplicates excluded/skipped, qualified prospects (this run), review prospects (this run), and rejected candidates.
  - Renders distinct sections:
    - `New Prospects Created in This Run (Ranked by Score)` (or clean zero-lead message)
    - `Existing Prospects Legitimately Updated in This Run` (when present)
    - `Duplicates Excluded / Skipped in This Run` (when present)
    - `All Sources Collected in This Run` (deduplicated URLs for the run)
    - `Research Limitations & Notes`
  - Updated `write_daily_report(..., run_id=None, avoid_overwrite=True)` so runs produce distinct run-suffixed filenames (`agency-leadgen-YYYY-MM-DD-<suffix>.md`, appending `-v2`/`-v3` on collision) and never overwrite existing historical reports.
- In `leadgen_cli.py`:
  - Updated `cmd_ingest` to generate the report exclusively via `store.get_run_report_data(run_id)` and `write_daily_report(..., run_id=run_id, avoid_overwrite=True)`.
  - Added `--run-id` to `report` (`cmd_report`) to regenerate a strictly run-isolated report for any historical `run_id`.
  - Retained `--date` on `report` for backward compatibility, with an explicit note recommending `--run-id` for strict run isolation.

---

## 3. Database Schema Changes

**None.** Phase 2.1 requires zero SQLite migrations or DDL changes. The existing tables (`prospects`, `sources`, `research_history`, `runs`) already record `run_id`, `event_type`, and `evidence_json`, which `get_run_report_data(run_id)` queries directly.

---

## 4. Tests Added and Results

Six regression tests were added to `hermes/standalone-leadgen/test_standalone.py` (bringing the suite from 9 to 15 tests):

| Test | Coverage |
|---|---|
| `test_10_html_comment_and_hidden_markup_exclusion` | Verifies `strip_html_comments_and_hidden_markup()` removes comments/hidden blocks, `detect_comment_or_hidden_evidence_warnings()` flags comment claims, and `upsert_prospect()` stores the caution in `unverified_json` |
| `test_11_research_completion_gate_blocks_premature_ingest` | Verifies `validate_research_batch_ready()` rejects `research_completed: false`, missing flag, and bare arrays when enforced, and that `leadgen_cli.py ingest --require-research-complete` exits with code `2` and writes `0` rows |
| `test_12_run_specific_report_isolation_same_date` | Verifies two separate runs on the same date (`2026-12-29`) produce distinct report files, leave the first report untouched, and exclude Run 1's prospect/sources from Run 2's report |
| `test_13_existing_prospect_included_only_when_legitimately_updated` | Verifies a follow-up run includes a pre-existing prospect in `updated_prospects` only when legitimately updated with new evidence, while excluding untouched pre-existing prospects |
| `test_14_duplicate_excluded_without_downgrading_existing_record` | Verifies a weaker duplicate submission is skipped (`duplicate_count == 1`), does not appear in created/updated lists, and does not downgrade existing score (`77`), confidence (`high`), or contact details |
| `test_15_report_cli_by_run_id_preserves_history` | Verifies `leadgen_cli.py report --run-id ...` creates a new non-overwriting report file while keeping the original report intact and containing the run's prospect |

Note: `test_08_repeated_cli_ingest_idempotency_and_zero_lead_report` was also updated to read the dynamic `d1["run"]["report_path"]` filename and assert the new `Sources Collected in This Run:` heading.

---

## 5. Existing Tests and Regression Results

All local verification checks passed following the Phase 2.1 edits (recorded in session):

| Check | Command | Result |
|---|---|---|
| Python syntax compilation | `python -m py_compile hermes/standalone-leadgen/*.py` | **PASS** (exit 0) |
| Standalone lead-gen suite | `python hermes/standalone-leadgen/test_standalone.py` | **PASS — 15/15** (`7.058s`) |
| Staged Personal OS MCP suite | `python hermes/personal-os-mcp/test_server.py` | **PASS — 6/6** (`3.650s`) |
| Personal OS test suite | `npm test` | **PASS — 74/74** (`38.3s`) |

*(These checks were executed after the Phase 2.1 edits before this documentation file was written; no source files were modified since.)*

---

## 6. Historical Records & Reports Intact

**Yes.**
- On `ayo-vps`, `/root/.hermes/standalone-leadgen/data/agency_leads.sqlite` was **not touched**: all 5 existing prospects (`2 qualified`, `3 review`), 11 source rows, 5 research history rows, and 2 runs remain intact.
- Both existing VPS reports remain untouched:
  - `/root/.hermes/standalone-leadgen/reports/agency-leadgen-2026-12-29.md` (`sha256: c12bbf5d798b9ff415952753113687dbd1c5d4264a6b4b39407c24bb5d2652ca`)
  - `/root/.hermes/standalone-leadgen/reports/autonomous-2026-12-29/agency-leadgen-2026-12-29.md` (`sha256: d03064c0865dfbd4824f9fac6b0ab2ce07832d3c98eeba8c5c2a22d7af91d74b`)
- Legacy prospect JSONL files and `/root/.hermes/prospect-monitor/events.db` were not touched.
- In particular, `Ekesons Parcel Service Limited`'s earlier Phase 2 comment-based observation remains preserved as historical data rather than retroactively edited.

---

## 7. Production VPS Changes Made

**None.**
- The hardened Phase 2.1 files currently exist **locally only** inside `hermes/standalone-leadgen/`.
- `ayo-vps` is still running the verified pre-2.1 versions of the 6 files.
- No cron jobs (`3580d445c8fa`, `01e34f294da5`, `028ea0bae9ec`) were modified, paused, or created.
- `hermes-gateway.service` was not restarted.
- No emails, WhatsApp messages, or external outreach were sent.

---

## 8. Outstanding Limitations

1. **Not yet deployed to `ayo-vps`:** Uploading the 6 Phase 2.1 files and re-running `test_standalone.py` under VPS Python `3.12.3` requires separate owner approval.
2. **Evidence-warning heuristic vs. full DOM parsing:** `detect_comment_or_hidden_evidence_warnings()` flags comment/hidden-markup mentions in text and records them in `unverified_json`; it is a guardrail and does not replace proper agent-side stripping via `strip_html_comments_and_hidden_markup()` before authoring claims.
3. **No browser rendering check:** JavaScript-rendered booking widgets or dynamic forms remain unverifiable through plain HTTP fetches and must continue to be labeled `unverified`.
4. **Historical `--date` fallback in `cmd_report`:** `leadgen_cli.py report --date <YYYY-MM-DD>` still queries by `last_researched_at` for backward compatibility; use `--run-id <RUN_ID>` for strict run isolation.
5. **Pre-existing Phase 2 data on VPS:** The saved Run 2 record for `Ekesons Parcel Service Limited` still retains its original HTML-comment `"2019 news"` note until/unless re-researched or reviewed manually.
6. **Active legacy cron job unchanged:** `3580d445c8fa` (`0 9 * * *` `Africa/Lagos`) remains enabled and writing to the legacy JSONL files pending owner decision on switching to standalone SQLite mode.
7. **Unverified via fresh autonomous Phase 2.1 run:** A post-deployment autonomous Hermes run enforcing `--require-research-complete` and run-isolated reporting has not yet been executed.

