# Phase 3.2 — Controlled Legacy Prospect Backfill Report

**Date:** 2026-12-29  
**Environment:** Local repository (`c:\Users\HP\OneDrive\Documents\Personal-OS`) and `ayo-vps` (Python `3.12.3`, SQLite `3.45.1`)  
**Target Database:** `/root/.hermes/standalone-leadgen/data/agency_leads.sqlite`  
**Source File:** `/root/.hermes/agency-prospects.jsonl` (`50` lines)  
**Backfill Run ID:** `run_backfill_2026-12-29_5fa7d4b7af5c`  
**Overall Phase Status:** **PASS**  
**Production Cutover / Outreach:** **NONE** (not authorized)


---

## Acceptance Criteria Check

| Criterion | Status | Verified Evidence |
|---|---|---|
| Fresh pre-import backup verified | **PASS** | `/root/.hermes/standalone-leadgen/backups/pre-phase3-2-20261229-140105` (`0o700`, `integrity_check: ok`, live == backup); Phase 3.1 backup preserved untouched |
| Source hash matches Phase 3.0 audit | **PASS** | Pre = Post SHA-256 `5fa7d4b7af5c6f9054b1ccf1c6cb0585a22393ab0b1449d9eaefd76634377c81` (`50` lines) |
| 36 approved rows reconciled individually | **PASS** | `#2-3, #5-12, #14-17, #21-29, #31-38, #41-45` (`36` valid, `0` invalid, `0` duplicates, `0` ambiguous) |
| Only eligible approved records imported | **PASS** | `36` inserted atomically; `0` of `14` excluded/manual-review rows imported |
| Every imported record restricted | **PASS** | `36/36` verified `status='new'`, `do_not_contact=1`, `evidence_confidence='low'`, `source_platform='legacy_jsonl_backfill'`, `total_score=0`, `verified_facts_json='[]'`, `outreach_draft=NULL`, `location=''` |
| All 8 existing prospects preserved | **PASS** | Exact IDs, domains, statuses, scores, confidence, `do_not_contact=1`, `last_run_id`, and `version=1` untouched |
| Database integrity & uniqueness | **PASS** | `PRAGMA integrity_check: ok`; `0` duplicate `normalized_domain`; `0` duplicate `external_ref` |
| Import idempotency verified | **PASS** | Second `--dry-run` reported `existing_db_matches: 36`, `eligible_for_insert: 0` |
| Tests pass (local & VPS) | **PASS** | Local: `5/5` backfill (`0.581s`), `20/20` standalone (`8.511s`); VPS: `5/5` backfill (`0.154s`) |
| Legacy files & cron jobs unchanged | **PASS** | All `3` legacy file hashes intact; `43` total cron jobs; `3580d445c8fa` unchanged |
| No outreach or production cutover | **PASS** | Zero outbound sends; zero cron edits; freelance JSONL kept separate |

---

## 1. Cross-Check Note on Excluded Row Count

Section 4 of the Phase 3.2 request referenced "five unresolved exclusion records" plus "13 additional records" while instructing to cross-check against Phase 3.0. Direct reconciliation against `/root/.hermes/agency-prospects.jsonl` and Phase 3.0 confirms the exact partition of all `50` lines:

- **Approved clean rows (`36`):** `#2, #3, #5–12, #14–17, #21–29, #31–38, #41–45`
- **Excluded manual-review / alias-hold rows (`14` = `9` + `5`):**
  - **9 manual-review rows:** `#1 Rigga Lagos`, `#4 Ronniespecials`, `#13 Hans & René`, `#18 Jbloomify Nails & Beauty`, `#19 Koko's Luxury Spa` (`cal.com`), `#20 Ade’s Luxury Massage & Spa`, `#30 Swiss Waves`, `#39 Dough-Re-Mi Bakery`, `#40 Cakes by Tegz`
  - **5 unresolved Dec 29 alias-exclusion rows:** `#46 Tito Cakes & Events`, `#47 Paradis Lagos`, `#48 Dulles Lagos`, `#49 Salt Beach`, `#50 BeautyKrest Spa & Salon`
- `36 + 14 = 50` (disjoint, complete partition enforced by `test_01_row_sets_exact_partition_of_50`).

---

## 2. Backups Verified

- **Phase 3.1 backup (preserved untouched):** `/root/.hermes/standalone-leadgen/backups/pre-phase3-20261229-133907` (`manifest.json` present)
- **Fresh Phase 3.2 pre-import backup:** `/root/.hermes/standalone-leadgen/backups/pre-phase3-2-20261229-140105` (`0o700`)
  - SQLite backup: `agency_leads-20261229-130105Z.sqlite` (`98,304` bytes, SHA-256 `2e727e22cb91f79feeed9e65b7065712434b739d4d1f063e2b36da9b4776b320`, `integrity_check: ok`)
  - Verified artifacts: `4/4` files match `manifest.json` (`live_db_summary == backup_db_summary`: `8` prospects, `20` sources, `8` research_history, `3` runs)

---

## 3. Code Artifacts Deployed & Verified

No schema migration was required — existing columns (`source_platform`, `external_ref`, `observations_json`, `missing_info_json`, `discovered_at`, `sources`, `research_history`, `runs`) safely store all provenance and row-level references.

| File | Local = Deployed VPS SHA-256 |
|---|---|
| `hermes/standalone-leadgen/backfill_legacy.py` (`chmod 700` on VPS) | `a483ae9b6228b166dc830374bbcbd7d61173a0618fdb2d7c2a6ddc5e1657a494` |
| `hermes/standalone-leadgen/test_backfill_legacy.py` | `60e1d8d89fc76d5881e693376a5e16cd763f2f675eb63806cd060fccca96e20c` |

Full dry-run reconciliation report saved at:
- Local: `docs/STANDALONE_HERMES_PHASE_3_2_DRY_RUN.md`
- VPS: `/root/.hermes/standalone-leadgen/reports/phase-3-2-dry-run-reconciliation.md`
- VPS post-apply & post-import dry-run reports: `/root/.hermes/standalone-leadgen/reports/phase-3-2-apply-reconciliation.md`, `/root/.hermes/standalone-leadgen/reports/phase-3-2-post-import-dry-run.md`

---

## 4. Before-and-After Database Counts

| Metric | Before Phase 3.2 | After Phase 3.2 | Delta |
|---|---:|---:|---:|
| `PRAGMA integrity_check` | `ok` | `ok` | — |
| `prospects` | `8` | **`44`** | `+36` |
| `sources` | `20` | **`87`** | `+67` |
| `research_history` | `8` | **`44`** | `+36` |
| `runs` | `3` | **`4`** | `+1` |
| By status: `new` | `1` | **`37`** | `+36` |
| By status: `qualified` | `2` | `2` | `0` |
| By status: `review` | `5` | `5` | `0` |
| By confidence: `high` | `1` | `1` | `0` |
| By confidence: `medium` | `7` | `7` | `0` |
| By confidence: `low` | `0` | **`36`** | `+36` |
| By DNC: `1` (restricted) | `8` | **`44`** | `+36` |
| By DNC: `0` (cleared) | `0` | `0` | `0` |
| Provenance: `legacy_jsonl_backfill` | `0` | **`36`** | `+36` |
| Provenance: autonomous / manual | `8` | `8` | `0` |

**Backfill Run Record (`run_backfill_2026-12-29_5fa7d4b7af5c`):**
`status=completed`, `candidates_discovered=36`, `candidates_inspected=36`, `duplicates_excluded=0`, `new_count=36`, `updated_count=0`, `qualified_count=0`, `review_count=0`, `rejected_count=0`.

**Idempotency Verification (second `--dry-run` after `--apply`):**
`approved_source_rows=36`, `valid_candidates=36`, `existing_db_matches=36`, `eligible_for_insert=0`, `ambiguous_matches=0`, `invalid_candidates=0`.

---

## 5. Newly Imported Prospect IDs (All 36 — All `new` / `DNC=1` / `low` / `legacy_jsonl_backfill`)

| Row | Prospect ID | Business Name | Normalized Domain |
|---:|---|---|---|
| #2 | `prs_706f341d87133d21252e` | The Freeme Space | `thefreemespace.com` |
| #3 | `prs_81ee160856fc50737fcc` | Zuzu Delights | `zuzudelights.com` |
| #5 | `prs_3c4e9ab5e5322888da1c` | WashAmClean | `washamclean.com` |
| #6 | `prs_510f4fd87e88388acb2d` | Laraholic LTD | `laraholic.ng` |
| #7 | `prs_a815a79bc21c5b1c5676` | Ifeco Worldwide Wears & Designers House | `ifecoworldwidedesigners.online` |
| #8 | `prs_c66d5529696f10be806b` | Libertine Resort | `libertinelagos.com` |
| #9 | `prs_eaf1389dd58101c6725d` | Uno Hardware | `unohardware.com` |
| #10 | `prs_e0d1637919739f251eac` | Dooshima Beach Club Lagos | `dooshimabeachlagos.com` |
| #11 | `prs_5548779269a413ff33d8` | Lois Signature Makeup Studio | `loissignature.com` |
| #12 | `prs_badecfe4d67af8e489fc` | Diva Cakes | `divacakes.com.ng` |
| #14 | `prs_5a2cf1bc9732492764c1` | MIEN TREATS | `mientreats.com` |
| #15 | `prs_c8b5883e15578e34b430` | Love & Treats | `lovetreats.com.ng` |
| #16 | `prs_07d4b2bfc12e1703f419` | Vaniti Lagos | `vanitilagos.com` |
| #17 | `prs_563e938fcc79d9c9b8dd` | Nimbus Nook Apartments | `nimbusnookapartments.com` |
| #21 | `prs_0d586b1c0179e1e5777d` | Laundry4all | `laundry4all.com` |
| #22 | `prs_f0a637ca85641ff94b73` | O'math Truck Driving School | `omathtruckdrivingschool.com` |
| #23 | `prs_a25ab206b0352189e027` | Absolute HSE Co. | `absolutehseco.org` |
| #24 | `prs_b44bb827a70014485e07` | Astra Cleaners | `astracleaners.com` |
| #25 | `prs_7b95c40936e547d2fecd` | Fateema Laundromat | `fateemalaundry.com` |
| #26 | `prs_ba688166bcb1f1b3405b` | Xplora Bliss Travels | `xplorabliss.com` |
| #27 | `prs_b93fb17626994761127f` | Zoab Leisure Lifestyle | `zoablifestyle.com` |
| #28 | `prs_7b0ebacd50d70a124045` | Boatcruiselagos | `boatcruiselagos.com` |
| #29 | `prs_11c19a54efa1166b836e` | Terraform Hotel | `terraformhotel.com` |
| #31 | `prs_da1996d95795d8627ada` | Aquile Superior Prints | `aqsprint.com` |
| #32 | `prs_6d3e5d0b2ab22d3888c0` | Captures Studio | `capturesstudio.ng` |
| #33 | `prs_51bb4136aaac50fb70e7` | Tocar Hire | `tocarhirecarrental.com.ng` |
| #34 | `prs_a7d16942ec131a50cf77` | Dumotride Car Rentals | `dumotridecarrentals.com.ng` |
| #35 | `prs_39d71418a0f8a84f335c` | Safety Plus Car Hire | `safetypluscarhire.com` |
| #36 | `prs_1c398bd43b27f31e275e` | Spin Cycle Pro | `spincyclepro.com` |
| #37 | `prs_64700e31f31183512b2d` | Caperberry Laundry | `caperberrylaundry.com` |
| #38 | `prs_c87a4b78bc032ae5ec0e` | MACKO Laundry | `mackoglobal.com` |
| #41 | `prs_b353bb79ef6412cba4ee` | POLITYMOS LTD | `politymos.com` |
| #42 | `prs_2cbaea04626bc6ff6895` | Lekki Laundry & Dry Cleaning Hub | `lekkilaundry.com.ng` |
| #43 | `prs_fdcbf2dc9852a06861cf` | Wash Depot Laundry Express | `washdepotlaundryexpress.com` |
| #44 | `prs_7b8c6b8ea4c993d35a02` | Washneat | `washneat.com` |
| #45 | `prs_fb86ebca452f3c0d513b` | Pepe Sparkle Laundry | `pepesparklelaundry.com` |

---

## 6. Preservation, Legacy Files & Cron Verification

- **Original 8 prospects untouched:** `Dentline Clinic` (`68`, `high`, `qualified`), `Ekesons Parcel Service Limited` (`62`, `medium`, `qualified`), `FC&I Nigeria Limited` (`59`, `medium`, `review`), `Fav Fare The Clinic` (`58`, `medium`, `review`), `Eventful Nigeria Limited` (`51`, `medium`, `review`), `Metro Property Management Limited` (`47`, `medium`, `review`), `L'ECOLE Consulting` (`45`, `medium`, `review`), `Haven Lagos` (`44`, `medium`, `new`) — all `do_not_contact=1`, `version=1`, exact original `last_run_id`.
- **Legacy files unchanged (SHA-256 verified pre = post):**
  - `/root/.hermes/agency-prospects.jsonl`: `5fa7d4b7af5c6f9054b1ccf1c6cb0585a22393ab0b1449d9eaefd76634377c81` (`50` lines)
  - `/root/.hermes/agency-freelance.jsonl`: `693c0617676ae2d666e6364f267c2b6336f8d1ea2c99c16df51e82a8ca8634cc` (`25` lines, kept strictly separate)
  - `/root/.hermes/prospect-monitor/events.db`: `367a7e864a28df533df2d3ae898a573df27eb9f0770fce048be6eb0fd975431d`
- **Cron jobs unchanged:** `43` total; `3580d445c8fa` remains `enabled: true`, `skill: ayo-chief-of-staff`, `schedule: 0 9 * * *` (`Africa/Lagos`), `deliver: origin`, `next_run_at: 2026-12-30T09:00:00+01:00`.
- **No outreach / no production cutover:** Zero WhatsApp/email/SMS/calls sent; no gateway restart; no Personal OS / Firebase / Vercel / MCP changes.

---

## 7. Unresolved Items

1. The `14` manual-review / alias-exclusion records (`#1, #4, #13, #18–20, #30, #39–40, #46–50`) remain strictly outside SQLite pending owner review.
2. Backfilled records have `location=''`, `total_score=0`, and `verified_facts_json='[]'` by design — they are deduplication seeds, not qualified prospects.
3. **Next authorized phases (not started):** Phase 3.3 (unattended cron-equivalent dry-run) and Phase 3.4 (in-place cutover of `3580d445c8fa` and optional separate freelance cron).

