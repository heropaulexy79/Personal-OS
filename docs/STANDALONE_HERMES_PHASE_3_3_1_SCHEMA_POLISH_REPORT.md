# Phase 3.3.1 — Schema & Classification Polish Implementation Report

**Date:** 2026-12-29  
**Environment:** **LOCAL ONLY** (`c:\Users\HP\OneDrive\Documents\Personal-OS\hermes\standalone-leadgen\`)  
**Overall Phase Status:** **PASS**  
**VPS Deployment / Unattended Run / Cron Changes:** **NONE** (strictly prohibited in this phase)

---

## 1. Executive Summary

Phase 3.3.1 resolves the three consistency gaps surfaced during the successful Phase 3.3 corrected unattended validation:

1. **Authoritative Prospect JSON Contract (`scoring.py`, `db.py`, `SKILL.md` `v1.3.0`):** Enforces explicit canonical fields, normalizes empty optional strings to `None`, rejects wrong field types and conflicting `industry`/`sector` values, deterministically maps legacy `sector` → `industry` with a warning, and warns on unknown/misspelled fields instead of silently discarding them.
2. **Authoritative Status-Classification Policy (`scoring.py`, `db.py`, `SKILL.md` `v1.3.0`):** Closes the bypass where an agent could pass `"status": "qualified"` without meeting qualification requirements, preserves explicit `"review"` escalation (annotated as **not qualified** when `score < 45`), enforces `do_not_contact = 1` when `status == "do_not_contact"`, and leaves all existing scoring thresholds (`60`/`45`) unchanged.
3. **Reporting Consistency (`reporting.py`):** Displays canonical `Industry` (`Unavailable` when absent) in Markdown reports, replaces fabricated fallback copy in WhatsApp summaries (`industry unavailable`, `No opportunity summary recorded.`), and explicitly labels non-qualified `review`/`new` prospects so they are never mistaken for qualified sales opportunities.

All **`119/119`** local tests passed (`10` `test_inspect_http`, `24` `test_standalone`, `5` `test_backfill_legacy`, `6` `test_server`, `74` `npm test`). Zero database schema migrations were needed. The VPS was **not contacted or modified**.

---

## 2. Baseline Inspection Findings

Before editing, inspection of `scoring.py`, `db.py`, `reporting.py`, `leadgen_cli.py`, and `SKILL.md` (`v1.2.0`) established:

- **Silent field drops:** `LeadStore.upsert_prospect()` pulled individual keys via `payload.get(...)` with no contract validation; unknown keys (`sector`, `http_inspections`, typos) were silently discarded.
- **Duplicate dead code block in `db.py`:** Lines 354–364 contained a duplicated `if not w_valid:` check (cleaned up).
- **Incomplete `material_field_change` check in `db.py`:** `industry` was missing from `material_field_change`, so supplying a newly discovered `industry` to an existing `NULL`-industry row would not trigger an update unless another field changed.
- **Status bypass vulnerability in `db.py`:** `if requested_status: status = requested_status` allowed an agent to force `"status": "qualified"` regardless of score, confidence, valid source URLs, or verified facts.
- **Reporting omissions & vague fallbacks in `reporting.py`:**
  - `_render_prospect_block()` did not display `industry` at all, and showed `"Insufficient detail"` when `opportunity_summary` was `None`.
  - `render_whatsapp_summary()` showed `"unspecified sector"` and `"Discovery hypothesis pending review."` when fields were absent, and did not explicitly distinguish non-qualified `review`/`new` statuses.
- **Database schema:** Zero changes needed — all canonical fields already map 1:1 to existing SQLite columns (`prospects`, `sources`, `research_history`, `runs`).

---

## 3. Files Modified & SHA-256 Hashes

Only files inside `hermes/standalone-leadgen/` were modified (`git diff --stat` on tracked Personal OS files is empty):

| File | Bytes | Local SHA-256 | Status |
|---|---:|---|---|
| `hermes/standalone-leadgen/scoring.py` | 19,194 | `fe2a903b36c44019b5e84204f66fbc7abd7e1a42d64308646d01a0f5367e572d` | Modified |
| `hermes/standalone-leadgen/db.py` | 52,121 | `584dd7aa56fd1b24c57b345fc1c365c0072a73a584f6c2df9594e76e4f220b08` | Modified |
| `hermes/standalone-leadgen/reporting.py` | 14,504 | `7e20e37e4329a28454e836d62982dff508e12131c8f970cf6e533beacd1bc019` | Modified |
| `hermes/standalone-leadgen/SKILL.md` | 10,747 | `6840bdce171b94df38ac33a8a4ecf92d1fcc55945dd8cc88ce31d3bbe9aa2515` | Modified (`v1.2.0` → `v1.3.0`) |
| `hermes/standalone-leadgen/test_standalone.py` | 51,038 | `b7cb2747f052f98eef1486d3b006827d68ca22bd26075f3ce1678b2b32d637fb` | Modified (`+3` tests) |

Unchanged package files verified:
- `leadgen_cli.py`: `4e37b1875f451d0af03674e18e468e12fee4a3e88b6e7f2f859ffc65855df72a`
- `inspect_http.py`: `d86fd4efbbb407e18514debf510267129d5153044b353b8e6bfa9a760d8e0075`
- `backfill_legacy.py`: `27a32fd33645a5189d064e259d8674fb5c4e9a1e2e720a6bfab89b9b7a20e264`
- `test_inspect_http.py`: `4bb6e24e9e7d4ee0b10b22d7c1c666879d31a164d1efd8a6a08b54af981cc1f9`
- `test_backfill_legacy.py`: `5543f6762eba805c18ca1630c2cdf657c4a6a4b65b1c01437f3aaa948f2edfc4`

---

## 4. Exact Changes Made

- **`scoring.py`:**
  - Added `CANONICAL_STRING_FIELDS`, `CANONICAL_LIST_FIELDS`, `CANONICAL_PROSPECT_FIELDS`, and `COMPAT_ALIAS_FIELDS = frozenset(("sector", "http_inspections"))`.
  - Added `normalize_and_validate_prospect_payload(payload)` (strict type checks, whitespace→`None` normalization, deterministic `sector`→`industry` alias rule, conflict error, unknown-field warnings).
  - Added `classify_prospect_status(...)` (enforces qualification gate, prevents `status="qualified"` bypass, preserves explicit `review` escalation with `<45` annotation, validates status enum).
- **`db.py`:**
  - Updated `LeadStore.upsert_prospect()` to call `normalize_and_validate_prospect_payload()` and `classify_prospect_status()`.
  - Appended `contract_warnings` and `status_warnings` to `unverified_json` and returned `contract_warnings` in the result dictionary.
  - Added `industry` to `material_field_change`, enforced `dnc_val = 1` when `status == "do_not_contact"`, and removed the duplicated `if not w_valid:` block.
- **`reporting.py`:**
  - Added `- **Industry:** ...` (`Unavailable` if missing), changed empty opportunity fallback to `None recorded`, and labeled non-qualified statuses `` `review (not qualified)` `` / `` `new (not qualified)` `` in Markdown reports.
  - Updated `render_whatsapp_summary()` to display `industry unavailable`, `No opportunity summary recorded.`, and `review · not qualified` / `new · not qualified` consistently with Markdown and SQLite.
- **`SKILL.md` (`v1.2.0` → `v1.3.0`):**
  - Added `Authoritative Prospect JSON Contract (v1.3.0)` and `Authoritative Status-Classification Policy (v1.3.0)`.
- **`test_standalone.py`:**
  - Added `test_22_prospect_json_contract_and_sector_alias`, `test_23_status_classification_policy_and_bypass_prevention`, and `test_24_reporting_industry_missing_fields_and_consistency`.

---

## 5. Final Authoritative Prospect JSON Contract

| Field | Required? | Type / Allowed Values | Missing / Empty Behavior | DB Column / Destination |
|---|---|---|---|---|
| `company_name` | **Yes** | non-empty `string` | Rejected (`ValueError`) | `prospects.company_name` |
| `scores` | **Yes** | `dict` (5 bounded int keys; optional matching `total_score`) | Rejected (`ValueError`) | 6 score columns |
| `industry` | Optional | `string \| null` | `None` (`NULL`) | `prospects.industry` |
| `sector` *(alias)* | Compat only | `string \| null` | Mapped to `industry` w/ warning if empty; `ValueError` if conflicting | `prospects.industry` |
| `website_url` | Optional | valid `http(s)://` URL or `null` | `None` (`NULL`); full URL preserved | `prospects.website_url` |
| `location` | Optional | `string \| null` | Stored as `""` (`NOT NULL DEFAULT ''`) | `prospects.location` |
| `source_type` | Optional | `"direct" \| "freelance" \| "referral"` | Default `"direct"` | `prospects.source_type` |
| `source_platform` | Optional | `string \| null` | `None` (`NULL`) | `prospects.source_platform` |
| `external_ref` | Optional | `string \| null` | `None` (`NULL`) | `prospects.external_ref` |
| `contact_name`, `contact_email`, `contact_phone`, `contact_whatsapp`, `contact_channel` | Optional | `string \| null` | `None` (`NULL`); never fabricated | matching `prospects.*` cols |
| `do_not_contact` | Optional | `boolean \| null` | Fail-closed default `True` (`1`) | `prospects.do_not_contact` |
| `status` | Optional | `"new" \| "review" \| "qualified" \| "disqualified" \| "paused" \| "do_not_contact" \| null` | Derived via policy below | `prospects.status` |
| `opportunity_summary`, `suggested_service`, `outreach_draft` | Optional | `string \| null` | `None` (`NULL`); never auto-generated | matching `prospects.*` cols |
| `evidence_confidence` | Optional | `"low" \| "medium" \| "high"` | Default `"low"`, capped by URL/fact rules | `prospects.evidence_confidence` |
| `verified_facts`, `observations`, `unverified`, `missing_info`, `source_urls` | Optional | `string[]` | `[]` | `*_json` + `sources` |
| `primary_source_url` | Optional | `string \| null` | Derived from first valid `source_urls` | `prospects.primary_source_url` |
| `http_inspections` | Compat only | optional metadata list | Accepted without inventing DB columns | not persisted as column |
| *Unknown / misspelled keys* | Disallowed | — | **Never silently dropped** — emits warning in `contract_warnings` & `unverified_json` | `unverified_json` |

---

## 6. Final Status-Classification Rules

- **Qualification Gate (unchanged thresholds):**
  `total_score >= 60` (`min_qualified_score`) **AND** `evidence_confidence in ("medium", "high")` **AND** `>= 1` valid `http(s)` source URL **AND** `>= 1` verified fact.
- **Derived Default (`status` omitted):**
  - Meets qualification gate → `qualified`
  - Else `total_score >= 45` → `review`
  - Else → `new`
- **Explicit Agent-Requested `status`:**
  - Invalid enum value → `ValueError`.
  - `"qualified"` when gate is **not** met → **refused and downgraded** deterministically to derived status with an explicit warning.
  - `"review"` → allowed for legitimate manual-review escalation (records explicit warning if `total_score < 45` that prospect is **not qualified**).
  - `"do_not_contact"` → allowed and enforces `do_not_contact = 1` regardless of caller's boolean.
  - `"disqualified"`, `"paused"`, `"new"` → allowed explicitly.
- **Existing records:** No existing records were reclassified or migrated.

---

## 7. Compatibility Behavior for `sector` / `industry`

1. `industry` absent/whitespace + `sector: "Architecture & Design"` → stored as `industry = "Architecture & Design"` with warning `"Deprecated alias 'sector' mapped to canonical 'industry'."`
2. `industry: "Logistics"` + `sector: "logistics"` (case-insensitive match) → keeps `"Logistics"` with redundant-alias warning.
3. `industry: "Logistics"` + `sector: "Healthcare"` (conflict) → raises `ValueError` (zero overwrite).

---

## 8. Reporting Corrections

- Markdown `_render_prospect_block()` now renders `- **Industry:** <value or 'Unavailable'>`, `- **Identified Opportunity:** <value or 'None recorded'>`, and `` `review (not qualified)` `` / `` `new (not qualified)` ``.
- WhatsApp `render_whatsapp_summary()` now renders `industry unavailable`, `No opportunity summary recorded.`, and `review · not qualified` / `new · not qualified`, matching SQLite and Markdown exactly.
- Missing contact emails remain `None verified` and outreach drafts remain `None` unless explicitly supplied.

---

## 9. New Regression Tests Added

- `test_22_prospect_json_contract_and_sector_alias` (alias mapping, redundant alias, conflict rejection, empty normalization, unknown-field warning, invalid types, missing required fields, provenance preservation).
- `test_23_status_classification_policy_and_bypass_prevention` (low/mid/high defaults, explicit `review` note, `qualified` bypass refusal on low score and zero verified facts, forced `do_not_contact=1`, invalid status rejection, non-destructive `NULL → value` industry update).
- `test_24_reporting_industry_missing_fields_and_consistency` (Markdown & WhatsApp industry/missing-industry, missing opportunity summary, missing contact, non-qualified labeling, `DNC=RESTRICTED`, zero auto-generated outreach drafts).

---

## 10. Full Local Test Suite Results

| Suite | Tests | Pass | Fail | Duration | Exit Code |
|---|---:|---:|---:|---:|---:|
| `py_compile` (all 10 `.py` files in `hermes/standalone-leadgen/`) | 10 | 10 | 0 | — | `0` |
| `test_inspect_http.py` | 10 | 10 | 0 | `3.556s` | `0` |
| `test_standalone.py` | 24 | 24 | 0 | `17.760s` | `0` |
| `test_backfill_legacy.py` | 5 | 5 | 0 | `2.266s` | `0` |
| `hermes/personal-os-mcp/test_server.py` | 6 | 6 | 0 | `2.418s` | `0` |
| `npm test` (`npx tsx --test tests/*.test.ts`) | 74 | 74 | 0 | `69.511s` | `0` |
| **Total** | **119** | **119** | **0** | — | **`0`** |

---

## 11. Outstanding Limitations

1. **Local-only:** These 5 updated files have **not** been deployed to `ayo-vps` yet; the VPS still runs `v1.2.0`.
2. **Existing 3 Phase 3.3 records on VPS:** `Transport Services Limited`, `Studio Contra`, and `Taisha Associates` retain `industry = NULL` and `status = 'review'` until/unless separately approved for update in a future phase.
3. **Unknown fields warn rather than hard-fail:** Chosen to preserve backward compatibility with existing batch shapes; callers should inspect `contract_warnings` and `unverified_json`.
4. **No browser rendering:** Static HTTP inspection limits remain unchanged.

---

## 12–15. Boundary Confirmations

- **VPS touched?** **NO.** Zero SSH connections, file transfers, or DB access occurred during Phase 3.3.1. Expected VPS baseline (`47` prospects, `95` sources, `47` research_history, `5` runs, `47/47` DNC=1, `36` legacy restricted, `integrity_check = ok`) remains undisturbed.
- **Unattended discovery run executed?** **NO.**
- **Cron jobs or gateway modified?** **NO.**
- **Outreach sent?** **NO.**

---

## 16. Recommended Next Step

After your review and approval:
1. Deploy the 5 updated files (`scoring.py`, `db.py`, `reporting.py`, `SKILL.md` `v1.3.0`, `test_standalone.py`) to `ayo-vps` behind a fresh backup and verify `39/39` VPS Python tests pass.
2. Then proceed to Phase 3.4 planning (in-place cutover of `3580d445c8fa` with clean `context_from: []`, personal exclusion list, and separate freelance cron decision per Option A).

**Stopped here as instructed. Waiting for explicit approval.**

