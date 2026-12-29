# Phase 3.4.1 — Corrected Production Cutover Specification (Standalone Hermes Agency Lead Generation)

**Date:** 2026-12-29  
**Repository:** `c:\Users\HP\OneDrive\Documents\Personal-OS`  
**Target VPS:** `ayo-vps` (`/root/.hermes/standalone-leadgen/`)  
**Deployed VPS Skill Baseline:** `agency-lead-generation-standalone` **`v1.3.0`**  
**Canonical Timezone:** `Africa/Lagos` (`WAT`, `UTC+1`)  
**Supersedes:** `docs/STANDALONE_HERMES_PHASE_3_4_CUTOVER_PLAN.md`  
**Companion Decision Register:** `docs/AGENCY_CRM_V1_3_DECISION_REGISTER.md` (§5 Addendum)  
**Document Mode:** **DOCUMENTATION-ONLY SPECIFICATION (STAGE 1)** — zero live-system operations, zero VPS connections, zero source-code edits, zero database writes, zero cron edits, zero unattended runs, zero outbound communications.

---

## Epistemic Classification Legend

Every statement in this specification distinguishes four strict categories:

- **`[VERIFIED FACT]`** — Established directly from local repository files (`hermes/standalone-leadgen/*.py`, `SKILL.md`) or previously captured read-only VPS audit outputs (Phases 3.0–3.3.2).
- **`[PROPOSED FUTURE CONFIGURATION]`** — Owner-selected target configuration that has **not** yet been applied to `ayo-vps` and, where noted, awaits Stage 3 remote verification.
- **`[REQUIREMENT NOT YET IMPLEMENTED]`** — Mandatory engineering safeguard required by Phase 3.4.1 that **does not exist in deployed `v1.3.0` today** and must be implemented, unit-tested, and deployed under separate authorization prior to production cron activation.
- **`[REQUIRES SEPARATE OWNER AUTHORIZATION]`** — Operational or deployment step strictly prohibited until explicitly authorized in a later stage.

---

## 1. Executive Summary

### 1.1 Deployed Software vs. Validated Unattended Production Operation

- **`[VERIFIED FACT]` Deployed baseline:** Standalone Hermes Agency Lead Generation **`v1.3.0`** is deployed on `ayo-vps` and passed **`39/39`** isolated Python unit tests (`Python 3.12.3`, `sqlite3 3.45.1`) and `9/9` module compilation checks. The live SQLite database (`agency_leads.sqlite`) holds **`47` prospects**, **`95` sources**, **`47` research-history rows**, and **`5` runs** (`PRAGMA integrity_check = ok`, `journal_mode = wal`, **`47/47` `do_not_contact = 1`**).
- **`[VERIFIED FACT]` Not yet validated in unattended `v1.3.0` operation:** The Phase 3.3 unattended Hermes validation ran against **`v1.2.0`**, **not `v1.3.0`**. Zero unattended Hermes sessions have been executed against `v1.3.0`.
- **`[VERIFIED FACT]` Live cron unchanged:** All **`43`** Hermes cron jobs remain unchanged. Job **`3580d445c8fa`** (`"Ayo — daily agency prospects"`) remains enabled at `0 9 * * *` (`Africa/Lagos`) running `ayo-chief-of-staff`, not `agency-lead-generation-standalone`. Zero cron changes have been authorized or executed.

### 1.2 Summary of Authoritative Owner Decisions & Four Mandatory Corrections

This corrected specification incorporates authoritative Owner Decisions **`D1–D5`** (§3) and resolves four architectural gaps in the superseded Phase 3.4 draft:

1. **Mandatory Correction A — Deterministic Fail-Closed Personal-Exclusion Enforcement (`[REQUIREMENT NOT YET IMPLEMENTED]`):** Personal exclusions will **not** rely solely on prompt instructions. Before production cron cutover, the Python ingestion and persistence layer must deterministically load `/root/.hermes/standalone-leadgen/config/personal_exclusions.json` (`chmod 600`, untracked in Git), fail closed if the configuration is missing/unreadable/malformed, reject matches across normalized names, domains, URLs, aliases, and alternative candidate fields on **both** `INSERT` and `UPDATE` paths before any database write, never leak private identifiers into reports/logs, and pass **10** dedicated unit tests (§5).
2. **Mandatory Correction B — Non-Overwriting Daily Run ID & Sequential Retry Policy (`[REQUIREMENT NOT YET IMPLEMENTED]`):** Replaces `v1.3.0`'s current `ON CONFLICT(run_id) DO UPDATE` overwrite behavior in `LeadStore.record_run()` with immutable run history. Scheduled runs use `run_daily_YYYY-MM-DD` and never overwrite completed or failed runs; failed runs may be retried **only** via an explicitly authorized retry operation receiving unique sequential IDs (`run_daily_YYYY-MM-DD_retry_01`, `_retry_02`, ...), covered by **6** dedicated unit tests (§6).
3. **Mandatory Correction C — Mandatory Remote Verification of Proposed `09:15 Africa/Lagos` Schedule (`[PROPOSED FUTURE CONFIGURATION]`):** `15 9 * * *` (`09:15 Africa/Lagos`, `catch_up: false`) is strictly a **proposed** schedule, **not** yet proven contention-free (historical `3580d445c8fa` transcripts finished as late as `09:16:31`–`09:32:50` WAT during Dec 22–24 rate-limit backoffs). Stage 3 must remotely verify all 43 schedules, execution durations, scheduler concurrency, timezone handling, one-off job states, and provider quotas before Stage 4 activation (§8).
4. **Mandatory Correction D — Separate Research, Ingestion, Reporting & Overall Status Model (`[REQUIREMENT NOT YET IMPLEMENTED]`):** Replaces `v1.3.0`'s coupled `cmd_ingest()` error block (where a post-commit report error calls `mark_run_failed()` and falsely labels committed ingestion as `failed`) with independent tracking of **(1) `research_status`**, **(2) `ingestion_status`** (atomic batch DB commit), **(3) `reporting_status`** (independent Markdown and local-digest statuses), and **(4) `overall_status`** (`completed` vs. `completed_with_warnings` vs. `failed`), plus idempotent report-only retry with zero database re-ingestion, covered by **7** dedicated unit tests (§7).

---

## 2. Verified Current-State Baseline

### 2.1 Verified VPS Software & Database State (As of Phase 3.3.2 — `[VERIFIED FACT]`)

| Component | Verified Value | Status |
|---|---|---|
| VPS Package Path | `/root/.hermes/standalone-leadgen/` (`Python 3.12.3`, `sqlite3 3.45.1`) | Deployed |
| Active Skill Path | `/root/.hermes/skills/agency-lead-generation-standalone/SKILL.md` (`v1.3.0`, `enabled`, `cron_active: false`) | Deployed, Not Scheduled |
| `scoring.py` SHA-256 | `fe2a903b36c44019b5e84204f66fbc7abd7e1a42d64308646d01a0f5367e572d` (`19,194` B) | Verified |
| `db.py` SHA-256 | `584dd7aa56fd1b24c57b345fc1c365c0072a73a584f6c2df9594e76e4f220b08` (`52,121` B) | Verified |
| `reporting.py` SHA-256 | `7e20e37e4329a28454e836d62982dff508e12131c8f970cf6e533beacd1bc019` (`14,504` B) | Verified |
| `test_standalone.py` SHA-256 | `b7cb2747f052f98eef1486d3b006827d68ca22bd26075f3ce1678b2b32d637fb` (`51,038` B) | Verified |
| `SKILL.md` (`v1.3.0`) SHA-256 | `6840bdce171b94df38ac33a8a4ecf92d1fcc55945dd8cc88ce31d3bbe9aa2515` (`10,747` B) | Verified |
| Helper Modules (Unchanged in 3.3.2) | `leadgen_cli.py` (`4e37b187...`), `inspect_http.py` (`d86fd4ef...`), `backfill_legacy.py` (`a483ae9b...` VPS LF / `27a32fd3...` local CRLF) | Verified |
| VPS Test Suites | `39/39` passed (`10` HTTP inspection + `24` standalone + `5` backfill); `9/9` `py_compile` OK | Verified |
| SQLite Database | `/root/.hermes/standalone-leadgen/data/agency_leads.sqlite` (`PRAGMA integrity_check = ok`, `journal_mode = wal`) | Verified |
| SQLite Counts | `prospects = 47`, `sources = 95`, `research_history = 47`, `runs = 5` | Verified |
| Status & Confidence Breakdown | `new: 37, qualified: 2, review: 8` · `high: 1, medium: 10, low: 36` | Verified |
| DNC & Backfill Restrictions | **`47/47` `do_not_contact = 1`** (`36/36` `legacy_jsonl_backfill` restricted seeds; `0` duplicate domains/refs) | Verified |
| Legacy Files (Unmodified) | `agency-prospects.jsonl` (`5fa7d4b7...`, `50` rows), `agency-freelance.jsonl` (`693c0617...`, `25` rows), `prospect-monitor/events.db` (`367a7e86...`) | Verified |
| Hermes Cron & Gateway | `43` cron jobs; `3580d445c8fa` enabled at `0 9 * * *` `Africa/Lagos` (`skill: ayo-chief-of-staff`); `hermes-gateway.service` `MainPID=256926` running since `2026-12-15` | Verified |
| Unattended `v1.3.0` Validation | **`0` runs performed** (latest unattended validation was Phase 3.3 against `v1.2.0`) | **Not Yet Validated** |

### 2.2 Direct Code Audit of Gaps in Deployed `v1.3.0` (`[VERIFIED FACT]` → `[REQUIREMENT NOT YET IMPLEMENTED]`)

Inspection of `hermes/standalone-leadgen/leadgen_cli.py`, `db.py`, `scoring.py`, and `reporting.py` confirms that **none of the following Phase 3.4.1 safeguards exist in `v1.3.0` yet**:

1. **No deterministic exclusion loader or matcher:** `scoring.py`, `db.py`, and `leadgen_cli.py` do not read `/root/.hermes/standalone-leadgen/config/personal_exclusions.json`. Exclusions currently depend entirely on prompt compliance.
2. **`record_run()` overwrites existing `run_id` rows on conflict:** In `db.py` (`lines 726–776`), `LeadStore.record_run()` executes `INSERT INTO runs (...) VALUES (...) ON CONFLICT(run_id) DO UPDATE SET status = excluded.status, ...`. Re-running `leadgen_cli.py ingest --run-id run_daily_YYYY-MM-DD` today would overwrite a prior `completed` or `failed` run record instead of rejecting duplicate execution or requiring a sequential `_retry_NN` suffix.
3. **Coupled ingestion and reporting error handling:** In `leadgen_cli.py` (`lines 135–218`), `cmd_ingest()` commits each candidate individually via `store.upsert_prospect()` and then calls `render_daily_report()` and `write_daily_report()` inside the **same** outer `try:` block. If `write_daily_report()` raises an I/O or formatting exception after prospects have committed, the outer `except` calls `store.mark_run_failed()` — falsely marking the run `status = 'failed'` despite persisted database changes. Furthermore, `runs` currently has only a single `status` column (`running | completed | failed`) and a single `error_message` column.

> [!IMPORTANT]
> **Phase 3.5 Local Implementation Update (`2026-12-29`):** Sections 5, 6, and 7 (`v1.4.0` — Corrections A, B, and D) have now been **implemented and verified locally** in `hermes/standalone-leadgen/` (`68/68` Python tests passing locally; see `docs/STANDALONE_HERMES_PHASE_3_5_V1_4_0_REPORT.md`). However, **VPS deployment, Stage 2 unattended validation, Stage 3 remote contention verification, and Stage 4 cron cutover have NOT been performed or authorized**. The live VPS remains on `v1.3.0`.

---

## 3. Authoritative Owner Decisions

The following five owner decisions govern Phase 3.4:

| Decision ID | Topic | Authoritative Owner Decision | Operational Consequence |
|---|---|---|---|
| **D1** | **Cron Architecture** | **Option C1** — Retain existing cron `3580d445c8fa` narrowed in Stage 4 to **freelance-only discovery** (`agency-freelance.jsonl`); create **one dedicated standalone agency lead-generation cron** (`agency-lead-generation-standalone`); create **no** additional freelance cron; **never** merge freelance listings into SQLite. | Clean separation of direct agency SQLite pipeline from legacy freelance JSONL pipeline without disrupting Ayo Chief of Staff. |
| **D2** | **Delivery Policy** | **Local-only reports initially (`deliver: null`).** Zero WhatsApp delivery, zero email delivery, and zero outbound prospect communication from the new standalone agency cron. Any WhatsApp-format digest generated during validation must remain a local disk file/draft and must **never** be transmitted. | Eliminates external messaging side effects during initial production rollout. |
| **D3** | **Unattended `v1.3.0` Validation** | **Approved in principle** (one controlled `v1.3.0` unattended one-shot validation), strictly subject to the safeguards and preconditions in §9. **Not authorized for execution in this task.** | Requires explicit Stage 2 execution authorization before running Hermes. |
| **D4** | **Proposed Schedule** | **`15 9 * * *` (`09:15 Africa/Lagos`)**, **`catch_up: false`**. Treated strictly as a **proposed** schedule — **not yet proven free of scheduler or quota contention**. Mandatory Stage 3 remote verification required before Stage 4 activation. | Must not be activated until Stage 3 proves operational safety; if unsuitable, report evidence and recommend an alternative without silently changing `15 9 * * *`. |
| **D5** | **Personal Exclusions & Backups** | **Approve** restricted personal-exclusion configuration (`/root/.hermes/standalone-leadgen/config/personal_exclusions.json`) and deterministic fail-closed code enforcement. **Defer** creation of any automated backup cron; continue using verified manual backups before controlled operations. | Requires pre-cutover code implementation of §5; zero backup cron jobs may be created. |

---

## 4. Option C1 Target Architecture

### 4.1 Architecture Topology (`[PROPOSED FUTURE CONFIGURATION]`)

```mermaid
flowchart TD
  subgraph COS["1. Protected Ayo Chief-of-Staff & Monitors (Untouched)"]
    J_COS["97d191f00061 Morning Briefing (07:00 WAT)\n9675e7818226 Evening Check-in (20:00 WAT)\n90ca936a5443 Weekly Review (Sun 18:00 WAT)\nacf750818157 Gmail Watch (0 * * * *)\n077629a768aa Meet Watch (every 30m)\n01e34f294da5 & 028ea0bae9ec WhatsApp Inbound (every 2m)"]
  end

  subgraph FRL["2. Existing Cron 3580d445c8fa (Narrowed in Stage 4)"]
    J_3580["ID: 3580d445c8fa\nName: Ayo — daily agency prospects (or narrowed label)\nSchedule: 0 9 * * * (Africa/Lagos)\nSkill: ayo-chief-of-staff\nScope: Freelance marketplace discovery ONLY"] --> F_JSONL["/root/.hermes/agency-freelance.jsonl\n(Existing 25 records preserved;\nnever merged into SQLite)"]
  end

  subgraph AGY["3. New Dedicated Standalone Agency Cron (Created in Stage 4)"]
    J_NEW["Dedicated Standalone Agency Job\nProposed Schedule: 15 9 * * * (Africa/Lagos)\ncatch_up: false | context_from: [] | deliver: null\nSkill: agency-lead-generation-standalone\nWorkdir: /root/.hermes/standalone-leadgen"] --> INSP["inspect_http.py (stdlib HTTP)"]
    INSP --> EXCL["Deterministic Fail-Closed Guard:\nconfig/personal_exclusions.json (0600, untracked)"]
    EXCL --> SQLITE["Atomic Batch Ingestion & Status Engine:\ndata/agency_leads.sqlite (WAL)\nrun_daily_YYYY-MM-DD"]
    SQLITE --> RPTS["Local-Only Reports (Never Sent):\nreports/agency-leadgen-YYYY-MM-DD-<run>.md"]
  end

  LEG_ARC["/root/.hermes/agency-prospects.jsonl\n(Read-Only Frozen Archive — 50 rows, SHA-256 5fa7d4b7...)"]
```

### 4.2 Existing Cron `3580d445c8fa` Specification

- **`[VERIFIED FACT]` Current live configuration:**
  - `id`: `"3580d445c8fa"`
  - `name`: `"Ayo — daily agency prospects"`
  - `schedule`: `"0 9 * * *"` (`timezone: "Africa/Lagos"`, `enabled: true`, `catch_up: true`)
  - `skill` / `skills`: `"ayo-chief-of-staff"` / `["ayo-chief-of-staff"]`
  - Current prompt scope: Executes **both** direct business prospecting (`~/.hermes/agency-prospects.jsonl`) and public freelance marketplace discovery (`~/.hermes/agency-freelance.jsonl`), plus an expired cash-target clause (*"User needs ₦200,000 before 2026-12-31"*).
- **`[PROPOSED FUTURE CONFIGURATION]` Intended Stage 4 narrowed scope (`[REQUIRES SEPARATE OWNER AUTHORIZATION]`):**
  - **Freelance marketplace discovery only** (Upwork, Freelancer, PeoplePerHour, Contra, Workana, and comparable public marketplaces).
  - Continue appending verified remote listings to `/root/.hermes/agency-freelance.jsonl` without modifying or reformatting existing freelance records.
  - Remove **only** the direct-agency prospecting instructions (and references to `agency-prospects.jsonl`) and the expired `2026-12-31` cash-target instruction.
  - Preserve `ayo-chief-of-staff` skill files, WhatsApp delivery for the freelance shortlist (unless owner directs otherwise in Stage 4), and all 42 other cron jobs untouched.
  - Do **not** create any additional freelance cron job.

### 4.3 New Dedicated Standalone Agency Cron Specification (`[PROPOSED FUTURE CONFIGURATION]`)

| Parameter | Specified Value | Verification / Authorization Status |
|---|---|---|
| Job Role | Dedicated daily direct-agency prospect discovery, HTTP inspection, scoring, SQLite ingestion, and local Markdown reporting | `[PROPOSED FUTURE CONFIGURATION]` |
| Assigned Skill | `agency-lead-generation-standalone` (deployed baseline `v1.3.0`; requires pre-cutover hardening for Corrections A, B, D before Stage 4 activation) | `[VERIFIED FACT]` (`v1.3.0` deployed) / `[REQUIREMENT NOT YET IMPLEMENTED]` (Corrections A/B/D) |
| Working Directory | `/root/.hermes/standalone-leadgen` | `[PROPOSED FUTURE CONFIGURATION]` |
| SQLite Database | `/root/.hermes/standalone-leadgen/data/agency_leads.sqlite` | `[VERIFIED FACT]` (live baseline `47` rows) |
| Exclusion Config | `/root/.hermes/standalone-leadgen/config/personal_exclusions.json` (`0600`, `root:root`, untracked) | `[REQUIREMENT NOT YET IMPLEMENTED]` |
| Proposed Schedule | `15 9 * * *` (`09:15`) | `[PROPOSED FUTURE CONFIGURATION]` — **Mandatory Stage 3 remote contention verification required** |
| Timezone | `Africa/Lagos` | `[PROPOSED FUTURE CONFIGURATION]` |
| `catch_up` | `false` | `[PROPOSED FUTURE CONFIGURATION]` |
| `context_from` | `[]` (strict session-context isolation; zero cross-day prompt bloat) | `[PROPOSED FUTURE CONFIGURATION]` |
| `deliver` | `null` (**strictly local-only** — no WhatsApp, no email, no external prospect communication) | `[PROPOSED FUTURE CONFIGURATION]` (Owner Decision D2) |
| Primary Report Output | `/root/.hermes/standalone-leadgen/reports/agency-leadgen-YYYY-MM-DD-<run>.md` | `[VERIFIED FACT]` (path convention) |

---

## 5. Personal-Exclusion Enforcement Design (Mandatory Correction A)

> **Implementation Status:** **`[REQUIREMENT NOT YET IMPLEMENTED]`** — Must be implemented in Python (`exclusions.py` or `scoring.py` + `db.py` + `leadgen_cli.py`), verified by 10 automated tests, and deployed to `ayo-vps` under separate authorization before Stage 4 cron cutover.

### 5.1 Configuration File Security, Location & Schema

- **Canonical VPS Path:** `/root/.hermes/standalone-leadgen/config/personal_exclusions.json`
- **Filesystem Security:**
  - Parent directory `/root/.hermes/standalone-leadgen/config`: `chown root:root`, mode **`0700`**.
  - File `personal_exclusions.json`: `chown root:root`, mode **`0600`**.
- **Git Isolation:** Add `/hermes/standalone-leadgen/config/` and `**/personal_exclusions.json` to `.gitignore`. Never store private identities in repository code, test fixtures (tests must use synthetic names such as `"Synthetic Excluded Ventures Ltd"`), prompts, or Markdown reports.
- **No Guessed Identities:** During Stage 3 configuration preparation, populate **only** verified identifiers already present in the live VPS `3580d445c8fa` prompt/reference files and explicit owner-provided identifiers — **never invent or guess personal names, domains, or client identities**.

#### Authoritative `personal_exclusions.json` Schema (`schema_version: 1`)

```json
{
  "schema_version": 1,
  "fail_closed": true,
  "rules": [
    {
      "rule_id": "EX-001",
      "category": "personal_contact | retainer_client | family_community | restricted_hold",
      "enabled": true,
      "business_names": [],
      "aliases": [],
      "domains": [],
      "urls": [],
      "emails": [],
      "email_domains": [],
      "phones": [],
      "handles": []
    }
  ]
}
```

### 5.2 Fail-Closed Loading Contract

`ExclusionPolicy.load(path)` must execute **before** any SQLite write transaction begins in `leadgen_cli.py ingest`, `LeadStore.ingest_batch()`, `LeadStore.upsert_prospect()`, and `leadgen_cli.py check-duplicate`:

1. **Missing or unreadable file** (`FileNotFoundError`, `PermissionError`, `IsADirectoryError`, empty `0`-byte file) → raise `ExclusionConfigError("EXCLUSION_CONFIG_UNAVAILABLE")` (**fail closed**, `0` DB writes).
2. **Malformed JSON or invalid structure** (JSON parse error, non-object root, `schema_version != 1`, `fail_closed is not True`, `rules` not a non-empty list, duplicate `rule_id`, rule missing `rule_id`/`category`, or an enabled rule having zero non-empty identifier values across all match arrays) → raise `ExclusionConfigError("EXCLUSION_CONFIG_INVALID")` (**fail closed**, `0` DB writes).
3. **Disabled rules rejected or flagged:** To prevent accidental weakening, either disallow `"enabled": false` in `v1` (`ExclusionConfigError`) or require explicit schema opt-in; **recommended strict rule:** every rule in `personal_exclusions.json` must have `"enabled": true`.

### 5.3 Multi-Surface Normalization & Matching Rules

To prevent an excluded entity from entering SQLite through case differences, punctuation variations, corporate-suffix differences, URL variations, aliases, or alternative payload fields, both rule entries and candidate payloads must pass through deterministic canonicalizers:

1. **Name & Alias Canonicalization (`canonicalize_entity_name`):**
   - Apply Unicode `NFKC` normalization and `.casefold()`.
   - Replace `&` / `+` with `" and "`, strip apostrophes/quotes (`'`, `’`, `"`), replace all remaining non-alphanumeric punctuation with single spaces, and collapse repeated whitespace.
   - Compute **two** normalized keys per name/alias:
     - `full_key`: complete normalized token sequence (e.g., `"acme logistics nigeria limited"`).
     - `core_key`: normalized token sequence with trailing corporate designators stripped (`limited`, `ltd`, `plc`, `inc`, `llc`, `co`, `company`, `nigeria`, `ng`, `enterprises`, `ventures`, `group`), provided `core_key` retains `>= 2` tokens or `>= 5` characters (preventing overly generic 2-letter matches while catching `"Acme Perfumes"` vs. `"Acme Perfumes Nigeria Ltd"`).
2. **Domain & URL Canonicalization (`canonicalize_domain_and_url`):**
   - Extract hostnames from full URLs (`http(s)://`) or bare domains, lowercase, strip `www.` and `:port`, decode Punycode/IDNA consistently, and match exact domain **or** subdomain (`sub.<excluded_domain>`).
   - For shared booking/social hosts (`cal.com`, `calendly.com`, `linktr.ee`, `instagram.com`, `facebook.com`, `fb.com`, `wa.me`), preserve and compare `<shared_host>/<first_path_segment>` case-insensitively (stripping query strings, fragments, and trailing slashes) so an excluded handle on a shared platform is always caught even though `normalized_domain` is `NULL`.
3. **Contact & Handle Canonicalization:**
   - **Emails:** Lowercase full `local@domain` **and** extract `@domain` to match against both `domains[]` and `email_domains[]`.
   - **Phones / WhatsApp numbers:** Strip spaces, hyphens, parentheses, and `whatsapp:`/`tel:` prefixes; canonicalize Nigerian local `0[789][01]\d{8}` (`11` digits) and `234[789][01]\d{8}` to `+234[789][01]\d{8}` so `0803...`, `234803...`, `+234 803...`, and `https://wa.me/234803...` all normalize to the exact same key.
   - **Social / platform handles:** Lowercase and strip leading `@` and URL prefixes.
4. **Alternative Payload Field Coverage (Zero Bypass Paths):**
   - Every candidate check inspects **all** payload fields:
     - Structured identity fields: `company_name`, `sector`/`industry` *(not matched as company name, validated for schema)*, `website_url`, `primary_source_url`, `source_urls[]`, `external_ref`, `contact_name`, `contact_email`, `contact_phone`, `contact_whatsapp`, `contact_channel`.
     - Embedded URLs, email addresses, `wa.me` links, and exact configured multi-token name/alias phrases scanned inside `opportunity_summary`, `outreach_draft`, `verified_facts[]`, `observations[]`, and `unverified[]`.
5. **Enforcement on Both `INSERT` and `UPDATE`:**
   - **New candidate (`INSERT`):** Evaluated before opening/committing any write. If matched, rejected with `0` rows written to `prospects`, `sources`, or `research_history`.
   - **Proposed update to an existing SQLite record (`UPDATE`):** When `find_duplicate()` matches an existing prospect row `E`, the exclusion engine evaluates **both** the incoming payload `P` **and** the post-merge projection `merge(E, P)` before executing `UPDATE prospects` or `INSERT INTO sources / research_history`. If either matches an exclusion rule, the update is **aborted prior to any DB write** (leaving existing row `E` untouched and recording a redacted policy rejection on the run).

### 5.4 Zero-Leakage Privacy & Redaction Rules

- Exclusion match results return **only** `{excluded: True, rule_id: "EX-001", category: "<category>", matched_field: "<field_name>"}`.
- **Never** include the matched string from `personal_exclusions.json` — and **never** echo a candidate's matched `company_name`, `contact_name`, `contact_email`, `contact_phone`, or `website_url` into `runs.rejected_json`, `runs.limitations_json`, `runs.error_message`, Markdown reports, local WhatsApp digests, or stdout/stderr when a personal exclusion triggers! Instead record:
  ```json
  {"company_name": "[REDACTED_PERSONAL_EXCLUSION]", "website_url": null, "reason": "Excluded by restricted policy (rule EX-001, surface: domain)"}
  ```

### 5.5 Required Future Automated Tests (10 Mandatory Cases — `[REQUIREMENT NOT YET IMPLEMENTED]`)

| Test # | Test Case | Expected Assertion |
|---:|---|---|
| 1 | **Exact business-name match** | Candidate with `company_name` matching `business_names` is rejected; `0` DB rows written; report shows only `EX-*` rule ID, zero private text. |
| 2 | **Case-insensitive match** | Mixed/upper/lower case variants (`"SYNTHETIC EXCLUDED LTD"`) rejected identically with `0` DB writes. |
| 3 | **Whitespace & punctuation normalization** | Variants with apostrophes, `&` vs `and`, hyphens, extra spaces, and corporate suffixes (`"Synthetic-Excluded's & Co. Nigeria Limited"`) rejected with `0` DB writes. |
| 4 | **Domain & URL normalization** | `https://www.sub.excluded-example.com.ng:443/book?ref=1` and shared-host URL `https://cal.com/excluded-slug/` rejected with `0` DB writes. |
| 5 | **Known alias match** | Candidate using an unrelated legal name whose trading brand or founder name appears in `aliases[]` is rejected with `0` DB writes. |
| 6 | **Exclusion supplied via alternative candidate field** | Candidate with benign `company_name` and `website_url: null` but excluded identity in `contact_name`, `contact_email`, `contact_whatsapp` (`080...` vs `+23480...`), `source_urls[]`, `external_ref`, or `observations[]` is rejected with `0` DB writes. |
| 7 | **Attempted update of existing record into excluded identity** | Pre-existing clean prospect matched by `external_ref` / name+location where incoming update adds an excluded `website_url`, `contact_email`, or alias is rejected; existing prospect, `sources`, and `research_history` remain **byte-for-byte unchanged**. |
| 8 | **Missing configuration** | Non-existent `personal_exclusions.json` raises `ExclusionConfigError` (fail closed); CLI exits non-zero; `0` prospect/source/history writes. |
| 9 | **Malformed configuration** | Invalid JSON, wrong `schema_version`, empty `rules: []`, or rule with empty match arrays raises `ExclusionConfigError` (fail closed); `0` prospect/source/history writes. |
| 10 | **Zero database writes & zero private-identifier leakage** | Across all rejection cases (`1–9`), SQLite table counts (`prospects`, `sources`, `research_history`) before == after, and searching stdout/stderr/SQLite `runs`/generated Markdown & digest for every synthetic secret token in `personal_exclusions.json` returns `0` matches. |

---

## 6. Daily Run ID and Retry Policy (Mandatory Correction B)

> **Implementation Status:** **`[REQUIREMENT NOT YET IMPLEMENTED]`** — Must replace `ON CONFLICT(run_id) DO UPDATE` overwrite behavior in `db.py` and `leadgen_cli.py` and pass 6 automated tests before Stage 4 cron cutover.

### 6.1 Run ID Namespace & Format Rules

| Execution Type | Run ID Format | `trigger_mode` | `attempt_number` | `parent_run_id` | Who Can Invoke |
|---|---|---|---|---|---|
| **Normal Daily Scheduled Run** | `run_daily_YYYY-MM-DD` | `'scheduled'` | `0` | `NULL` | Automated daily standalone cron (`15 9 * * *` `Africa/Lagos`) |
| **Authorized Manual Retry #1** | `run_daily_YYYY-MM-DD_retry_01` | `'manual_retry'` | `1` | `'run_daily_YYYY-MM-DD'` | Operator CLI only with explicit `--authorize-retry` flag |
| **Authorized Manual Retry #$N$** | `run_daily_YYYY-MM-DD_retry_NN` (`02..99`) | `'manual_retry'` | `N` | `'run_daily_YYYY-MM-DD_retry_(N-1)'` | Operator CLI only with explicit `--authorize-retry` flag |
| **Stage 2 Controlled Validation** | `run_val_v1_3_0_YYYY-MM-DD` | `'validation'` | `0` | `NULL` | Single Stage 2 one-shot validation command only |

### 6.2 Strict Non-Overwrite & Retry Transition Rules

1. **Completed runs are permanently immutable:**
   - Once a run has `ingestion_status = 'succeeded'` (`overall_status IN ('completed', 'completed_with_warnings')`), no operation may ever overwrite its ingestion counts, delete its `runs` row, or downgrade it to `running` or `failed`. (Only report-only recovery per §7.4 may update `reporting_status` / `report_path` / `digest_path` and promote `completed_with_warnings` → `completed`.)
2. **Failed runs are permanently preserved in history:**
   - A `runs` row with `overall_status = 'failed'` is an immutable audit record. Retrying that day's workflow **never** modifies, deletes, or reuses the failed `run_id`.
3. **Accidental duplicate execution under the same `run_id` is blocked atomically:**
   - `LeadStore.claim_run(run_id, ...)` executes inside `BEGIN IMMEDIATE`: checks `SELECT run_id, status, ingestion_status, overall_status FROM runs WHERE run_id = ?`.
   - If a row with `run_id` **already exists** (whether `running`, `completed`, `completed_with_warnings`, or `failed`), `claim_run()` **aborts immediately** with `DuplicateRunIdError` (CLI exit code `4`, **zero** writes to `runs`, `prospects`, `sources`, or `research_history`).
   - Scheduled cron **never** passes `--authorize-retry` and **always** passes `--run-id run_daily_<YYYY-MM-DD>`, guaranteeing at-most-once scheduled execution per `Africa/Lagos` calendar day.
4. **Explicitly authorized manual retry allocation (`--authorize-retry`):**
   - Invoked explicitly via CLI (e.g., `leadgen_cli.py ingest --input <file> --require-research-complete --retry-date YYYY-MM-DD --authorize-retry` or `allocate-retry-run-id --date YYYY-MM-DD --authorize-retry`).
   - Inside `BEGIN IMMEDIATE`, queries all existing `runs` rows matching `run_daily_YYYY-MM-DD` and `run_daily_YYYY-MM-DD_retry_%`:
     - **Case A — No prior run exists for `YYYY-MM-DD`:** Rejects `--authorize-retry` (`RetryPreconditionError`: cannot retry a daily run that has never executed).
     - **Case B — Any run for `YYYY-MM-DD` is currently `running`:** Rejects (`RetryPreconditionError`: active run in progress).
     - **Case C — Any run for `YYYY-MM-DD` already has `ingestion_status = 'succeeded'` (`overall_status IN ('completed', 'completed_with_warnings')`):** **Refuses full retry** (`RetryRefusedCompletedDateError`, exit code `4`, `0` DB writes). If `overall_status == 'completed_with_warnings'` due to a report error, instructs the operator to run `leadgen_cli.py report --run-id <EXISTING_RUN_ID>` instead of re-ingesting.
     - **Case D — All prior runs for `YYYY-MM-DD` have `overall_status = 'failed'` (and `ingestion_status != 'succeeded'`):** Allocates `next_n = max_existing_attempt + 1` (`1` → `_retry_01`, `2` → `_retry_02`, zero-padded `02d`), sets `parent_run_id` to the most recent failed `run_id`, and inserts the new `runs` row while leaving every historical failed row intact.

### 6.3 Required Future Automated Tests (6 Mandatory Cases — `[REQUIREMENT NOT YET IMPLEMENTED]`)

| Test # | Test Case | Expected Assertion |
|---:|---|---|
| 1 | **First daily execution** | `run_daily_2026-12-30` claims cleanly (`attempt_number=0`, `trigger_mode='scheduled'`, `parent_run_id=NULL`) and commits normally. |
| 2 | **Duplicate attempt using the same `run_id`** | Second `ingest --run-id run_daily_2026-12-30` (after either `completed` or `failed` or while `running`) is rejected with exit code `4`; original `runs` timestamps/counts/errors and `prospects` counts remain `100%` unchanged. |
| 3 | **Authorized retry after a failed run** | When `run_daily_2026-12-30` is `failed`, `--retry-date 2026-12-30 --authorize-retry` allocates `run_daily_2026-12-30_retry_01` (`attempt_number=1`, `parent_run_id='run_daily_2026-12-30'`), succeeds cleanly, and leaves `run_daily_2026-12-30` intact with `overall_status='failed'`. |
| 4 | **Attempted retry after a completed run** | Once `run_daily_2026-12-30` (or `_retry_01`) reaches `completed` or `completed_with_warnings` (`ingestion_status='succeeded'`), `--retry-date 2026-12-30 --authorize-retry` is refused with exit code `4` and `0` new `runs` or `prospects` rows. |
| 5 | **Multiple sequential retries** | Consecutive failures allocate `_retry_01`, `_retry_02`, `_retry_03` sequentially with chained `parent_run_id` values and monotonic `attempt_number` (`1, 2, 3`). |
| 6 | **Preservation of all historical run records** | Querying `SELECT run_id, overall_status, attempt_number FROM runs WHERE research_date = '2026-12-30' ORDER BY attempt_number` returns the complete unbroken sequence (`0: failed`, `1: failed`, `2: completed`) with original `started_at`/`finished_at`/`error_message` preserved on every row. |

---

## 7. Separate Ingestion and Reporting Status Model (Mandatory Correction D)

> **Implementation Status:** **`[REQUIREMENT NOT YET IMPLEMENTED]`** — Must decouple database batch commit from Markdown/digest file generation in `db.py`, `reporting.py`, and `leadgen_cli.py`, and pass 7 automated tests before Stage 4 cron cutover.

### 7.1 Four-Dimension Status Schema (Additive `runs` Columns)

Backward-compatible additive columns on `runs` (applied via `ALTER TABLE runs ADD COLUMN` without altering existing rows):

| Column | Allowed Values | Purpose |
|---|---|---|
| `research_status` | `'pending' \| 'succeeded' \| 'failed'` | Tracks pre-ingestion discovery, HTTP inspection, and batch payload readiness (`research_completed == True`). |
| `ingestion_status` | `'not_started' \| 'running' \| 'succeeded' \| 'failed'` | Tracks the **single atomic SQLite batch transaction** writing `prospects`, `sources`, and `research_history`. |
| `markdown_report_status` | `'not_started' \| 'succeeded' \| 'failed' \| 'skipped'` | Tracks generation & disk write of `agency-leadgen-YYYY-MM-DD-<run>.md`. |
| `digest_report_status` | `'not_requested' \| 'not_started' \| 'succeeded' \| 'failed' \| 'skipped'` | Tracks local disk write of optional validation/local digest `agency-leadgen-YYYY-MM-DD-<run>-whatsapp.txt` (never transmitted). |
| `reporting_status` | `'not_started' \| 'succeeded' \| 'partial_failed' \| 'failed' \| 'skipped'` | Deterministic roll-up of `markdown_report_status` and `digest_report_status`. |
| `overall_status` *(mirrored to `status`)* | `'running' \| 'completed' \| 'completed_with_warnings' \| 'failed'` | Authoritative operational outcome combining research, ingestion, and reporting without conflating report I/O errors with ingestion failures. |
| `ingested_at` / `reported_at` | ISO-8601 UTC string or `NULL` | Independent completion timestamps for DB commit vs. report write. |
| `ingestion_error` / `report_error` | Sanitized string or `NULL` | Independent sanitized error diagnostics (`error_message` stores non-null concatenation/primary error for legacy readers). |
| `digest_path` | File path string or `NULL` | Local filesystem path of optional local digest artifact. |
| `trigger_mode` / `attempt_number` / `parent_run_id` | See §6.1 | Retry lineage metadata for Correction B. |

### 7.2 Deterministic Status Roll-Up & Transition Matrix

| Scenario | `research_status` | `ingestion_status` | `markdown_report_status` | `digest_report_status` | `reporting_status` | **`overall_status` (`status`)** | Committed Prospect Writes |
|---|---|---|---|---|---|---|---|
| **1. Pre-ingest research / CLI `mark-failed` / `--require-research-complete` gate failure** | `failed` | `not_started` | `skipped` | `skipped` | `skipped` | **`failed`** | **`0` rows** |
| **2. Exclusion config missing/malformed OR atomic DB batch failure/rollback** | `succeeded` | `failed` | `skipped` | `skipped` | `skipped` | **`failed`** | **`0` rows** (atomic rollback) |
| **3. Ingestion in progress** | `succeeded` | `running` | `not_started` | `not_started` / `not_requested` | `not_started` | **`running`** | Uncommitted |
| **4. Ingestion succeeds + Markdown succeeds (+ digest `not_requested` or `succeeded`)** | `succeeded` | **`succeeded`** | `succeeded` | `not_requested` or `succeeded` | **`succeeded`** | **`completed`** | **Preserved & committed** |
| **5. Ingestion succeeds + Markdown FAILS** | `succeeded` | **`succeeded`** | **`failed`** | `not_requested` / `succeeded` / `failed` | **`failed`** (or `partial_failed` if digest succeeded) | **`completed_with_warnings`** | **Preserved & committed** (never marked ingestion failed!) |
| **6. Ingestion succeeds + Markdown succeeds + requested local digest FAILS** | `succeeded` | **`succeeded`** | `succeeded` | **`failed`** | **`partial_failed`** | **`completed_with_warnings`** | **Preserved & committed** |
| **7. Subsequent `report --run-id <ID>` retry succeeds** | `succeeded` | **`succeeded`** *(unchanged)* | `succeeded` | `not_requested` or `succeeded` | **`succeeded`** | **`completed`** *(promoted from `completed_with_warnings`)* | **`0` additional DB writes** |

### 7.3 Execution Boundary Rules

1. **Phase A — Atomic Batch Ingestion Transaction:**
   - Load and validate `personal_exclusions.json` (fail closed per §5.2).
   - Validate all candidates' JSON contracts, rubric math, status gates, and exclusion rules.
   - Inside **one** `BEGIN IMMEDIATE ... COMMIT` SQLite transaction: upsert eligible candidates, insert `sources` and `research_history` rows, record all 8 funnel counters, set `ingestion_status = 'succeeded'`, `ingested_at = now()`, `reporting_status = 'not_started'`, and **commit**.
   - Once this `COMMIT` succeeds, `ingestion_status` is **permanently locked to `'succeeded'`**.
2. **Phase B — Isolated Post-Commit Reporting:**
   - Executes in separate `try / except` blocks **after** Phase A commits.
   - Reads strictly from committed SQLite state via `store.get_run_report_data(run_id)`.
   - If Markdown report generation or disk write fails: catches the exception, sets `markdown_report_status = 'failed'`, `reporting_status = 'failed'` (or `'partial_failed'`), `report_error = sanitize_error_message(exc)`, `overall_status = 'completed_with_warnings'`, and returns distinct CLI exit code **`5`** (`INGESTION_SUCCEEDED_REPORTING_FAILED`) with JSON output explicitly stating `"ingestion_status": "succeeded", "reporting_status": "failed", "overall_status": "completed_with_warnings"`.
   - **Never** invokes `mark_run_failed()` after `ingestion_status == 'succeeded'`.

### 7.4 Idempotent Report-Only Retry (`leadgen_cli.py report --run-id <RUN_ID>`)

- Invoking `python3 leadgen_cli.py report --run-id <RUN_ID> [--write-local-digest]` against a run with `ingestion_status == 'succeeded'`:
  - Reconstructs the Markdown report (and local digest file if requested) strictly from SQLite (`runs` + `research_history` + `prospects` + `sources`).
  - Performs **zero** writes to `prospects`, `sources`, or `research_history` (`version`, `updated_at`, and row counts remain identical).
  - Updates **only** the reporting columns on `runs` (`markdown_report_status`, `digest_report_status`, `reporting_status`, `report_path`, `digest_path`, `reported_at`, `report_error = NULL`) and updates `overall_status` (`status`) to `'completed'` once all required report artifacts succeed.
- Invoking `report --run-id <RUN_ID>` on a run where `ingestion_status != 'succeeded'` refuses to write a misleading "completed" daily report (`exit 3`).

### 7.5 Required Future Automated Tests (7 Mandatory Cases — `[REQUIREMENT NOT YET IMPLEMENTED]`)

| Test # | Test Case | Expected Assertion |
|---:|---|---|
| 1 | **Research failure before ingestion** | `mark-failed` or missing `"research_completed": true` sets `research_status='failed'`, `ingestion_status='not_started'`, `reporting_status='skipped'`, `overall_status='failed'`; `0` prospect writes. |
| 2 | **Ingestion failure** | Simulated DB constraint/validation/exclusion-config failure rolls back entire batch; `research_status='succeeded'`, `ingestion_status='failed'`, `reporting_status='skipped'`, `overall_status='failed'`; `0` prospect writes. |
| 3 | **Successful ingestion and successful reporting** | `research_status='succeeded'`, `ingestion_status='succeeded'`, `markdown_report_status='succeeded'`, `reporting_status='succeeded'`, `overall_status='completed'`; Markdown report exists and reconciles. |
| 4 | **Successful ingestion but failed Markdown report** | Unwritable report directory / simulated `OSError` after commit leaves committed prospects intact, `ingestion_status='succeeded'`, `markdown_report_status='failed'`, `reporting_status='failed'`, `overall_status='completed_with_warnings'`, `ingestion_error=NULL`, `report_error` populated, exit code `5`. |
| 5 | **Successful ingestion + Markdown, failed local digest generation** | Simulated failure during local digest write sets `ingestion_status='succeeded'`, `markdown_report_status='succeeded'`, `digest_report_status='failed'`, `reporting_status='partial_failed'`, `overall_status='completed_with_warnings'`. |
| 6 | **Report retry without database re-ingestion** | Fixing the report path and running `leadgen_cli.py report --run-id <ID>` writes the missing report(s), promotes `reporting_status='succeeded'` and `overall_status='completed'`, and leaves `prospects`, `sources`, and `research_history` row counts and `updated_at`/`version` values **unchanged**. |
| 7 | **Accurate 8-stage funnel reconciliation** | Across initial reports and retried reports, all 8 funnel metrics (`candidates_discovered`, `candidates_inspected`, `duplicates_excluded`, `created_count`, `updated_count`, `qualified_count`, `review_count`, `rejected_count`) match SQLite `runs` and `research_history` 1:1. |

---

## 8. Schedule Contention Verification Requirements (Mandatory Correction C)

### 8.1 Current Status of `09:15 Africa/Lagos` (`15 9 * * *`)

- **`[PROPOSED FUTURE CONFIGURATION]`:** Owner Decision D4 selects `15 9 * * *` (`09:15 Africa/Lagos`, `catch_up: false`) as the **proposed** schedule for the new standalone agency cron.
- **`[VERIFIED FACT]` Why `09:15 Africa/Lagos` is NOT yet proven contention-free:**
  - Previously captured audit listings of `/root/.hermes/cron/output/3580d445c8fa/` show that while normal runs of `3580d445c8fa` (`09:00 WAT`) finished between `09:04:15` and `09:07:51` (`4–8` minutes), rate-limited or retried runs extended **past `09:15 WAT`**:
    - `2026-12-22_09-32-50.md` (finished **`09:32:50 WAT`**)
    - `2026-12-23_09-16-31.md` (finished **`09:16:31 WAT`**)
    - `2026-12-24_09-27-47.md` (finished **`09:27:47 WAT`**)
    - Lock file `.fire-d8656b1da65d550695817e9179996079.lock` timestamped **`Dec 29 09:19 WAT`**.
  - Additionally, `acf750818157` (`Ayo — Gmail priority watch`, `0 * * * *`), `077629a768aa` (`Meet recordings`, `every 30m`), `c9dc089875e2` (`08:45` weekday international application pick), and the two 2-minute inbound monitors (`01e34f294da5`, `028ea0bae9ec`) operate in the same morning window.

### 8.2 Mandatory Stage 3 Remote Contention Audit Checklist (`[REQUIRES SEPARATE OWNER AUTHORIZATION]`)

Before Stage 4 cron activation can be requested, Stage 3 read-only remote inspection must collect and verify:

1. **All enabled cron schedules & prompts:** Parse all `43` entries in `/root/.hermes/cron/jobs.json`, confirming every enabled cron expression, interval, and prompt workload between `07:00` and `11:00 Africa/Lagos`.
2. **Empirical job execution durations:** Query `/root/.hermes/cron/executions.db` and `output/` timestamps for p50, p95, and max runtimes (and expected post-narrowing runtime of freelance-only `3580d445c8fa`, `acf750818157`, `c9dc089875e2`, and `077629a768aa`).
3. **Hermes v0.23.5 scheduler concurrency & timezone interpretation:** Inspect how Hermes's cron ticker (`.tick.lock`, `admissions/`, `external-workers/`) handles overlapping active jobs (serial queue vs. parallel workers, lock wait timeouts, and `timezone: null` on `028ea0bae9ec` vs. `Africa/Lagos` system clock / `CET` UTC+1 equivalence).
4. **Provider & model quota constraints:** Inspect active primary/fallback provider and model settings in `/root/.hermes/config.yaml` (without reading or printing API keys) to determine whether back-to-back `09:00` (freelance) + `09:15` (standalone agency) sessions risk RPM, TPM, or RPD exhaustion.
5. **Overlapping long-running tasks:** Check whether `077629a768aa` (MP3 Meet processing) or browser/search sessions hold shared browser locks or high RAM/CPU on `ayo-vps` past `09:15 WAT`.
6. **Actual status of one-off (`kind: "once"`) jobs:** Verify that `87c300cb415d` (`2026-12-29 14:30`) and `9e10d77a5017` (`2026-12-29 16:00`) have completed/disabled cleanly, and evaluate the `2027-01-01 09:00` one-off job (`0e28cbf8d506` `MAXIMIZE Nation • New Year opening 9am`).
7. **Formal `09:15 Africa/Lagos` Safety Verdict & Escalation Rule:**
   - Classify `15 9 * * *` as **`VERIFIED SAFE`** only if p95 morning runtimes, scheduler concurrency, and model quotas leave an unambiguous buffer with zero lock/rate-limit conflict.
   - **If `09:15 Africa/Lagos` is unsuitable:** Stop, present the empirical timing/quota evidence in the Stage 3 report, and recommend a verified alternative slot (e.g., `09:35` or `09:45 Africa/Lagos`) for owner approval. **Never silently alter the owner's `15 9 * * *` decision.**

---

## 9. Detailed Stage 2 Controlled `v1.3.0` Validation Checklist

> **Authorization Status:** **`[REQUIRES SEPARATE OWNER AUTHORIZATION]`** (Approved in principle per Decision D3, **not** authorized to execute during Stage 1).

### 9.1 Purpose & Scope Boundary
Validate that the currently deployed `agency-lead-generation-standalone` **`v1.3.0`** skill executes one real unattended Hermes one-shot research-to-report cycle cleanly on `ayo-vps` (`sector → industry` contract, hard qualification gate, explicit non-qualified labeling, stdlib `inspect_http.py`, `DNC=1` preservation, and local-only outputs) without touching cron jobs or sending any external communication.

*(Note: Stage 2 tests deployed `v1.3.0` as-is. Mandatory Corrections A, B, and D remain `[REQUIREMENT NOT YET IMPLEMENTED]` during Stage 2 unless the owner chooses to authorize the Pre-Stage-4 Code Hardening implementation prior to Stage 2 — see §10.2 & §15.2.)*

### 9.2 Mandatory Pre-Execution Preflight Checks (All 9 Must Pass Before Launching Hermes)

1. **Create & verify fresh manual SQLite backup:** Run `leadgen_cli.py backup --dest /root/.hermes/standalone-leadgen/backups/pre-stage2-v130-val-<YYYYMMDD-HHMMSS>` (`chmod 700`), verify `.sha256` checksum, run read-only `PRAGMA integrity_check == ok` on the backup file, and confirm backup table counts equal live counts.
2. **Verify deployed `v1.3.0` file hashes:** Confirm all `5` deployed Phase 3.3.2 SHA-256 hashes (`scoring.py` `fe2a903b...`, `db.py` `584dd7aa...`, `reporting.py` `7e20e37e...`, `test_standalone.py` `b7cb2747...`, `SKILL.md` `6840bdce...`) plus `leadgen_cli.py` (`4e37b187...`) and `inspect_http.py` (`d86fd4ef...`).
3. **Verify installed skill version:** Confirm `/root/.hermes/skills/agency-lead-generation-standalone/SKILL.md` reports `version: 1.3.0`, `cron_active: false`, and `enabled` in `hermes skills list`.
4. **Verify database baseline counts:** Confirm `prospects = 47`, `sources = 95`, `research_history = 47`, `runs = 5`.
5. **Verify all DNC flags:** Confirm `SELECT COUNT(*) FROM prospects WHERE do_not_contact != 1` equals **`0`** (`47/47` restricted, including `36/36` `legacy_jsonl_backfill` seeds).
6. **Verify live database integrity:** Confirm `PRAGMA integrity_check = ok` and `PRAGMA journal_mode = wal`.
7. **Verify legacy file hashes:** Confirm `agency-prospects.jsonl` (`5fa7d4b7...`), `agency-freelance.jsonl` (`693c0617...`), and `prospect-monitor/events.db` (`367a7e86...`) are byte-for-byte unchanged.
8. **Confirm zero cron invocation:** Confirm `total_jobs == 43`, `3580d445c8fa` unchanged, and schedule the validation window well outside `08:50–09:40 WAT` so no live morning cron overlaps.
9. **Confirm zero outbound communication path:** Invoke `hermes chat --oneshot` locally on `ayo-vps` redirecting stdout/stderr to `/root/.hermes/standalone-leadgen/tmp/` (no `--deliver` / no WhatsApp bridge invocation; prompt explicitly forbids any messaging, email, or form submission; any `--format whatsapp` digest is redirected strictly to a local `.txt` file under `reports/` or `tmp/`).

### 9.3 Single-Run Execution & Failure-Stop Rules
- **Unique Run ID:** `run_val_v1_3_0_<YYYY-MM-DD>` (confirmed absent from `runs` prior to start).
- **Command Envelope:** Single `/root/.local/bin/hermes chat --oneshot -s agency-lead-generation-standalone --in /root/.hermes/standalone-leadgen --max-turns 40 --run-budget 600 --yolo -Q --format text --pass-session-id`.
- **Zero Automatic Retries:** Execute **at most once**. If the command exits non-zero, times out, fails pre-ingest, or produces `status != 'completed'`, **STOP immediately**, do not retry, verify database integrity against the pre-Stage-2 backup, and write a diagnostic report.

### 9.4 Post-Execution Verification Checklist
1. Process exit code, wall-clock duration, and Hermes session ID captured (`exit 0` alone treated as insufficient).
2. SQLite `runs` row for `run_val_v1_3_0_<YYYY-MM-DD>` exists with `status = 'completed'` and `error_message IS NULL`.
3. Candidate batch JSON in `tmp/` uses canonical `v1.3.0` fields (`industry` rather than `sector`, or deterministic `sector → industry` warning recorded in `unverified_json`; zero silent field drops).
4. Qualification gate enforced (`0` prospects marked `qualified` without `total_score >= 60`, `medium/high` confidence, `>= 1` valid `http(s)` URL, and `>= 1` verified fact).
5. Non-qualified prospects labeled `` `review (not qualified)` `` / `` `new (not qualified)` `` in Markdown and `review · not qualified` / `new · not qualified` in the local-only digest artifact.
6. `100%` of prospects in SQLite (`47 + new`) retain `do_not_contact = 1`; all `47` pre-existing rows preserve their prior statuses/scores (`0` silent reclassifications).
7. All HTTP inspections executed via stdlib `inspect_http.py` (`0` third-party `bs4`/`requests`/`httpx` errors).
8. All 8 funnel stages reconcile identically across SQLite `runs`, `research_history`, Markdown report, and local digest draft.
9. `PRAGMA integrity_check = ok`, `0` duplicate `normalized_domain`/`external_ref`, legacy JSONL hashes unchanged, `43` cron jobs unchanged, `hermes-gateway.service` un-restarted, and **zero** outbound WhatsApp/email/prospect communications sent.

---

## 10. Stage 3–6 Execution Plan (Including Mandatory Pre-Cutover Hardening Gate)

> **Authorization Rule:** Every stage below requires its own **separate, explicit owner authorization**. Completing one stage never implies permission to begin the next.

### 10.1 Stage 3 — Read-Only Remote Verification & Configuration Preparation (`[REQUIRES SEPARATE OWNER AUTHORIZATION]`)
- **Objective:** Eliminate all remote unknowns on `ayo-vps`, prove whether `09:15 Africa/Lagos` is contention-safe (§8.2), confirm zero hidden dependencies on legacy files, prepare `/root/.hermes/standalone-leadgen/config/personal_exclusions.json` (`0600`) without guessed identities, and stage (without activating) the Option C1 cron configurations.
- **Permitted Actions:**
  1. Read-only inspection of all `43` entries in `/root/.hermes/cron/jobs.json`, `executions.db` timing distributions, `/root/.hermes/config.yaml` model/quota metadata (redacting/skipping all secrets), and `hermes cron --help`.
  2. Read-only inspection of inbound WhatsApp monitors `01e34f294da5` and `028ea0bae9ec`, plus `/root/.hermes/skills/ayo-chief-of-staff/SKILL.md` and `references/lead-generation.md`, confirming no hidden write or mutation dependency on `agency-prospects.jsonl` or `agency_leads.sqlite`.
  3. Prepare `/root/.hermes/standalone-leadgen/config/personal_exclusions.json` (`chown root:root`, `chmod 600`, dir `0700`) populated **strictly** from existing verified VPS exclusion rules + explicit owner inputs (zero guessed names; zero private contents printed in reports).
  4. Write inactive staged cron specifications to `/root/.hermes/standalone-leadgen/tmp/staged-option-c1-cutover.json` (narrowed freelance-only `3580d445c8fa` + proposed new standalone agency job).
- **Prohibited in Stage 3:** Modifying `/root/.hermes/cron/jobs.json`, running `hermes cron add/edit`, executing unattended discovery runs, restarting `hermes-gateway.service`, or modifying legacy JSONL/SQLite data.
- **Stop Conditions:** Stop and report if `09:15 Africa/Lagos` fails contention checks (§8.2), if another job mutates `agency-prospects.jsonl`, or if exclusion identifiers require owner clarification.

### 10.2 Pre-Stage-4 Mandatory Code Hardening Gate — Corrections A, B & D (`[REQUIREMENT NOT YET IMPLEMENTED]` / `[REQUIRES SEPARATE OWNER AUTHORIZATION]`)
- **Why this gate is mandatory before Stage 4:** Stage 4 activates autonomous daily scheduled execution. Per §3 (D5) and Mandatory Corrections A, B, and D, **production cron cutover must not occur while `personal_exclusions.json` enforcement, non-overwriting `run_daily_YYYY-MM-DD` / `_retry_NN` policy, and separated `ingestion_status` vs. `reporting_status` remain unimplemented**.
- **Scope (when separately authorized by owner):**
  1. Implement Corrections A (§5), B (§6), and D (§7) locally in `hermes/standalone-leadgen/` (`v1.4.0`), adding `.gitignore` protection for `config/personal_exclusions.json`.
  2. Pass all **`23` new mandatory unit tests** (`10` exclusion + `6` run-ID/retry + `7` split ingestion/reporting status) plus all `39` existing Python tests (`62+` total) locally without touching live data.
  3. Under controlled VPS deployment authorization: create & verify a fresh manual SQLite backup + file-hash manifest, deploy the updated standalone files atomically, verify SHA-256 hashes, run all `62+` isolated tests on `ayo-vps` (`Python 3.12.3`), and confirm `agency_leads.sqlite` integrity and row counts remain intact.

### 10.3 Stage 4 — Controlled Option C1 Cron Cutover (`[REQUIRES SEPARATE OWNER AUTHORIZATION]`)
- **Prerequisites:** Stage 2 `PASS`, Stage 3 `PASS` (including confirmed schedule safety for `15 9 * * *` or owner-approved alternative), Pre-Stage-4 Code Hardening (`Corrections A, B, D`) deployed & verified on `ayo-vps`, and explicit Stage 4 cutover approval.
- **Preflight Checks:**
  1. Execute outside `08:45–09:45 Africa/Lagos` with zero active `.fire-*.lock` on `3580d445c8fa`.
  2. Create & verify manual SQLite backup (`leadgen_cli.py backup`) + pre-change cron snapshot (`cron-3580d445c8fa-pre-cutover.json` and read-only `jobs.json` reference copy).
  3. Confirm `personal_exclusions.json` (`0600`) passes deterministic fail-closed validation check.
- **Cutover Operations:**
  1. Narrow existing job `3580d445c8fa` (`0 9 * * *` `Africa/Lagos`, `ayo-chief-of-staff`) to **freelance-only discovery** (`agency-freelance.jsonl`), removing only the direct-agency prospecting instructions and expired `2026-12-31` cash-target clause.
  2. Create **one** dedicated standalone agency cron job (`skill: agency-lead-generation-standalone`, `workdir: /root/.hermes/standalone-leadgen`, verified schedule `15 9 * * *` `Africa/Lagos`, `catch_up: false`, `context_from: []`, `deliver: null` local-only, deterministic `run_id: run_daily_<YYYY-MM-DD>`).
  3. Verify `total_jobs == 44` (`43` original + `1` dedicated standalone agency cron; `0` new freelance crons), verify exact `next_run_at` timestamps in `Africa/Lagos`, and confirm all 42 unrelated cron jobs are byte-for-byte unchanged in configuration.
  4. **Do NOT restart `hermes-gateway.service`** unless Stage 3 independently proved a restart is required by Hermes v0.23.5 **and** the owner granted separate explicit restart approval.

### 10.4 Stage 5 — First Scheduled Run Verification (`[REQUIRES SEPARATE OWNER AUTHORIZATION]`)
- **Objective:** Audit the first live morning execution (`09:00 WAT` narrowed freelance `3580d445c8fa` + `09:15 WAT` standalone agency cron) read-only after completion.
- **Verification Checks:**
  1. Standalone agency run recorded as `run_daily_<YYYY-MM-DD>` with `research_status = 'succeeded'`, `ingestion_status = 'succeeded'`, `reporting_status = 'succeeded'`, `overall_status = 'completed'`.
  2. Local Markdown report exists under `/root/.hermes/standalone-leadgen/reports/`, reconciles 1:1 with all 8 SQLite funnel metrics, and contains zero leaked private exclusion identifiers.
  3. `PRAGMA integrity_check = ok`; `100%` of prospects retain `do_not_contact = 1`; `0` qualification-gate violations.
  4. **Zero outbound communications** sent by the standalone agency cron (`deliveries.db` confirms zero standalone messages; zero emails/outreach).
  5. `agency-prospects.jsonl` retains frozen SHA-256 `5fa7d4b7af5c6f9054b1ccf1c6cb0585a22393ab0b1449d9eaefd76634377c81` (confirming legacy direct JSONL writes ceased cleanly), while `3580d445c8fa` executed freelance-only discovery cleanly and Chief-of-Staff `07:00 WAT` morning briefing (`97d191f00061`) succeeded unaffected.

### 10.5 Stage 6 — Three-Day Stabilization Monitoring (`[REQUIRES SEPARATE OWNER AUTHORIZATION]`)
- **Objective:** Monitor three consecutive daily scheduled cycles (`Day 1`, `Day 2`, `Day 3`) read-only before declaring cutover steady-state.
- **9 Monitored Dimensions:**
  1. **Run success:** `overall_status`, `ingestion_status`, `reporting_status`, and zero unrecorded silent failures.
  2. **Research quality:** Primary-page verification via `inspect_http.py`, honest epistemic separation (`verified_facts` vs `observations` vs `unverified`), zero HTML-comment defects.
  3. **Duplicate rates:** Pre-ingest `check-duplicate` vs. in-ingest skips across growing SQLite corpus.
  4. **Qualification accuracy:** Strict adherence to `score >= 60`, `medium/high` confidence, valid URLs, and verified facts; honest `0`-qualified days when warranted.
  5. **Personal-exclusion enforcement:** Deterministic pre-write rejections functioning with zero DB writes and zero private-name leakage.
  6. **Database integrity:** Daily `PRAGMA integrity_check = ok`, healthy WAL checkpointing, `100%` `do_not_contact = 1` on automated records.
  7. **Report generation:** Run-isolated Markdown files generated reliably without overwriting prior files; stable prompt token footprint (`context_from: []`).
  8. **Scheduler stability:** Dispatch lateness, runtimes, zero overlap between `3580d445c8fa` (`09:00`) and standalone agency cron (`09:15`), zero `429` quota cascades, healthy `01e34f294da5` / `028ea0bae9ec` / Chief-of-Staff jobs.
  9. **No unauthorized communications:** Confirmed local-only operation (`0` WhatsApp/email/prospect sends from standalone agency cron).
- **Backup Cron Restriction (Decision D5):** Do **not** create any automated backup cron job during or after Stage 6 unless separately proposed and newly approved by the owner.

---

## 11. Protected Systems and Prohibited Changes

| Protected Asset / System | Identifier / Path | Protection Rule & Prohibited Actions |
|---|---|---|
| **General Ayo Chief-of-Staff Crons** | `97d191f00061` (Morning Briefing `07:00`), `9675e7818226` (Evening Check-in `20:00`), `90ca936a5443` (Weekly Review Sun `18:00`), `a4acb5903b9e`, `b8efc518ad8f`, `c9dc089875e2`, plus all other unrelated jobs (`42` jobs) | **Strictly read-only.** Do not edit, pause, reschedule, delete, or overwrite. |
| **Gmail & Google Meet Monitors** | `acf750818157` (`0 * * * *`), `077629a768aa` (`every 30m`), `meet-mp3` skill | **Strictly read-only.** Do not modify schedules, prompts, or skills. |
| **Inbound WhatsApp Monitors** | `01e34f294da5` (`Rigga Lagos and Ronniespecials`), `028ea0bae9ec` (`Private WhatsApp prospect triage`) | **Strictly read-only.** Must continue running every `2m` uninterrupted with zero outbound replies. |
| **Inbound Monitor State DB** | `/root/.hermes/prospect-monitor/events.db` (`SHA-256: 367a7e86...`) | **Strictly read-only** to agency lead-gen; never open, alter, or delete. |
| **Legacy Direct Prospects Archive** | `/root/.hermes/agency-prospects.jsonl` (`50` rows, `SHA-256: 5fa7d4b7...`) | **Frozen read-only archive.** Do **not** delete, rewrite, reformat, append to, or re-migrate. |
| **Freelance Marketplace Ledger** | `/root/.hermes/agency-freelance.jsonl` (`25` rows, `SHA-256: 693c0617...`) | **Protected separate workflow (Option A).** Preserve existing data; **never** merge freelance records into `agency_leads.sqlite`; continue writing only from narrowed `3580d445c8fa` after Stage 4 cutover. |
| **Existing SQLite Prospect Records** | `/root/.hermes/standalone-leadgen/data/agency_leads.sqlite` (`47` prospects, `47/47` `do_not_contact = 1`, `36` restricted legacy seeds) | **Protected baseline.** Never delete, weaken `do_not_contact = 1`, silently reclassify statuses, or overwrite stronger data with weaker/empty values. |
| **Hermes Gateway & Unrelated Skills** | `hermes-gateway.service` (`MainPID=256926`), `ayo-chief-of-staff`, `personal-os`, `meet-mp3`, `wordpress-theme-port` | **Protected.** Do not edit unrelated skills; do not restart gateway unless independently proven mandatory and separately approved. |
| **Personal OS / Cloud Stack** | `src/`, `firestore.rules`, `firestore.indexes.json`, Firebase/Firestore, Vercel deployment, `hermes/personal-os-mcp/` | **Out of scope / untouched.** Zero modifications, deployments, or credential changes. |

---

## 12. Backup and Rollback Procedures

### 12.1 Verified Manual Backup Protocol (Mandatory Before Every Controlled VPS Operation)

Automated backup cron creation is deferred (Decision D5). Before Stage 2 validation, Pre-Stage-4 code deployment, or Stage 4 cron cutover, execute and verify a manual backup bundle under `/root/.hermes/standalone-leadgen/backups/<phase-label>-<YYYYMMDD-HHMMSS>/` (`chmod 700`):

1. **Online Atomic SQLite Backup:**
   ```bash
   python3 /root/.hermes/standalone-leadgen/leadgen_cli.py backup \
     --dest /root/.hermes/standalone-leadgen/backups/<bundle_dir>
   ```
2. **Backup Integrity & Parity Verification (Mandatory Stop Gate):**
   - Verify `.sha256` sidecar (`sha256sum -c <backup>.sqlite.sha256` → `OK`).
   - Open backup read-only (`file:<backup>.sqlite?mode=ro`) and assert `PRAGMA integrity_check == 'ok'`.
   - Assert exact row-count parity (`prospects`, `sources`, `research_history`, `runs`, and `do_not_contact = 1` count) between live `agency_leads.sqlite` and `<backup>.sqlite`.
3. **Deployed Code & Skill File-Hash Manifest:**
   - Copy all `/root/.hermes/standalone-leadgen/*.py` and `/root/.hermes/skills/agency-lead-generation-standalone/SKILL.md` into `<bundle_dir>/files/` (`chmod 700`) and record `manifest.sha256` (`sha256sum -c` verified).
4. **Pre-Change Cron Configuration Capture (Before Stage 4):**
   - Export exact JSON object of job `3580d445c8fa` to `<bundle_dir>/cron-3580d445c8fa-pre-cutover.json` + `.sha256`.
   - Save a read-only reference snapshot `<bundle_dir>/jobs-reference-readonly.json` + `.sha256` **for audit diffing only — never for wholesale file overwrite**.

### 12.2 Surgical Rollback Procedures

> [!CAUTION]
> **NEVER overwrite `/root/.hermes/cron/jobs.json` wholesale from a backup file.** Live 2-minute monitors (`01e34f294da5`, `028ea0bae9ec`) and hourly/30-minute jobs continuously update `last_run_at`, `last_dispatch`, and `repeat.completed` inside `jobs.json`. Wholesale replacement would corrupt live scheduler metadata across 42 unrelated jobs.

1. **Surgical Cron Rollback (Stage 4 / Stage 5 / Stage 6):**
   - **Step 1:** Disable or remove **only** the newly created dedicated standalone agency cron job ID via Hermes's lock-safe cron CLI/mechanism.
   - **Step 2:** Restore **only** job `3580d445c8fa`'s configuration fields (`name`, `prompt`, `skill`, `skills`, `schedule`, `timezone`, `context_from`, `catch_up`, `deliver`, `origin`, `workdir`) from `<bundle_dir>/cron-3580d445c8fa-pre-cutover.json`, leaving `3580d445c8fa`'s runtime counters and all 42 other job entries in `jobs.json` untouched.
   - **Step 3:** Confirm `total_jobs == 43`, `3580d445c8fa` matches pre-cutover definition, zero standalone agency crons remain enabled, and legacy files `agency-prospects.jsonl` (`5fa7d4b7...`) and `agency-freelance.jsonl` (`693c0617...`) remain intact.
2. **SQLite Data Preservation & Conditional Restore:**
   - **Default rule:** On a cron or scheduler rollback, **preserve `agency_leads.sqlite` as-is** so valid researched prospects and run audit logs are not lost.
   - **Restore exception:** Execute `leadgen_cli.py restore --backup <verified_backup>.sqlite --confirm-restore=YES` **only** if `PRAGMA integrity_check != 'ok'`, unapproved data corruption occurred, or the owner explicitly instructs database restoration. (`restore` automatically creates `.pre-restore.bak` before replacing the database.)
3. **Code Rollback (If Pre-Stage-4 Code Deployment Fails Verification):**
   - Verify `<bundle_dir>/files/manifest.sha256`, atomically `mv -f` backed-up `.py` and `SKILL.md` files back into place, and re-run the `39/39` `v1.3.0` test suite to confirm clean baseline restoration.

---

## 13. Explicit Authorization Matrix

| Stage / Operation | Current Status | Prerequisites Before Requesting Approval | Separate Owner Approval Required? |
|---|---|---|---|
| **Stage 1 — Corrected Cutover Specification (`Phase 3.4.1`)** | **AUTHORIZED & COMPLETE** *(this document)* | None (documentation-only) | Completed today |
| **Stage 2 — Single Controlled `v1.3.0` Unattended Validation** | **APPROVED IN PRINCIPLE — NOT AUTHORIZED TO EXECUTE NOW** (Decision D3) | Owner review of this specification | **YES — Explicit Stage 2 execution authorization required** |
| **Stage 3 — Read-Only Remote Verification & Exclusion/Cron Staging** | **NOT AUTHORIZED** | Stage 1 review (+ Stage 2 completion or owner sequencing directive) | **YES — Explicit Stage 3 authorization required** |
| **Pre-Stage-4 Code Hardening (`v1.4.0`: Corrections A, B, D + 23 new tests) & Controlled VPS Deployment** | **NOT IMPLEMENTED / NOT AUTHORIZED** | Stage 1 review; local test pass before VPS deployment | **YES — Explicit implementation & VPS deployment authorization required** |
| **Stage 4 — Controlled Option C1 Cron Cutover** (`3580d445c8fa` narrowed + new standalone agency cron at verified schedule) | **NOT AUTHORIZED** | Stage 2 `PASS` + Stage 3 `PASS` (`09:15 WAT` verified safe) + Pre-Stage-4 Code Hardening (`62+` VPS tests `PASS`) | **YES — Explicit final Stage 4 cutover authorization required** |
| **Stage 5 & Stage 6 — Post-Cutover Read-Only Verification & 3-Day Monitoring** | **NOT AUTHORIZED** | Stage 4 cutover completed | **YES — Authorized alongside or after Stage 4** |
| **Restarting `hermes-gateway.service`** | **PROHIBITED** | Independent proof in Stage 3 that Hermes v0.23.5 cannot reload cron changes without restart | **YES — Separate explicit gateway-restart approval required** |
| **Enabling WhatsApp / Email Summary Delivery (`deliver != null`)** | **PROHIBITED** (Decision D2: local-only) | Clean 3-day Stage 6 stabilization | **YES — Separate future owner decision required** |
| **Creating an Automated Backup Cron or Additional Freelance Cron** | **DEFERRED / PROHIBITED** (Decisions D1, D5) | Future operational review | **YES — Separate future owner decision required** |

---

## 14. Consolidated Acceptance Criteria

1. **Specification Gate (Stage 1 — Today):**
   - Corrected specification created at `docs/AGENCY_LEADGEN_PHASE_3_4_CORRECTED_CUTOVER_SPEC.md`, superseded draft annotated, decision register updated additively without altering historical decisions, all 4 mandatory corrections (`A–D`) and `23` new required unit tests specified, and `git diff` confirms zero source-code, config, skill, database, cron, or VPS changes.
2. **Stage 2 Controlled `v1.3.0` Validation Gate:**
   - Fresh manual backup verified; all `9` preflight checks and `15` post-run checks (§9) pass in **1** unretried one-shot session; `100%` `DNC=1`; `0` cron executions; `0` outbound messages (any WhatsApp digest saved strictly as a local draft file).
3. **Stage 3 Remote Verification Gate:**
   - All `43` cron jobs, inbound monitors `01e34f294da5` & `028ea0bae9ec`, execution durations, scheduler concurrency, and model quotas inspected read-only; zero hidden dependencies on `agency-prospects.jsonl` confirmed; `09:15 Africa/Lagos` empirically verified contention-free (or alternative recommended for owner approval); `personal_exclusions.json` (`0600`, untracked, zero guessed identities) prepared on VPS; zero live cron jobs modified.
4. **Pre-Stage-4 Code Hardening Gate (`Corrections A, B, D`):**
   - Deterministic fail-closed `personal_exclusions.json` enforcement (`10/10` tests), immutable `run_daily_YYYY-MM-DD` & sequential `_retry_NN` policy (`6/6` tests), and split `research_status` / `ingestion_status` / `reporting_status` / `overall_status` with report-only retry (`7/7` tests) implemented, deployed behind a verified manual backup, and passing **`62+/62+`** isolated Python tests on `ayo-vps`.
5. **Stage 4–6 Production Cutover & Stabilization Gate:**
   - `3580d445c8fa` narrowed cleanly to freelance-only (`agency-freelance.jsonl` preserved); one dedicated standalone agency cron active (`15 9 * * *` `Africa/Lagos`, `catch_up: false`, `context_from: []`, `deliver: null`); all 42 unrelated jobs untouched; `agency-prospects.jsonl` remains frozen (`5fa7d4b7...`); 3 consecutive daily runs succeed with reconciled 8-stage funnels, `100%` `DNC=1`, zero exclusion leaks, `PRAGMA integrity_check = ok`, and zero unauthorized communications.

---

## 15. Outstanding Risks and Unresolved Questions

### 15.1 Technical & Operational Risks

| Risk | Status | Planned Mitigation |
|---|---|---|
| **Morning `09:00–09:30 WAT` runtime overlap or LLM HTTP `429` rate-limit tail** | Unverified remotely (historical `3580d445c8fa` runs reached `09:16–09:32` under Dec 22–24 429s) | Mandatory Stage 3 verification of `executions.db` durations, scheduler worker concurrency, and `/root/.hermes/config.yaml` model quotas before activating `15 9 * * *`; narrow `3580d445c8fa` (halving its workload) and keep `context_from: []` on standalone agency cron. |
| **Excluded entity operating under an undisclosed brand/domain alias** (as seen in Dec-29 legacy hold rows `#46–50`) | Active domain risk | Include all `5` Dec-29 hold domains (`#46–50`) and `2` active inbound-watch domains (`#1, #4`) in `personal_exclusions.json` (`restricted_hold` category) until cleared by owner; maintain `do_not_contact = 1` on `100%` of automated prospects and `0%` automated outreach. |
| **Accidental wholesale `jobs.json` edit clobbering 2-minute watch jobs (`01e34f294da5`, `028ea0bae9ec`)** | High impact if mishandled | Strictly enforce per-job CLI/locked mutation and surgical per-job rollback (§12.2); wholesale `jobs.json` restore is explicitly prohibited. |
| **Exclusion config missing or corrupted on VPS causing silent scheduled failures** | Mitigated by design | Fail-closed loader (§5.2) guarantees `0` unguarded database writes and records a clear `EXCLUSION_CONFIG_*` `ingestion_status = 'failed'` state visible during daily inspection. |

### 15.2 Unresolved Items Requiring Future Remote Inspection or Owner Input

1. **Sequencing of Stage 2 (`v1.3.0` unattended validation) vs. Pre-Stage-4 Code Hardening (`Corrections A, B, D`):**
   - Under §6/§9, Stage 2 validates the currently deployed `v1.3.0` package first, and Corrections A, B, and D (`v1.4.0`) are implemented and deployed before Stage 4 cron cutover. Alternatively, if you prefer to implement and deploy Corrections A, B, and D *before* running the single unattended validation session so that one unattended run exercises both `v1.3.0` schema rules and `v1.4.0` deterministic exclusions/status tracking simultaneously, you can authorize them in that order.
2. **Authoritative private identifiers for `personal_exclusions.json` (Stage 3):**
   - Two categories in the legacy `3580d445c8fa` prompt were written descriptively (*"existing retainer client"* and *"pastor's wife"*) without explicit business names or domains in the prompt text itself. Stage 3 read-only inspection will check `/root/.hermes/skills/ayo-chief-of-staff/references/lead-generation.md` for any already-recorded domain/name mappings; any remaining unrecorded business names or domains for those categories must be supplied directly by the owner onto the VPS config file (never guessed).
3. **Hermes v0.23.5 `hermes cron` hot-reload behavior (Stage 3):**
   - Confirm via `hermes cron --help` and scheduler code/logs on `ayo-vps` that editing `3580d445c8fa` and adding the standalone agency job reloads automatically via `.jobs.lock` without restarting `hermes-gateway.service`.

---

**END OF PHASE 3.4.1 CORRECTED PRODUCTION CUTOVER SPECIFICATION — DOCUMENTATION-ONLY STAGE 1 COMPLETE.**

