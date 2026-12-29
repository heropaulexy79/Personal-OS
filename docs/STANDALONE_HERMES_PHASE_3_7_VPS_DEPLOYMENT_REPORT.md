# Phase 3.7 — Controlled VPS Deployment Report (`v1.4.0`)

**Date:** 2026-12-29  
**Target VPS:** `ayo-vps` (`vmi3806623`, Ubuntu `24.04.5 LTS`, Python `3.12.3`, SQLite `3.45.1`)  
**Package Path:** `/root/.hermes/standalone-leadgen/`  
**Skill Path:** `/root/.hermes/skills/agency-lead-generation-standalone/SKILL.md` (`version: 1.4.0`, `cron_active: false`)  
**Final Deployment Status:** **`PASS`**  
**Unattended Execution / Cron Changes / Gateway Restart / Outreach:** **NOT AUTHORIZED / NOT PERFORMED**

---

## 1. Pre-Deployment Backup & Verification

- **Backup Bundle Path:** `/root/.hermes/standalone-leadgen/backups/pre-phase3-7-v140-deployment-20261229-193606` (`0o700`)
- **SQLite Online Backup:** `agency_leads-20261229-183606Z.sqlite`
  - **SHA-256:** `13e244c150fcb5d745594fad51e4bf9ba5a5330bf78e08c8f32f4e985d976d40`
  - **`PRAGMA integrity_check`:** **`ok`**
  - **Row-count parity (`backup == live`):** `prospects = 47`, `sources = 95`, `research_history = 47`, `runs = 5`
- **Backed-Up `v1.3.0` Original Files (`files/` `0o700`, `manifest.json` `0o600`):**
  - `db.py` (`52,121` B, `0o644`): `584dd7aa56fd1b24c57b345fc1c365c0072a73a584f6c2df9594e76e4f220b08`
  - `reporting.py` (`14,504` B, `0o644`): `7e20e37e4329a28454e836d62982dff508e12131c8f970cf6e533beacd1bc019`
  - `leadgen_cli.py` (`16,383` B, `0o700`): `4e37b1875f451d0af03674e18e468e12fee4a3e88b6e7f2f859ffc65855df72a`
  - `test_standalone.py` (`51,038` B, `0o644`): `b7cb2747f052f98eef1486d3b006827d68ca22bd26075f3ce1678b2b32d637fb`
  - `SKILL.md` (`10,747` B, `0o644`, `v1.3.0`): `6840bdce171b94df38ac33a8a4ecf92d1fcc55945dd8cc88ce31d3bbe9aa2515`

---

## 2. Deployed Files, Hashes & Permissions (`6/6 PASS`)

All six approved files were staged to `/root/.hermes/standalone-leadgen/tmp/stage-p37`, verified with `sha256sum -c -` (**6/6 OK**), assigned `root:root` ownership and non-world-writable permissions, and moved atomically into place:

| File | Destination | Mode | Owner | Bytes | Verified SHA-256 = Approved SHA-256 | Result |
|---|---|---|---|---:|---|---|
| `exclusions.py` | `/root/.hermes/standalone-leadgen/exclusions.py` | `644` | `0:0` | 33,903 | `74523fd133c25df7582e2ca18d01e81f32608530477b9bc677a3f0e25264816b` | **MATCH** |
| `db.py` | `/root/.hermes/standalone-leadgen/db.py` | `644` | `0:0` | 91,712 | `d7ab017fa6c11d5cdd2f7aed0b39819ffa88b64ff609daa89a5c40623e91198a` | **MATCH** |
| `reporting.py` | `/root/.hermes/standalone-leadgen/reporting.py` | `644` | `0:0` | 17,068 | `b35a3cdf8d957453beaccc11524a09c5605cce72de30c0ee0b90123cb565c0e2` | **MATCH** |
| `leadgen_cli.py` | `/root/.hermes/standalone-leadgen/leadgen_cli.py` | `700` | `0:0` | 27,809 | `b3f3e768b0262297f6761bae038d39696cb5e1ee3850cc6cb27ba8abaef93565` | **MATCH** |
| `test_standalone.py` | `/root/.hermes/standalone-leadgen/test_standalone.py` | `644` | `0:0` | 104,192 | `6d9b3d2b6bb4e3d23e0782402b9a10fc530ff355e8d7018287a603aedcb02ccb` | **MATCH** |
| `SKILL.md` | `/root/.hermes/skills/agency-lead-generation-standalone/SKILL.md` | `644` | `0:0` | 12,049 | `ee6b9fc1843d0e46ca9762416d85a14fe59de2396d5963e954c6a704349bc2ad` | **MATCH** |

---

## 3. VPS Compilation & Regression Test Results (`Python 3.12.3`)

| Check | Scope | Result | Duration | Exit Code |
|---|---|---|---:|---:|
| `py_compile` | All **`10`** `.py` modules in `/root/.hermes/standalone-leadgen/` | **`PY_COMPILE_OK`** | — | `0` |
| `test_standalone.py` | Isolated temp SQLite fixtures (`47` tests: `24` existing + `10` exclusion + `6` run/retry + `7` split status) | **`47/47 PASS`** | `12.378s` | `0` |
| `test_inspect_http.py` | Isolated loopback HTTP fixture (`10` tests) | **`10/10 PASS`** | `0.932s` | `0` |
| `test_backfill_legacy.py` | Isolated temp SQLite fixtures (`5` tests) | **`5/5 PASS`** | `0.354s` | `0` |
| **Total VPS Tests** | **All standalone suites** | **`62/62 PASS`** | **`13.664s`** | **`0`** |

Zero tests touched the live production database.

---

## 4. Database Migration, Record Counts & DNC Verification

Executed `python3 /root/.hermes/standalone-leadgen/leadgen_cli.py status`, applying the additive `v1.4.0` `runs` migration cleanly:

| Metric | Before Deployment | After `v1.4.0` Migration | Status |
|---|---:|---:|---|
| `PRAGMA integrity_check` | `ok` | **`ok`** | **PASS** |
| `PRAGMA journal_mode` | `wal` | **`wal`** | **PASS** |
| `prospects` | `47` | **`47`** | **UNCHANGED** |
| `sources` | `95` | **`95`** | **UNCHANGED** |
| `research_history` | `47` | **`47`** | **UNCHANGED** |
| `runs` | `5` | **`5`** | **UNCHANGED** |
| `do_not_contact = 1` | `47/47` (`0` non-DNC) | **`47/47` (`0` non-DNC)** | **PASS** |
| `runs` column count | `23` | **`37`** (`+14` `v1.4.0` columns + `idx_runs_date_attempt`) | **MIGRATED** |
| Historical `runs` readable | `5` (`completed`) | **`5`** (`overall_status='completed'`, `ingestion_status='succeeded'`, zero overwrites) | **PASS** |

---

## 5. Personal Exclusion Configuration Status

- **`/root/.hermes/standalone-leadgen/config`:** Absent (`exists: false`).
- **`/root/.hermes/standalone-leadgen/config/personal_exclusions.json`:** Absent (`exists: false`).
- **Fail-Closed Gate:** Ingestion and `check-duplicate` remain safely **blocked** (`EXCLUSION_CONFIG_MISSING`, exit `2`, zero DB writes) until the owner-reviewed exclusion configuration is installed (`0700` dir, `0600` file, `root:root`, `schema_version: 1`, `fail_closed: true`, all rules `enabled: true`, non-empty match identifiers).

---

## 6. Cron, Legacy Files & Gateway Verification

- **Cron Inventory:** `43` total jobs (`19` enabled, `24` disabled — reconciled against `jobs.json`; Phase 3.6 subheading had a typo `"16"` while its table/summary had `18` prior to `19` reported here, total `43` unchanged).
- **Existing Agency Job `3580d445c8fa`:** Unchanged (`name: "Ayo — daily agency prospects"`, `skill: "ayo-chief-of-staff"`, `0 9 * * *`, `Africa/Lagos`, `enabled: true`).
- **New Agency Cron:** None created (`0`).
- **Hermes Gateway:** `MainPID=256926`, `ActiveState=active`, `SubState=running`, `ActiveEnterTimestamp=Tue 2026-12-15 23:37:32 CET` (**unchanged / no restart**).
- **Legacy Files (SHA-256 Unchanged):**
  - `agency-prospects.jsonl`: `5fa7d4b7af5c6f9054b1ccf1c6cb0585a22393ab0b1449d9eaefd76634377c81`
  - `agency-freelance.jsonl`: `693c0617676ae2d666e6364f267c2b6336f8d1ea2c99c16df51e82a8ca8634cc`
  - `prospect-monitor/events.db`: `367a7e864a28df533df2d3ae898a573df27eb9f0770fce048be6eb0fd975431d`

---

## 7. Outstanding Blockers & Recommended Next Action

- **Only Remaining Blocker Before Execution:** Install owner-reviewed `/root/.hermes/standalone-leadgen/config/personal_exclusions.json` (`0700` dir / `0600` file, `root:root`).
- **Recommended Next Action:**
  1. Separately authorize installation of the owner-reviewed `personal_exclusions.json` on `ayo-vps`.
  2. Authorize **1** controlled `v1.4.0` unattended one-shot validation run (behind a fresh manual backup, local-only output).
  3. Only after validation passes, separately authorize Stage 4 Option C1 cron cutover.

