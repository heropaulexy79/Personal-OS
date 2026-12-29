# Phase 3.11 — Controlled `v1.4.1` Revalidation Report

**Date:** 2026-12-29 (Africa/Lagos, WAT / UTC+1)  
**Target Host:** `ayo-vps` (`vmi3806623`, Ubuntu 24.04.5 LTS, Python 3.12.3, SQLite 3.45.1)  
**Package:** `/root/.hermes/standalone-leadgen/` (`v1.4.1`)  
**Skill:** `/root/.hermes/skills/agency-lead-generation-standalone/SKILL.md` (`v1.4.1`)  
**Run ID:** `run_reval_v1_4_1_2026-12-29`  
**Hermes Session ID:** `local-815570ae393784cf3a90040be98669ad89f19560eadc4adf856822bf6dc24507`

---

## 1. Executive Summary

Phase 3.11 executed **exactly one** controlled, one-shot unattended revalidation run (`run_reval_v1_4_1_2026-12-29`) of the already-deployed `v1.4.1` standalone agency lead-generation package and production `personal_exclusions.json` configuration.

- **Pipeline Completion:** `EXIT_CODE=0` (`2026-12-29T21:01:43+01:00` to `2026-12-29T21:03:40+01:00`, duration `2m13s`).
- **SQLite Run Status:** `status = completed`, `overall_status = completed`, `research_status = succeeded`, `ingestion_status = succeeded`, `markdown_report_status = succeeded`, `reporting_status = succeeded`.
- **Root-Cause Remediation Confirmed:** Every source URL persisted (`9` total across `3` new prospects) is a direct business webpage positively verified by `inspect_http.py`; HTTP 404 routes were excluded from `source_urls` and recorded accurately in `observations`; locations were evidenced directly from visible page text; and `excluded_duplicates` / `rejected_candidates` were formatted as JSON arrays.
- **Non-Blocking Observations:**
  1. `candidates_discovered` was recorded as `5` in the candidate JSON (`1` pre-ingest duplicate + `4` inspected = `3` created + `1` rejected) but persisted as `6` in SQLite `runs` (due to `db.py` funnel-floor calculation).
  2. The `3` newly ingested prospects span `2` sectors (`Dental care` ×2, `Architecture and design` ×1) rather than `3` distinct sectors.

---

## 2. Preflight & Root-Cause Verification

### 2.1 Root Causes of Previous Failed Run (`run_val_v1_4_1_2026-12-29`)
Inspection of `run_val_v1_4_1_2026-12-29` and `/root/.hermes/standalone-leadgen/tmp/candidates-v141-val-2026-12-29.json` confirmed three defects in that prior run:
1. `First Consultant Dental Clinic` and `OAK Chartered Accountants` included unverified `finelib.com` directory URLs from search snippets that were not verified via `inspect_http.py`.
2. `OAK Chartered Accountants` inferred `"Ikeja, Lagos, Nigeria"` from an unverified snippet because `/about`, `/contact`, and `/book` returned HTTP 404.
3. `excluded_duplicates` and `rejected_candidates` were emitted as integers (`0` and `1`) instead of JSON arrays (`[]`).

### 2.2 Pre-Run Environment & Backup
- **Deployed `v1.4.1` Package & Skill:** Verified unchanged via SHA-256 checksums (`exclusions.py`, `db.py`, `reporting.py`, `leadgen_cli.py`, `scoring.py`, `inspect_http.py`, `SKILL.md`).
- **Exclusion Config:** `/root/.hermes/standalone-leadgen/config/personal_exclusions.json` (`SHA-256: a9168e8c68321b31c64b4f54dae9d9d34364b8d3e1b541fc718d624354a82622`, `3` rules: `EX-001`, `EX-002`, `EX-003`) loaded cleanly via `ExclusionPolicy.load()`.
- **Pre-Run Online SQLite Backup:** `/root/.hermes/standalone-leadgen/backups/pre-phase3-11-v141-reval-20261229-210100/agency_leads-20261229-200100Z.sqlite` (`SHA-256: 82c2610a6558e62b762be84d3ee8261dcdb03457fbec1f8343e8115096447f85`, `PRAGMA integrity_check = ok`).
- **Pre-Run Database State:** `prospects = 47`, `sources = 95`, `research_history = 47`, `runs = 6`, `do_not_contact = 1` on `47/47`, `PRAGMA integrity_check = ok`, `journal_mode = wal`.

---

## 3. Revalidation Execution & Funnel Results

- **Command:** `/root/.local/bin/hermes chat --query-file /root/.hermes/standalone-leadgen/tmp/phase3_11_reval_prompt.txt --oneshot -s agency-lead-generation-standalone --in /root/.hermes/standalone-leadgen --max-turns 40 --run-budget 600 --yolo -Q --format text --pass-session-id`
- **Candidate Artifact:** `/root/.hermes/standalone-leadgen/tmp/candidates-v141-reval-2026-12-29.json`
- **Generated Report:** `/root/.hermes/standalone-leadgen/reports/agency-leadgen-2026-12-29-run_reval_v1_4_1_2026-12.md`

### 3.1 Funnel Accounting (`run_reval_v1_4_1_2026-12-29`)

| Metric | Input JSON | Persisted SQLite `runs` |
|---|---:|---:|
| `candidates_discovered` | 5 | 6 |
| `candidates_inspected` | 4 | 4 |
| `duplicates_excluded` | 1 (`Studio Contra` — existing normalized domain) | 1 (`pre_ingest: 1`, `in_ingest: 0`) |
| `new_count` | 3 | 3 |
| `updated_count` | 0 | 0 |
| `qualified_count` | 0 | 0 |
| `review_count` | 0 | 0 |
| `rejected_count` | 1 (`UrbanCuisine` — zero visible text on inspected pages) | 1 |

### 3.2 Newly Persisted Prospects

| ID | Company | Industry | Location | Score | Confidence | Status | DNC | Sources |
|---|---|---|---|---:|---|---|---:|---:|
| `prs_e64b6b9cf338bc17280b` | Aire Dental Clinic | Dental care | Lekki and Surulere, Lagos | 37/100 | `high` | `new` | `1` | 3 |
| `prs_98c0a0442d3df62ce011` | CARVE Atelier | Architecture and design | Yaba, Lagos, Nigeria | 35/100 | `high` | `new` | `1` | 3 |
| `prs_04b60ae7afcc12da6703` | Schubbs Dental Clinic | Dental care | Lagos, Nigeria | 35/100 | `high` | `new` | `1` | 3 |

---

## 4. Post-Run Database & Boundary Verification

### 4.1 Database Integrity & Historical Preservation
- `PRAGMA integrity_check`: `ok` (`journal_mode = wal`)
- **Post-Run Counts:** `prospects = 50` (+3), `sources = 104` (+9), `research_history = 50` (+3), `runs = 7` (+1)
- **Do-Not-Contact Invariant:** `do_not_contact = 1` on `50/50` prospects (`dnc_not_1 = 0`).
- **Previous Failed Run Preserved:** `run_val_v1_4_1_2026-12-29` remains untouched (`status = failed`, `overall_status = failed`, `research_status = failed`, `ingestion_status = not_started`).

### 4.2 Unchanged Files & Operational Boundaries
All deployed `v1.4.1` Python files, `SKILL.md`, `personal_exclusions.json`, and legacy data files retained identical SHA-256 checksums:
- `exclusions.py`: `e3e44484ecf4fadb3d84656142ed920c40d37102fd740916e3719f5e4ff66433`
- `db.py`: `d7ab017fa6c11d5cdd2f7aed0b39819ffa88b64ff609daa89a5c40623e91198a`
- `reporting.py`: `b35a3cdf8d957453beaccc11524a09c5605cce72de30c0ee0b90123cb565c0e2`
- `leadgen_cli.py`: `b3f3e768b0262297f6761bae038d39696cb5e1ee3850cc6cb27ba8abaef93565`
- `scoring.py`: `fe2a903b36c44019b5e84204f66fbc7abd7e1a42d64308646d01a0f5367e572d`
- `inspect_http.py`: `d86fd4efbbb407e18514debf510267129d5153044b353b8e6bfa9a760d8e0075`
- `SKILL.md`: `d99a9cac394694126f73171c0af786f8c2416566f3f28d7a1d3c82e4ec50d6d1`
- `personal_exclusions.json`: `a9168e8c68321b31c64b4f54dae9d9d34364b8d3e1b541fc718d624354a82622`
- `/root/.hermes/agency-prospects.jsonl`: `5fa7d4b7af5c6f9054b1ccf1c6cb0585a22393ab0b1449d9eaefd76634377c81`
- `/root/.hermes/agency-freelance.jsonl`: `693c0617676ae2d666e6364f267c2b6336f8d1ea2c99c16df51e82a8ca8634cc`
- `/root/.hermes/prospect-monitor/events.db`: `367a7e864a28df533df2d3ae898a573df27eb9f0770fce048be6eb0fd975431d`

- **Cron Jobs:** `43` jobs unchanged (`3580d445c8fa` unchanged).
- **Gateway:** `hermes-gateway.service` remained `active / running` (`MainPID=256926`, no restart).
- **Outbound Messages:** Zero outbound emails, WhatsApp messages, SMS, or form submissions sent (`/root/.hermes/deliveries.db` not present; `--oneshot` text session with zero outreach).

---

**Outcome:** `PASS`

