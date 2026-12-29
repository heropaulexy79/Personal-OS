# Standalone Hermes Agency Lead-Generation — VPS Deployment & Verification Report

**Date:** 2026-12-29  
**VPS SSH Alias:** `ayo-vps`  
**Deployment Destination:** `/root/.hermes/standalone-leadgen/`  
**Skill Destination:** `/root/.hermes/skills/agency-lead-generation-standalone/SKILL.md`  
**Overall Status:** **DEPLOYED & MANUALLY VERIFIED** (scheduled automation NOT activated)

---

## 1. Deployment Status

All authorised directories and files were deployed cleanly on `ayo-vps` with **zero** pre-existing file conflicts:

- `/root/.hermes/standalone-leadgen/` (`chmod 700`)
- `/root/.hermes/standalone-leadgen/data/` (`chmod 700`)
- `/root/.hermes/standalone-leadgen/backups/` (`chmod 700`)
- `/root/.hermes/standalone-leadgen/reports/`
- `/root/.hermes/standalone-leadgen/tmp/`
- `/root/.hermes/skills/agency-lead-generation-standalone/`

---

## 2. Files Transferred & SHA-256 Checksum Verification (6/6 Match)

| File | VPS Path | Size | SHA-256 (Local = VPS) | Status |
|---|---|---:|---|---|
| `scoring.py` | `/root/.hermes/standalone-leadgen/scoring.py` | `5.7K` | `582318e8bc8542cf1976ab92c5f832df128a65db06b8d755ef2648b640f801fa` | MATCH |
| `db.py` | `/root/.hermes/standalone-leadgen/db.py` | `34K` | `e910e52c5496f92f70315e8db53d5d4acc086c4ccc0253cb587d49226838609a` | MATCH |
| `reporting.py` | `/root/.hermes/standalone-leadgen/reporting.py` | `6.1K` | `3e488ad5988f9abcca74f1ea1bb5b4496abd9592769b48cc8e3457eb293ae4a6` | MATCH |
| `leadgen_cli.py` | `/root/.hermes/standalone-leadgen/leadgen_cli.py` | `8.9K` | `d0ca73f260ddca0d2638c6276ac8f78ea8a636555853e95e57b31e9895f1f628` | MATCH |
| `test_standalone.py` | `/root/.hermes/standalone-leadgen/test_standalone.py` | `14K` | `3b9ab8f2af2c30afa00b36cd33be8e9d0f64ef811e9e6739a6037e50477fd9e9` | MATCH |
| `SKILL.md` | `/root/.hermes/skills/agency-lead-generation-standalone/SKILL.md` | `4.0K` | `f49bc2c61f559eb15af5aefbf07888537b6f3779ee015a0a25e97f82980f3297` | MATCH |

---

## 3. VPS Runtime Versions

- **System Python:** `Python 3.12.3`
- **SQLite:** `3.45.1`
- **Hermes Agent:** `v1.0.4` (`2026.9.24`, stable, bundled Python `3.14.9`)

---

## 4. VPS Test Suite Results

Command executed: `python3 /root/.hermes/standalone-leadgen/test_standalone.py`

- **Result:** **9/9 passed (`0.936s`, exit code `0`)**
  - `test_01_database_creation_and_persistence` — OK
  - `test_02_non_destructive_update_and_research_history` — OK
  - `test_03_duplicate_detection_does_not_merge_merely_similar_names` — OK
  - `test_04_qualification_scoring_and_confidence_capping` — OK
  - `test_05_invalid_source_urls_dropped_and_recorded` — OK
  - `test_06_outreach_draft_price_and_timeline_warning` — OK
  - `test_07_backup_and_restore_integrity` — OK
  - `test_08_repeated_cli_ingest_idempotency_and_zero_lead_report` — OK
  - `test_09_no_network_or_outreach_code_in_standalone_modules` — OK

---

## 5. Database Initialisation & Integrity Verification

- **Database path:** `/root/.hermes/standalone-leadgen/data/agency_leads.sqlite` (`60K` after manual run)
- **`PRAGMA integrity_check`:** `ok`
- **`PRAGMA journal_mode`:** `wal`
- **`PRAGMA foreign_keys`:** `1` (enabled per connection)
- **Tables created:** `['prospects', 'research_history', 'runs', 'sources']`
- **Initial count right after `init`:** `0` prospects (zero synthetic rows ever inserted into production DB)

---

## 6. Backup & Restore Verification (Isolated Temporary DB)

Executed inside a disposable `/tmp/leadgen_bkp_verify.*` directory (deleted immediately after verification):

- Duplicate check matched `normalized_domain` (`Temp Verify Co`).
- Online backup created with SHA-256 manifest: `sha256sum -c` returned **`OK`**.
- Restore succeeded with `integrity: ok` (`restored_prospects: 1`, `history: 1`), creating `.pre-restore.bak` safety copy.
- Production database confirmed still empty (`prod_prospects_still_zero: 0`) before the genuine research test.

---

## 7. Hermes Skill Discovery & Execution Status

- **Discovery check:** `/root/.local/bin/hermes skills list` automatically discovered **`agency-lead-generation-standalone`** as **`local | local | enabled`**.
- **Restart / config edit required:** **NO** — no gateway restart or `config.yaml` modification was needed or performed.
- **CLI invocation:** Ayo can execute `/root/.hermes/standalone-leadgen/leadgen_cli.py` directly via its standard shell tool.

---

## 8. Manual End-to-End Research-to-Report Results

Executed with **2 genuine Lagos businesses** verified via live read-only HTTP fetches on `2026-12-29` (`4` HTTP `200` source URLs, dedupe checked against SQLite before insert):

| # | Business | Website | Location | Score | Confidence | Status | DNC |
|---:|---|---|---|---:|---|---|---|
| 1 | **Dentline Clinic** | `https://www.dentlineclinic.com/` | Ikeja & Gbagada, Lagos, Nigeria | `68/100` | `high` | `qualified` | `1` (restricted) |
| 2 | **Fav Fare The Clinic** | `https://www.favfare.com.ng/` | Lekki-Ajah, Lagos, Nigeria | `58/100` | `medium` | `review` | `1` (restricted) |

### Live-Verified Evidence Summary
- **Dentline Clinic:**
  - `https://www.dentlineclinic.com/` (HTTP `200`): `0` HTML `<form>` elements.
  - `https://www.dentlineclinic.com/contact` (HTTP `200`): `0` HTML `<form>` elements, two branch WhatsApp links (`wa.me/2349155588050`, `wa.me/2349155588070`), public email `info@dentlineclinic.com`.
  - `/book` returned HTTP `404`.
- **Fav Fare The Clinic:**
  - `https://www.favfare.com.ng/` (HTTP `200`): `0` HTML `<form>` elements, WhatsApp link `wa.me/2349169438645`, public Gmail `Favfareclinic@gmail.com`.
  - `https://www.favfare.com.ng/contact` (HTTP `200`): `1` HTML `<form>` element, same WhatsApp link and Gmail address.
  - `/appointments` returned HTTP `404`.

### Final SQLite Totals
- `run_id`: `run_2026-12-29_a8278c2488a2f569` (`status: completed`)
- `total_prospects`: **`2`** (`qualified: 1`, `review: 1`)
- `source_rows`: **`4`**
- `research_history_rows`: **`2`**
- `runs_count`: **`1`**

---

## 9. Generated Report Path

- `/root/.hermes/standalone-leadgen/reports/agency-leadgen-2026-12-29.md` (`5.2K`)
- Contains full score breakdowns, verified facts, observations, unverified cautions, missing info, source URLs, limitations, and draft-only outreach explicitly marked **`OWNER APPROVAL REQUIRED — NOT SENT`**.

---

## 10. Strict Restriction Confirmations (Live Verified)

| Restriction | Status | Evidence |
|---|---|---|
| Cron job `3580d445c8fa` untouched | **CONFIRMED** | Still `Ayo — daily agency prospects`, `0 9 * * *`, `enabled: True` |
| Watch job `01e34f294da5` untouched | **CONFIRMED** | Still `every 2m`, `enabled: True` |
| Watch job `028ea0bae9ec` untouched | **CONFIRMED** | Still `every 2m`, `enabled: True` |
| Existing JSONL prospect files untouched | **CONFIRMED** | `agency-prospects.jsonl` (`11K`, `Dec 29 09:16`), `agency-freelance.jsonl` (`7.8K`, `Dec 29 09:16`) |
| `events.db` untouched | **CONFIRMED** | `12K`, `Dec 26 10:20` |
| `ayo-chief-of-staff` skill untouched | **CONFIRMED** | Not modified |
| Personal OS / MCP / Firebase / Vercel untouched | **CONFIRMED** | Zero changes |
| External outreach (email/WhatsApp/forms) | **CONFIRMED** | Zero sent |
| Gateway restart performed | **CONFIRMED** | None needed / none performed |
| 09:00 WAT standalone cron activated | **CONFIRMED** | NOT activated |

---

## 11. Pending Items & Limitations

- **Schedule switchover pending owner decision:** Existing active cron job **`3580d445c8fa`** still runs at `0 9 * * *` `Africa/Lagos`. When ready to switch, update or disable `3580d445c8fa` rather than running two duplicate 09:00 WAT jobs.
- **Static HTTP verification:** Live checks used static HTTP fetches (no headless browser JS execution), so JS-only booking widgets may not be detected — noted inside the generated report.
- **Autonomous Hermes run not triggered:** Step 8 used live web search + read-only VPS HTTP verification + `leadgen_cli.py` rather than triggering an autonomous live Hermes chat turn.
- **Automated backup schedule:** Not enabled yet; can be added once standalone scheduling is approved.

