# Phase 2.2 â€” Deploy and Validate Standalone Hermes Lead-Generation Hardening Report

**Date:** 2026-12-29  
**Target VPS:** `ayo-vps` (Ubuntu, Python `3.12.3`)  
**Repository Baseline:** `master` @ `869e6c3e8bbb77980a19f0ca66b20fb58d549fb7`  
**Result:** **PASS** â€” Controlled deployment succeeded, `15/15` VPS tests passed, and a fresh one-shot autonomous Hermes run completed (`EXIT_CODE=0`) with strict Phase 2.1 evidence hardening and run-isolated reporting.

---

## Status Summary

| Stage | Status | Evidence |
|---|---|---|
| Pre-deployment audit | **PASS** | All 6 local files matched Phase 2.1 report; all 6 VPS files matched pre-2.1 baseline; DB integrity `ok` (`5` prospects) |
| Deployment of 6 files | **PASS** | `6/6` deployed SHA-256 checksums matched local files byte-for-byte; `leadgen_cli.py` mode `700` preserved |
| VPS verification (`Python 3.12.3`) | **PASS** | `py_compile` OK; `15/15` tests passed in `1.463s`; original DB counts & historical reports unchanged; skill `enabled` |
| Fresh autonomous Hermes run | **PASS** | One-shot session exited `0` in `228s`; `3` new diverse Lagos prospects ingested with `--require-research-complete` |
| Post-run integrity & isolation | **PASS** | DB integrity `ok` (`8` prospects); `2` historical reports & `3` legacy files unchanged; `run_id` reports deterministically identical (`6dc7b015...`) |
| External outreach / scheduling / Personal OS | **UNTOUCHED** | Zero outreach sent; `43` cron definitions intact; gateway not restarted; Personal OS/Firebase/Vercel/MCP untouched |

---

## 1. Pre-Deployment Checksums (VPS Pre-2.1 Baseline)

| File | Destination Path | Pre-2.1 VPS SHA-256 |
|---|---|---|
| `scoring.py` | `/root/.hermes/standalone-leadgen/scoring.py` | `582318e8bc8542cf1976ab92c5f832df128a65db06b8d755ef2648b640f801fa` |
| `db.py` | `/root/.hermes/standalone-leadgen/db.py` | `e910e52c5496f92f70315e8db53d5d4acc086c4ccc0253cb587d49226838609a` |
| `reporting.py` | `/root/.hermes/standalone-leadgen/reporting.py` | `3e488ad5988f9abcca74f1ea1bb5b4496abd9592769b48cc8e3457eb293ae4a6` |
| `leadgen_cli.py` | `/root/.hermes/standalone-leadgen/leadgen_cli.py` | `d0ca73f260ddca0d2638c6276ac8f78ea8a636555853e95e57b31e9895f1f628` |
| `test_standalone.py` | `/root/.hermes/standalone-leadgen/test_standalone.py` | `3b9ab8f2af2c30afa00b36cd33be8e9d0f64ef811e9e6739a6037e50477fd9e9` |
| `SKILL.md` | `/root/.hermes/skills/agency-lead-generation-standalone/SKILL.md` | `f49bc2c61f559eb15af5aefbf07888537b6f3779ee015a0a25e97f82980f3297` |

No unexpected drift or file conflicts were present.

---

## 2. Deployed File Checksums (Local = VPS Verified)

Only the six authorized files were transferred via `scp` (`chmod 700` preserved on `leadgen_cli.py`):

| File | Local & Deployed VPS SHA-256 | Match |
|---|---|---|
| `scoring.py` | `2b8cd9d20a4b08b1997dfde9c69b3377045dd94b23ed0a2c3f1e45c361ae43f8` | **YES** |
| `db.py` | `52811e89b68cade074f8c6c7724d39163fded4edeab18387b428c86f12e2b0ce` | **YES** |
| `reporting.py` | `3cc46a0458c80e15d2b98b41ffc2c67dd5903fbfde030a903a9eed7122ad422a` | **YES** |
| `leadgen_cli.py` | `edb0e44291662ddc349bf4728582fbb998fbc403a4cad44376cd57d9afbbd3d0` | **YES** |
| `test_standalone.py` | `3b554f8ebc3326f155eaf3ea85567392ba673f1c4ab76f47f5d8b6c8ccd194de` | **YES** |
| `SKILL.md` | `1a4cec30ab4e582894a5649031fdf0f529e905a180ac092d3819503951fc8782` | **YES** |

A post-run audit confirmed all six files remained unchanged after the Hermes session completed.

---

## 3. VPS Verification Test Results

Executed under `/usr/bin/python3` (**Python `3.12.3`**) before launching Hermes:

- `python3 -m py_compile` on all 5 Python files: **`PY_COMPILE_OK`** (exit `0`).
- `python3 /root/.hermes/standalone-leadgen/test_standalone.py`: **`Ran 15 tests in 1.463s â€” OK`** (`test_01` through `test_15`, including all 6 Phase 2.1 regression tests).
- SQLite `PRAGMA integrity_check`: **`ok`** (`journal_mode: wal`).
- Original `5` prospects (`2 qualified`, `3 review`), `11` sources, `5` research history rows, and `2` runs verified intact.
- Both historical reports matched their exact pre-deployment SHA-256 checksums.
- `hermes skills list` confirmed `agency-lead-generation-standalone` remained **`local | local | enabled`** without restarting the gateway.

---

## 4. Database Counts Before and After

Database: `/root/.hermes/standalone-leadgen/data/agency_leads.sqlite`

| Metric | Before Deployment | After Deployment + Verification | After Autonomous Run (Phase 2.2) |
|---|---:|---:|---:|
| `PRAGMA integrity_check` | `ok` | `ok` | `ok` |
| Total prospects | `5` | `5` | **`8`** |
| Status: `qualified` (â‰¥ 60) | `2` | `2` | `2` |
| Status: `review` (45â€“59) | `3` | `3` | **`5`** |
| Status: `new` (< 45) | `0` | `0` | **`1`** |
| `sources` rows | `11` | `11` | **`20`** |
| `research_history` rows | `5` | `5` | **`8`** |
| `runs` rows | `2` | `2` | **`3`** |

All 5 pre-existing prospects (`Dentline Clinic`, `Ekesons Parcel Service Limited`, `FC&I Nigeria Limited`, `Fav Fare The Clinic`, `Eventful Nigeria Limited`) retained their exact original scores, confidence ratings, statuses, `do_not_contact = 1` flags, and `last_run_id` values.

---

## 5. Hermes Session ID & Execution Method

- **Method:** Fresh one-shot CLI invocation using the installed `agency-lead-generation-standalone` skill (no gateway restart, no cron change):
  ```bash
  /root/.local/bin/hermes chat \
    --query-file /root/.hermes/standalone-leadgen/tmp/phase2_2_prompt.txt \
    --oneshot \
    -s agency-lead-generation-standalone \
    --in /root/.hermes/standalone-leadgen \
    --max-turns 40 \
    --run-budget 600 \
    --yolo \
    -Q \
    --format text
  ```
- **Session ID:** `local-2d663342d4fb8f9a0cd31c581dc8854b06d32f4fd14b2ebf6ed8f76034f93f64`
- **Start (UTC):** `2026-12-29T12:14:10Z`
- **End (UTC):** `2026-12-29T12:17:58Z`
- **Elapsed:** `228s` (`3m48s`)
- **Exit Code:** `0`
- **Batch File:** `/root/.hermes/standalone-leadgen/tmp/candidates-phase2_2-2026-12-29.json` (`research_completed: true`, `3` prospects, `dnc_values: [true, true, true]`, `5` limitations)
- **Diagnostic Output Files:** `/root/.hermes/standalone-leadgen/tmp/phase2_2_hermes_stdout.txt`, `/root/.hermes/standalone-leadgen/tmp/phase2_2_hermes_stderr.txt`
- **Recorded Run ID:** `run_2026-12-29_2b1dce3984f3d18b`

*(Note: This was genuinely executed autonomously by Hermes â€” not run manually.)*

---

## 6. Businesses Researched, Duplicates Excluded & New Prospects Saved

- **Businesses discovered via web search:** `4` (`Metro Property Management Limited`, `L'ECOLE Consulting`, `Haven Lagos`, `Silverbird Properties`)
- **Excluded pre-ingest due to unverified site:** `1` (`Silverbird Properties` â€” homepage stated the site was being upgraded; no accessible HTML details verified)
- **Existing duplicate checked & excluded pre-ingest:** `1` (`Dentline Clinic`)
- **Preliminary names checked & excluded without qualification:** `3` (`Greenpeg`, `Impact Training and Management Consulting`, `Aicetec`)
- **New prospects ingested & created:** **`3`** (`0` qualified, `2` review, `1` new, `0` rejected, `0` updated)
- **DB `runs` table counters for `run_2026-12-29_2b1dce3984f3d18b`:** `discovered_count=3`, `verified_count=3`, `new_count=3`, `updated_count=0`, `duplicate_count=0`, `qualified_count=0`, `rejected_count=0` *(pre-ingest exclusions were documented in `limitations` before calling `ingest`, per Steps 2â€“3 of the 11-step sequence)*

### New Prospects Created

| # | Company | Sector | Location | Website | Score (`Opp / Gap / Com / Evid / Acc`) | Confidence | Status | DNC |
|---:|---|---|---|---|---|---|---|---|
| 1 | **Metro Property Management Limited** | Property management | Lekki, Lagos | `https://metropml.com/` | **`47/100`** (`16 / 5 / 12 / 3 / 11`) | `medium` | `review` | `1` (restricted) |
| 2 | **L'ECOLE Consulting** | Corporate training & consulting | Ikoyi, Lagos | `https://lecoleconsulting.com/` | **`45/100`** (`15 / 4 / 12 / 3 / 11`) | `medium` | `review` | `1` (restricted) |
| 3 | **Haven Lagos** | Hospitality, restaurant & spa | Yaba, Lagos | `https://www.havenlagos.com/` | **`44/100`** (`15 / 3 / 12 / 3 / 11`) | `medium` | `new` | `1` (restricted) |

### Tested URLs & Recorded HTTP Outcomes

- **Metro Property Management Limited:** `/` (`200`), `/about` (`301 â†’ /about/ â†’ 200`), `/services` (`301 â†’ /services/ â†’ 200`), `/contact` (`301 â†’ /contact/ â†’ 200`), `/book` (`404`)
- **L'ECOLE Consulting:** `/` (`200`), `/about` (`200`), `/services` (`404`), `/contact` (`200`), `/book` (`404`)
- **Haven Lagos:** `/` (`200`), `/about` (`307 â†’ / â†’ 200`), `/services` (`404`), `/contact` (`200`), `/book` (`200`)

---

## 7. Run-Specific Report Paths & Checksums

| Report Type | Path | Size (bytes) | SHA-256 |
|---|---|---:|---|
| `ingest` report | `/root/.hermes/standalone-leadgen/reports/agency-leadgen-2026-12-29-2b1dce3984f3.md` | `8,665` | `6dc7b0158fe6bf41ba9bc3293fa408869f8150737cb0202d4c20c7666fbac735` |
| `report --run-id` verification copy | `/root/.hermes/standalone-leadgen/reports/agency-leadgen-2026-12-29-2b1dce3984f3-v2.md` | `8,665` | `6dc7b0158fe6bf41ba9bc3293fa408869f8150737cb0202d4c20c7666fbac735` |

- Both files are **byte-for-byte identical**, confirming deterministic regeneration by `--run-id`.
- Neither file overwrote any earlier report.
- Neither file includes any of the 5 pre-existing prospects in the created, updated, or sources sections. (`Dentline Clinic` appears strictly inside `## Research Limitations & Notes` as an explicitly excluded duplicate.)

---

## 8. Evidence-Quality Observations

Clear improvement compared to the pre-hardening Phase 2 autonomous run:

1. **Zero HTML-comment or hidden-markup defects cited:** None of the 3 new prospects triggered comment/hidden-markup warnings in `unverified_json`.
2. **Accurate HTTP & redirect logging:** Redirect chains (`301`, `307`) and `404` responses were recorded verbatim with the exact tested URLs.
3. **No false defect extrapolation from `404`s or static HTML:** Hermes explicitly noted that a `404` on a guessed route (`/book`, `/services`) does not prove the business lacks that service or feature.
4. **Restrained, honest scoring:** Digital presence gaps scored `3â€“5/25` and evidence of need scored `3/15` because no operational defect or buying intent was verified via plain HTTP â€” avoiding the inflated scores seen before Phase 2.1.
5. **Strict fact/observation/unverified separation:** Self-reported website text, discovery hypotheses, missing information, and browser-unverified JS flows were cleanly separated.
6. **Safe defaults:** Every new prospect has `do_not_contact: true` (`1` in SQLite), and every outreach draft carries `OWNER APPROVAL REQUIRED` with zero pricing, timelines, or guarantees.

---

## 9. Confirmation That All Cron Jobs Remain Unchanged

- Total cron jobs in `/root/.hermes/cron/jobs.json`: **`43`** (no jobs added, removed, paused, enabled, or rescheduled).
- Key watched jobs verified:
  - `3580d445c8fa` (`Ayo â€” daily agency prospects`): `enabled: true`, `0 9 * * *` `Africa/Lagos`, `last_run_at: 2026-12-29T09:05:12.292223+01:00`, `next_run_at: 2026-12-30T09:00:00+01:00`
  - `01e34f294da5` (`Rigga Lagos and Ronniespecials â€” inbound WhatsApp alerts only`): `enabled: true`, `every 2m` `Africa/Lagos`, `last_run_at: 2026-12-29T13:20:49.508700+01:00`, `next_run_at: 2026-12-29T13:25:43.646187+01:00`
  - `028ea0bae9ec` (`Private WhatsApp prospect triage â€¢ no outbound replies`): `enabled: true`, `every 2m`, `last_run_at: 2026-12-29T13:20:49.363422+01:00`, `next_run_at: 2026-12-29T13:25:43.671067+01:00`
- **Transparency note on `jobs.json` file hash:** The file SHA-256 changed naturally from `c723a978d9adb8c6d518c3da0b3f742b75493da8dec036745162b3aee7ebbb2f` (pre-audit) to `ced72f783ffb4741575e40694a00c364f1776528e0cdd251cb776ceef4147b16` purely because the live 2-minute interval watch jobs updated their `last_run_at`/`next_run_at` timestamps at `13:20:49+01:00`. All job definitions, schedules, and enabled flags remain untouched.

---

## 10. Confirmation That Historical Reports & Legacy Data Remain Intact

All SHA-256 checksums matched byte-for-byte before and after deployment and autonomous execution:

| File | SHA-256 (Pre = Post) | Intact |
|---|---|---|
| `/root/.hermes/standalone-leadgen/reports/agency-leadgen-2026-12-29.md` | `c12bbf5d798b9ff415952753113687dbd1c5d4264a6b4b39407c24bb5d2652ca` | **YES** |
| `/root/.hermes/standalone-leadgen/reports/autonomous-2026-12-29/agency-leadgen-2026-12-29.md` | `d03064c0865dfbd4824f9fac6b0ab2ce07832d3c98eeba8c5c2a22d7af91d74b` | **YES** |
| `/root/.hermes/agency-prospects.jsonl` | `5fa7d4b7af5c6f9054b1ccf1c6cb0585a22393ab0b1449d9eaefd76634377c81` | **YES** |
| `/root/.hermes/agency-freelance.jsonl` | `693c0617676ae2d666e6364f267c2b6336f8d1ea2c99c16df51e82a8ca8634cc` | **YES** |
| `/root/.hermes/prospect-monitor/events.db` | `367a7e864a28df533df2d3ae898a573df27eb9f0770fce048be6eb0fd975431d` | **YES** |

---

## 11. Outstanding Limitations

1. **No browser rendering:** JavaScript-rendered widgets, interactive booking flows, form submissions, performance, and mobile layout remain unverified through plain HTTP GET inspections.
2. **Exploratory Run 3 scoring (`0` qualified):** Because the hardened rubric refuses to inflate digital-gap/need scores without verified defects, all 3 new prospects honestly scored `44â€“47/100` (`review`/`new`) pending discovery or deeper evidence.
3. **Pre-ingest exclusion accounting:** Pre-ingest `check-duplicate` exclusions (`Dentline Clinic`) are documented in `limitations` rather than counted in `runs.duplicate_count` (`0`), because the 11-step workflow filters duplicates out before building the `ingest` batch.
4. **Initial redirect-logging retry:** During HTTP inspection, Hermes hit a minor local attribute error on its first redirect-logging snippet and cleanly repeated it to record the final verified status chains (no impact on DB or report).
5. **Pre-existing Phase 2 record preserved:** `Ekesons Parcel Service Limited` (from Run 2, pre-hardening) still retains its original HTML-comment `"2019 news"` observation intentionally per non-mutation rules.
6. **Scheduling still unchanged:** Legacy cron job `3580d445c8fa` (`0 9 * * *` `Africa/Lagos`) remains active on the JSONL workflow. Migrating or retiring it requires separate owner approval.
7. **Automated backups not yet scheduled:** Online backup + restore are verified in CLI tests, but no recurring cron backup job has been enabled yet.
