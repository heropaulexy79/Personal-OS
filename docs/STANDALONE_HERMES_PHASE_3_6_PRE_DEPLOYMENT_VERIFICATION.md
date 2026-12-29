# Phase 3.6 — VPS Read-Only Pre-Deployment Verification Report

**Date:** 2026-12-29  
**Target VPS:** `ayo-vps` (`vmi3806623`, Ubuntu `24.04.5 LTS`, Python `3.12.3`, SQLite `3.45.1`)  
**Local Repository:** `c:\Users\HP\OneDrive\Documents\Personal-OS` (`v1.4.0` staged locally)  
**Mode:** **STRICTLY READ-ONLY INSPECTION** — zero files created/modified on VPS, zero DB writes/migrations, zero backup/restore operations, zero cron edits, zero gateway restarts, zero unattended Hermes runs, zero outreach, zero private exclusion identities disclosed.

---

## A. VPS Baseline

| Item | Verified Value |
|---|---|
| Hostname / OS | `vmi3806623` / `Ubuntu 24.04.5 LTS` |
| Python / SQLite | `Python 3.12.3` / `SQLite 3.45.1` |
| Disk Space (`/root/.hermes/standalone-leadgen`) | `79.62 GB` free / `95.82 GB` total |
| Installed Package Version | `v1.3.0` (Phase 3.3.2 deployed baseline) |
| Installed `SKILL.md` | `/root/.hermes/skills/agency-lead-generation-standalone/SKILL.md` — `version: 1.3.0`, mode `0o644`, `10,747` B, SHA-256 `6840bdce171b94df38ac33a8a4ecf92d1fcc55945dd8cc88ce31d3bbe9aa2515` |
| Directory Permissions (`uid=0, gid=0`) | `standalone-leadgen` (`0o700`), `data/` (`0o700`), `backups/` (`0o700`), `reports/` (`0o755`), `tmp/` (`0o755`), `config/` (**does not exist**) |
| Legacy Files (Unchanged) | `agency-prospects.jsonl` (`11,262` B, `5fa7d4b7...`), `agency-freelance.jsonl` (`7,942` B, `693c0617...`), `prospect-monitor/events.db` (`12,288` B, `367a7e86...`) |

### Currently Deployed Package File Hashes on `ayo-vps`
- `db.py`: `52,121` B (`0o644`) — `584dd7aa56fd1b24c57b345fc1c365c0072a73a584f6c2df9594e76e4f220b08`
- `scoring.py`: `19,194` B (`0o644`) — `fe2a903b36c44019b5e84204f66fbc7abd7e1a42d64308646d01a0f5367e572d`
- `reporting.py`: `14,504` B (`0o644`) — `7e20e37e4329a28454e836d62982dff508e12131c8f970cf6e533beacd1bc019`
- `leadgen_cli.py`: `16,383` B (`0o700`) — `4e37b1875f451d0af03674e18e468e12fee4a3e88b6e7f2f859ffc65855df72a`
- `inspect_http.py`: `17,023` B (`0o700`) — `d86fd4efbbb407e18514debf510267129d5153044b353b8e6bfa9a760d8e0075`
- `backfill_legacy.py`: `31,647` B (`0o700`) — `a483ae9b6228b166dc830374bbcbd7d61173a0618fdb2d7c2a6ddc5e1657a494`
- `test_standalone.py`: `51,038` B (`0o644`) — `b7cb2747f052f98eef1486d3b006827d68ca22bd26075f3ce1678b2b32d637fb`
- `test_inspect_http.py`: `9,319` B (`0o644`) — `4bb6e24e9e7d4ee0b10b22d7c1c666879d31a164d1efd8a6a08b54af981cc1f9`
- `test_backfill_legacy.py`: `7,742` B (`0o644`) — `60e1d8d89fc76d5881e693376a5e16cd763f2f675eb63806cd060fccca96e20c`

---

## B. Database Health and Record Counts

| Metric | Verified Value (Read-Only `?mode=ro`) |
|---|---|
| Path & Size | `/root/.hermes/standalone-leadgen/data/agency_leads.sqlite` (`188,416` B, mode `0o644`) |
| `PRAGMA integrity_check` | **`ok`** |
| `PRAGMA journal_mode` | **`wal`** |
| `prospects` | **`47`** |
| `sources` | **`95`** |
| `research_history` | **`47`** |
| `runs` | **`5`** (all `status = 'completed'`) |
| `do_not_contact = 1` | **`47 / 47`** (`dnc_not_1 = 0`) |
| Current `runs` Schema | `23` columns (`v1.3.0` Phase 3.1 schema: `run_id`..`rejected_json`) — **ready for `v1.4.0` additive `ALTER TABLE`** |

---

## C. Cron Inventory and Contention Analysis

### C.1 Scheduler Concurrency, Locking & Model Quota Configuration
- **Concurrency (`config.yaml`):** `cron.cloud_provider: local`, `max_concurrent_runs: 10`, `max_attempts: 3`, `hygiene_max_turn_hold_seconds: 10`, `max_turns: 150`, `max_tool_calls: 50`, `reasoning_effort: low`.
- **Model Provider (`config.yaml`, secrets omitted):** Primary `model.provider: openai-codex`; fallback providers `gemini` (`gemini-3.5-flash-lite`, `gemini-3.8-flash`).
- **Locking:** Native `.jobs.lock`, `.tick.lock`, `.fire-*.lock`, plus `executions.db` (`claimed_at`, `started_at`, `finished_at`, `delivery_outcome`).

### C.2 All 43 Existing Cron Jobs

#### Enabled Jobs (`16` Active Recurring / Scheduled Jobs)

| ID | Name | Schedule (`display`) | Timezone | Skill | Last Run (`Africa/Lagos`) & Status | Observed Duration | Next Run | `09:15 WAT` Overlap? |
|---|---|---|---|---|---|---|---|---|
| `97d191f00061` | `personal-os-morning-briefing` | `0 7 * * *` | `Africa/Lagos` | `personal-os` | `2026-12-29 07:01:33` (`ok`) | `42.42s` | `2026-12-30 07:00` | No |
| `9675e7818226` | `personal-os-evening-checkin` | `0 20 * * *` | `Africa/Lagos` | `personal-os` | `2026-12-28 20:01:28` (`ok`) | — | `2026-12-29 20:00` | No |
| `90ca936a5443` | `personal-os-weekly-review` | `0 18 * * 0` | `Africa/Lagos` | `personal-os` | `2026-12-27 18:02:10` (`ok`) | — | `2027-01-03 18:00` | No |
| **`3580d445c8fa`** | **`Ayo — daily agency prospects`** | **`0 9 * * *`** | **`Africa/Lagos`** | **`ayo-chief-of-staff`** | `2026-12-29 09:05:12` (`ok`) | **`264.19s` (`4m24s`)** | `2026-12-30 09:00` | **Low** (finishes `~09:05`; halves once narrowed) |
| `acf750818157` | `Ayo — Gmail priority watch` | `0 * * * *` | `Africa/Lagos` | `email-inbox-triage` | `2026-12-29 19:01:44` (`ok`) | avg `62.77s`, max `137.19s` | `2026-12-29 20:00` | **No** (09:00 tick finishes by `~09:03`) |
| `b8efc518ad8f` | `Ayo — 2027 funded leadership travel watch` | `30 8 * * *` | `Africa/Lagos` | `null` | `2026-12-29 08:35:04` (`ok`) | `257.64s` (`4m18s`) | `2026-12-30 08:30` | No (finishes `~08:35`) |
| `a4acb5903b9e` | `Ayo — fully funded overseas master's 2027` | `15 8 * * 1,3,5` | `Africa/Lagos` | `null` | `2026-12-28 08:19:21` (`ok`) | `~4m` (08:15→08:19) | `2026-12-30 08:15` | No |
| `c9dc089875e2` | `Ayo — weekday international application pick` | `45 8 * * 1-5` | `Africa/Lagos` | `ayo-chief-of-staff` | `2026-12-29 08:45:57` (`ok`) | `9.86s` | `2026-12-30 08:45` | No |
| `744e5f14c004` | `LinkedIn • Oke Oluwaseun • 8am & 5pm WAT` | `0 8,17 * * *` | `Africa/Lagos` | `composio` | `2026-12-29 17:02:58` (`ok`) | `128.95s`–`149.80s` | `2026-12-30 08:00` | No |
| `077629a768aa` | `Meet recordings — private MP3 & attendee approval` | `every 30m` | `Africa/Lagos` | `meet-mp3` | `2026-12-29 18:54:51` (`ok`) | avg `11.82s`, max `58.73s` | `2026-12-29 19:24` | **Negligible** (ticks `:24/:54`, `<1m`) |
| `01e34f294da5` | `Rigga Lagos and Ronniespecials — inbound WhatsApp` | `every 2m` | `Africa/Lagos` | `null` | `2026-12-29 19:17:51` (`ok`) | `< 1s` (`~0.5–0.7s`) | `2026-12-29 19:19` | **Negligible** (lightweight `<1s` poll) |
| `028ea0bae9ec` | `Private WhatsApp prospect triage • no outbound` | `every 2m` | `null` | `null` | `2026-12-29 19:17:51` (`ok`) | `< 1s` (`~0.5–0.7s`) | `2026-12-29 19:19` | **Negligible** (lightweight `<1s` poll) |
| `0e28cbf8d506` | `MAXIMIZE Nation • New Year opening 9am` | `once at 2027-01-01 09:00` | `Africa/Lagos` | `null` | `null` | — | `2027-01-01 09:00` | **No** (`09:00` one-off on Jan 1) |
| `7fb8a35010cc` | `2027 plan • resume and finish by Dec 30` | `0 14 27-30 12 *` | `Africa/Lagos` | `null` | `2026-12-29 14:00:58` (`ok`) | `~1m` | `2026-12-30 14:00` | No |
| `8bee640b3e9d` | `MAXIMIZE Nation • Wednesday Random Musings` | `0 15 * * 3` | `Africa/Lagos` | `null` | `2026-12-23 15:01:14` (`error`) | — | `2026-12-30 15:00` | No |
| `5f2af6aa70e3` | `MAXIMIZE Nation • Friday community check-in` | `0 19 * * 5` | `Africa/Lagos` | `null` | `2026-12-25 19:01:03` (`error`) | — | `2027-01-01 19:00` | No |
| `c71684e99941` | `LinkedIn • weekly performance review • Building Ayo` | `0 19 23,30 12 *` | `Africa/Lagos` | `composio` | `2026-12-23 19:01:14` (`error`) | — | `2026-12-30 19:00` | No |
| `5662d87934cb` | `LinkedIn • January reviews and trial wrap-up` | `0 19 6,13,15 1 *` | `Africa/Lagos` | `composio` | `null` | — | `2027-01-06 19:00` | No |

*(Total enabled = **`18`** jobs; total disabled completed `once` jobs = **`25`** — `13` from Dec 26, `3` from Dec 28, and `9` from Dec 29 including `87c300cb415d` and `9e10d77a5017` which completed at `14:30:49` and `16:00:51` WAT; `18 + 25 = 43` total jobs.)*

### C.3 `09:15 Africa/Lagos` Safety Verdict
- **Verdict:** **`09:15 Africa/Lagos` (`15 9 * * *`, `catch_up: false`) is operationally safe for Option C1**, with **zero** other jobs scheduled at `09:15`, `max_concurrent_runs: 10`, `3580d445c8fa` (`264.19s`) + `acf750818157` (`avg 62.77s`, `max 137.19s`) completing by `~09:05 WAT` (`~10` minutes of buffer), and `openai-codex` as primary provider. (Historical Dec 22–24 overruns past `09:15` occurred under the old Gemini Free Tier 429 backoff.)

---

## D. Personal Exclusion Configuration Status

- **`/root/.hermes/standalone-leadgen/config/personal_exclusions.json`:** **DOES NOT EXIST** (`config/` directory does not exist).
- **Historical Exclusion Sources Available for Owner Review (No Private Values Disclosed):**
  - `cron_3580d445c8fa_has_exclusion_clause = true` (`4` personal/relationship/retainer exclusion categories in `3580d445c8fa`).
  - `/root/.hermes/skills/ayo-chief-of-staff/references/lead-generation.md` exists (`23,456` B).
- **Impact:** Because `v1.4.0` (`exclusions.py`) **fails closed**, `personal_exclusions.json` (`0700` dir / `0600` file) **must be created with owner-reviewed rules before running `v1.4.0` `ingest` or `check-duplicate`**.

---

## E. Python / SQLite Compatibility

- **Python `3.12.3`:** Fully compatible with `v1.4.0` (`exclusions.py`, `db.py`, `reporting.py`, `leadgen_cli.py`, `test_standalone.py`). Zero third-party dependencies required (`stdlib` only).
- **SQLite `3.45.1`:** Supports `WAL`, `PRAGMA foreign_keys = ON`, `BEGIN IMMEDIATE`, partial unique indexes, `ALTER TABLE ... ADD COLUMN` for all `14` new `runs` columns, and `sqlite3.Connection.backup()`.

---

## F. Backup and Rollback Readiness

- **Existing Verified Backups (`6` bundles, all `0o700`, all with `manifest.json` + `.sqlite`):**
  `pre-phase3-20261229-133907`, `pre-phase3-2-20261229-140105`, `pre-phase3-3-20261229-162249`, `pre-phase3-3-remediation-20261229-170217`, `pre-phase3-3-corrected-20261229-173036`, `pre-phase3-3-2-deployment-20261229-175024`.
- **Rollback Readiness:** **PASS** — `leadgen_cli.py backup` / `restore --confirm-restore=YES` and surgical per-job cron rollback (`cron-3580d445c8fa-original.json`) are intact.

---

## G. Local Deployment Artifact Hash Verification

All **`6`** local `v1.4.0` deployment files exist and match the Phase 3.5 report **100%**:

| File | Bytes | Verified Local SHA-256 | Matches Phase 3.5 Report? |
|---|---:|---|---|
| `exclusions.py` | 33,903 | `74523fd133c25df7582e2ca18d01e81f32608530477b9bc677a3f0e25264816b` | **MATCH** |
| `db.py` | 91,712 | `d7ab017fa6c11d5cdd2f7aed0b39819ffa88b64ff609daa89a5c40623e91198a` | **MATCH** |
| `reporting.py` | 17,068 | `b35a3cdf8d957453beaccc11524a09c5605cce72de30c0ee0b90123cb565c0e2` | **MATCH** |
| `leadgen_cli.py` | 27,809 | `b3f3e768b0262297f6761bae038d39696cb5e1ee3850cc6cb27ba8abaef93565` | **MATCH** |
| `SKILL.md` | 12,049 | `ee6b9fc1843d0e46ca9762416d85a14fe59de2396d5963e954c6a704349bc2ad` | **MATCH** |
| `test_standalone.py` | 104,192 | `6d9b3d2b6bb4e3d23e0782402b9a10fc530ff355e8d7018287a603aedcb02ccb` | **MATCH** |

---

## H. Blockers

1. **Mandatory Pre-Activation Blocker:** `/root/.hermes/standalone-leadgen/config/personal_exclusions.json` does not exist yet on `ayo-vps`. Because `v1.4.0` fails closed on missing config, this file (`0700` dir / `0600` file) must be created with owner-reviewed rules before running `v1.4.0` `ingest` or `check-duplicate`.
2. **No infrastructure, compatibility, database, or schedule contention blockers** were found.

---

## I. Deployment Readiness Verdict

**`PASS` (Ready for Controlled `v1.4.0` Deployment, subject to creating `personal_exclusions.json` prior to `v1.4.0` execution).**

---

## J. Exact Recommended Next Deployment Steps

1. **Owner Approval for `v1.4.0` Deployment + Exclusion Config Creation:**
   - Review the historical exclusion categories from `3580d445c8fa` / `references/lead-generation.md` and approve populating `/root/.hermes/standalone-leadgen/config/personal_exclusions.json` (`0700` dir / `0600` file, `root:root`).
2. **Controlled `v1.4.0` VPS Deployment:**
   - Create & verify a fresh manual SQLite + `v1.3.0` file-hash backup (`leadgen_cli.py backup`).
   - Stage, SHA-256-verify, and atomically deploy the `6` `v1.4.0` files (`exclusions.py`, `db.py`, `reporting.py`, `leadgen_cli.py`, `SKILL.md`, `test_standalone.py`).
   - Run `py_compile` (`10/10`) and all `62` isolated standalone Python tests (`47 + 10 + 5`) on VPS `Python 3.12.3`.
   - Run `leadgen_cli.py status` to apply the additive `runs` migration and confirm `integrity_check = ok`, `47` prospects, `47/47` `do_not_contact = 1`, and `5` historical runs intact.
3. **Single Controlled `v1.4.0` Unattended One-Shot Validation:**
   - Execute **1** authorized non-cron `hermes chat --oneshot` validation run against `v1.4.0` (behind a fresh manual backup, local-only output).
4. **Stage 4 Option C1 Cron Cutover (Separate Authorization):**
   - Narrow `3580d445c8fa` (`0 9 * * *`) to freelance-only and create the dedicated standalone agency cron (`15 9 * * *` `Africa/Lagos`, `catch_up: false`, `context_from: []`, `deliver: null`).

