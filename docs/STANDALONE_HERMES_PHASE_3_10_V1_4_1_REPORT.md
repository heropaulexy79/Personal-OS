# Phase 3.10 — `v1.4.1` Implementation, Deployment & Validation Report

**Date:** 2026-12-29  
**Project:** Standalone Hermes Agency Lead Generation (`v1.4.1`)  
**Target VPS:** `ayo-vps` (`vmi3806623`, Ubuntu `24.04.5 LTS`, Python `3.12.3`, SQLite `3.45.1`)  
**Final Status:** **`PARTIAL`** — `v1.4.1` implementation, VPS deployment (`65/65` VPS tests), and `personal_exclusions.json` installation/validation **succeeded**; the single controlled one-shot Hermes run halted pre-ingestion (`overall_status = 'failed'`, `research_status = 'failed'`, `ingestion_status = 'not_started'`) and was **not** retried.

---

## 1. Root Cause and Correction

- **Root Cause (Discovered in Phase 3.9):** `v1.4.0` `exclusions.py` merged `business_names` and `aliases` into one shared `name_keys` / `phrase_sequences` pool and matched across both company fields and individual fields (`contact_name`, `founder`, `owner`) plus free-text `observations`. Consequently, configuring `"Jeremiah Abiodun"` as a business name would have falsely excluded an individual prospect or `contact_name` named Jeremiah Abiodun.
- **Correction (`v1.4.1`):** Added scoped `company_only_names` and optional `required_industry_keywords` to `exclusions.py` (`ExclusionPolicy`).

---

## 2. New Matching Behaviour

- `company_only_names` matches **exclusively** structured business-identity fields (`company_name`, `normalized_name`, `business`, `business_name`, `brand`, `parent_company`) and **never** matches `contact_name`, `founder`, `owner`, `alias`, `observations`, `verified_facts`, `opportunity_summary`, `outreach_draft`, or any free-text field.
- When `required_industry_keywords` is specified, a `company_only_names` match triggers **only** when at least one normalized keyword appears in structured industry/category fields (`industry`, `sector`, `category`) — never from unstructured `observations` or free text.
- Malformed business-only rules (e.g., `required_industry_keywords` without `company_only_names`, non-list values, empty strings, or single-char keywords) raise `ExclusionConfigError` (fail closed).
- All existing `v1.4.0` fields (`business_names`, `aliases`, `domains`, `urls`, `emails`, `email_domains`, `phones`, `handles`) retain their exact `v1.4.0` behaviour.

---

## 3. Files Modified

| File | Scope | Purpose |
|---|---|---|
| `hermes/standalone-leadgen/exclusions.py` | Local + VPS | Added `company_only_names`, `required_industry_keywords`, structured industry extractor, and schema validation (`v1.4.1`). |
| `hermes/standalone-leadgen/test_standalone.py` | Local + VPS | Added `test_48`–`test_50` covering all 10 Phase 3.10 scenarios, case/punctuation normalization, invalid configs, and backward compatibility. |
| `hermes/standalone-leadgen/SKILL.md` | Local + VPS | Updated to `version: 1.4.1` and documented `company_only_names` / `required_industry_keywords`. |
| `/root/.hermes/standalone-leadgen/config/personal_exclusions.json` | VPS only (`0o600`) | Installed owner-approved `EX-001`, `EX-002`, `EX-003` configuration (`config/` `0o700`, `root:root`). |
| `docs/STANDALONE_HERMES_PHASE_3_10_V1_4_1_REPORT.md` | Local | This report. |

*(Zero changes to Personal OS `src/`, Firebase, Vercel, legacy JSONL files, cron jobs, or `hermes-gateway.service`.)*

---

## 4. Local Test Results (`71/71 PASS`)

| Suite | Tests | Passed | Failed | Duration |
|---|---:|---:|---:|---:|
| `py_compile` (`10` `.py` files) | 10 | 10 | 0 | — |
| `test_standalone.py` | **50** | **50** | **0** | `31.272s` |
| `test_inspect_http.py` | **10** | **10** | **0** | `3.537s` |
| `test_backfill_legacy.py` | **5** | **5** | **0** | `0.723s` |
| `hermes/personal-os-mcp/test_server.py` | **6** | **6** | **0** | `2.253s` |
| **Total Local Tests** | **71** | **71** | **0** | — |

---

## 5. VPS Deployment Results (`65/65 PASS`)

- Staged `exclusions.py`, `test_standalone.py`, and `SKILL.md` to `/root/.hermes/standalone-leadgen/tmp/stage-p310`, verified `3/3` SHA-256 hashes prior to replacement, set `root:root` (`644`), and replaced atomically via `mv -f`.
- **VPS `Python 3.12.3` verification:**
  - `py_compile` (`10` `.py` files): **`PY_COMPILE_OK`**
  - `test_standalone.py`: **`50/50 PASS`** (`8.130s`)
  - `test_inspect_http.py`: **`10/10 PASS`** (`1.285s`)
  - `test_backfill_legacy.py`: **`5/5 PASS`** (`0.167s`)

---

## 6. SHA-256 Verification (Local = Deployed VPS)

| File | Bytes | Mode / Owner | Local SHA-256 = Deployed VPS SHA-256 | Match |
|---|---:|---|---|---|
| `exclusions.py` | 38,225 | `644` / `0:0` | `e3e44484ecf4fadb3d84656142ed920c40d37102fd740916e3719f5e4ff66433` | **YES** |
| `test_standalone.py` | 114,596 | `644` / `0:0` | `62f7e5b5f82298f1a94abcbdf4ce53470d369b8047d16c455b6f66eb98d67a52` | **YES** |
| `SKILL.md` | 12,418 | `644` / `0:0` | `d99a9cac394694126f73171c0af786f8c2416566f3f28d7a1d3c82e4ec50d6d1` (`version: 1.4.1`) | **YES** |

---

## 7. Installed Exclusion Configuration Validation

- **Path:** `/root/.hermes/standalone-leadgen/config/personal_exclusions.json` (`config/` `0o700`, file `0o600`, `uid=0, gid=0`).
- **Rules installed (`3`):**
  - `EX-001` (`business_exclusion`, `company_only_names: ["Jeremiah Abiodun"]`, `required_industry_keywords: ["perfume", "fragrance"]`)
  - `EX-002` (`retainer_client`, `business_names: ["Devorah Women Foundation"]`)
  - `EX-003` (`family_community`, `aliases: ["Mrs Deborah Adeniran"]`)
- **Validation via `ExclusionPolicy.load()`:** **`PASS`** (`3` rules loaded; `8/8` live-config policy checks passed — perfume business excluded, individual `Jeremiah Abiodun` / Software Consulting / observations allowed, `Devorah Women Foundation` excluded, `Mrs Deborah Adeniran` excluded, `Victor Ogunola` allowed).

---

## 8. Controlled One-Shot Run Results (`run_val_v1_4_1_2026-12-29`)

- **Command:** `/root/.local/bin/hermes chat --query-file /root/.hermes/standalone-leadgen/tmp/phase3_10_val_prompt.txt --oneshot -s agency-lead-generation-standalone --in /root/.hermes/standalone-leadgen --max-turns 40 --run-budget 600 --yolo -Q --format text --pass-session-id` (local-only, no `--deliver`).
- **Session ID:** `local-0334472871e28b50a51743d6604e45805317baeab937cd652615e67ee5fb71c2`
- **Start (`Africa/Lagos`):** `2026-12-29T20:39:17+01:00` | **Recorded Run Timestamp (`UTC`):** `2026-12-29T19:41:52Z` (`20:41:52+01:00`)
- **Run ID:** `run_val_v1_4_1_2026-12-29`
- **Overall Status:** **`failed`**
- **Research Status:** **`failed`**
- **Ingestion Status:** **`not_started`** (`reporting_status = 'skipped'`, `markdown_report_status = 'skipped'`)
- **Prospects Discovered / Ingested / Excluded:** `0` ingested (`prospects` remained `47`, `sources` remained `95`, `research_history` remained `47`, `runs` incremented `5 → 6` with the preserved failed run row).
- **Failure Reason Recorded in SQLite (`runs.error_message`):**
  `"Pre-ingestion validation failed: candidate batch contains unverified source URLs and location claims; ingestion not attempted."`
  *(Hermes self-caught unverified directory URLs/location claims in its draft `candidates-v141-val-2026-12-29.json` before ingestion, aborted safely without calling `ingest`, and recorded the failure via `leadgen_cli.py mark-failed`. Per §8/§9, **zero** automatic retry was performed.)*
- **Local Report:** None generated (`report_path = null`, expected when `ingestion_status = 'not_started'`).

---

## 9. Database Integrity and Backup Verification

- **Pre-Deployment Backup:** `/root/.hermes/standalone-leadgen/backups/pre-phase3-10-v141-deployment-20261229-203445/agency_leads-20261229-193446Z.sqlite` (`integrity_check = ok`, `47 / 95 / 47 / 5`).
- **Pre-Validation Backup:** `/root/.hermes/standalone-leadgen/backups/pre-phase3-10-v141-val-20261229-203810/agency_leads-20261229-193810Z.sqlite` (`integrity_check = ok`, `47 / 95 / 47 / 5`).
- **Post-Run Live Database:** `PRAGMA integrity_check = ok`, `journal_mode = wal`, `prospects = 47`, `do_not_contact = 1` on **`47/47`** rows, `0` duplicate overwrites.

---

## 10. Cron and Gateway Status

- **Cron Inventory:** `43` jobs unchanged; `3580d445c8fa` unchanged (`0 9 * * *`, `ayo-chief-of-staff`); `0` new agency crons created.
- **Gateway:** `MainPID=256926`, `ActiveState=active`, `SubState=running` since `Tue 2026-12-15 23:37:32 CET` (**no restart**).
- **Legacy Files:** `agency-prospects.jsonl` (`5fa7d4b7...`), `agency-freelance.jsonl` (`693c0617...`), and `events.db` (`367a7e86...`) unchanged.

---

## 11. Outreach Confirmation

- **Confirmed:** Zero emails, zero WhatsApp messages, zero form submissions, and zero prospect communications were sent.

---

## 12. Remaining Blockers

1. **Completed end-to-end `v1.4.1` unattended run still pending:** Because the single authorized controlled run halted cleanly pre-ingestion (`status = 'failed'`), an authorized fresh one-shot validation (using a new run ID, e.g., `run_val_v1_4_1_2026-12-29_r2` or next date, instructing Hermes to include only `inspect_http.py`-verified `source_urls` and omit unverified directory URLs) is still needed before Stage 4 cron cutover.
2. **Stage 4 Option C1 cron cutover** remains un-authorized until the controlled validation run completes with `overall_status = 'completed'`.

