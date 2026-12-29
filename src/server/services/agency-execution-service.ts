import crypto from "node:crypto";
import { FieldValue, type Transaction } from "firebase-admin/firestore";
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
  isContactRestricted,
  stripUndefined,
} from "@/server/services/agency-errors";
import type {
  AgencyActivity,
  AgencyContact,
  AgencyExecution,
  AgencyExecutionActionType,
  AgencyExecutionStatus,
  AgencyOpportunity,
  AgencyProposal,
  ApprovalRequest,
} from "@/types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/services/agency-execution-service.ts must never be imported in browser code."
  );
}

export const AGENCY_EXECUTION_ACTION_TYPES: ReadonlySet<string> = new Set([
  "agency.outreach.whatsapp",
  "agency.outreach.email",
  "agency.proposal.send",
  "agency.application.submit",
  "agency.spend.commit",
]);

export function isAgencyExecutionAction(actionType: string): actionType is AgencyExecutionActionType {
  return AGENCY_EXECUTION_ACTION_TYPES.has(actionType);
}

export type AgencyExecutionView = AgencyExecution & { isLeaseExpired: boolean };

export function isExecutionLeaseExpired(
  exec: Pick<AgencyExecution, "status" | "leaseExpiresAt">,
  nowIso = new Date().toISOString()
): boolean {
  return exec.status === "executing" && Boolean(exec.leaseExpiresAt && exec.leaseExpiresAt <= nowIso);
}

function withDerivedLease(exec: AgencyExecution, nowIso: string): AgencyExecutionView {
  return { ...exec, isLeaseExpired: isExecutionLeaseExpired(exec, nowIso) };
}

/**
 * Pure lease-fencing verification helper (v1.3 §6.1).
 * Exported directly for unit tests.
 */
export function assertValidActiveLease(
  exec: Pick<AgencyExecution, "status" | "leaseId" | "fencingToken" | "leaseExpiresAt">,
  claim: { leaseId: string; fencingToken: number },
  nowIso: string
): void {
  if (exec.status !== "executing") {
    throw new AgencyServiceError(
      409,
      "stale_lease_fenced",
      `Execution is "${exec.status}" and no longer accepts fenced worker reports.`
    );
  }
  if (exec.leaseId !== claim.leaseId || exec.fencingToken !== claim.fencingToken) {
    throw new AgencyServiceError(
      409,
      "stale_lease_fenced",
      "Supplied leaseId or fencingToken does not match the active lease."
    );
  }
  if (!exec.leaseExpiresAt || exec.leaseExpiresAt <= nowIso) {
    throw new AgencyServiceError(
      409,
      "stale_lease_fenced",
      "Execution lease has expired. Submit any obtained receipt via /late-receipt for owner reconciliation."
    );
  }
}

function resolveExecutorConfig(
  actionType: AgencyExecutionActionType,
  payload: Record<string, unknown>
): Pick<AgencyExecution, "executorMode" | "adapterKey"> {
  if (actionType === "agency.outreach.whatsapp") {
    return { executorMode: "automated_adapter", adapterKey: "whatsapp" };
  }
  if (actionType === "agency.outreach.email") {
    return { executorMode: "manual_owner", adapterKey: "email" };
  }
  if (actionType === "agency.proposal.send") {
    const channel = typeof payload.channel === "string" ? payload.channel : "email";
    if (channel === "whatsapp") {
      return { executorMode: "automated_adapter", adapterKey: "whatsapp" };
    }
    return { executorMode: "manual_owner", adapterKey: "email" };
  }
  return { executorMode: "manual_owner", adapterKey: "marketplace_manual" };
}

/**
 * Atomic hook called inside `decideApprovalRequestForOwner`'s `onApprovedInTx` callback.
 * Creates the `agencyExecutions` record strictly inside the approval transaction,
 * enforcing fail-closed `doNotContact` checks and queuing (NEVER marking `contacted`!).
 */
export async function createExecutionFromApprovalInTx(
  tx: Transaction,
  approval: ApprovalRequest
): Promise<Partial<ApprovalRequest> | void> {
  if (!isAgencyExecutionAction(approval.actionType)) return;

  const db = getAdminDb();
  const payload = approval.payload || {};
  const opportunityId =
    typeof payload.opportunityId === "string" ? payload.opportunityId : approval.resourceId;
  const contactId = typeof payload.contactId === "string" ? payload.contactId : undefined;
  const proposalId = typeof payload.proposalId === "string" ? payload.proposalId : undefined;

  // 1. ALL READS FIRST (approval doc was already read by decideAtomically before calling this hook)
  let opp: AgencyOpportunity | null = null;
  if (opportunityId) {
    const oSnap = await tx.get(db.collection("agencyOpportunities").doc(opportunityId));
    if (oSnap.exists && (oSnap.data() as AgencyOpportunity).userId === approval.userId) {
      opp = { ...(oSnap.data() as AgencyOpportunity), id: oSnap.id };
    }
  }
  let contact: AgencyContact | null = null;
  if (contactId) {
    const cSnap = await tx.get(db.collection("agencyContacts").doc(contactId));
    if (cSnap.exists && (cSnap.data() as AgencyContact).userId === approval.userId) {
      contact = { ...(cSnap.data() as AgencyContact), id: cSnap.id };
    }
  }
  let proposal: AgencyProposal | null = null;
  if (proposalId) {
    const pSnap = await tx.get(db.collection("agencyProposals").doc(proposalId));
    if (pSnap.exists && (pSnap.data() as AgencyProposal).userId === approval.userId) {
      proposal = { ...(pSnap.data() as AgencyProposal), id: pSnap.id };
    }
  }

  // Fail-closed `doNotContact` check on outreach approvals
  if (
    contact &&
    (approval.actionType === "agency.outreach.whatsapp" ||
      approval.actionType === "agency.outreach.email" ||
      approval.actionType === "agency.proposal.send") &&
    isContactRestricted(contact)
  ) {
    throw new AgencyServiceError(
      403,
      "contact_do_not_contact",
      "Contact is marked do-not-contact (or has missing consent status). Outreach blocked."
    );
  }

  const nowIso = new Date().toISOString();
  const execId = buildEntityId("exec");
  const { executorMode, adapterKey } = resolveExecutorConfig(approval.actionType, payload);

  const execution: AgencyExecution = stripUndefined({
    id: execId,
    userId: approval.userId,
    approvalRequestId: approval.id,
    actionType: approval.actionType,
    payloadHash: approval.payloadHash,
    opportunityId: opp?.id,
    contactId: contact?.id,
    proposalId: proposal?.id,
    status: "pending_execution",
    executorMode,
    adapterKey,
    attemptCount: 0,
    maxAttempts: executorMode === "automated_adapter" ? 3 : 1,
    fencingToken: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  // 2. WRITES
  tx.create(db.collection("agencyExecutions").doc(execId), execution);

  if (opp) {
    const shouldQueueOutreach =
      (approval.actionType === "agency.outreach.whatsapp" ||
        approval.actionType === "agency.outreach.email") &&
      (opp.stage === "qualified" || opp.stage === "outreach_pending_approval");
    tx.set(
      db.collection("agencyOpportunities").doc(opp.id),
      stripUndefined({
        activeApprovalId: approval.id,
        activeExecutionId: execId,
        ...(shouldQueueOutreach
          ? { stage: "outreach_approved_queued", stageChangedAt: nowIso }
          : {}),
        version: (opp.version || 1) + 1,
        updatedAt: nowIso,
      }),
      { merge: true }
    );
  }

  if (proposal && approval.actionType === "agency.proposal.send") {
    tx.set(
      db.collection("agencyProposals").doc(proposal.id),
      stripUndefined({
        status: "approved_internal",
        approvalRequestId: approval.id,
        executionId: execId,
        updatedAt: nowIso,
      }),
      { merge: true }
    );
  }

  const activity: AgencyActivity = stripUndefined({
    id: buildEntityId("act"),
    userId: approval.userId,
    opportunityId: opp?.id,
    contactId: contact?.id,
    type: "execution_queued",
    direction: "internal",
    channel: "web",
    summary: `Owner approved ${approval.actionType}; execution queued (${executorMode}) — not sent yet.`,
    metadata: {
      approvalRequestId: approval.id,
      executionId: execId,
      executorMode,
      adapterKey,
    },
    approvalRequestId: approval.id,
    executionId: execId,
    occurredAt: nowIso,
    actor: "user",
    requestId: `apr_${approval.id}`,
    createdAt: nowIso,
  });
  tx.create(db.collection("agencyActivities").doc(activity.id), activity);

  const preLog = buildAuditLogRecord(
    {
      userId: approval.userId,
      actor: "user",
      action: "agency.execution.queued",
      resourceType: "agencyExecution",
      resourceId: execId,
      requestId: `apr_${approval.id}`,
      channel: "web",
      status: "success",
      summary: `Queued execution ${execId} from approval ${approval.id}`,
      timestamp: nowIso,
    },
    { id: `log_exec_queue_${approval.id}` }
  );
  writeAuditLogInTx(tx, db, preLog);

  return {
    executionId: execId,
    resourceType: opp ? "agencyOpportunity" : proposal ? "agencyProposal" : approval.resourceType,
    resourceId: opp?.id || proposal?.id || approval.resourceId,
  };
}

/**
 * Pure read-only list & get — ZERO mutations (v1.3 §6.3).
 */
export async function listAgencyExecutionsForUser(
  userId: string,
  filters: {
    status?: AgencyExecutionStatus;
    opportunityId?: string;
    limit?: number;
  } = {}
): Promise<{ executions: AgencyExecutionView[] }> {
  const db = getAdminDb();
  const nowIso = new Date().toISOString();
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);

  let snap: FirebaseFirestore.QuerySnapshot;
  if (filters.status) {
    snap = await db
      .collection("agencyExecutions")
      .where("userId", "==", userId)
      .where("status", "==", filters.status)
      .orderBy("leaseExpiresAt", "asc")
      .limit(limit * 2)
      .get()
      .catch(() =>
        db
          .collection("agencyExecutions")
          .where("userId", "==", userId)
          .where("status", "==", filters.status)
          .limit(limit * 2)
          .get()
      );
  } else {
    snap = await db
      .collection("agencyExecutions")
      .where("userId", "==", userId)
      .limit(limit * 2)
      .get();
  }

  let items = snap.docs
    .map((d) => withDerivedLease({ ...(d.data() as AgencyExecution), id: d.id }, nowIso));
  if (filters.opportunityId) {
    items = items.filter((e) => e.opportunityId === filters.opportunityId);
  }
  items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { executions: items.slice(0, limit) };
}

export async function getAgencyExecutionById(
  userId: string,
  executionId: string
): Promise<AgencyExecutionView | null> {
  const db = getAdminDb();
  const snap = await db.collection("agencyExecutions").doc(executionId).get();
  if (!snap.exists) return null;
  const data = snap.data() as AgencyExecution;
  if (data.userId !== userId) return null;
  return withDerivedLease({ ...data, id: snap.id }, new Date().toISOString());
}

/**
 * Initial claim (`pending_execution` → `executing`) OR retry claim (`failed_retryable` → `executing`).
 * Explicitly blocks `unknown_outcome` from ever being retried (v1.3 §6.4).
 */
export async function claimExecutionForUser(
  userId: string,
  executionId: string,
  mode: "initial" | "retry",
  input: { leaseOwner?: string; leaseSeconds?: number },
  meta: {
    actor: "hermes_coordinator" | "user";
    requestId: string;
    channel: "web" | "telegram" | "whatsapp" | "cron" | "api";
    idempotency?: IdempotencyCheckInput;
  }
): Promise<{ execution: AgencyExecutionView; idempotentReplay: boolean }> {
  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const leaseSeconds = Math.min(Math.max(input.leaseSeconds ?? 120, 30), 600);
  const leaseExpiresAt = new Date(now.getTime() + leaseSeconds * 1000).toISOString();
  const leaseId = crypto.randomUUID();

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: meta.actor === "user" ? "user" : "ayo",
      action: mode === "initial" ? "agency.execution.claim" : "agency.execution.retry_claim",
      resourceType: "agencyExecution",
      resourceId: executionId,
      requestId: meta.requestId,
      channel: meta.channel,
      status: "success",
      summary: `Claimed execution ${executionId} (${mode})`,
      timestamp: nowIso,
    },
    { deterministic: true }
  );

  return db.runTransaction(async (tx) => {
    const idem = meta.idempotency
      ? await checkIdempotencyInTx(tx, db, meta.idempotency)
      : null;
    if (idem?.hit) {
      const exec = (idem.record.responseSnapshot as unknown as { execution: AgencyExecution })
        .execution;
      return { execution: withDerivedLease(exec, nowIso), idempotentReplay: true };
    }

    const exec = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyExecutions",
      executionId,
      userId,
      "execution_not_found",
      "Execution"
    )) as unknown as AgencyExecution;

    if (mode === "initial" && exec.status !== "pending_execution") {
      throw new AgencyServiceError(
        409,
        "execution_not_claimable",
        `Execution in "${exec.status}" status cannot be claimed.`
      );
    }
    if (mode === "retry") {
      if (exec.status === "unknown_outcome") {
        throw new AgencyServiceError(
          409,
          "retry_not_allowed",
          "Executions in unknown_outcome status can NEVER be automatically retried. Owner must reconcile."
        );
      }
      if (exec.status !== "failed_retryable") {
        throw new AgencyServiceError(
          409,
          "retry_not_allowed",
          `Only failed_retryable executions can be retried (current: "${exec.status}").`
        );
      }
      if (exec.attemptCount >= exec.maxAttempts) {
        throw new AgencyServiceError(
          409,
          "max_attempts_exceeded",
          `Execution has already reached maxAttempts (${exec.maxAttempts}).`
        );
      }
    }

    const nextFencingToken = (exec.fencingToken || 0) + 1;
    const updated: AgencyExecution = stripUndefined({
      ...exec,
      status: "executing",
      attemptCount: (exec.attemptCount || 0) + 1,
      fencingToken: nextFencingToken,
      leaseId,
      lastLeaseId: exec.leaseId || exec.lastLeaseId,
      leaseOwner: input.leaseOwner?.trim() || meta.actor,
      leaseExpiresAt,
      updatedAt: nowIso,
    });

    tx.set(db.collection("agencyExecutions").doc(executionId), updated);

    const activity: AgencyActivity = stripUndefined({
      id: buildEntityId("act"),
      userId,
      opportunityId: exec.opportunityId,
      contactId: exec.contactId,
      type: "execution_attempted",
      direction: "internal",
      channel: "system",
      summary: `Execution attempt #${updated.attemptCount} claimed (fencingToken=${nextFencingToken})`,
      metadata: {
        executionId,
        fencingToken: nextFencingToken,
        leaseId,
        mode,
      },
      executionId,
      approvalRequestId: exec.approvalRequestId,
      occurredAt: nowIso,
      actor: meta.actor,
      requestId: meta.requestId,
      createdAt: nowIso,
    });
    tx.create(db.collection("agencyActivities").doc(activity.id), activity);
    writeAuditLogInTx(tx, db, preLog);

    if (meta.idempotency && idem && !idem.hit) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: executionId,
          responseStatus: 200,
          responseSnapshot: { execution: updated },
          now,
        })
      );
    }

    return { execution: withDerivedLease(updated, nowIso), idempotentReplay: false };
  });
}

/**
 * Fenced worker execution report (v1.3 §6.1).
 * Any stale leaseId, fencingToken, or expired lease fails closed with `409 stale_lease_fenced`.
 */
export async function reportExecutionOutcomeForUser(
  userId: string,
  executionId: string,
  input: {
    leaseId: string;
    fencingToken: number;
    outcome: "succeeded" | "failed_retryable" | "failed_terminal";
    providerReceiptId?: string;
    errorCode?: string;
    errorMessage?: string;
    retryAfterSeconds?: number;
  },
  meta: {
    actor: "hermes_coordinator";
    requestId: string;
    channel: "telegram" | "whatsapp" | "cron" | "api";
    idempotency?: IdempotencyCheckInput;
  }
): Promise<{ execution: AgencyExecutionView; idempotentReplay: boolean }> {
  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: "ayo",
      action: `agency.execution.report_${input.outcome}`,
      resourceType: "agencyExecution",
      resourceId: executionId,
      requestId: meta.requestId,
      channel: meta.channel,
      status: input.outcome === "succeeded" ? "success" : "error",
      summary: `Worker reported ${input.outcome} for execution ${executionId} (ft=${input.fencingToken})`,
      timestamp: nowIso,
    },
    { deterministic: true }
  );

  return db.runTransaction(async (tx) => {
    // 1. ALL READS FIRST
    const idem = meta.idempotency
      ? await checkIdempotencyInTx(tx, db, meta.idempotency)
      : null;
    if (idem?.hit) {
      const exec = (idem.record.responseSnapshot as unknown as { execution: AgencyExecution })
        .execution;
      return { execution: withDerivedLease(exec, nowIso), idempotentReplay: true };
    }

    const exec = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyExecutions",
      executionId,
      userId,
      "execution_not_found",
      "Execution"
    )) as unknown as AgencyExecution;

    assertValidActiveLease(
      exec,
      { leaseId: input.leaseId, fencingToken: input.fencingToken },
      nowIso
    );

    if (
      input.outcome === "succeeded" &&
      exec.executorMode === "automated_adapter" &&
      !input.providerReceiptId?.trim()
    ) {
      throw new AgencyServiceError(
        400,
        "provider_receipt_required",
        "Automated execution success reports must include providerReceiptId."
      );
    }

    let opp: AgencyOpportunity | null = null;
    if (exec.opportunityId) {
      const oSnap = await tx.get(db.collection("agencyOpportunities").doc(exec.opportunityId));
      if (oSnap.exists && (oSnap.data() as AgencyOpportunity).userId === userId) {
        opp = { ...(oSnap.data() as AgencyOpportunity), id: oSnap.id };
      }
    }
    let prop: AgencyProposal | null = null;
    if (exec.proposalId) {
      const pSnap = await tx.get(db.collection("agencyProposals").doc(exec.proposalId));
      if (pSnap.exists && (pSnap.data() as AgencyProposal).userId === userId) {
        prop = { ...(pSnap.data() as AgencyProposal), id: pSnap.id };
      }
    }
    let apr: ApprovalRequest | null = null;
    if (input.outcome === "succeeded") {
      const aSnap = await tx.get(db.collection("approvalRequests").doc(exec.approvalRequestId));
      if (aSnap.exists && (aSnap.data() as ApprovalRequest).userId === userId) {
        apr = { ...(aSnap.data() as ApprovalRequest), id: aSnap.id };
      }
    }

    // 2. WRITES
    const nextRetryAt =
      input.outcome === "failed_retryable"
        ? new Date(now.getTime() + (input.retryAfterSeconds ?? 300) * 1000).toISOString()
        : undefined;

    const updated: AgencyExecution = stripUndefined({
      ...exec,
      status: input.outcome,
      lastLeaseId: exec.leaseId,
      providerReceiptId: input.providerReceiptId?.trim() || exec.providerReceiptId,
      lastErrorCode: input.errorCode?.trim(),
      lastErrorMessage: input.errorMessage?.trim(),
      nextRetryAt,
      completedAt:
        input.outcome === "succeeded" || input.outcome === "failed_terminal" ? nowIso : undefined,
      updatedAt: nowIso,
    });
    tx.set(db.collection("agencyExecutions").doc(executionId), {
      ...updated,
      leaseId: FieldValue.delete(),
      leaseExpiresAt: FieldValue.delete(),
    });

    if (input.outcome === "succeeded") {
      if (apr && !apr.consumedAt) {
        tx.set(
          db.collection("approvalRequests").doc(apr.id),
          { consumedAt: nowIso },
          { merge: true }
        );
      }
      if (
        opp &&
        (exec.actionType === "agency.outreach.whatsapp" ||
          exec.actionType === "agency.outreach.email") &&
        (opp.stage === "outreach_approved_queued" || opp.stage === "qualified")
      ) {
        tx.set(
          db.collection("agencyOpportunities").doc(opp.id),
          {
            stage: "contacted",
            stageChangedAt: nowIso,
            version: (opp.version || 1) + 1,
            updatedAt: nowIso,
          },
          { merge: true }
        );
      }
      if (prop && exec.actionType === "agency.proposal.send") {
        tx.set(
          db.collection("agencyProposals").doc(prop.id),
          { status: "sent", sentAt: nowIso, updatedAt: nowIso },
          { merge: true }
        );
      }
    } else if (prop && exec.actionType === "agency.proposal.send") {
      tx.set(
        db.collection("agencyProposals").doc(prop.id),
        { status: "send_failed", updatedAt: nowIso },
        { merge: true }
      );
    }

    const activity: AgencyActivity = stripUndefined({
      id: buildEntityId("act"),
      userId,
      opportunityId: exec.opportunityId,
      contactId: exec.contactId,
      type: input.outcome === "succeeded" ? "execution_succeeded" : "execution_failed",
      direction: input.outcome === "succeeded" ? "outbound" : "internal",
      channel: exec.adapterKey === "whatsapp" ? "whatsapp" : exec.adapterKey === "email" ? "email" : "marketplace",
      summary:
        input.outcome === "succeeded"
          ? `Execution succeeded (${exec.actionType}, receipt=${input.providerReceiptId})`
          : `Execution ${input.outcome} (${exec.actionType}): ${input.errorMessage || input.errorCode || "unknown error"}`,
      metadata: {
        executionId,
        fencingToken: input.fencingToken,
        providerReceiptId: input.providerReceiptId ?? null,
        errorCode: input.errorCode ?? null,
      },
      executionId,
      approvalRequestId: exec.approvalRequestId,
      occurredAt: nowIso,
      actor: "hermes_coordinator",
      requestId: meta.requestId,
      createdAt: nowIso,
    });
    tx.create(db.collection("agencyActivities").doc(activity.id), activity);
    writeAuditLogInTx(tx, db, preLog);

    if (meta.idempotency && idem && !idem.hit) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: executionId,
          responseStatus: 200,
          responseSnapshot: { execution: updated },
          now,
        })
      );
    }

    return { execution: withDerivedLease(updated, nowIso), idempotentReplay: false };
  });
}

/**
 * Late provider receipt ingestion (v1.3 §6.2).
 * NEVER mutates `execution.status` or transitions opportunity/proposal.
 */
export async function recordLateProviderReceiptForUser(
  userId: string,
  executionId: string,
  input: { providerReceiptId: string; fencingToken: number; notes?: string },
  meta: { requestId: string; channel: "telegram" | "whatsapp" | "cron" | "api" }
): Promise<{ execution: AgencyExecutionView }> {
  const db = getAdminDb();
  const nowIso = new Date().toISOString();

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: "ayo",
      action: "agency.execution.late_receipt",
      resourceType: "agencyExecution",
      resourceId: executionId,
      requestId: meta.requestId,
      channel: meta.channel,
      status: "success",
      summary: `Late provider receipt recorded for execution ${executionId} (ft=${input.fencingToken})`,
      timestamp: nowIso,
    },
    { id: `log_late_${executionId}_ft${input.fencingToken}` }
  );

  return db.runTransaction(async (tx) => {
    const exec = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyExecutions",
      executionId,
      userId,
      "execution_not_found",
      "Execution"
    )) as unknown as AgencyExecution;

    const updated: AgencyExecution = stripUndefined({
      ...exec,
      lateProviderReceiptId: input.providerReceiptId.trim(),
      lateReceiptReceivedAt: nowIso,
      lateReceiptFencingToken: input.fencingToken,
      updatedAt: nowIso,
    });
    tx.set(db.collection("agencyExecutions").doc(executionId), updated);

    const activity: AgencyActivity = stripUndefined({
      id: `act_late_${executionId}_ft${input.fencingToken}`,
      userId,
      opportunityId: exec.opportunityId,
      contactId: exec.contactId,
      type: "execution_late_receipt",
      direction: "internal",
      channel: "system",
      summary: `Late provider receipt arrived (${input.providerReceiptId}) after lease expiry; awaiting owner reconciliation.${
        input.notes ? ` Note: ${input.notes.trim()}` : ""
      }`,
      metadata: {
        executionId,
        lateProviderReceiptId: input.providerReceiptId.trim(),
        lateReceiptFencingToken: input.fencingToken,
      },
      executionId,
      approvalRequestId: exec.approvalRequestId,
      occurredAt: nowIso,
      actor: "hermes_coordinator",
      requestId: meta.requestId,
      createdAt: nowIso,
    });
    tx.set(db.collection("agencyActivities").doc(activity.id), activity);
    writeAuditLogInTx(tx, db, preLog);

    return { execution: withDerivedLease(updated, nowIso) };
  });
}

/**
 * Explicit bounded concurrent-safe watchdog sweep (v1.3 §6.3).
 * Processes each expired `executing` doc in its OWN atomic transaction.
 */
export async function sweepExpiredExecutionsForUser(
  userId: string,
  maxBatchInput = 25,
  meta: { actor: "user" | "hermes_coordinator"; requestId: string; channel: "web" | "cron" | "api" }
): Promise<{ sweptCount: number; skippedCount: number; failedIds: string[]; hasMore: boolean }> {
  const db = getAdminDb();
  const maxBatch = Math.min(Math.max(maxBatchInput, 1), 50);
  const nowIso = new Date().toISOString();

  const snap = await db
    .collection("agencyExecutions")
    .where("userId", "==", userId)
    .where("status", "==", "executing")
    .where("leaseExpiresAt", "<=", nowIso)
    .orderBy("leaseExpiresAt", "asc")
    .limit(maxBatch + 1)
    .get();

  const hasMore = snap.docs.length > maxBatch;
  const candidates = snap.docs.slice(0, maxBatch);

  let sweptCount = 0;
  let skippedCount = 0;
  const failedIds: string[] = [];

  for (const docSnap of candidates) {
    try {
      const result = await db.runTransaction(async (tx) => {
        const ref = db.collection("agencyExecutions").doc(docSnap.id);
        const curSnap = await tx.get(ref);
        if (!curSnap.exists) return "skipped" as const;
        const cur = { ...(curSnap.data() as AgencyExecution), id: curSnap.id };
        if (cur.userId !== userId || !isExecutionLeaseExpired(cur, nowIso)) {
          return "skipped" as const;
        }

        const ft = cur.fencingToken || 0;
        const updated: AgencyExecution = stripUndefined({
          ...cur,
          status: "unknown_outcome",
          lastLeaseId: cur.leaseId || cur.lastLeaseId,
          lastErrorCode: "lease_expired",
          lastErrorMessage: "Execution lease expired before worker reported outcome.",
          updatedAt: nowIso,
        });
        tx.set(ref, {
          ...updated,
          leaseId: FieldValue.delete(),
          leaseExpiresAt: FieldValue.delete(),
        });

        const actId = `act_exp_${cur.id}_ft${ft}`;
        const activity: AgencyActivity = stripUndefined({
          id: actId,
          userId,
          opportunityId: cur.opportunityId,
          contactId: cur.contactId,
          type: "execution_failed",
          direction: "internal",
          channel: "system",
          summary: `Execution lease expired (fencingToken=${ft}); moved to unknown_outcome. Auto-retry blocked until owner reconciles.`,
          metadata: { executionId: cur.id, fencingToken: ft },
          executionId: cur.id,
          approvalRequestId: cur.approvalRequestId,
          occurredAt: nowIso,
          actor: "system",
          requestId: meta.requestId,
          createdAt: nowIso,
        });
        tx.set(db.collection("agencyActivities").doc(actId), activity);

        const logRec = buildAuditLogRecord(
          {
            userId,
            actor: meta.actor === "user" ? "user" : "ayo",
            action: "agency.execution.lease_expired",
            resourceType: "agencyExecution",
            resourceId: cur.id,
            requestId: meta.requestId,
            channel: meta.channel,
            status: "success",
            summary: `Watchdog moved execution ${cur.id} (ft=${ft}) to unknown_outcome`,
            timestamp: nowIso,
          },
          { id: `log_exp_${cur.id}_ft${ft}` }
        );
        writeAuditLogInTx(tx, db, logRec);
        return "swept" as const;
      });
      if (result === "swept") sweptCount++;
      else skippedCount++;
    } catch {
      failedIds.push(docSnap.id);
    }
  }

  return { sweptCount, skippedCount, failedIds, hasMore };
}

/**
 * Owner reconciliation for `unknown_outcome` (v1.3 §6.4).
 */
export async function reconcileUnknownExecutionForUser(
  ownerUid: string,
  executionId: string,
  input: {
    resolution: "confirmed_sent" | "confirmed_not_sent";
    manualConfirmationNote: string;
    providerReceiptId?: string;
  },
  meta: { requestId: string }
): Promise<{ execution: AgencyExecutionView }> {
  return resolveOwnerExecution(ownerUid, executionId, {
    mode: "reconcile",
    outcome: input.resolution === "confirmed_sent" ? "confirmed_sent" : "cancelled",
    manualConfirmationNote: input.manualConfirmationNote,
    providerReceiptId: input.providerReceiptId,
    requestId: meta.requestId,
  });
}

/**
 * Owner manual execution confirmation for email / marketplace actions (v1.3 §6.4).
 */
export async function manualConfirmExecutionForUser(
  ownerUid: string,
  executionId: string,
  input: {
    outcome: "confirmed_sent" | "cancelled";
    manualConfirmationNote: string;
    providerReceiptId?: string;
  },
  meta: { requestId: string }
): Promise<{ execution: AgencyExecutionView }> {
  return resolveOwnerExecution(ownerUid, executionId, {
    mode: "manual_confirm",
    outcome: input.outcome,
    manualConfirmationNote: input.manualConfirmationNote,
    providerReceiptId: input.providerReceiptId,
    requestId: meta.requestId,
  });
}

async function resolveOwnerExecution(
  ownerUid: string,
  executionId: string,
  params: {
    mode: "reconcile" | "manual_confirm";
    outcome: "confirmed_sent" | "cancelled";
    manualConfirmationNote: string;
    providerReceiptId?: string;
    requestId: string;
  }
): Promise<{ execution: AgencyExecutionView }> {
  const db = getAdminDb();
  const nowIso = new Date().toISOString();

  const preLog = buildAuditLogRecord({
    userId: ownerUid,
    actor: "user",
    action:
      params.mode === "reconcile"
        ? `agency.execution.reconcile_${params.outcome}`
        : `agency.execution.manual_${params.outcome}`,
    resourceType: "agencyExecution",
    resourceId: executionId,
    requestId: params.requestId,
    channel: "web",
    status: "success",
    summary: `Owner ${params.mode} → ${params.outcome} for ${executionId}`,
  });

  return db.runTransaction(async (tx) => {
    const exec = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyExecutions",
      executionId,
      ownerUid,
      "execution_not_found",
      "Execution"
    )) as unknown as AgencyExecution;

    if (params.mode === "reconcile" && exec.status !== "unknown_outcome") {
      throw new AgencyServiceError(
        409,
        "invalid_execution_status",
        `Reconcile requires status "unknown_outcome" (current: "${exec.status}").`
      );
    }
    if (
      params.mode === "manual_confirm" &&
      exec.status !== "pending_execution" &&
      exec.status !== "failed_retryable"
    ) {
      throw new AgencyServiceError(
        409,
        "invalid_execution_status",
        `Manual confirmation requires pending_execution or failed_retryable (current: "${exec.status}").`
      );
    }

    let opp: AgencyOpportunity | null = null;
    if (exec.opportunityId) {
      const oSnap = await tx.get(db.collection("agencyOpportunities").doc(exec.opportunityId));
      if (oSnap.exists && (oSnap.data() as AgencyOpportunity).userId === ownerUid) {
        opp = { ...(oSnap.data() as AgencyOpportunity), id: oSnap.id };
      }
    }
    let prop: AgencyProposal | null = null;
    if (exec.proposalId) {
      const pSnap = await tx.get(db.collection("agencyProposals").doc(exec.proposalId));
      if (pSnap.exists && (pSnap.data() as AgencyProposal).userId === ownerUid) {
        prop = { ...(pSnap.data() as AgencyProposal), id: pSnap.id };
      }
    }
    let apr: ApprovalRequest | null = null;
    if (params.outcome === "confirmed_sent") {
      const aSnap = await tx.get(db.collection("approvalRequests").doc(exec.approvalRequestId));
      if (aSnap.exists && (aSnap.data() as ApprovalRequest).userId === ownerUid) {
        apr = { ...(aSnap.data() as ApprovalRequest), id: aSnap.id };
      }
    }

    const finalStatus: AgencyExecutionStatus =
      params.outcome === "confirmed_sent" ? "succeeded" : "cancelled";
    const resolvedReceipt =
      params.providerReceiptId?.trim() || exec.lateProviderReceiptId || exec.providerReceiptId;

    const updated: AgencyExecution = stripUndefined({
      ...exec,
      status: finalStatus,
      providerReceiptId: params.outcome === "confirmed_sent" ? resolvedReceipt : exec.providerReceiptId,
      manualConfirmationNote: params.manualConfirmationNote.trim(),
      confirmedBy: ownerUid,
      reconciledBy: params.mode === "reconcile" ? ownerUid : exec.reconciledBy,
      reconciledAt: params.mode === "reconcile" ? nowIso : exec.reconciledAt,
      completedAt: nowIso,
      updatedAt: nowIso,
    });
    tx.set(db.collection("agencyExecutions").doc(executionId), {
      ...updated,
      leaseId: FieldValue.delete(),
      leaseExpiresAt: FieldValue.delete(),
    });

    if (params.outcome === "confirmed_sent") {
      if (apr && !apr.consumedAt) {
        tx.set(
          db.collection("approvalRequests").doc(apr.id),
          { consumedAt: nowIso },
          { merge: true }
        );
      }
      if (
        opp &&
        (exec.actionType === "agency.outreach.whatsapp" ||
          exec.actionType === "agency.outreach.email") &&
        (opp.stage === "outreach_approved_queued" || opp.stage === "qualified")
      ) {
        tx.set(
          db.collection("agencyOpportunities").doc(opp.id),
          {
            stage: "contacted",
            stageChangedAt: nowIso,
            version: (opp.version || 1) + 1,
            updatedAt: nowIso,
          },
          { merge: true }
        );
      }
      if (prop && exec.actionType === "agency.proposal.send") {
        tx.set(
          db.collection("agencyProposals").doc(prop.id),
          { status: "sent", sentAt: nowIso, updatedAt: nowIso },
          { merge: true }
        );
      }
    } else {
      // Confirmed NOT sent / cancelled — return opportunity to `qualified`
      if (opp && opp.stage === "outreach_approved_queued") {
        tx.set(
          db.collection("agencyOpportunities").doc(opp.id),
          {
            stage: "qualified",
            stageChangedAt: nowIso,
            version: (opp.version || 1) + 1,
            updatedAt: nowIso,
          },
          { merge: true }
        );
      }
      if (prop && exec.actionType === "agency.proposal.send" && prop.status === "approved_internal") {
        tx.set(
          db.collection("agencyProposals").doc(prop.id),
          { status: "draft", updatedAt: nowIso },
          { merge: true }
        );
      }
    }

    const activity: AgencyActivity = stripUndefined({
      id: buildEntityId("act"),
      userId: ownerUid,
      opportunityId: exec.opportunityId,
      contactId: exec.contactId,
      type:
        params.outcome === "confirmed_sent"
          ? exec.actionType === "agency.outreach.email"
            ? "email_out"
            : exec.actionType === "agency.outreach.whatsapp"
              ? "whatsapp_out"
              : exec.actionType === "agency.proposal.send"
                ? "proposal_sent"
                : exec.actionType === "agency.application.submit"
                  ? "marketplace_application_submitted"
                  : "execution_succeeded"
          : "execution_failed",
      direction: params.outcome === "confirmed_sent" ? "outbound" : "internal",
      channel:
        exec.adapterKey === "whatsapp"
          ? "whatsapp"
          : exec.adapterKey === "email"
            ? "email"
            : "marketplace",
      summary: `Owner ${params.mode} → ${params.outcome}: ${params.manualConfirmationNote.trim()}`,
      metadata: {
        executionId,
        outcome: params.outcome,
        providerReceiptId: resolvedReceipt ?? null,
      },
      executionId,
      approvalRequestId: exec.approvalRequestId,
      occurredAt: nowIso,
      actor: "user",
      requestId: params.requestId,
      createdAt: nowIso,
    });
    tx.create(db.collection("agencyActivities").doc(activity.id), activity);
    writeAuditLogInTx(tx, db, preLog);

    return { execution: withDerivedLease(updated, nowIso) };
  });
}

