# Phase 3.3.2 — Controlled VPS Deployment & Verification Report

**Date:** 2026-12-29  
**Environment:** Local repository (`c:\Users\HP\OneDrive\Documents\Personal-OS`) → `ayo-vps` (`Python 3.12.3`, `sqlite3 3.45.1`)  
**Skill Transition:** `agency-lead-generation-standalone` `v1.2.0` → **`v1.3.0`**  
**Deployment Window (`Africa/Lagos`):** `2026-12-29T17:54:12+01:00` → `2026-12-29T17:54:13+01:00`  
**Final Deployment Status:** **PASS**  
**Phase 3.4 / Production Cutover / Unattended Run:** **NOT AUTHORIZED / NOT PERFORMED**

---

## 1. Executive Summary

All **five** authorized Phase 3.3.1 files (`scoring.py`, `db.py`, `reporting.py`, `test_standalone.py`, and `SKILL.md` `v1.3.0`) were verified locally, staged to a temporary VPS directory, SHA-256-verified **prior** to replacement, atomically moved into place behind a fresh verified backup, and tested under VPS Python `3.12.3`. All **`39/39`** Python tests passed (`10` HTTP inspection + `24` standalone + `5` backfill), `py_compile` succeeded across all `9` standalone `.py` modules, the SQLite database (`47`/`95`/`47`/`5`, `integrity_check: ok`) remained byte-for-byte unchanged in counts and restrictions, all `3` legacy file hashes matched, all `43` cron jobs remained untouched, and `hermes-gateway.service` was not restarted.

---

## 2. Pre-Deployment Baseline

- **Local hash verification:** `5/5` authorized source files matched `docs/STANDALONE_HERMES_PHASE_3_3_1_SCHEMA_POLISH_REPORT.md` identically.
- **VPS runtime:** `Python 3.12.3`, `sqlite3 3.45.1`, existing skill `v1.2.0` (`enabled`), `/root/.hermes/standalone-leadgen/SKILL.md` did not exist (`SKILL_IN_PKG_EXISTS=NO`; active skill path is `/root/.hermes/skills/agency-lead-generation-standalone/SKILL.md`).
- **Pre-deployment destination hashes (all mode `644`):**
  - `scoring.py`: `a39549cd2d42cf4bf0351e276ebdf0c590d667527b41ec7bdfdf574004eda329` (`11,969` B)
  - `db.py`: `544bdb3602c7d25d922b445894e30d1e4e3a556287db55cb8133b15e0ab52528` (`52,264` B)
  - `reporting.py`: `9a1f737efd930751b1fa0da5bac14baa42723c624f37d4c3ceb939f59425fe0e` (`14,100` B)
  - `test_standalone.py`: `0b9b53642dadff1b49991a01adae27926151478384fde054e9984d41276dd548` (`41,678` B)
  - `SKILL.md`: `672cb115a7b3bd79c67a8b29dd83df86c902f84217a7bfd3a229738529045b6a` (`8,072` B)

---

## 3. Backup Location & Verification Evidence

- **Bundle Path:** `/root/.hermes/standalone-leadgen/backups/pre-phase3-3-2-deployment-20261229-175024` (`0o700`, `files/` `0o700`)
- **Timestamp (`Africa/Lagos`):** `20261229-175024`
- **SQLite Online Backup:** `agency_leads-20261229-165024Z.sqlite` (`188,416` B, SHA-256 `13e244c150fcb5d745594fad51e4bf9ba5a5330bf78e08c8f32f4e985d976d40`, `integrity_check: ok`, sidecar `.sha256` matched)
- **Backed-up artifacts (`9` files verified in `manifest.json`):** SQLite + `-wal`/`-shm`/`.sha256` + all `5` previous destination files under `files/` (`verification: PASS`, `live_db_summary == backup_db_summary`).
- All earlier backup bundles preserved untouched.

---

## 4. Five Deployed Files & Expected vs. Actual Hashes

Staged to `/root/.hermes/standalone-leadgen/tmp/stage-p332`, verified with `sha256sum -c -` (**5/5 OK**), replaced atomically via `mv -f`, staging directory removed:

| File | Destination | Mode | Bytes | Expected = Actual VPS SHA-256 | Result |
|---|---|---:|---:|---|---|
| `scoring.py` | `/root/.hermes/standalone-leadgen/scoring.py` | `644` | 19,194 | `fe2a903b36c44019b5e84204f66fbc7abd7e1a42d64308646d01a0f5367e572d` | **MATCH** |
| `db.py` | `/root/.hermes/standalone-leadgen/db.py` | `644` | 52,121 | `584dd7aa56fd1b24c57b345fc1c365c0072a73a584f6c2df9594e76e4f220b08` | **MATCH** |
| `reporting.py` | `/root/.hermes/standalone-leadgen/reporting.py` | `644` | 14,504 | `7e20e37e4329a28454e836d62982dff508e12131c8f970cf6e533beacd1bc019` | **MATCH** |
| `test_standalone.py` | `/root/.hermes/standalone-leadgen/test_standalone.py` | `644` | 51,038 | `b7cb2747f052f98eef1486d3b006827d68ca22bd26075f3ce1678b2b32d637fb` | **MATCH** |
| `SKILL.md` | `/root/.hermes/skills/agency-lead-generation-standalone/SKILL.md` | `644` | 10,747 | `6840bdce171b94df38ac33a8a4ecf92d1fcc55945dd8cc88ce31d3bbe9aa2515` | **MATCH** |

No other files were transferred or modified.

---

## 5. Deployment Timestamps & Installed Skill Verification

- **Stage verify & atomic replace start:** `2026-12-29T17:54:12+01:00`
- **Atomic replace end:** `2026-12-29T17:54:13+01:00`
- **Installed skill check:** `agency-lead-generation-standalone` reports **`version: 1.3.0`**, `cron_active: false`, and **`enabled`** in `hermes skills list`.
- Verified `SKILL.md` `v1.3.0` documents: canonical prospect JSON contract, `sector → industry` alias rule, unknown-field warnings, qualification gate, explicit status handling, DNC enforcement, accurate reporting, and no fabricated contacts/summaries. Skill was **not** executed.

---

## 6. Python Compilation & VPS Test Results (`Python 3.12.3`)

| Check | Scope | Result | Duration | Exit Code |
|---|---|---|---:|---:|
| `py_compile` | All `9` `.py` modules in `/root/.hermes/standalone-leadgen/` | **`PY_COMPILE_OK`** | — | `0` |
| `test_inspect_http.py` | Loopback HTTP fixture (`10` tests) | **10/10 PASS** | `1.291s` | `0` |
| `test_standalone.py` | Isolated temp SQLite fixtures (`24` tests, incl. `test_22`–`test_24`) | **24/24 PASS** | `2.679s` | `0` |
| `test_backfill_legacy.py` | Isolated temp SQLite fixtures (`5` tests) | **5/5 PASS** | `0.364s` | `0` |
| **Total Python Tests** | **All standalone suites** | **39/39 PASS** | **`4.334s`** | **`0`** |

Zero tests touched the live operational database. Zero dependencies were installed.

---

## 7. Database Before / After Comparison

| Metric | Before Deployment | After Deployment & Testing | Match |
|---|---|---|---|
| `PRAGMA integrity_check` | `ok` | `ok` | **YES** |
| `journal_mode` | `wal` | `wal` | **YES** |
| `prospects` | `47` | `47` | **YES** |
| `sources` | `95` | `95` | **YES** |
| `research_history` | `47` | `47` | **YES** |
| `runs` | `5` | `5` | **YES** |
| `by_status` | `new: 37, qualified: 2, review: 8` | `new: 37, qualified: 2, review: 8` | **YES** |
| `by_confidence` | `high: 1, low: 36, medium: 10` | `high: 1, low: 36, medium: 10` | **YES** |
| `do_not_contact = 1` | `47` | `47` | **YES** |
| `legacy_backfill_restricted` | `36` | `36` | **YES** |
| Duplicate `normalized_domain` / `external_ref` | `0` / `0` | `0` / `0` | **YES** |

Zero schema migrations, record updates, or reclassifications occurred.

---

## 8. Cron, Gateway, Legacy Files & Outreach Verification

| Boundary | Pre-Deployment | Post-Deployment | Verified |
|---|---|---|---|
| Total cron jobs | `43` | `43` | **UNCHANGED** |
| Job `3580d445c8fa` | `name: "Ayo — daily agency prospects"`, `skill: "ayo-chief-of-staff"`, `0 9 * * *` `Africa/Lagos`, `enabled: true`, `next_run_at: 2026-12-30T09:00:00+01:00` | Identical | **UNCHANGED** |
| `hermes-gateway.service` | `MainPID=256926`, `ActiveState=active`, `SubState=running`, `ActiveEnterTimestamp=Tue 2026-12-15 23:37:32 CET` | Identical | **NO RESTART** |
| `agency-prospects.jsonl` | `5fa7d4b7af5c6f9054b1ccf1c6cb0585a22393ab0b1449d9eaefd76634377c81` | Identical | **UNCHANGED** |
| `agency-freelance.jsonl` | `693c0617676ae2d666e6364f267c2b6336f8d1ea2c99c16df51e82a8ca8634cc` | Identical | **UNCHANGED** |
| `prospect-monitor/events.db` | `367a7e864a28df533df2d3ae898a573df27eb9f0770fce048be6eb0fd975431d` | Identical | **UNCHANGED** |
| Unattended run / outreach / Personal OS | None | None | **CONFIRMED** |

---

## 9. Deviations, Final Status & Recommended Next Step

- **Minor transfer retry (zero impact):** Initial single-command staging attempt failed cleanly inside `eval` before extracting any bytes (`exit 2`, zero destination files touched); split cleanly into staged `tar.gz` extraction followed by `sha256sum -c -` + atomic `mv -f` (all `5/5` passed).
- **Clarification note on job `3580d445c8fa` naming:** The prompt noted job name `ayo-chief-of-staff`; in `jobs.json`, `name` is `"Ayo — daily agency prospects"` and `skill` is `"ayo-chief-of-staff"` (consistent with all prior audits).
- **Final deployment status:** **`PASS`**.
- **Recommended next step:** Proceed to Phase 3.4 planning (in-place cutover design for `3580d445c8fa` with `context_from: []`, explicit personal exclusion list, and separate freelance cron decision per Option A) whenever you authorize it.

**Stopped here as instructed. Waiting for explicit user approval.**

