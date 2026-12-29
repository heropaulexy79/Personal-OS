---
name: agency-lead-generation
description: Disciplined daily agency prospecting workflow backed by Personal OS Agency CRM MCP tools. Enforces evidence discipline, duplicate checks, do-not-contact safety, and zero auto-outreach.
status: staged-inactive
version: 1.0.0
timezone: Africa/Lagos
schedule: "0 9 * * *"
---

# Agency Lead Generation Skill (v1.0.0)

> **Status:** Staged and inactive pending explicit owner approval for production activation.

## Mission
Identify high-fit, verifiable prospective clients for web, app, automation, and AI delivery engagements — and record **only** evidence-backed opportunities in **Personal OS Agency CRM** via the scoped `hermes_research` MCP tools.

Personal OS is the **single source of truth**. Do not maintain parallel JSONL or SQLite lead databases once activated.

## Hard Safety Rules (Non-Negotiable)
1. **NO autonomous outreach.** Never send WhatsApp messages, emails, DMs, or marketplace applications. Outreach requires an owner-approved `approvalRequest` and confirmed execution receipt.
2. **NO fabricated data.** Never invent contact names, emails, phone numbers, budgets, or business problems. Leave missing fields unset.
3. **NO fake quotas.** If zero genuine, evidence-backed opportunities are found today, report `0 qualified` cleanly and skip submission.
4. **Respect `doNotContact`.** Treat `doNotContact !== false` (including `missing`, `null`, or `undefined`) as **RESTRICTED**. Never clear `doNotContact: true`.
5. **Strict scope boundary.** Use only `hermes_research` MCP tools (`agency_list_*`, `agency_get_opportunity`, `agency_create_opportunity`, `agency_update_opportunity`, `agency_create_contact`, `agency_create_activity`, `agency_update_contact`). Never attempt to mark opportunities `won` or `contacted`, or log outbound/financial activities.

## Epistemic Labeling Standard
Every opportunity summary MUST clearly distinguish:
- **Verified fact:** Directly observed from a dated, reachable public URL (include URL + YYYY-MM-DD).
- **Reasonable assessment:** Interpretation of how the observed fact maps to an agency service.
- **Unverified information:** Claims needing confirmation during discovery.
- **Missing information:** Unknown budget, decision-maker, or preferred channel.

## Daily Workflow (09:00 Africa/Lagos)
1. **Load context (read-only):** Call `agency_list_opportunities` (recent open leads) and `agency_list_contacts` so you can dedupe before researching.
2. **Research permitted public sources:**
   - Direct businesses with observable friction (broken booking flows, manual WhatsApp order handling, outdated sites, active hiring/RFP triggers).
   - Verified freelance marketplace listings (PeoplePerHour, Freelancer, Workana, Upwork public posts) matching agency scope.
3. **Score using the 100-point weighted rubric (exact integer sum required):**
   - `observableNeed`: `0–25`
   - `buyingIntent`: `0–25`
   - `budgetAbility`: `0–20`
   - `decisionMakerAccess`: `0–15`
   - `technicalCommercialFit`: `0–15`
   - `totalScore` = exact sum of all 5 sub-scores (never override).
   - Set `evidence.confidence` **separately**: `low` | `medium` | `high`.
4. **Dedupe check before every write:**
   - Match by normalized domain (`externalRef: "direct:<domain>"`) or listing ID (`externalRef: "freelance:<platform>:<id>"`), plus company name search via `agency_list_opportunities`.
   - If already present, do NOT create a duplicate — log a `research_signal` activity only if meaningful new evidence exists.
5. **Submit via MCP (idempotent):**
   - Call `agency_create_opportunity` with a deterministic `idempotencyKey` (e.g., `leadgen-YYYY-MM-DD-<externalRef>`), `stage: "lead"` (or `"qualified"` only when rubric ≥ 60 and `evidence.confidence` is `"medium"` or `"high"`).
   - Call `agency_create_contact` **only** when reliable public contact details exist, with explicit `doNotContact: true` if consent/reachability is unconfirmed.
6. **Record workflow run & brief owner:**
   - Call `record_workflow_run` with `workflowKey: "agency_lead_generation"`, `status: "success" | "skipped" | "failed"`, and factual counts.
   - Send a concise WhatsApp summary to the owner (only once production schedule is approved):
     - Qualified count, top 3 leads with source URL + rubric score + confidence, duplicates skipped, and missing info requiring owner review.
     - Explicitly label recommendations as *suggestions*, never confirmed outreach.

