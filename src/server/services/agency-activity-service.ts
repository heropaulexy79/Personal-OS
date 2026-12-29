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
import type { AgencyActivity, AgencyActivityType } from "@/types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/services/agency-activity-service.ts must never be imported in browser code."
  );
}

export type ActivityActor = "user" | "hermes_research" | "hermes_coordinator";

/**
 * Activity types restricted strictly to internal execution/finance transactions.
 * Agents MUST NOT forge outbound delivery or financial ledger events via `/activities`.
 */
export const AGENT_FORBIDDEN_ACTIVITY_TYPES: ReadonlySet<AgencyActivityType> = new Set([
  "whatsapp_out",
  "email_out",
  "proposal_sent",
  "marketplace_application_submitted",
  "execution_queued",
  "execution_attempted",
  "execution_succeeded",
  "execution_failed",
  "execution_late_receipt",
  "invoice_issued",
  "invoice_voided",
  "credit_note_issued",
  "debit_note_issued",
  "adjustment_voided",
  "payment_recorded",
  "payment_reversed",
  "refund_recorded",
  "stage_change",
]);

export function validateActivityCreateRules(params: {
  opportunityId?: string;
  contactId?: string;
  type: AgencyActivityType;
  actor: ActivityActor;
}): void {
  if (!params.opportunityId && !params.contactId) {
    throw new AgencyServiceError(
      400,
      "missing_activity_target",
      "Activity must reference at least one of opportunityId or contactId."
    );
  }
  if (params.actor !== "user" && AGENT_FORBIDDEN_ACTIVITY_TYPES.has(params.type)) {
    throw new AgencyServiceError(
      403,
      "activity_type_forbidden",
      `Agents may not directly record "${params.type}" activities.`
    );
  }
}

export interface ListActivitiesFilter {
  opportunityId?: string;
  contactId?: string;
  type?: AgencyActivityType;
  limit?: number;
}

export interface CreateActivityInput {
  opportunityId?: string;
  contactId?: string;
  type: AgencyActivityType;
  direction?: AgencyActivity["direction"];
  channel: AgencyActivity["channel"];
  summary: string;
  metadata?: Record<string, string | number | boolean | null>;
  externalMessageId?: string;
  occurredAt?: string;
}

export async function listAgencyActivitiesForUser(
  userId: string,
  filters: ListActivitiesFilter = {}
): Promise<{ activities: AgencyActivity[] }> {
  const db = getAdminDb();
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);

  let q = db.collection("agencyActivities").where("userId", "==", userId);
  if (filters.opportunityId) {
    q = q.where("opportunityId", "==", filters.opportunityId);
  } else if (filters.contactId) {
    q = q.where("contactId", "==", filters.contactId);
  }

  const snap = await q.orderBy("occurredAt", "desc").limit(limit).get();
  let items = snap.docs.map((d) => ({ ...(d.data() as AgencyActivity), id: d.id }));
  if (filters.type) {
    items = items.filter((a) => a.type === filters.type);
  }
  if (filters.opportunityId && filters.contactId) {
    items = items.filter((a) => a.contactId === filters.contactId);
  }
  return { activities: items };
}

export async function createAgencyActivityForUser(
  userId: string,
  input: CreateActivityInput,
  meta: {
    actor: ActivityActor;
    requestId: string;
    channel: "web" | "telegram" | "whatsapp" | "cron" | "api";
    idempotency?: IdempotencyCheckInput;
  }
): Promise<{ activity: AgencyActivity; created: boolean; idempotentReplay: boolean }> {
  validateActivityCreateRules({
    opportunityId: input.opportunityId,
    contactId: input.contactId,
    type: input.type,
    actor: meta.actor,
  });

  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const externalMessageId = input.externalMessageId?.trim() || undefined;

  // Dedupe externalMessageId outside transaction using composite index
  let existingDupId: string | null = null;
  if (externalMessageId) {
    const dup = await db
      .collection("agencyActivities")
      .where("userId", "==", userId)
      .where("externalMessageId", "==", externalMessageId)
      .limit(1)
      .get();
    if (!dup.empty) existingDupId = dup.docs[0].id;
  }

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: meta.actor === "user" ? "user" : "ayo",
      action: "agency.activity.create",
      resourceType: "agencyActivity",
      requestId: meta.requestId,
      channel: meta.channel,
      status: "success",
      summary: `Logged activity (${input.type}): ${input.summary.trim().slice(0, 140)}`,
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
        db.collection("agencyActivities").doc(idemRes.record.resourceId)
      );
      if (!snap.exists) {
        throw new AgencyServiceError(404, "activity_not_found", "Activity not found.");
      }
      return {
        activity: { ...(snap.data() as AgencyActivity), id: snap.id },
        created: false,
        idempotentReplay: true,
      };
    }

    if (existingDupId) {
      const dupSnap = await tx.get(db.collection("agencyActivities").doc(existingDupId));
      if (dupSnap.exists && dupSnap.data()?.userId === userId) {
        const existing = { ...(dupSnap.data() as AgencyActivity), id: dupSnap.id };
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
        return { activity: existing, created: false, idempotentReplay: false };
      }
    }

    if (input.opportunityId) {
      await assertDocOwnedInTx(
        tx,
        db,
        "agencyOpportunities",
        input.opportunityId,
        userId,
        "invalid_opportunity_id",
        "Referenced opportunity"
      );
    }
    if (input.contactId) {
      await assertDocOwnedInTx(
        tx,
        db,
        "agencyContacts",
        input.contactId,
        userId,
        "invalid_contact_id",
        "Referenced contact"
      );
    }

    const actId = buildEntityId("act");
    const activity: AgencyActivity = {
      id: actId,
      userId,
      opportunityId: input.opportunityId || undefined,
      contactId: input.contactId || undefined,
      type: input.type,
      direction: input.direction || "internal",
      channel: input.channel,
      summary: input.summary.trim().slice(0, 2000),
      metadata: input.metadata,
      externalMessageId,
      occurredAt: input.occurredAt || nowIso,
      actor: meta.actor,
      requestId: meta.requestId,
      createdAt: nowIso,
    };

    // Phase 2: ALL writes
    tx.set(db.collection("agencyActivities").doc(actId), stripUndefined(activity));
    writeAuditLogInTx(tx, db, { ...preLog, resourceId: actId });
    if (meta.idempotency) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: actId,
          responseStatus: 201,
          responseSnapshot: { id: actId },
          now,
        })
      );
    }

    return { activity, created: true, idempotentReplay: false };
  });
}

