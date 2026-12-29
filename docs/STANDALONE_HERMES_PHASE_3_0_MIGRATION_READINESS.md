# Phase 3.0 — Legacy Lead-Generation Reconciliation & Automation Migration Readiness

**Date:** 2026-12-29  
**Target VPS:** `ayo-vps` (Ubuntu, Python `3.12.3`)  
**Scope:** **STRICTLY AUDIT & PLANNING ONLY** — zero cron changes, zero DB migrations, zero ingestion, zero edits to legacy JSONL files, zero report overwrites, zero gateway restart, zero Personal OS / Firebase / Vercel / MCP changes.  
**Deliverable Paths:**
- VPS: `/root/.hermes/standalone-leadgen/reports/phase-3-migration-readiness.md`
- Local repository doc: `docs/STANDALONE_HERMES_PHASE_3_0_MIGRATION_READINESS.md`

---

## Executive Summary

| Finding | Verified Value | Migration Impact |
|---|---|---|
| Legacy direct prospects (`agency-prospects.jsonl`) | **`50`** unique records (`2026-12-16` to `2026-12-29`) | **0/50** currently exist in SQLite (`agency_leads.sqlite`) |
| Legacy freelance listings (`agency-freelance.jsonl`) | **`25`** unique records (`12` Freelancer, `12` PeoplePerHour, `1` Workana) | **No equivalent pipeline/columns** in current standalone SQLite engine |
| Standalone SQLite prospects (`agency_leads.sqlite`) | **`8`** records (`2` qualified, `5` review, `1` new) | Completely disjoint from legacy JSONL (`0` overlap) |
| Legacy cron job `3580d445c8fa` | `enabled: true`, `0 9 * * *` `Africa/Lagos`, delivers to WhatsApp | Uses `ayo-chief-of-staff`, **not** `agency-lead-generation-standalone` |
| Backups directory (`/root/.hermes/standalone-leadgen/backups/`) | **Empty (`0` backups)** | **Must create baseline backup before any migration** |
| Critical readiness verdict | **NOT READY FOR BLIND CUTOVER** | Resolve 4 design decisions first (freelance pipeline, personal exclusions, WhatsApp delivery, legacy backfill) |

---

## 1. Legacy Architecture Audit

### 1.1 Verified Cron Job Configuration (`3580d445c8fa`)

From `/root/.hermes/cron/jobs.json` (read-only):

| Field | Verified Value |
|---|---|
| `id` | `3580d445c8fa` |
| `name` | `Ayo — daily agency prospects` |
| `skill` / `skills` | `ayo-chief-of-staff` / `["ayo-chief-of-staff"]` |
| `schedule` | `0 9 * * *` (`Africa/Lagos`), `catch_up: true`, `repeat.completed: 14` |
| `enabled` / `state` | `true` / `scheduled` |
| `deliver` / `origin` | `origin` → WhatsApp (`chat_id: 250143274229817@lid`, `Oluwaseun Snr`) |
| `context_from` | `["self"]` *(causes prompt context to grow every day: 18 KB → 68.9 KB)* |
| `reasoning_effort` | `medium` (`model`/`provider` inherit default) |
| `last_dispatch` | `2026-12-29T09:00:43+01:00` (`43.6s` lateness, `on_time`) |
| `last_run_at` / `last_status` | `2026-12-29T09:05:12.292223+01:00` / `ok` (`failure_streak: 0`) |
| `next_run_at` | `2026-12-30T09:00:00+01:00` |
| `last_failure` | `2026-12-25T09:13:42+01:00` — Gemini Free Tier HTTP 429 (`gemini-3.8-flash`, 20 RPD) |

### 1.2 Verified Legacy Files & Related Artifacts

| Path | Size | SHA-256 (Verified) | Purpose |
|---|---:|---|---|
| `/root/.hermes/agency-prospects.jsonl` | 11,262 B | `5fa7d4b7af5c6f9054b1ccf1c6cb0585a22393ab0b1449d9eaefd76634377c81` | 50 direct business prospects (5/day across 10 active days) |
| `/root/.hermes/agency-freelance.jsonl` | 7,942 B | `693c0617676ae2d666e6364f267c2b6336f8d1ea2c99c16df51e82a8ca8634cc` | 25 freelance marketplace job posts across 10 active days |
| `/root/.hermes/prospect-monitor/events.db` | 12,288 B | `367a7e864a28df533df2d3ae898a573df27eb9f0770fce048be6eb0fd975431d` | Inbound prospect watch state (separate from daily discovery) |
| `/root/.hermes/cron/output/3580d445c8fa/*.md` | 14 files (708 KB) | N/A | Full cron transcripts from `2026-12-16` through `2026-12-29` |
| `/root/.hermes/agency-intros-*.txt` | 6 files (6.9 KB) | N/A | Saved outreach intro drafts from Dec 17–21 & Dec 26 |

Other active skills discovered on VPS: `agency-lead-generation-standalone`, `ayo-chief-of-staff`, `meet-mp3`, `personal-os`, `wordpress-theme-port`.

Related active cron jobs (must remain untouched):
- `01e34f294da5` — `Rigga Lagos and Ronniespecials — inbound WhatsApp alerts only` (`every 2m`, `Africa/Lagos`) — directly monitors `#1 Rigga Lagos` and `#4 Ronniespecials` from `agency-prospects.jsonl`.
- `028ea0bae9ec` — `Private WhatsApp prospect triage • no outbound replies` (`every 2m`).

### 1.3 Execution History Findings (`executions.db` & `output/3580d445c8fa/`)

- **14 total runs** (`2026-12-16` to `2026-12-29`).
- **4 resolved `rate_limit` incidents** in `cron_incidents` (`2026-12-22`, `2026-12-23`, `2026-12-24`, `2026-12-25` — all Gemini HTTP 429, closed `2026-12-26T09:05:01`). No JSONL entries were added on Dec 22–25.
- **Unattended write block on `2026-12-29`:** The `09:05:12` output explicitly reported: *"could not append today's leads: the unattended write was blocked."* Yet both JSONL files have modification times of `2026-12-29 09:16:31` / `09:16:49` (+0100) containing rows #46–50 (direct) and #23–25 (freelance). *(Verified fact: the timestamp is ~11 minutes after the cron finished; who/what appended them at 09:16 is unverified — do not assume.)*
- **Note on `"429"` text in Dec 26/28/29 outputs:** Raw text grep matched `"429"` in those outputs, likely from carried-over prior history via `context_from: ["self"]` (verified file growth: `18 KB → 68.9 KB`), while `cron_incidents` shows **zero** new incidents after Dec 25 and `last_status` is `"ok"`. *(Recommendation: remove `context_from: ["self"]` in the replacement job to prevent unbounded context bloat.)*

### 1.4 What Would Be Lost If `3580d445c8fa` Were Retired Naively

1. **Daily freelance marketplace pipeline (`agency-freelance.jsonl`):** Scanning Freelancer, PeoplePerHour, Workana, Upwork, and Contra for Nigeria-eligible remote contracts (target `~$50/hr` or comparable fixed-price). The standalone SQLite engine currently has **no freelance marketplace fields** (no `job_id`, `budget`, `currency`, `deadline`, `proposals`, `platform_eligibility`) and no freelance skill workflow.
2. **WhatsApp daily delivery:** `deliver: "origin"` sends a formatted two-section shortlist directly to Oluwaseun's WhatsApp every morning at 09:00 WAT. The standalone skill only writes Markdown files to disk.
3. **Hard-coded personal exclusion rules:**
   - `Jeremiah Abiodun` / perfume business
   - `Victor Ogunola`
   - Existing retainer client
   - Pastor's wife  
   *(None of these exist in SQLite or `agency-lead-generation-standalone/SKILL.md`.)*
4. **Google Maps discovery guidance & cookie-consent handling** (and the reminder that missing website links do not prove absence of a website).
5. **Tracking verification rule:** Legacy job explicitly requires verifying writes before claiming completion and never using inline shell scripts to rewrite ledgers. (SQLite CLI `ingest` handles this far more safely and atomically.)
6. **Stale prompt item (intentionally NOT worth carrying over):** *"User needs ₦200,000 before 2026-12-31"* — expires in 2 days and should be removed or parameterized.

---

## 2. Legacy-to-SQLite Reconciliation

Comparison performed strictly using `scoring.py`'s `normalize_domain()` and `normalize_company_name()` against all **8** rows currently in `/root/.hermes/standalone-leadgen/data/agency_leads.sqlite`:

- `Dentline Clinic` (`dentlineclinic.com`)
- `Fav Fare The Clinic` (`favfare.com.ng`)
- `Ekesons Parcel Service Limited` (`epsng.org`)
- `FC&I Nigeria Limited` (`fcandiglobal.com`)
- `Eventful Nigeria Limited` (`eventfulnigeria.com`)
- `Metro Property Management Limited` (`metropml.com`)
- `L'ECOLE Consulting` (`lecoleconsulting.com`)
- `Haven Lagos` (`havenlagos.com`)

**Verified Overlap:** **`0 / 50`** direct prospects match any SQLite record by exact normalized domain or exact normalized name.

### 2.1 Complete Reconciliation Table — All 50 Legacy Direct Prospects (`agency-prospects.jsonl`)

> **Schema note:** **0 of 50** legacy direct records include a `location` field in the JSONL file (marked `missing` below). **0 of 50** carry rubric scores, `evidence_confidence`, or structured `verified_facts`/`observations`/`unverified`. **No fuzzy matching was used.**

| # | Date | Business Name | Legacy Source File | Normalized Domain | Location (JSONL) | SQLite Match | Match Confidence | Conflicting / Missing Info | Recommended Action |
|---:|---|---|---|---|---|---|---|---|---|
| 1 | 2026-12-16 | Rigga Lagos | `agency-prospects.jsonl` | `riggalagos.com` | missing | None | None | No `need`, no `location`, no scores; **actively watched by cron `01e34f294da5`** | **Review manually** (active watch target) |
| 2 | 2026-12-16 | The Freeme Space | `agency-prospects.jsonl` | `thefreemespace.com` | missing | None | None | No `need`, no `location`, no scores | **Migrate** (as unverified `new`, DNC=1) or **re-research** |
| 3 | 2026-12-16 | Zuzu Delights | `agency-prospects.jsonl` | `zuzudelights.com` | missing | None | None | No `need`, no `location`, no scores | **Migrate** (seed/DNC=1) or **re-research** |
| 4 | 2026-12-16 | Ronniespecials | `agency-prospects.jsonl` | `ronniespecials.com` | missing | None | None | No `need`, no `location`, no scores; **actively watched by cron `01e34f294da5`** | **Review manually** (active watch target) |
| 5 | 2026-12-16 | WashAmClean | `agency-prospects.jsonl` | `washamclean.com` | missing | None | None | No `need`, no `location`, no scores | **Migrate** (seed/DNC=1) or **re-research** |
| 6 | 2026-12-17 | Laraholic LTD | `agency-prospects.jsonl` | `laraholic.ng` | missing | None | None | No `location`, no scores; has `need` & alt contact | **Migrate** (as `new`, DNC=1, `low` conf) |
| 7 | 2026-12-17 | Ifeco Worldwide Wears & Designers House | `agency-prospects.jsonl` | `ifecoworldwidedesigners.online` | missing | None | None | No `location`, no scores; has `need` & alt contact | **Migrate** (as `new`, DNC=1, `low` conf) |
| 8 | 2026-12-17 | Libertine Resort | `agency-prospects.jsonl` | `libertinelagos.com` | missing | None | None | No `location`, no scores; has `need` & alt contact | **Migrate** (as `new`, DNC=1, `low` conf) |
| 9 | 2026-12-17 | Uno Hardware | `agency-prospects.jsonl` | `unohardware.com` | missing | None | None | No `location`, no scores; has `need` & alt contact | **Migrate** (as `new`, DNC=1, `low` conf) |
| 10 | 2026-12-17 | Dooshima Beach Club Lagos | `agency-prospects.jsonl` | `dooshimabeachlagos.com` | missing | None | None | No `location`, no scores; email domain differs (`lionhospitalitypartners.com`) | **Migrate** (note parent email domain, DNC=1) |
| 11 | 2026-12-18 | Lois Signature Makeup Studio | `agency-prospects.jsonl` | `loissignature.com` | missing | None | None | No `location`, no scores; has `need` | **Migrate** (as `new`, DNC=1, `low` conf) |
| 12 | 2026-12-18 | Diva Cakes | `agency-prospects.jsonl` | `divacakes.com.ng` | missing | None | None | No `location`, no scores; has `need` & `contact_source` | **Migrate** (as `new`, DNC=1, `low` conf) |
| 13 | 2026-12-18 | Hans & René | `agency-prospects.jsonl` | `hansandrene.com` | missing | None | None | **`contact` is a URL** (not direct email/phone); no `location`, no scores | **Review manually** (extract direct contact) |
| 14 | 2026-12-18 | MIEN TREATS | `agency-prospects.jsonl` | `mientreats.com` | missing | None | None | No `location`, no scores; has `need` | **Migrate** (as `new`, DNC=1, `low` conf) |
| 15 | 2026-12-18 | Love & Treats | `agency-prospects.jsonl` | `lovetreats.com.ng` | missing | None | None | No `location`, no scores; has `need` | **Migrate** (as `new`, DNC=1, `low` conf) |
| 16 | 2026-12-19 | Vaniti Lagos | `agency-prospects.jsonl` | `vanitilagos.com` | missing | None | None | No `location`, no scores; has `need` | **Migrate** (as `new`, DNC=1, `low` conf) |
| 17 | 2026-12-19 | Nimbus Nook Apartments | `agency-prospects.jsonl` | `nimbusnookapartments.com` | missing | None | None | No `location`, no scores; has `need` | **Migrate** (as `new`, DNC=1, `low` conf) |
| 18 | 2026-12-19 | Jbloomify Nails & Beauty | `agency-prospects.jsonl` | `jbloomify-nailsandbeauty.lovable.app` | missing | None | None | **Builder subdomain** (`.lovable.app`); no `location`, no scores | **Review manually** (verify custom domain/status) |
| 19 | 2026-12-19 | Koko's Luxury Spa | `agency-prospects.jsonl` | `cal.com` | missing | None | None | **CRITICAL: Shared domain `cal.com`** — unique domain index would block any other Cal.com prospect! | **Review manually** (do NOT store `cal.com` in `normalized_domain`) |
| 20 | 2026-12-19 | Ade’s Luxury Massage & Spa | `agency-prospects.jsonl` | `adeluxurymassage.lovable.app` | missing | None | None | **Builder subdomain** (`.lovable.app`); no `location`, no scores | **Review manually** (verify custom domain/status) |
| 21 | 2026-12-20 | Laundry4all | `agency-prospects.jsonl` | `laundry4all.com` | missing | None | None | No `location`, no scores; has `need` & `contact_source` | **Migrate** (as `new`, DNC=1, `low` conf) |
| 22 | 2026-12-20 | O'math Truck Driving School | `agency-prospects.jsonl` | `omathtruckdrivingschool.com` | missing | None | None | No `location`, no scores; has `need` | **Migrate** (as `new`, DNC=1, `low` conf) |
| 23 | 2026-12-20 | Absolute HSE Co. | `agency-prospects.jsonl` | `absolutehseco.org` | missing | None | None | No `location`, no scores; has `need` | **Migrate** (as `new`, DNC=1, `low` conf) |
| 24 | 2026-12-20 | Astra Cleaners | `agency-prospects.jsonl` | `astracleaners.com` | missing | None | None | No `location`, no scores; has `need` | **Migrate** (as `new`, DNC=1, `low` conf) |
| 25 | 2026-12-20 | Fateema Laundromat | `agency-prospects.jsonl` | `fateemalaundry.com` | missing | None | None | No `location`, no scores; has `need` | **Migrate** (as `new`, DNC=1, `low` conf) |
| 26 | 2026-12-21 | Xplora Bliss Travels | `agency-prospects.jsonl` | `xplorabliss.com` | missing | None | None | No `location`, no scores; has `need` | **Migrate** (as `new`, DNC=1, `low` conf) |
| 27 | 2026-12-21 | Zoab Leisure Lifestyle | `agency-prospects.jsonl` | `zoablifestyle.com` | missing | None | None | No `location`, no scores; has `need` & WhatsApp channel | **Migrate** (as `new`, DNC=1, `low` conf) |
| 28 | 2026-12-21 | Boatcruiselagos | `agency-prospects.jsonl` | `boatcruiselagos.com` | missing | None | None | No `location`, no scores; has `need` | **Migrate** (as `new`, DNC=1, `low` conf) |
| 29 | 2026-12-21 | Terraform Hotel | `agency-prospects.jsonl` | `terraformhotel.com` | missing | None | None | No `location`, no scores; has `need` | **Migrate** (as `new`, DNC=1, `low` conf) |
| 30 | 2026-12-21 | Swiss Waves | `agency-prospects.jsonl` | `swisswaves.online` | missing | None | None | **`contact` is a URL** (`book-now/` button); no `location`, no scores | **Review manually** (extract direct contact) |
| 31 | 2026-12-26 | Aquile Superior Prints | `agency-prospects.jsonl` | `aqsprint.com` | missing | None | None | No `location`, no scores; has `need` | **Migrate** (as `new`, DNC=1, `low` conf) |
| 32 | 2026-12-26 | Captures Studio | `agency-prospects.jsonl` | `capturesstudio.ng` | missing | None | None | No `location`, no scores; has `need` & WhatsApp channel | **Migrate** (as `new`, DNC=1, `low` conf) |
| 33 | 2026-12-26 | Tocar Hire | `agency-prospects.jsonl` | `tocarhirecarrental.com.ng` | missing | None | None | No `location`, no scores; has `need` & WhatsApp channel | **Migrate** (as `new`, DNC=1, `low` conf) |
| 34 | 2026-12-26 | Dumotride Car Rentals | `agency-prospects.jsonl` | `dumotridecarrentals.com.ng` | missing | None | None | No `location`, no scores; has `need` | **Migrate** (as `new`, DNC=1, `low` conf) |
| 35 | 2026-12-26 | Safety Plus Car Hire | `agency-prospects.jsonl` | `safetypluscarhire.com` | missing | None | None | No `location`, no scores; has `need` | **Migrate** (as `new`, DNC=1, `low` conf) |
| 36 | 2026-12-27 | Spin Cycle Pro | `agency-prospects.jsonl` | `spincyclepro.com` | missing | None | None | No `need`, no `location`, no scores | **Migrate** (seed/DNC=1) or **re-research** |
| 37 | 2026-12-27 | Caperberry Laundry | `agency-prospects.jsonl` | `caperberrylaundry.com` | missing | None | None | No `need`, no `location`, no scores | **Migrate** (seed/DNC=1) or **re-research** |
| 38 | 2026-12-27 | MACKO Laundry | `agency-prospects.jsonl` | `mackoglobal.com` | missing | None | None | No `need`, no `location`, no scores | **Migrate** (seed/DNC=1) or **re-research** |
| 39 | 2026-12-27 | Dough-Re-Mi Bakery | `agency-prospects.jsonl` | `vinacreationz.com` | missing | None | None | Brand vs domain mismatch (`vinacreationz.com`); no `need`, no `location` | **Review manually** (confirm domain ownership) |
| 40 | 2026-12-27 | Cakes by Tegz | `agency-prospects.jsonl` | `cakesbytegz.com` | missing | None | None | **`contact` is a URL + text note**; no `need`, no `location` | **Review manually** (extract direct contact) |
| 41 | 2026-12-28 | POLITYMOS LTD | `agency-prospects.jsonl` | `politymos.com` | missing | None | None | No `need`, no `location`, no scores | **Migrate** (seed/DNC=1) or **re-research** |
| 42 | 2026-12-28 | Lekki Laundry & Dry Cleaning Hub | `agency-prospects.jsonl` | `lekkilaundry.com.ng` | missing | None | None | No `need`, no `location`, no scores | **Migrate** (seed/DNC=1) or **re-research** |
| 43 | 2026-12-28 | Wash Depot Laundry Express | `agency-prospects.jsonl` | `washdepotlaundryexpress.com` | missing | None | None | No `need`, no `location`, no scores | **Migrate** (seed/DNC=1) or **re-research** |
| 44 | 2026-12-28 | Washneat | `agency-prospects.jsonl` | `washneat.com` | missing | None | None | No `need`, no `location`, no scores | **Migrate** (seed/DNC=1) or **re-research** |
| 45 | 2026-12-28 | Pepe Sparkle Laundry | `agency-prospects.jsonl` | `pepesparklelaundry.com` | missing | None | None | No `need`, no `location`, no scores | **Migrate** (seed/DNC=1) or **re-research** |
| 46 | 2026-12-29 | Tito Cakes & Events | `agency-prospects.jsonl` | `titocakesandevents.com` | missing | None | None | **`status: alias exclusion unconfirmed; hold outreach`**; no `need` | **Review manually** (confirm vs exclusion list) |
| 47 | 2026-12-29 | Paradis Lagos | `agency-prospects.jsonl` | `paradislagos.com` | missing | None | None | **`status: alias exclusion unconfirmed; hold outreach`**; no `need` | **Review manually** (confirm vs exclusion list) |
| 48 | 2026-12-29 | Dulles Lagos | `agency-prospects.jsonl` | `dulleslagos.com` | missing | None | None | **`source: null`** + **`alias exclusion unconfirmed; hold outreach`** | **Review manually** (verify live source + exclusions) |
| 49 | 2026-12-29 | Salt Beach | `agency-prospects.jsonl` | `mysaltbeach.com` | missing | None | None | **`status: alias exclusion unconfirmed; hold outreach`**; PDF source | **Review manually** (confirm vs exclusion list) |
| 50 | 2026-12-29 | BeautyKrest Spa & Salon | `agency-prospects.jsonl` | `beautykrest.com.ng` | missing | None | None | **`status: alias exclusion unconfirmed; hold outreach`**; no `need` | **Review manually** (confirm vs exclusion list) |

**Action Totals (50 Direct Prospects):**
- Already represented in SQLite: **`0`**
- Migrate (dedupe-seed / `new`, `do_not_contact=1`, `low` conf, pending re-research): **`36`** *(rows #2–3, #5–12, #14–17, #21–29, #31–38, #41–45)*
- Review manually before migration: **`14`** *(2 active watch targets `#1, #4`; 3 URL-as-contact `#13, #30, #40`; 3 shared/builder domains `#18, #19, #20`; 1 brand/domain mismatch `#39`; 5 alias-exclusion-unconfirmed holds `#46–50`)*
- Exclude outright: **`0`** *(confirm `#46–50` against unnamed retainer client / pastor's wife before clearing)*

### 2.2 Summary of Legacy Freelance Listings (`agency-freelance.jsonl`)

- **25 unique listings** (`2026-12-16` to `2026-12-29`), **0 duplicate URLs**, **0 duplicate `(platform, id)` pairs**.
- Platforms: `Freelancer` (`12`), `PeoplePerHour` (`12`), `Workana` (`1`).
- Missing `id` field on **4** rows: `#8` (Workana), `#23`, `#24`, `#25` (all Freelancer, added `2026-12-29`).
- **Recommended action:** **Exclude from `agency_leads.sqlite` direct-prospect migration** (they are time-sensitive marketplace posts, many expiring within 2–29 days) **and** keep `agency-freelance.jsonl` untouched until you decide whether to run a separate freelance cron or add a dedicated `freelance_opportunities` table to SQLite.

---

## 3. Missing Records & Duplicate Findings

1. **Zero cross-system overlap today:** All 50 legacy direct prospects are absent from `agency_leads.sqlite`, and all 8 SQLite prospects are absent from `agency-prospects.jsonl`. **Risk:** Without seeding legacy records (or checking `agency-prospects.jsonl` during dedupe), the standalone engine will rediscover and present already-researched businesses like `WashAmClean` or `Diva Cakes` as "new."
2. **Zero internal duplicates:** Both `agency-prospects.jsonl` (by normalized domain, name, and contact) and `agency-freelance.jsonl` (by URL and `(platform, id)`) have zero internal duplicates.
3. **Shared-domain deduplication hazard (`cal.com`):** Row `#19 Koko's Luxury Spa` uses `cal.com` as its `domain`. Because `idx_prospects_unique_domain` enforces global uniqueness on non-null `normalized_domain`, ingesting `cal.com` would block every future Cal.com-hosted business. **Fix:** Maintain a small blocklist of shared booking/builder hostnames (`cal.com`, `calendly.com`, `linktr.ee`, `instagram.com`, `facebook.com`) in `normalize_domain()` or leave `normalized_domain = NULL` for shared hosts (keeping the full URL in `website_url`/`primary_source_url`).
4. **Incomplete legacy data:** `50/50` missing `location`, `15/50` missing `need`, `1/50` missing `source` (`#48 Dulles Lagos`), `3/50` storing URLs/text in `contact` (`#13, #30, #40`), and `5/50` holding outreach pending alias-exclusion checks (`#46–50`).
5. **Unverified exclusion aliases:** All 5 records from `2026-12-29` (`#46–50`) explicitly warn that the unnamed retainer client and pastor's wife could not be ruled out. Those must remain `do_not_contact = 1` until confirmed by the owner.

---

## 4. Database Readiness Assessment

Verified read-only on `/root/.hermes/standalone-leadgen/data/agency_leads.sqlite`:

| Component | Current State | Assessment |
|---|---|---|
| SQLite files | `agency_leads.sqlite` (`90,112 B`), `-wal` (`0 B`), `-shm` (`32,768 B`) | Healthy WAL checkpointed state |
| Integrity | `PRAGMA integrity_check` → `ok` | **Ready** |
| Durability & locking | `journal_mode = wal`, `synchronous = 2 (FULL)`, `busy_timeout = 5000 ms` | **Ready** for single-host concurrent reads/writes |
| Foreign keys | `PRAGMA foreign_keys = ON` per connection in `LeadStore._connect()` *(shows `0` on raw ad-hoc `sqlite3.connect`)* | **Ready** (via `LeadStore`) |
| Uniqueness constraints | Partial unique indexes on `normalized_domain` & `external_ref` | **Needs shared-host guard** (e.g., `cal.com`) |
| Backup & restore CLI | Online `Connection.backup()` + SHA-256 manifest + integrity check + `.pre-restore.bak` safety copy (tested) | **Ready, BUT 0 backups currently exist** in `backups/` |
| Failed-run recovery | `record_run()` uses `ON CONFLICT(run_id) DO UPDATE`, `BEGIN IMMEDIATE` transactions, `status` field (`running`/`completed`) | **Minor gap:** no explicit `status = 'failed'` handler on unhandled mid-run crash before report write |
| Freelance schema | `source_type` allows `'freelance'`, but no columns for `platform_job_id`, `budget_text`, `currency`, `deadline`, `proposals_count` | **Gap** if merging freelance into SQLite |

---

## 5. Reporting & Accounting Gaps

### 5.1 Pre-Ingestion Duplicate & Funnel Accounting Gap

In Phase 2.2, `runs` recorded `discovered_count=3, duplicate_count=0`, while Hermes actually discovered `4` web-search businesses, excluded `1` (`Silverbird Properties`), checked & excluded `1` existing duplicate (`Dentline Clinic`), and checked `3` preliminary names before calling `ingest`.

**Proposed canonical 8-stage run funnel (for Phase 3.1 enhancement, NOT implemented yet):**

| Metric | Meaning | Where Recorded |
|---|---|---|
| `candidates_discovered` | Total unique candidate businesses found during discovery | Batch JSON top-level `funnel` + `runs` |
| `candidates_inspected` | Remaining candidates that underwent HTTP/page inspection | Batch JSON top-level `funnel` + `runs` |
| `duplicates_excluded` | Pre-ingest `check-duplicate` skips + in-ingest `duplicate_skipped` | Batch JSON `excluded_duplicates[]` + `research_history` + `runs` |
| `created_count` | Brand-new `prospects` rows inserted in this run | `research_history` (`created`) + `runs` |
| `updated_count` | Pre-existing `prospects` legitimately updated with new evidence | `research_history` (`updated`) + `runs` |
| `qualified_count` | Created/updated rows in this run with `status = 'qualified'` | Derived from run-scoped rows + `runs` |
| `review_count` | Created/updated rows in this run with `status = 'review'` | Derived from run-scoped rows + **add column to `runs`** |
| `rejected_count` | Candidates rejected due to validation error or unverified site | Batch JSON `rejected_candidates[]` + `runs` |

*(Plus add optional `excluded_reason` to record why candidates like `Silverbird Properties` or `personal_exclusion_match` were skipped.)*

### 5.2 Other Reporting Gaps

- **No WhatsApp-sized summary output** from `reporting.py` (8.6 KB Markdown reports are great on disk but too long for a daily WhatsApp message). Add a concise `--format whatsapp` summary mode later if WhatsApp delivery is retained.
- **Historical `Ekesons Parcel Service Limited` record** still holds the pre-2.1 HTML-comment observation (intentionally preserved).
- **No automated backup verification** or stale-run alerting inside `leadgen_cli.py`.
- **`report --date`** still filters by `last_researched_at` for backward compatibility (always use `--run-id` in scheduled runs).

---

## 6. Proposed Cron Replacement Configuration (DESIGN ONLY — NOT APPLIED)

> **Important:** Do **NOT** create a second daily lead-gen job. Once approved, edit `3580d445c8fa` in place (or pause `3580d445c8fa` and test before deleting/replacing — never let both run simultaneously).

```json
{
  "id": "3580d445c8fa",
  "name": "Ayo — daily agency prospects (standalone SQLite)",
  "skills": ["agency-lead-generation-standalone"],
  "skill": "agency-lead-generation-standalone",
  "schedule": {
    "kind": "cron",
    "expr": "0 9 * * *",
    "display": "0 9 * * *"
  },
  "timezone": "Africa/Lagos",
  "enabled": true,
  "deliver": "origin",
  "origin": {
    "platform": "whatsapp",
    "chat_id": "250143274229817@lid",
    "chat_name": "Oluwaseun Snr"
  },
  "context_from": [],
  "catch_up": true,
  "reasoning_effort": "medium",
  "workdir": "/root/.hermes/standalone-leadgen",
  "prompt": "Run the installed agency-lead-generation-standalone skill for today's Africa/Lagos date. Do NOT modify any Personal OS files, legacy JSONL files, cron jobs, scripts, or SKILL.md. Do NOT send outreach, bids, or form submissions. EXCLUSIONS (always exclude and mark in limitations if encountered): Jeremiah Abiodun / perfume business, Victor Ogunola, existing retainer client, pastor's wife, and any existing record in /root/.hermes/standalone-leadgen/data/agency_leads.sqlite. Follow the strict 11-step research-before-ingestion workflow: (1) discover 3-5 new Lagos businesses across diverse sectors needing web dev, redesign, workflow/CRM automation, or AI customer engagement; (2) run leadgen_cli.py check-duplicate on EVERY candidate before deep research; (3) exclude duplicates and record them in limitations; (4) complete ALL HTTP inspections across /, /about, /services, /contact, /book before ingestion, stripping HTML comments and hidden markup via scoring.strip_html_comments_and_hidden_markup; (5) record exact URLs and HTTP status/redirect chains; (6) separate verified_facts, observations, unverified, and missing_info (never treat 404 on guessed paths or missing static <form> as proof of defects); (7) score honestly on the 100-pt rubric with independent evidence_confidence and do_not_contact=true; (8) write /root/.hermes/standalone-leadgen/tmp/candidates-<YYYY-MM-DD>.json with research_completed=true; (9) run python3 /root/.hermes/standalone-leadgen/leadgen_cli.py ingest --input <file> --require-research-complete; (10) verify returned run_id with leadgen_cli.py status and report path exists; (11) if ANY command fails or ingest exits non-zero, explicitly report FAILED with the exact error and NEVER claim completion. Deliver a concise WhatsApp summary showing run_id, report path, funnel counts, top ranked prospects (name, sector, score, confidence, status, DNC=restricted, one-line opportunity, draft-only flag), and access gaps/limitations."
}
```

**Design choices highlighted for owner decision:**
- Sets `context_from: []` to stop the daily prompt bloat (`18 KB → 68.9 KB`).
- **Leaves freelance marketplace scanning OUT of this job** until you choose between:
  - **Option A:** Keep a separate lightweight freelance-only cron job writing to `agency-freelance.jsonl`.
  - **Option B:** Extend SQLite with a `freelance_opportunities` table and include both sections in one job.
- Keeps `ayo-chief-of-staff` skill **completely untouched**.
- Preserves WhatsApp delivery (`deliver: "origin"`) and all 4 personal exclusion names.

---

## 7. Backup & Rollback Plan

### 7.1 Mandatory Pre-Migration Backups

Store under `/root/.hermes/standalone-leadgen/backups/pre-phase3-<YYYYMMDD-HHMMSS>/` (`chmod 700`):

1. `agency_leads.sqlite` via `python3 /root/.hermes/standalone-leadgen/leadgen_cli.py backup --dest <dir>` (online atomic backup + `.sha256`).
2. `cp -p /root/.hermes/agency-prospects.jsonl <dir>/` + `sha256sum`
3. `cp -p /root/.hermes/agency-freelance.jsonl <dir>/` + `sha256sum`
4. `cp -p /root/.hermes/cron/jobs.json <dir>/` + `sha256sum`
5. `cp -p /root/.hermes/prospect-monitor/events.db <dir>/` + `sha256sum`
6. `cp -rp /root/.hermes/standalone-leadgen/reports <dir>/reports-snapshot`
7. Copy of pre-migration `3580d445c8fa` JSON entry exported separately as `cron-3580d445c8fa-original.json`.

### 7.2 Verification

- Run `sha256sum -c` on every backed-up file.
- Run `PRAGMA integrity_check` read-only on the backed-up SQLite snapshot (must return `ok`).
- Confirm backed-up prospect count matches live count (`8` before backfill, or `8 + migrated` after).

### 7.3 Rollback Procedure

If the migrated scheduled run fails, corrupts data, or drops required output:

1. Pause or revert `3580d445c8fa` prompt/skill back to `cron-3580d445c8fa-original.json` (preserving all other 42 cron jobs — do NOT blindly overwrite the entire `jobs.json` because live 2-minute watch jobs update `last_run_at`).
2. Restore SQLite (only if corrupted) via:
   ```bash
   python3 /root/.hermes/standalone-leadgen/leadgen_cli.py restore \
     --backup <backup_sqlite_path> --confirm-restore=YES
   ```
3. Legacy JSONL files remain **read-only / unmodified** during migration, so reverting `3580d445c8fa` immediately resumes the legacy workflow with zero data loss.

### 7.4 Preventing Double-Processing Between Legacy & Standalone

- **Single active scheduler:** Never enable a second daily lead-gen cron alongside `3580d445c8fa`.
- **Legacy dedupe seed:** Before switching `3580d445c8fa`, import approved legacy direct prospects (as `status='new'`, `do_not_contact=1`, `evidence_confidence='low'`, keeping `normalized_domain=NULL` for shared hosts like `cal.com`) **or** freeze `agency-prospects.jsonl` as a read-only archive referenced during `check-duplicate`.
- **Watch-job isolation:** Leave `01e34f294da5` (`Rigga Lagos` / `Ronniespecials`) and `028ea0bae9ec` untouched.

---

## 8. Exact Migration Steps (Future Phases — Not Executed)

1. **Phase 3.1 (Owner decisions + small code hardening, local → VPS):**
   - Resolve the 4 owner decisions in §10 (freelance handling, legacy backfill scope, alias-exclusion clearance for `#46–50`, WhatsApp summary format).
   - Add shared-domain blocklist guard (`cal.com`, etc.) to `scoring.py` / `db.py`.
   - Add canonical 8-stage funnel counters (`inspected_count`, `review_count`, `pre_ingest_duplicates`) to `runs` & `reporting.py` and explicit `status='failed'` run tracking.
   - Add `--format whatsapp` concise summary option if desired.
   - Update unit tests (`test_standalone.py`), deploy, and verify on VPS.
2. **Phase 3.2 (Pre-migration backup + optional legacy backfill):**
   - Create full backup bundle from §7.1 and verify checksums + SQLite integrity.
   - Perform **owner-approved** one-time backfill of selected legacy direct prospects (marking `do_not_contact=1`, `evidence_confidence='low'`, `source_platform='legacy_jsonl_backfill'`). Never auto-backfill `#46–50` until exclusion aliases are confirmed.
3. **Phase 3.3 (Dry-run unattended cron-equivalent test):**
   - Run one manual `--oneshot` execution using the exact proposed cron prompt (confirming unattended SQLite writes succeed — unlike the legacy `09:05:12` JSONL patch block!).
   - Verify WhatsApp formatting without sending live outreach.
4. **Phase 3.4 (Cutover of `3580d445c8fa`):**
   - Update `3580d445c8fa` in place (single job, `0 9 * * *` `Africa/Lagos`, `context_from: []`).
   - Monitor the first 3 consecutive morning runs (09:00 WAT) for clean completion, run-isolated reports, zero duplicates, and successful WhatsApp delivery.
5. **Phase 3.5 (Automated backup cron — optional):**
   - Add a lightweight daily/weekly `leadgen_cli.py backup` job with retention pruning (e.g. keep last 30 backups).

---

## 9. Risks & Mitigations

| Risk | Severity | Likelihood | Mitigation |
|---|---|---|---|
| **Losing daily freelance marketplace pipeline** if `3580d445c8fa` switches blindly | High | Certain (if unaddressed) | Choose Option A (separate freelance cron) or Option B (SQLite `freelance_opportunities` table) before cutover |
| **Shared booking domain (`cal.com`) blocks unrelated prospects** | High | Medium | Blocklist shared hostnames from `normalized_domain` unique index before backfilling `#19` |
| **Personal exclusion violation** (retainer client, pastor's wife, Jeremiah, Victor) | High | Medium | Embed explicit exclusions in cron prompt & `SKILL.md`; keep `#46–50` restricted until owner clears |
| **Rediscovering already-researched legacy prospects** (`0/50` in SQLite) | Medium | High | Backfill approved legacy rows as `do_not_contact=1` dedupe seeds before cutover |
| **Unattended write block** (seen on Dec 29 legacy JSONL patch) | Medium | Medium | Test `leadgen_cli.py ingest` under exact cron tool permissions before cutover |
| **Zero backups exist today** | Medium | Certain (until fixed) | Execute §7.1 backup bundle before any Phase 3.1/3.2 write |
| **Provider rate limits** (Dec 22–25 Gemini 429 outage) | Medium | Low–Medium | Keep `context_from: []` to cut token/call bloat; retain explicit failure alerting |
| **Dual-run duplication** | Medium | Low | Edit `3580d445c8fa` in place; never run two daily direct-prospect crons concurrently |

---

## 10. Explicit List of Changes Requiring Owner Approval

No production change will be made until you explicitly approve each item below:

1. **Freelance pipeline choice:** Option A (split into a separate freelance-only cron keeping `agency-freelance.jsonl`) **or** Option B (extend SQLite schema with a `freelance_opportunities` table) **or** Option C (retire freelance scanning).
2. **Legacy direct backfill scope:** Approve migrating the `36` clean legacy prospects as `new` / `low` confidence / `do_not_contact=1` dedupe seeds (plus instructions for the `14` manual-review rows — especially `#1/#4` watch targets and `#46–50` alias-exclusion holds).
3. **Personal exclusion clearance:** Confirm whether `#46–50` (`Tito Cakes & Events`, `Paradis Lagos`, `Dulles Lagos`, `Salt Beach`, `BeautyKrest Spa & Salon`) are clear of the unnamed retainer client and pastor's wife exclusions.
4. **Code hardening (Phase 3.1):** Approve adding shared-domain guard (`cal.com`, etc.), canonical 8-stage funnel counters, `status='failed'` run recovery, and concise WhatsApp summary output to `hermes/standalone-leadgen/`.
5. **Creating the pre-migration backup bundle** in `/root/.hermes/standalone-leadgen/backups/`.
6. **Updating cron job `3580d445c8fa`** in place (switching skill to `agency-lead-generation-standalone`, clearing `context_from`, removing stale `₦200,000 before 2026-12-31` text).
7. **Adding a recurring automated backup cron** (optional, separate from `3580d445c8fa`).
8. **Any future Personal OS CRM integration / sync** (remains completely decoupled in Phase 3).

