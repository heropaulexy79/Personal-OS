import crypto from "node:crypto";
import type {
  AgencyActivity,
  AgencyContact,
  AgencyOpportunity,
  AgencyOpportunityStage,
  QualificationRubric,
} from "@/types";

/**
 * Pure, deterministic transformation module for Phase 4 historical migration (v1.3 §8, §10).
 *
 * Source schemas verified READ-ONLY on `ayo-vps` (2026-12-29):
 *   - `/root/.hermes/agency-prospects.jsonl` (45 rows, 0 bad lines)
 *   - `/root/.hermes/agency-freelance.jsonl` (22 rows, 0 bad lines)
 *   - `/root/.hermes/prospect-monitor/events.db` table `events` (2 rows)
 *
 * SAFETY INVARIANTS:
 *   1. All migrated contacts default to `doNotContact: true` (fail-closed per v1.3 §8).
 *   2. Deterministic `externalRef` / `externalMessageId` guarantees idempotent re-runs.
 *   3. Conservative qualification rubric (no inflated scores); `totalScore` always equals exact sum.
 *   4. Zero mutations occur inside this module; writes require explicit CLI `--commit` + confirmation.
 */

export interface RawVpsProspect {
  date?: string;
  business?: string;
  domain?: string;
  source?: string;
  contact?: string;
  channel?: string;
  alternate_contact?: string;
  need?: string;
  contact_source?: string;
}

export interface RawVpsFreelanceLead {
  date?: string;
  platform?: string;
  id?: string;
  source?: string;
  title?: string;
  status?: string;
  budget?: string;
  remaining?: string;
  proposals?: number;
  posted?: string;
  deadline?: string | null;
}

export interface RawVpsEvent {
  id?: string;
  name?: string;
  kind?: string;
  body?: string;
  ts?: number;
  seen?: number;
}

export interface MigrationPlan {
  userId: string;
  opportunities: AgencyOpportunity[];
  contacts: AgencyContact[];
  activities: AgencyActivity[];
  skipped: Array<{ source: string; line: number; reason: string }>;
  stats: {
    prospectRows: number;
    freelanceRows: number;
    eventRows: number;
    opportunitiesToCreate: number;
    contactsToCreate: number;
    contactsLockedDnc: number;
    activitiesToCreate: number;
    skippedCount: number;
    duplicateExternalRefs: number;
    planSha256: string;
  };
}

function stableHash(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex").slice(0, 20);
}

function dateToIso(dateStr?: string, fallbackIso = "2026-12-29T00:00:00.000Z"): string {
  if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) {
    return `${dateStr.trim()}T09:00:00.000Z`;
  }
  return fallbackIso;
}

function mapChannel(raw?: string): AgencyContact["preferredChannel"] | undefined {
  const c = (raw || "").toLowerCase();
  if (c.includes("whatsapp")) return "whatsapp";
  if (c.includes("email")) return "email";
  if (c.includes("phone")) return "phone";
  if (c.includes("linkedin")) return "linkedin";
  return undefined;
}

function buildConservativeRubric(hasNeed: boolean, hasContact: boolean): QualificationRubric {
  const observableNeed = hasNeed ? 12 : 6;
  const buyingIntent = hasNeed ? 8 : 4;
  const budgetAbility = 6;
  const decisionMakerAccess = hasContact ? 6 : 2;
  const technicalCommercialFit = 10;
  return {
    observableNeed,
    buyingIntent,
    budgetAbility,
    decisionMakerAccess,
    technicalCommercialFit,
    totalScore:
      observableNeed + buyingIntent + budgetAbility + decisionMakerAccess + technicalCommercialFit,
    rationale: "Migrated historical record — conservative baseline pending manual review.",
  };
}

function mapFreelanceStage(rawStatus?: string): AgencyOpportunityStage {
  const s = (rawStatus || "").trim().toLowerCase();
  if (s === "shortlisted") return "qualified";
  if (s === "low priority" || s === "closed") return "paused";
  return "lead";
}

function parseContactDetails(rawContact?: string): { email?: string; phoneE164?: string } {
  const text = (rawContact || "").trim();
  if (!text) return {};
  const emailMatch = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const phoneMatch = text.match(/\+?[0-9][0-9\s()-]{6,}[0-9]/);
  return {
    ...(emailMatch ? { email: emailMatch[0].toLowerCase() } : {}),
    ...(phoneMatch ? { phoneE164: phoneMatch[0].replace(/[\s()-]/g, "") } : {}),
  };
}

export function buildAgencyMigrationPlan(params: {
  userId: string;
  prospects: RawVpsProspect[];
  freelanceLeads: RawVpsFreelanceLead[];
  events?: RawVpsEvent[];
  nowIso?: string;
}): MigrationPlan {
  const { userId, prospects, freelanceLeads, events = [] } = params;
  const nowIso = params.nowIso || new Date().toISOString();

  const opportunities: AgencyOpportunity[] = [];
  const contacts: AgencyContact[] = [];
  const activities: AgencyActivity[] = [];
  const skipped: MigrationPlan["skipped"] = [];
  const seenExternalRefs = new Set<string>();
  let duplicateExternalRefs = 0;

  // 1. Direct prospects (agency-prospects.jsonl)
  prospects.forEach((row, idx) => {
    const business = row.business?.trim();
    const domain = row.domain?.trim().toLowerCase();
    if (!business || !domain) {
      skipped.push({ source: "agency-prospects.jsonl", line: idx + 1, reason: "Missing business or domain" });
      return;
    }

    const externalRef = `vps_prospect:${domain}`;
    if (seenExternalRefs.has(externalRef)) {
      duplicateExternalRefs++;
      skipped.push({ source: "agency-prospects.jsonl", line: idx + 1, reason: `Duplicate externalRef ${externalRef}` });
      return;
    }
    seenExternalRefs.add(externalRef);

    const oppId = `opp_mig_${stableHash(`${userId}:${externalRef}`)}`;
    const createdAt = dateToIso(row.date, nowIso);
    const hasNeed = Boolean(row.need?.trim());
    const contactInfo = parseContactDetails(row.contact);
    const altInfo = parseContactDetails(row.alternate_contact);
    const email = contactInfo.email || altInfo.email;
    const phoneE164 = contactInfo.phoneE164 || altInfo.phoneE164;
    const hasContact = Boolean(email || phoneE164 || row.contact?.trim());

    let primaryContactId: string | undefined;
    const contactRoles: AgencyOpportunity["contactRoles"] = {};

    if (hasContact) {
      primaryContactId = `cnt_mig_${stableHash(`${userId}:${externalRef}:primary`)}`;
      contactRoles[primaryContactId] = "other";

      contacts.push({
        id: primaryContactId,
        userId,
        fullName: `${business} (Primary Contact)`,
        companyName: business,
        isDecisionMaker: false,
        ...(email ? { email, emailLower: email } : {}),
        ...(phoneE164 ? { phoneE164 } : {}),
        ...(mapChannel(row.channel) ? { preferredChannel: mapChannel(row.channel) } : {}),
        // v1.3 §8: UNKNOWN historical consent MUST fail closed as doNotContact: true
        doNotContact: true,
        doNotContactReason: "Migrated from VPS agency-prospects.jsonl — verify outreach consent before enabling.",
        opportunityIds: [oppId],
        notes: [
          row.contact ? `Raw contact: ${row.contact}` : "",
          row.alternate_contact ? `Alt: ${row.alternate_contact}` : "",
          row.contact_source ? `Contact source: ${row.contact_source}` : "",
        ]
          .filter(Boolean)
          .join(" | "),
        createdBy: "migration",
        version: 1,
        createdAt,
        updatedAt: nowIso,
      });
    }

    const evidenceUrls = [row.source, row.contact_source].filter(
      (u): u is string => Boolean(u && /^https?:\/\//i.test(u.trim()))
    );

    opportunities.push({
      id: oppId,
      userId,
      sourceType: "direct",
      sourcePlatform: "vps_research",
      externalRef,
      companyName: business,
      title: row.need?.trim() ? row.need.trim().slice(0, 200) : `Direct prospect: ${business}`,
      stage: "lead",
      qualification: buildConservativeRubric(hasNeed, hasContact),
      evidence: {
        confidence: hasNeed && evidenceUrls.length > 0 ? "medium" : "low",
        evidenceSummary: row.need?.trim() || `Historical prospect from ${domain} (${row.date || "unknown date"}).`,
        evidenceUrls,
        buyingSignals: hasNeed ? ["Historical observable need recorded"] : [],
        verifiedSourceCount: evidenceUrls.length,
        lastVerifiedAt: createdAt,
      },
      probabilityPct: 15,
      primaryContactId,
      contactRoles,
      createdBy: "migration",
      archived: false,
      version: 1,
      stageChangedAt: createdAt,
      createdAt,
      updatedAt: nowIso,
    });
  });

  // 2. Freelance leads (agency-freelance.jsonl)
  freelanceLeads.forEach((row, idx) => {
    const title = row.title?.trim();
    const sourceUrl = row.source?.trim();
    if (!title || !sourceUrl) {
      skipped.push({ source: "agency-freelance.jsonl", line: idx + 1, reason: "Missing title or source URL" });
      return;
    }

    const key = row.id?.trim() ? `${(row.platform || "freelance").toLowerCase()}:${row.id.trim()}` : stableHash(sourceUrl);
    const externalRef = `vps_freelance:${key}`;
    if (seenExternalRefs.has(externalRef)) {
      duplicateExternalRefs++;
      skipped.push({ source: "agency-freelance.jsonl", line: idx + 1, reason: `Duplicate externalRef ${externalRef}` });
      return;
    }
    seenExternalRefs.add(externalRef);

    const oppId = `opp_mig_${stableHash(`${userId}:${externalRef}`)}`;
    const createdAt = dateToIso(row.date, nowIso);
    const stage = mapFreelanceStage(row.status);
    const summaryParts = [
      row.platform ? `Platform: ${row.platform}` : "",
      row.budget ? `Budget: ${row.budget}` : "",
      row.proposals !== undefined ? `Proposals: ${row.proposals}` : "",
      row.remaining ? `Remaining: ${row.remaining}` : "",
      row.status ? `Legacy status: ${row.status}` : "",
    ].filter(Boolean);

    opportunities.push({
      id: oppId,
      userId,
      sourceType: "freelance",
      sourcePlatform: row.platform?.trim() || "Freelance",
      externalRef,
      companyName: row.platform?.trim() || "Freelance Marketplace",
      title: title.slice(0, 240),
      stage,
      qualification: buildConservativeRubric(true, false),
      evidence: {
        confidence: "medium",
        evidenceSummary: summaryParts.join(" · ") || `Historical freelance listing from ${row.date || "unknown date"}.`,
        evidenceUrls: /^https?:\/\//i.test(sourceUrl) ? [sourceUrl] : [],
        buyingSignals: stage === "qualified" ? ["Legacy status: shortlisted"] : [],
        verifiedSourceCount: /^https?:\/\//i.test(sourceUrl) ? 1 : 0,
        lastVerifiedAt: createdAt,
      },
      probabilityPct: stage === "qualified" ? 30 : 10,
      contactRoles: {},
      createdBy: "migration",
      archived: false,
      version: 1,
      stageChangedAt: createdAt,
      createdAt,
      updatedAt: nowIso,
    });
  });

  // 3. Prospect monitor SQLite events (events.db)
  events.forEach((ev, idx) => {
    const id = ev.id?.trim();
    const summary = (ev.body || ev.name || "").trim();
    if (!id || !summary) {
      skipped.push({ source: "events.db", line: idx + 1, reason: "Missing event id or body" });
      return;
    }
    const extMsgId = `vps_event:${id}`;
    const actId = `act_mig_${stableHash(`${userId}:${extMsgId}`)}`;
    const occurredAt =
      typeof ev.ts === "number" && Number.isFinite(ev.ts)
        ? new Date(ev.ts > 1e12 ? ev.ts : ev.ts * 1000).toISOString()
        : nowIso;

    activities.push({
      id: actId,
      userId,
      type: "research_signal",
      direction: "inbound",
      channel: "system",
      summary: `[Legacy ${ev.kind || "event"}] ${ev.name ? `${ev.name}: ` : ""}${summary}`.slice(0, 2000),
      externalMessageId: extMsgId,
      occurredAt,
      actor: "migration",
      requestId: `mig_events_${id}`,
      createdAt: nowIso,
    });
  });

  const canonical = JSON.stringify({
    oppIds: opportunities.map((o) => o.id).sort(),
    contactIds: contacts.map((c) => c.id).sort(),
    activityIds: activities.map((a) => a.id).sort(),
  });
  const planSha256 = crypto.createHash("sha256").update(canonical, "utf8").digest("hex");

  return {
    userId,
    opportunities,
    contacts,
    activities,
    skipped,
    stats: {
      prospectRows: prospects.length,
      freelanceRows: freelanceLeads.length,
      eventRows: events.length,
      opportunitiesToCreate: opportunities.length,
      contactsToCreate: contacts.length,
      contactsLockedDnc: contacts.filter((c) => c.doNotContact === true).length,
      activitiesToCreate: activities.length,
      skippedCount: skipped.length,
      duplicateExternalRefs,
      planSha256,
    },
  };
}

