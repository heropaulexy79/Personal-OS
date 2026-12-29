# Phase 3.8 — Personal Exclusion Evidence Report

**Date:** 2026-12-29  
**Project:** Standalone Hermes Agency Lead Generation (`v1.4.0`)  
**Target VPS:** `ayo-vps` (`/root/.hermes/standalone-leadgen/config/personal_exclusions.json`)  
**Mode:** **STRICTLY READ-ONLY EXTRACTION** — zero files created on VPS, zero DB writes, zero cron edits, zero gateway restarts, zero outreach.  
**Note:** Created locally as a `.md` review document per explicit owner request; remains untracked in Git.

---

## 1. Sources Inspected

1. **Hermes Cron Job `3580d445c8fa`** (`Ayo — daily agency prospects`) inside `/root/.hermes/cron/jobs.json` (`prompt` field, read-only).
2. **Ayo Chief-of-Staff Reference Document:** `/root/.hermes/skills/ayo-chief-of-staff/references/lead-generation.md` (`23,456` bytes, `104` lines, read-only).
3. **Local `v1.4.0` Exclusion Engine & Tests:** `hermes/standalone-leadgen/exclusions.py` and `hermes/standalone-leadgen/test_standalone.py` (for schema validation requirements).

*(No unrelated personal files, databases, conversations, or prospect records were searched. References in `lead-generation.md` to `personal-os` §8 and `references/prospect-watch.md` concern timed sourcing and WhatsApp reply watching, not exclusion lists.)*

---

## 2. Explicit Exclusion Categories Identified

From the two authoritative sources, the following exclusion categories are documented:
1. **Named personal / acquaintance contacts** (explicitly listed by person name in `3580d445c8fa`).
2. **Associated personal business descriptor** (`"perfume business"` tied to a named contact in `3580d445c8fa`).
3. **Existing retainer client / existing deals** (`3580d445c8fa` + `lead-generation.md` line 3).
4. **Personal / community relationship** (`"pastor’s wife"` in `3580d445c8fa`).
5. **Confirmed buyer aliases & unresolved excluded-client alias holds** (`lead-generation.md` lines 3 & 14: hold outreach when an excluded-client alias cannot be ruled out).

---

## 3. Candidate Exclusion Identifiers (With Exact Evidence)

| # | Category | Exact Identifier | Identifier Type | Source Document / Section | Exact Supporting Evidence | Explicit vs. Ambiguous | Additional Identifiers Documented |
|---:|---|---|---|---|---|---|---|
| 1 | Personal / acquaintance contact | `Jeremiah Abiodun` | `name` (person) | Cron `3580d445c8fa` `prompt` | `"Exclude Jeremiah Abiodun/perfume business, Victor Ogunola, existing retainer client and pastor’s wife."` | **Explicit** person name; **business identity ambiguous** (see §4) | `"perfume business"` descriptor only (no registered brand name, domain, email, phone, URL, or handle) |
| 2 | Personal / acquaintance contact | `Victor Ogunola` | `name` (person) | Cron `3580d445c8fa` `prompt` | `"Exclude Jeremiah Abiodun/perfume business, Victor Ogunola, existing retainer client and pastor’s wife."` | **Explicit** person name; **associated business scope undocumented** | None |

---

## 4. Ambiguous Rules Requiring Owner Clarification

1. **`"Jeremiah Abiodun/perfume business"`** (Cron `3580d445c8fa`):
   - **What is explicit:** The individual name `Jeremiah Abiodun`.
   - **What is ambiguous:** `"perfume business"` is a generic industry description, not a specific brand name, domain, phone number, email, or social handle. Putting `"perfume business"` into `exclusions.py` cannot match a trading name that does not contain those exact words, and generic industry matching is unsafe.
   - **Owner clarification needed:** Exact business/brand name(s), website domain(s), social handle(s), email(s), and phone/WhatsApp number(s) for Jeremiah Abiodun's business.
2. **`"Victor Ogunola"`** (Cron `3580d445c8fa`):
   - **What is explicit:** The individual name `Victor Ogunola`.
   - **What is ambiguous:** No company name, domain, email, phone, or handle is documented. If Victor Ogunola operates under a trading name that does not include `"Victor Ogunola"`, name-only matching will not catch it.
   - **Owner clarification needed:** Any business/brand name(s), domain(s), email(s), phone(s), or handle(s) associated with Victor Ogunola.
3. **`"confirmed buyer aliases and existing deals"` / `"unresolved excluded-client aliases"`** (`references/lead-generation.md` lines 3 & 14):
   - **What is explicit:** Policy instruction to exclude confirmed buyer aliases and existing deals, and to hold outreach when an excluded-client alias is unresolved.
   - **What is ambiguous:** `lead-generation.md` lists **zero** actual alias names, domains, or client names.

---

## 5. Categories With No Documented Identifiers

The following categories appear in Cron `3580d445c8fa` with **zero concrete identifiers** in either authoritative source and **cannot** be enforced deterministically by `exclusions.py` until you provide actual identifiers:

1. **`existing retainer client`** (Cron `3580d445c8fa` `prompt`: `"Exclude ... existing retainer client ..."`):
   - **Documented identifiers:** None (no company name, domain, alias, email, phone, URL, or handle).
2. **`pastor’s wife`** (Cron `3580d445c8fa` `prompt`: `"Exclude ... and pastor’s wife."`):
   - **Documented identifiers:** None (no person name, business name, domain, alias, email, phone, URL, or handle).

---

## 6. Exact `v1.4.0` Configuration Schema Requirements (`exclusions.py`)

To pass `ExclusionPolicy.load("/root/.hermes/standalone-leadgen/config/personal_exclusions.json")` (fail-closed):

- **File path & permissions:** `/root/.hermes/standalone-leadgen/config/personal_exclusions.json` (`config/` mode `0700`, file mode `0600`, owner `root:root`, untracked in Git).
- **Top-level allowed keys (`ALLOWED_TOP_KEYS`):**
  - `schema_version`: must be integer `1` (boolean `true` rejected).
  - `fail_closed`: must be boolean `true`.
  - `rules`: must be a non-empty list (`len >= 1`).
  - Optional: `description`, `updated_at`. Unknown top-level keys are rejected.
- **Per-rule allowed keys (`ALLOWED_RULE_KEYS`):**
  - `rule_id`: unique string matching `^[A-Za-z0-9_\-]{2,64}$`.
  - `category`: string matching `^[A-Za-z0-9_\-]{2,64}$`.
  - `enabled`: must be boolean `true` (disabled rules are forbidden).
  - Optional: `notes`. Unknown rule keys are rejected.
  - **At least one non-empty identifier** across: `business_names`, `aliases`, `domains`, `urls`, `emails`, `email_domains`, `phones`, `handles` (all lists of non-empty strings).
- **Field validation constraints:**
  - `domains`: valid non-shared hostnames only (shared hosts `cal.com`, `calendly.com`, `linktr.ee`, `instagram.com`, `facebook.com`, `fb.com`, `wa.me` are rejected in `domains` and must be placed in path-scoped `urls` or `handles`).
  - `urls`: valid URL host (shared-host URLs must include a profile/booking path).
  - `emails`: valid `local@domain` format; `email_domains`: valid hostname.
  - `phones`: `7–15` digits after normalization (automatically unifies Nigerian `0[789][01]XXXXXXXX` and `+234...`).
  - `handles`: `>= 3` characters (`[a-z0-9._\-]`), or social profile URLs.
- **Fail-closed behavior:** Missing, unreadable, empty, malformed JSON, or invalid schema raises `ExclusionConfigError` and blocks `ingest` and `check-duplicate` with `0` database writes.

---

## 7. Conflicts or Inconsistencies Between Sources

1. **Concrete identifiers vs. policy-only reference:** Cron `3580d445c8fa` names `Jeremiah Abiodun` and `Victor Ogunola` plus two unnamed categories (`existing retainer client`, `pastor’s wife`), whereas `/root/.hermes/skills/ayo-chief-of-staff/references/lead-generation.md` contains **zero** specific exclusion names/domains and instead assumes all confirmed aliases and existing deals are supplied in the job brief.
2. **Schema enforceability gap:** `v1.4.0` `exclusions.py` requires concrete matchable identifiers in every rule. Descriptive categories (`"perfume business"`, `"existing retainer client"`, `"pastor’s wife"`) cannot be loaded into `personal_exclusions.json` without concrete names, domains, emails, phones, or handles from the owner.

---

## 8. Owner-Approval Checklist (Approve / Complete Each Candidate Rule Separately)

Please review and respond with your explicit approval and any missing identifiers for each rule below before `personal_exclusions.json` is created:

- **Rule 1 — `Jeremiah Abiodun` (`category: personal_contact`)**
  - **Currently evidenced:** `aliases: ["Jeremiah Abiodun"]`
  - **Owner action:**
    1. Approve `Jeremiah Abiodun` (`yes/no`)?
    2. Provide exact perfume business name(s), domain(s), social handle(s), email(s), or phone/WhatsApp number(s) to include.

- **Rule 2 — `Victor Ogunola` (`category: personal_contact`)**
  - **Currently evidenced:** `aliases: ["Victor Ogunola"]`
  - **Owner action:**
    1. Approve `Victor Ogunola` (`yes/no`)?
    2. Provide any associated business/brand name(s), domain(s), email(s), phone(s), or handle(s) if applicable.

- **Rule 3 — Existing Retainer Client (`category: retainer_client`)**
  - **Currently evidenced:** **None** (unnamed category in `3580d445c8fa`)
  - **Owner action:** Provide exact `business_names`, `aliases`, `domains`, `urls`, `emails`, `email_domains`, `phones`, and/or `handles` (or confirm if none should be added).

- **Rule 4 — Pastor's Wife (`category: family_community`)**
  - **Currently evidenced:** **None** (unnamed category in `3580d445c8fa`)
  - **Owner action:** Provide exact person/business `business_names`, `aliases`, `domains`, `urls`, `emails`, `email_domains`, `phones`, and/or `handles`.

- **Rule 5 — Any Additional Confirmed Buyer Aliases / Existing Deals (`category: existing_deal` or `restricted_hold`)**
  - **Currently evidenced:** Referenced generally in `lead-generation.md` line 3, with no specific entries listed.
  - **Owner action:** Provide any additional names, brands, domains, or contact identifiers you want excluded deterministically.

---

**Stopped here as instructed.** No VPS files, directories, cron jobs, databases, or configurations were created or modified.

