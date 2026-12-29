import { getAdminDb } from "@/server/firebase-admin";
import {
  buildAuditLogRecord,
  writeAuditLogInTx,
} from "@/server/services/audit-service";
import {
  buildIdempotencyRecord,
  checkIdempotencyInTx,
  writeIdempotencyInTx,
  type IdempotencyCheckInput,
} from "@/server/services/idempotency";
import {
  AgencyServiceError,
  assertDocOwnedInTx,
  buildEntityId,
  stripUndefined,
} from "@/server/services/agency-errors";
import type {
  AgencyActivity,
  AgencyContactRole,
  AgencyOpportunity,
  AgencyOpportunityStage,
  AgencySourceType,
  EvidenceAssessment,
  FxSnapshot,
  QualificationRubric,
} from "@/types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/services/agency-opportunity-service.ts must never be imported in browser code."
  );
}

export type OpportunityActor = "user" | "hermes_research" | "hermes_coordinator";

export const ALLOWED_OPPORTUNITY_TRANSITIONS: Record<
  AgencyOpportunityStage,
  AgencyOpportunityStage[]
> = {
  lead: ["lead", "qualified", "disqualified", "paused"],
  qualified: ["qualified", "outreach_pending_approval", "contacted", "disqualified", "paused"],
  outreach_pending_approval: [
    "outreach_pending_approval",
    "outreach_approved_queued",
    "qualified",
    "disqualified",
    "paused",
  ],
  outreach_approved_queued: [
    "outreach_approved_queued",
    "contacted",
    "qualified",
    "paused",
  ],
  contacted: ["contacted", "discovery", "proposal", "lost", "paused"],
  discovery: ["discovery", "proposal", "negotiation", "lost", "paused"],
  proposal: ["proposal", "negotiation", "won", "lost", "paused"],
  negotiation: ["negotiation", "proposal", "won", "lost", "paused"],
  paused: ["paused", "qualified", "contacted", "discovery", "proposal", "negotiation", "lost", "disqualified"],
  won: ["won", "negotiation"], // reopen requires owner-only override + reason
  lost: ["lost", "qualified"], // reopen requires owner-only
  disqualified: ["disqualified", "qualified"], // reopen requires owner-only
};

const RESEARCH_ALLOWED_STAGES: ReadonlySet<AgencyOpportunityStage> = new Set([
  "lead",
  "qualified",
  "disqualified",
  "paused",
]);

/**
 * Validates and computes the weighted 100-point opportunity qualification rubric (v1.3 §2.2).
 * Rejects out-of-range sub-scores or client-supplied `totalScore` mismatches.
 */
export function computeAndValidateQualification(input: {
  observableNeed: number;
  buyingIntent: number;
  budgetAbility: number;
  decisionMakerAccess: number;
  technicalCommercialFit: number;
  totalScore?: number;
  rationale?: string;
}): QualificationRubric {
  const check = (name: string, val: number, max: number) => {
    if (!Number.isInteger(val) || val < 0 || val > max) {
      throw new AgencyServiceError(
        400,
        "invalid_qualification_score",
        `${name} must be an integer between 0 and ${max}.`
      );
    }
  };
  check("observableNeed", input.observableNeed, 25);
  check("buyingIntent", input.buyingIntent, 25);
  check("budgetAbility", input.budgetAbility, 20);
  check("decisionMakerAccess", input.decisionMakerAccess, 15);
  check("technicalCommercialFit", input.technicalCommercialFit, 15);

  const computedTotal =
    input.observableNeed +
    input.buyingIntent +
    input.budgetAbility +
    input.decisionMakerAccess +
    input.technicalCommercialFit;

  if (input.totalScore !== undefined && input.totalScore !== computedTotal) {
    throw new AgencyServiceError(
      400,
      "qualification_total_mismatch",
      `Provided totalScore (${input.totalScore}) does not match computed rubric sum (${computedTotal}).`
    );
  }

  return {
    observableNeed: input.observableNeed,
    buyingIntent: input.buyingIntent,
    budgetAbility: input.budgetAbility,
    decisionMakerAccess: input.decisionMakerAccess,
    technicalCommercialFit: input.technicalCommercialFit,
    totalScore: computedTotal,
    rationale: input.rationale?.trim() || undefined,
  };
}

/**
 * Enforces stage transition state machine + least-privilege actor permissions.
 * Neither agent may mark an opportunity `won` or jump directly to `contacted`.
 */
export function assertStageTransitionAllowed(params: {
  from: AgencyOpportunityStage;
  to: AgencyOpportunityStage;
  actor: OpportunityActor;
  reopenReason?: string;
  allowExecutionHook?: boolean;
}): void {
  const { from, to, actor, reopenReason, allowExecutionHook } = params;
  if (from === to) return;

  if (!ALLOWED_OPPORTUNITY_TRANSITIONS[from].includes(to)) {
    throw new AgencyServiceError(
      400,
      "invalid_stage_transition",
      `Cannot transition opportunity from "${from}" to "${to}".`
    );
  }

  if (actor !== "user") {
    if (to === "won") {
      throw new AgencyServiceError(
        403,
        "owner_only_stage",
        "Only the owner may mark an opportunity as won."
      );
    }
    if (to === "contacted" && !allowExecutionHook) {
      throw new AgencyServiceError(
        403,
        "execution_receipt_required",
        "Opportunities can only move to contacted via confirmed execution receipt or owner action."
      );
    }
    if (to === "outreach_approved_queued" && !allowExecutionHook) {
      throw new AgencyServiceError(
        403,
        "approval_required",
        "Only an owner approval decision may queue outreach execution."
      );
    }
    if (from === "won" || from === "lost" || from === "disqualified") {
      throw new AgencyServiceError(
        403,
        "owner_only_reopen",
        "Only the owner may reopen a closed opportunity."
      );
    }
    if (actor === "hermes_research" && !RESEARCH_ALLOWED_STAGES.has(to)) {
      throw new AgencyServiceError(
        403,
        "research_stage_restricted",
        `hermes_research may not transition opportunities to "${to}".`
      );
    }
  } else {
    if (from === "won" && to !== "won" && !reopenReason?.trim()) {
      throw new AgencyServiceError(
        400,
        "reopen_reason_required",
        "Reopening a won opportunity requires a loss/reopen reason."
      );
    }
  }
}

export interface ListOpportunitiesFilter {
  stage?: AgencyOpportunityStage;
  sourceType?: AgencySourceType;
  archived?: boolean;
  followUpBefore?: string;
  search?: string;
  limit?: number;
}

export interface CreateOpportunityInput {
  sourceType: AgencySourceType;
  sourcePlatform?: string;
  externalRef?: string;
  companyName: string;
  title: string;
  stage?: AgencyOpportunityStage;
  qualification: {
    observableNeed: number;
    buyingIntent: number;
    budgetAbility: number;
    decisionMakerAccess: number;
    technicalCommercialFit: number;
    totalScore?: number;
    rationale?: string;
  };
  evidence: {
    confidence: EvidenceAssessment["confidence"];
    evidenceSummary: string;
    evidenceUrls?: string[];
    buyingSignals?: string[];
    verifiedSourceCount?: number;
    lastVerifiedAt?: string;
  };
  estimatedValueMinor?: number;
  fxSnapshot?: FxSnapshot;
  estimatedValueNgnKobo?: number;
  probabilityPct?: number;
  expectedCloseDate?: string;
  nextFollowUpDate?: string;
  primaryContactId?: string;
  contactRoles?: Record<string, AgencyContactRole>;
  linkedGoalId?: string;
  linkedProjectId?: string;
}

export interface UpdateOpportunityInput {
  expectedVersion?: number;
  companyName?: string;
  title?: string;
  stage?: AgencyOpportunityStage;
  reopenReason?: string;
  qualification?: CreateOpportunityInput["qualification"];
  evidence?: CreateOpportunityInput["evidence"];
  estimatedValueMinor?: number | null;
  fxSnapshot?: FxSnapshot | null;
  estimatedValueNgnKobo?: number | null;
  probabilityPct?: number;
  expectedCloseDate?: string | null;
  nextFollowUpDate?: string | null;
  primaryContactId?: string | null;
  contactRoles?: Record<string, AgencyContactRole>;
  linkedGoalId?: string | null;
  linkedProjectId?: string | null;
  lossReason?: string | null;
  disqualificationReason?: string | null;
  archived?: boolean;
}

export async function listAgencyOpportunitiesForUser(
  userId: string,
  filters: ListOpportunitiesFilter = {}
): Promise<{ opportunities: AgencyOpportunity[]; totalMatched: number }> {
  const db = getAdminDb();
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);
  const archived = filters.archived === true;

  const snap = await db
    .collection("agencyOpportunities")
    .where("userId", "==", userId)
    .where("archived", "==", archived)
    .orderBy("updatedAt", "desc")
    .limit(limit * 2)
    .get();

  let items = snap.docs.map((d) => ({ ...(d.data() as AgencyOpportunity), id: d.id }));
  if (filters.stage) {
    items = items.filter((o) => o.stage === filters.stage);
  }
  if (filters.sourceType) {
    items = items.filter((o) => o.sourceType === filters.sourceType);
  }
  if (filters.followUpBefore) {
    items = items.filter(
      (o) => Boolean(o.nextFollowUpDate) && (o.nextFollowUpDate as string) <= filters.followUpBefore!
    );
  }
  if (filters.search?.trim()) {
    const q = filters.search.trim().toLowerCase();
    items = items.filter(
      (o) =>
        o.title.toLowerCase().includes(q) ||
        o.companyName.toLowerCase().includes(q) ||
        (o.sourcePlatform || "").toLowerCase().includes(q)
    );
  }

  return {
    opportunities: items.slice(0, limit),
    totalMatched: items.length,
  };
}

export async function getAgencyOpportunityById(
  userId: string,
  opportunityId: string
): Promise<AgencyOpportunity> {
  const db = getAdminDb();
  const snap = await db.collection("agencyOpportunities").doc(opportunityId).get();
  if (!snap.exists || snap.data()?.userId !== userId) {
    throw new AgencyServiceError(404, "opportunity_not_found", "Opportunity not found.");
  }
  return { ...(snap.data() as AgencyOpportunity), id: snap.id };
}

export async function createAgencyOpportunityForUser(
  userId: string,
  input: CreateOpportunityInput,
  meta: {
    actor: OpportunityActor;
    requestId: string;
    channel: "web" | "telegram" | "whatsapp" | "cron" | "api";
    idempotency?: IdempotencyCheckInput;
  }
): Promise<{ opportunity: AgencyOpportunity; created: boolean; idempotentReplay: boolean }> {
  const qualification = computeAndValidateQualification(input.qualification);
  const initialStage: AgencyOpportunityStage = input.stage || "lead";
  if (meta.actor !== "user" && initialStage !== "lead" && initialStage !== "qualified") {
    throw new AgencyServiceError(
      403,
      "invalid_initial_stage",
      'Agents may only create opportunities in "lead" or "qualified" stage.'
    );
  }

  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const externalRef = input.externalRef?.trim() || undefined;

  // Dedupe lookup by externalRef outside tx
  let existingDupId: string | null = null;
  if (externalRef) {
    const dup = await db
      .collection("agencyOpportunities")
      .where("userId", "==", userId)
      .where("externalRef", "==", externalRef)
      .limit(1)
      .get();
    if (!dup.empty) existingDupId = dup.docs[0].id;
  }

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: meta.actor === "user" ? "user" : "ayo",
      action: "agency.opportunity.create",
      resourceType: "agencyOpportunity",
      requestId: meta.requestId,
      channel: meta.channel,
      status: "success",
      summary: `Created opportunity "${input.title.trim()}" (${input.companyName.trim()}, score=${qualification.totalScore}, confidence=${input.evidence.confidence})`,
      timestamp: nowIso,
    },
    { deterministic: true }
  );

  return db.runTransaction(async (tx) => {
    // Phase 1: ALL reads before writes
    const idemRes = meta.idempotency
      ? await checkIdempotencyInTx(tx, db, meta.idempotency)
      : null;
    if (idemRes?.hit) {
      const snap = await tx.get(
        db.collection("agencyOpportunities").doc(idemRes.record.resourceId)
      );
      if (!snap.exists) {
        throw new AgencyServiceError(404, "opportunity_not_found", "Opportunity not found.");
      }
      return {
        opportunity: { ...(snap.data() as AgencyOpportunity), id: snap.id },
        created: false,
        idempotentReplay: true,
      };
    }

    if (existingDupId) {
      const dupSnap = await tx.get(db.collection("agencyOpportunities").doc(existingDupId));
      if (dupSnap.exists && dupSnap.data()?.userId === userId) {
        const existing = { ...(dupSnap.data() as AgencyOpportunity), id: dupSnap.id };
        if (meta.idempotency) {
          writeIdempotencyInTx(
            tx,
            db,
            buildIdempotencyRecord({
              ...meta.idempotency,
              resourceId: existing.id,
              responseStatus: 200,
              responseSnapshot: { id: existing.id },
              now,
            })
          );
        }
        return { opportunity: existing, created: false, idempotentReplay: false };
      }
    }

    if (input.primaryContactId) {
      await assertDocOwnedInTx(
        tx,
        db,
        "agencyContacts",
        input.primaryContactId,
        userId,
        "invalid_contact_id",
        "Referenced primaryContactId"
      );
    }
    if (input.linkedGoalId) {
      await assertDocOwnedInTx(
        tx,
        db,
        "goals",
        input.linkedGoalId,
        userId,
        "invalid_goal_id",
        "Referenced linkedGoalId"
      );
    }
    if (input.linkedProjectId) {
      await assertDocOwnedInTx(
        tx,
        db,
        "projects",
        input.linkedProjectId,
        userId,
        "invalid_project_id",
        "Referenced linkedProjectId"
      );
    }

    const oppId = buildEntityId("opp");
    const evidence: EvidenceAssessment = {
      confidence: input.evidence.confidence,
      evidenceSummary: input.evidence.evidenceSummary.trim(),
      evidenceUrls: (input.evidence.evidenceUrls || []).map((u) => u.trim()).filter(Boolean),
      buyingSignals: (input.evidence.buyingSignals || []).map((s) => s.trim()).filter(Boolean),
      verifiedSourceCount:
        input.evidence.verifiedSourceCount ?? (input.evidence.evidenceUrls?.length || 0),
      lastVerifiedAt: input.evidence.lastVerifiedAt || nowIso,
    };

    const opportunity: AgencyOpportunity = {
      id: oppId,
      userId,
      sourceType: input.sourceType,
      sourcePlatform: input.sourcePlatform?.trim() || undefined,
      externalRef,
      companyName: input.companyName.trim(),
      title: input.title.trim(),
      stage: initialStage,
      qualification,
      evidence,
      estimatedValueMinor: input.estimatedValueMinor,
      fxSnapshot: input.fxSnapshot,
      estimatedValueNgnKobo: input.estimatedValueNgnKobo,
      probabilityPct: Math.min(Math.max(input.probabilityPct ?? 20, 0), 100),
      expectedCloseDate: input.expectedCloseDate,
      nextFollowUpDate: input.nextFollowUpDate,
      primaryContactId: input.primaryContactId,
      contactRoles: input.contactRoles || {},
      linkedGoalId: input.linkedGoalId,
      linkedProjectId: input.linkedProjectId,
      createdBy: meta.actor,
      archived: false,
      version: 1,
      stageChangedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    // Phase 2: ALL writes
    tx.set(db.collection("agencyOpportunities").doc(oppId), stripUndefined(opportunity));
    writeAuditLogInTx(tx, db, { ...preLog, resourceId: oppId });
    if (meta.idempotency) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: oppId,
          responseStatus: 201,
          responseSnapshot: { id: oppId },
          now,
        })
      );
    }

    return { opportunity, created: true, idempotentReplay: false };
  });
}

export async function updateAgencyOpportunityForUser(
  userId: string,
  opportunityId: string,
  patch: UpdateOpportunityInput,
  meta: {
    actor: OpportunityActor;
    requestId: string;
    channel: "web" | "telegram" | "whatsapp" | "cron" | "api";
    idempotency?: IdempotencyCheckInput;
  }
): Promise<{ opportunity: AgencyOpportunity; idempotentReplay: boolean }> {
  const nextQualification = patch.qualification
    ? computeAndValidateQualification(patch.qualification)
    : undefined;

  if (meta.actor === "hermes_research") {
    const allowedFields = new Set([
      "expectedVersion",
      "stage",
      "qualification",
      "evidence",
      "disqualificationReason",
      "nextFollowUpDate",
    ]);
    for (const k of Object.keys(patch)) {
      if (!allowedFields.has(k)) {
        throw new AgencyServiceError(
          403,
          "research_field_restricted",
          `hermes_research may not modify field "${k}".`
        );
      }
    }
  }

  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: meta.actor === "user" ? "user" : "ayo",
      action: patch.stage ? "agency.opportunity.stage_change" : "agency.opportunity.update",
      resourceType: "agencyOpportunity",
      resourceId: opportunityId,
      requestId: meta.requestId,
      channel: meta.channel,
      status: "success",
      summary: `Updated opportunity ${opportunityId} (${Object.keys(patch).join(", ")})`,
      timestamp: nowIso,
    },
    { deterministic: true }
  );

  return db.runTransaction(async (tx) => {
    // Phase 1: ALL reads before writes
    const idemRes = meta.idempotency
      ? await checkIdempotencyInTx(tx, db, meta.idempotency)
      : null;
    if (idemRes?.hit) {
      const snap = await tx.get(db.collection("agencyOpportunities").doc(opportunityId));
      if (!snap.exists) {
        throw new AgencyServiceError(404, "opportunity_not_found", "Opportunity not found.");
      }
      return {
        opportunity: { ...(snap.data() as AgencyOpportunity), id: snap.id },
        idempotentReplay: true,
      };
    }

    const ref = db.collection("agencyOpportunities").doc(opportunityId);
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data()?.userId !== userId) {
      throw new AgencyServiceError(404, "opportunity_not_found", "Opportunity not found.");
    }
    const existing = { ...(snap.data() as AgencyOpportunity), id: snap.id };

    if (
      patch.expectedVersion !== undefined &&
      existing.version !== patch.expectedVersion
    ) {
      throw new AgencyServiceError(
        409,
        "version_conflict",
        "Opportunity has been modified by another request. Reload and retry."
      );
    }

    const nextStage = patch.stage ?? existing.stage;
    const stageChanged = nextStage !== existing.stage;
    if (stageChanged) {
      assertStageTransitionAllowed({
        from: existing.stage,
        to: nextStage,
        actor: meta.actor,
        reopenReason: patch.reopenReason || patch.lossReason || undefined,
      });
    }

    if (patch.primaryContactId) {
      await assertDocOwnedInTx(
        tx,
        db,
        "agencyContacts",
        patch.primaryContactId,
        userId,
        "invalid_contact_id",
        "Referenced primaryContactId"
      );
    }
    if (patch.linkedGoalId) {
      await assertDocOwnedInTx(
        tx,
        db,
        "goals",
        patch.linkedGoalId,
        userId,
        "invalid_goal_id",
        "Referenced linkedGoalId"
      );
    }
    if (patch.linkedProjectId) {
      await assertDocOwnedInTx(
        tx,
        db,
        "projects",
        patch.linkedProjectId,
        userId,
        "invalid_project_id",
        "Referenced linkedProjectId"
      );
    }

    const nextEvidence: EvidenceAssessment = patch.evidence
      ? {
          confidence: patch.evidence.confidence,
          evidenceSummary: patch.evidence.evidenceSummary.trim(),
          evidenceUrls: (patch.evidence.evidenceUrls || []).map((u) => u.trim()).filter(Boolean),
          buyingSignals: (patch.evidence.buyingSignals || []).map((s) => s.trim()).filter(Boolean),
          verifiedSourceCount:
            patch.evidence.verifiedSourceCount ?? (patch.evidence.evidenceUrls?.length || 0),
          lastVerifiedAt: patch.evidence.lastVerifiedAt || nowIso,
        }
      : existing.evidence;

    const updated: AgencyOpportunity = {
      ...existing,
      id: existing.id,
      userId: existing.userId,
      companyName:
        patch.companyName !== undefined ? patch.companyName.trim() : existing.companyName,
      title: patch.title !== undefined ? patch.title.trim() : existing.title,
      stage: nextStage,
      previousStage: stageChanged ? existing.stage : existing.previousStage,
      qualification: nextQualification ?? existing.qualification,
      evidence: nextEvidence,
      estimatedValueMinor:
        patch.estimatedValueMinor === null
          ? undefined
          : patch.estimatedValueMinor ?? existing.estimatedValueMinor,
      fxSnapshot:
        patch.fxSnapshot === null ? undefined : patch.fxSnapshot ?? existing.fxSnapshot,
      estimatedValueNgnKobo:
        patch.estimatedValueNgnKobo === null
          ? undefined
          : patch.estimatedValueNgnKobo ?? existing.estimatedValueNgnKobo,
      probabilityPct:
        patch.probabilityPct !== undefined
          ? Math.min(Math.max(patch.probabilityPct, 0), 100)
          : existing.probabilityPct,
      expectedCloseDate:
        patch.expectedCloseDate === null
          ? undefined
          : patch.expectedCloseDate ?? existing.expectedCloseDate,
      nextFollowUpDate:
        patch.nextFollowUpDate === null
          ? undefined
          : patch.nextFollowUpDate ?? existing.nextFollowUpDate,
      primaryContactId:
        patch.primaryContactId === null
          ? undefined
          : patch.primaryContactId ?? existing.primaryContactId,
      contactRoles: patch.contactRoles ?? existing.contactRoles ?? {},
      linkedGoalId:
        patch.linkedGoalId === null
          ? undefined
          : patch.linkedGoalId ?? existing.linkedGoalId,
      linkedProjectId:
        patch.linkedProjectId === null
          ? undefined
          : patch.linkedProjectId ?? existing.linkedProjectId,
      lossReason:
        patch.lossReason === null
          ? undefined
          : patch.lossReason?.trim() ?? existing.lossReason,
      disqualificationReason:
        patch.disqualificationReason === null
          ? undefined
          : patch.disqualificationReason?.trim() ?? existing.disqualificationReason,
      archived: patch.archived ?? existing.archived,
      version: (existing.version || 1) + 1,
      stageChangedAt: stageChanged ? nowIso : existing.stageChangedAt,
      updatedAt: nowIso,
    };

    // Phase 2: ALL writes
    tx.set(ref, stripUndefined(updated));
    if (stageChanged) {
      const actId = `act_stg_${preLog.id.slice(4)}`;
      const stageAct: AgencyActivity = {
        id: actId,
        userId,
        opportunityId: existing.id,
        type: "stage_change",
        direction: "internal",
        channel: meta.channel === "web" ? "web" : "system",
        summary: `Stage changed: ${existing.stage} → ${nextStage}`,
        occurredAt: nowIso,
        actor: meta.actor,
        requestId: meta.requestId,
        createdAt: nowIso,
      };
      tx.set(db.collection("agencyActivities").doc(actId), stripUndefined(stageAct));
    } else if (nextQualification) {
      const actId = `act_qul_${preLog.id.slice(4)}`;
      const qualAct: AgencyActivity = {
        id: actId,
        userId,
        opportunityId: existing.id,
        type: "qualification_update",
        direction: "internal",
        channel: meta.channel === "web" ? "web" : "system",
        summary: `Qualification updated: ${nextQualification.totalScore}/100 (confidence: ${nextEvidence.confidence})`,
        occurredAt: nowIso,
        actor: meta.actor,
        requestId: meta.requestId,
        createdAt: nowIso,
      };
      tx.set(db.collection("agencyActivities").doc(actId), stripUndefined(qualAct));
    }
    writeAuditLogInTx(tx, db, preLog);
    if (meta.idempotency) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: opportunityId,
          responseStatus: 200,
          responseSnapshot: { id: opportunityId, version: updated.version, stage: updated.stage },
          now,
        })
      );
    }

    return { opportunity: updated, idempotentReplay: false };
  });
}

