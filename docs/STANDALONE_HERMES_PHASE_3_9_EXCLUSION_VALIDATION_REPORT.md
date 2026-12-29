# Phase 3.9 — Exclusion Configuration Validation Report

**Date:** 2026-12-29  
**Project:** Standalone Hermes Agency Lead Generation (`v1.4.0`)  
**Target VPS:** `ayo-vps` (`/root/.hermes/standalone-leadgen/config/personal_exclusions.json`)  
**Mode:** **PREPARATION AND ISOLATED VALIDATION ONLY** — zero production config directory created, zero `personal_exclusions.json` installed on VPS, zero edits to `exclusions.py` or any source file, zero DB writes, zero cron/gateway changes.  
**Validation Verdict:** **STOPPED — CRITICAL MATCHING LIMITATION FOUND (`3/9` ISOLATED TESTS FAILED)**

---

## 1. Matching-Engine Behaviour (`hermes/standalone-leadgen/exclusions.py`)

Direct inspection of `exclusions.py` establishes three behaviours that govern how `business_names` and `aliases` are matched:

1. **`business_names` and `aliases` compile into the exact same matcher sets** (`exclusions.py` line 531: `for raw_nm in bnames + aliases:`). The engine does not separate business-only names from person/contact aliases.
2. **`check_candidate()` applies `name_keys` across both company and person fields** (`exclusions.py` lines 828–839): `name_fields` includes `company_name`, `normalized_name`, `business`, `business_name`, `brand`, `alias`, **and** `contact_name`, `founder`, `owner`, `parent_company`.
3. **Every string field also runs a free-text `phrase_sequences` scan** (`exclusions.py` lines 758–769): any `observations`, `verified_facts`, `opportunity_summary`, or `outreach_draft` containing `"jeremiah abiodun"` as a token phrase triggers a match.

**Consequence:** Under the current `v1.4.0` `exclusions.py` engine, putting `"Jeremiah Abiodun"` in `business_names` **cannot** distinguish a perfume business trading as `"Jeremiah Abiodun"` from an individual prospect or `contact_name` named `Jeremiah Abiodun`.

---

## 2. Exact Candidate Configuration (Isolated Temp File Only)

```json
{
  "schema_version": 1,
  "fail_closed": true,
  "rules": [
    {
      "rule_id": "EX-001",
      "category": "personal_contact",
      "enabled": true,
      "business_names": ["Jeremiah Abiodun"],
      "notes": "Perfume business trading under Jeremiah Abiodun (individual is NOT excluded per owner)."
    },
    {
      "rule_id": "EX-002",
      "category": "retainer_client",
      "enabled": true,
      "business_names": ["Devorah Women Foundation"]
    },
    {
      "rule_id": "EX-003",
      "category": "family_community",
      "enabled": true,
      "aliases": ["Mrs Deborah Adeniran"],
      "notes": "Personal/community relationship."
    }
  ]
}
```

*(Note: Zero domains, emails, phones, URLs, social handles, or extra aliases were invented.)*

---

## 3. Schema Validation Result

- **`ExclusionPolicy.load()`:** **`PASS`** (`schema_valid: true`, `rule_count: 3`, `schema_version: 1`, `fail_closed: true`, all rules `enabled: true`).

---

## 4. Individual Isolated Test Results (Synthetic Records Only)

| # | Test Case | Expected Excluded | Actual Excluded | Result | Surface Matched / Rule |
|---:|---|---|---|---|---|
| 1 | Perfume business (`company_name: "Jeremiah Abiodun"`, `industry: "Perfume & Fragrance"`) | `True` | `True` | **PASS** | `EX-001` (`company_name`) |
| 2 | Individual `contact_name: "Jeremiah Abiodun"` at unrelated company (`"Unrelated Tech Logistics Ltd"`) | `False` | **`True`** | **FAIL** | `EX-001` (`contact_name`) |
| 3 | Individual `"Jeremiah Abiodun"` mentioned in `observations` at unrelated company | `False` | **`True`** | **FAIL** | `EX-001` (`observations`) |
| 4 | Individual prospect (`company_name: "Jeremiah Abiodun"`, `industry: "Software Consulting"`, `contact_name: "Jeremiah Abiodun"`) | `False` | **`True`** | **FAIL** | `EX-001` (`company_name`) |
| 5 | `Victor Ogunola` (`company_name: "Victor Ogunola Consulting"`, `contact_name: "Victor Ogunola"`) | `False` | `False` | **PASS** | Not matched (`None`) |
| 6 | `Devorah Women Foundation` (`company_name: "Devorah Women Foundation"`) | `True` | `True` | **PASS** | `EX-002` (`company_name`) |
| 7 | `Mrs Deborah Adeniran` as `contact_name` (`"Lagos Wellness Hub"`) | `True` | `True` | **PASS** | `EX-003` (`contact_name`) |
| 8 | `Mrs Deborah Adeniran` as `company_name` | `True` | `True` | **PASS** | `EX-003` (`company_name`) |
| 9 | Unrelated business (`"Acme Logistics Lagos Ltd"`, `contact_name: "Chidi Okafor"`) | `False` | `False` | **PASS** | Not matched (`None`) |

---

## 5. Limitations and Ambiguities Discovered

1. **Critical Blocker — `exclusions.py` Cannot Distinguish Business Name vs. Individual Person Name (`Tests 2, 3, 4`):**
   - Because `exclusions.py` merges `business_names` and `aliases` into one `name_keys` / `phrase_sequences` pool and scans `contact_name`, `founder`, `owner`, and free-text `observations`, configuring `"Jeremiah Abiodun"` in `business_names` **automatically excludes any individual named Jeremiah Abiodun**.
   - **Options for owner decision (no code edited yet):**
     - **Option A (Preferred if perfume business has a distinct domain/handle/phone or distinct trading name):** Provide the perfume business's specific domain, email, phone/WhatsApp, or social handle instead of `"Jeremiah Abiodun"` as a bare name, OR
     - **Option B (Code enhancement if trading name is literally `"Jeremiah Abiodun"`):** Authorize a targeted `exclusions.py` enhancement (e.g., optional `company_only_names` / `required_industry_keywords` or `exclude_contact_fields: false` per rule) so `"Jeremiah Abiodun"` only excludes when matched on company/business context rather than `contact_name` or non-perfume individual consulting.
2. **Title sensitivity on `EX-003` (`"Mrs Deborah Adeniran"`):**
   - Using strictly `"Mrs Deborah Adeniran"` without `"Deborah Adeniran"` will match `"Mrs Deborah Adeniran"` and `"Mrs. Deborah Adeniran"` (punctuation stripped), **but will NOT match** `"Deborah Adeniran"` if `"Mrs"` is omitted on a website. Confirm if you want `"Deborah Adeniran"` added as an explicit alias.

---

## 6. Confirmation That Production Configuration Remains Untouched

- `/root/.hermes/standalone-leadgen/config/` and `personal_exclusions.json` were **not** created or installed on `ayo-vps`.
- `exclusions.py` and all production source files, SQLite databases, cron jobs, and `hermes-gateway.service` remain **100% untouched**.
- **Stopped here as instructed. Awaiting owner direction.**

