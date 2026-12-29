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
import {
  assertFxSnapshotValid,
  assertUnsignedMinorBound,
  convertMinorToNgnKobo,
} from "@/server/services/agency-money";
import type {
  AgencyActivity,
  AgencyProposal,
  AgencyProposalStatus,
  FxSnapshot,
} from "@/types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/services/agency-proposal-service.ts must never be imported in browser code."
  );
}

export type ProposalActor = "user" | "hermes_coordinator";

const ALLOWED_MANUAL_PROPOSAL_TRANSITIONS: Record<
  AgencyProposalStatus,
  AgencyProposalStatus[]
> = {
  draft: ["draft", "pending_approval", "negotiating", "withdrawn"],
  pending_approval: ["pending_approval", "draft", "withdrawn"],
  approved_internal: ["approved_internal", "withdrawn"],
  sending: ["sending"],
  sent: ["sent", "viewed", "negotiating", "accepted", "rejected", "expired", "withdrawn"],
  send_failed: ["send_failed", "draft", "pending_approval", "withdrawn"],
  viewed: ["viewed", "negotiating", "accepted", "rejected", "expired", "withdrawn"],
  negotiating: ["negotiating", "accepted", "rejected", "expired", "withdrawn"],
  accepted: ["accepted"], // immutable once accepted
  rejected: ["rejected"],
  expired: ["expired"],
  superseded: ["superseded"],
  withdrawn: ["withdrawn"],
};

export interface CreateProposalInput {
  opportunityId: string;
  docType?: AgencyProposal["docType"];
  title: string;
  scopeSummary: string;
  amountMinor: number;
  fxSnapshot: FxSnapshot;
  validUntil?: string;
  storagePath?: string;
  negotiationNotes?: string;
}

export interface UpdateProposalInput {
  title?: string;
  scopeSummary?: string;
  amountMinor?: number;
  fxSnapshot?: FxSnapshot;
  validUntil?: string | null;
  storagePath?: string | null;
  negotiationNotes?: string | null;
  status?: Exclude<
    AgencyProposalStatus,
    "approved_internal" | "sending" | "sent" | "send_failed" | "superseded"
  >;
}

export interface NewProposalVersionInput {
  title?: string;
  scopeSummary?: string;
  amountMinor?: number;
  fxSnapshot?: FxSnapshot;
  validUntil?: string | null;
  storagePath?: string | null;
  negotiationNotes?: string | null;
}

export async function listAgencyProposalsForUser(
  userId: string,
  filters: { opportunityId?: string; status?: AgencyProposalStatus; limit?: number } = {}
): Promise<{ proposals: AgencyProposal[] }> {
  const db = getAdminDb();
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);

  let snap: FirebaseFirestore.QuerySnapshot;
  if (filters.opportunityId) {
    snap = await db
      .collection("agencyProposals")
      .where("userId", "==", userId)
      .where("opportunityId", "==", filters.opportunityId)
      .orderBy("version", "desc")
      .limit(limit)
      .get();
  } else {
    snap = await db
      .collection("agencyProposals")
      .where("userId", "==", userId)
      .limit(limit * 2)
      .get();
  }

  let items = snap.docs.map((d) => ({ ...(d.data() as AgencyProposal), id: d.id }));
  if (filters.status) {
    items = items.filter((p) => p.status === filters.status);
  }
  if (!filters.opportunityId) {
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  return { proposals: items.slice(0, limit) };
}

export async function getAgencyProposalById(
  userId: string,
  proposalId: string
): Promise<AgencyProposal | null> {
  const db = getAdminDb();
  const snap = await db.collection("agencyProposals").doc(proposalId).get();
  if (!snap.exists) return null;
  const data = snap.data() as AgencyProposal;
  if (data.userId !== userId) return null;
  return { ...data, id: snap.id };
}

export async function createAgencyProposalForUser(
  userId: string,
  input: CreateProposalInput,
  meta: {
    actor: ProposalActor;
    requestId: string;
    channel: "web" | "telegram" | "whatsapp" | "cron" | "api";
    idempotency?: IdempotencyCheckInput;
  }
): Promise<{ proposal: AgencyProposal; created: boolean; idempotentReplay: boolean }> {
  const fx = assertFxSnapshotValid(input.fxSnapshot);
  assertUnsignedMinorBound(input.amountMinor, fx.currency, "amountMinor", { allowZero: false });
  const amountNgnKobo = convertMinorToNgnKobo(input.amountMinor, fx.fxRateMicros, "amountNgnKobo");
  assertUnsignedMinorBound(amountNgnKobo, "NGN", "amountNgnKobo");

  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();

  // Pre-query existing proposal versions for this opportunity outside the transaction
  // so the transaction does zero collection queries (v1.3 §8).
  const priorSnap = await db
    .collection("agencyProposals")
    .where("userId", "==", userId)
    .where("opportunityId", "==", input.opportunityId)
    .orderBy("version", "desc")
    .limit(50)
    .get();
  const priorIds = priorSnap.docs.map((d) => d.id);

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: meta.actor === "user" ? "user" : "ayo",
      action: "agency.proposal.create",
      resourceType: "agencyProposal",
      requestId: meta.requestId,
      channel: meta.channel,
      status: "success",
      summary: `Created proposal draft "${input.title.trim()}"`,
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
      return {
        proposal: (idem.record.responseSnapshot as unknown as { proposal: AgencyProposal }).proposal,
        created: false,
        idempotentReplay: true,
      };
    }

    await assertDocOwnedInTx(
      tx,
      db,
      "agencyOpportunities",
      input.opportunityId,
      userId,
      "opportunity_not_found",
      "Opportunity"
    );

    let maxVersion = 0;
    const toSupersede: AgencyProposal[] = [];
    for (const pid of priorIds) {
      const pSnap = await tx.get(db.collection("agencyProposals").doc(pid));
      if (!pSnap.exists) continue;
      const p = { ...(pSnap.data() as AgencyProposal), id: pSnap.id };
      if (p.userId !== userId) continue;
      if (p.version > maxVersion) maxVersion = p.version;
      if (p.status === "draft" || p.status === "negotiating") {
        toSupersede.push(p);
      }
    }

    // 2. WRITES
    const id = buildEntityId("prop");
    const proposal: AgencyProposal = stripUndefined({
      id,
      userId,
      opportunityId: input.opportunityId,
      version: maxVersion + 1,
      parentProposalId: toSupersede[0]?.id,
      docType: input.docType || "proposal",
      title: input.title.trim(),
      scopeSummary: input.scopeSummary.trim(),
      amountMinor: input.amountMinor,
      fxSnapshot: fx,
      amountNgnKobo,
      status: "draft",
      validUntil: input.validUntil,
      storagePath: input.storagePath?.trim(),
      negotiationNotes: input.negotiationNotes?.trim(),
      createdBy: meta.actor,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    for (const old of toSupersede) {
      tx.set(
        db.collection("agencyProposals").doc(old.id),
        { status: "superseded", updatedAt: nowIso },
        { merge: true }
      );
    }

    tx.create(db.collection("agencyProposals").doc(id), proposal);

    const activity: AgencyActivity = stripUndefined({
      id: buildEntityId("act"),
      userId,
      opportunityId: input.opportunityId,
      type: "proposal_drafted",
      direction: "internal",
      channel: meta.channel === "web" ? "web" : "system",
      summary: `Proposal v${proposal.version} drafted: "${proposal.title}"${
        toSupersede.length > 0 ? ` (superseded ${toSupersede.length} prior version(s))` : ""
      }`,
      metadata: {
        proposalId: id,
        version: proposal.version,
        supersededCount: toSupersede.length,
      },
      occurredAt: nowIso,
      actor: meta.actor,
      requestId: meta.requestId,
      createdAt: nowIso,
    });
    tx.create(db.collection("agencyActivities").doc(activity.id), activity);

    writeAuditLogInTx(tx, db, { ...preLog, resourceId: id });
    if (meta.idempotency && idem && !idem.hit) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: id,
          responseStatus: 201,
          responseSnapshot: { proposal },
          now,
        })
      );
    }

    return { proposal, created: true, idempotentReplay: false };
  });
}

export async function createNewProposalVersionForUser(
  userId: string,
  sourceProposalId: string,
  input: NewProposalVersionInput,
  meta: {
    actor: ProposalActor;
    requestId: string;
    channel: "web" | "telegram" | "whatsapp" | "cron" | "api";
    idempotency?: IdempotencyCheckInput;
  }
): Promise<{ proposal: AgencyProposal; supersededIds: string[]; idempotentReplay: boolean }> {
  const db = getAdminDb();
  const srcSnap = await db.collection("agencyProposals").doc(sourceProposalId).get();
  if (!srcSnap.exists || (srcSnap.data() as AgencyProposal).userId !== userId) {
    throw new AgencyServiceError(404, "proposal_not_found", "Proposal not found.");
  }
  const srcData = { ...(srcSnap.data() as AgencyProposal), id: srcSnap.id };

  const priorSnap = await db
    .collection("agencyProposals")
    .where("userId", "==", userId)
    .where("opportunityId", "==", srcData.opportunityId)
    .orderBy("version", "desc")
    .limit(50)
    .get();
  const priorIds = priorSnap.docs.map((d) => d.id);

  const now = new Date();
  const nowIso = now.toISOString();
  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: meta.actor === "user" ? "user" : "ayo",
      action: "agency.proposal.new_version",
      resourceType: "agencyProposal",
      requestId: meta.requestId,
      channel: meta.channel,
      status: "success",
      summary: `Created new proposal version from ${sourceProposalId}`,
      timestamp: nowIso,
    },
    { deterministic: true }
  );

  return db.runTransaction(async (tx) => {
    const idem = meta.idempotency
      ? await checkIdempotencyInTx(tx, db, meta.idempotency)
      : null;
    if (idem?.hit) {
      const snap = idem.record.responseSnapshot as unknown as {
        proposal: AgencyProposal;
        supersededIds: string[];
      };
      return { ...snap, idempotentReplay: true };
    }

    const baseDoc = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyProposals",
      sourceProposalId,
      userId,
      "proposal_not_found",
      "Proposal"
    )) as unknown as AgencyProposal;

    let maxVersion = baseDoc.version;
    const toSupersede: AgencyProposal[] = [];
    for (const pid of priorIds) {
      const pSnap = await tx.get(db.collection("agencyProposals").doc(pid));
      if (!pSnap.exists) continue;
      const p = { ...(pSnap.data() as AgencyProposal), id: pSnap.id };
      if (p.userId !== userId) continue;
      if (p.version > maxVersion) maxVersion = p.version;
      if (p.status === "draft" || p.status === "negotiating") {
        toSupersede.push(p);
      }
    }

    const fx = input.fxSnapshot ? assertFxSnapshotValid(input.fxSnapshot) : baseDoc.fxSnapshot;
    const amountMinor = input.amountMinor ?? baseDoc.amountMinor;
    assertUnsignedMinorBound(amountMinor, fx.currency, "amountMinor", { allowZero: false });
    const amountNgnKobo = convertMinorToNgnKobo(amountMinor, fx.fxRateMicros, "amountNgnKobo");
    assertUnsignedMinorBound(amountNgnKobo, "NGN", "amountNgnKobo");

    const id = buildEntityId("prop");
    const proposal: AgencyProposal = stripUndefined({
      id,
      userId,
      opportunityId: baseDoc.opportunityId,
      version: maxVersion + 1,
      parentProposalId: sourceProposalId,
      docType: baseDoc.docType,
      title: input.title?.trim() || baseDoc.title,
      scopeSummary: input.scopeSummary?.trim() || baseDoc.scopeSummary,
      amountMinor,
      fxSnapshot: fx,
      amountNgnKobo,
      status: "draft",
      validUntil: input.validUntil === null ? undefined : (input.validUntil ?? baseDoc.validUntil),
      storagePath:
        input.storagePath === null ? undefined : (input.storagePath?.trim() ?? baseDoc.storagePath),
      negotiationNotes:
        input.negotiationNotes === null
          ? undefined
          : (input.negotiationNotes?.trim() ?? baseDoc.negotiationNotes),
      createdBy: meta.actor,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const supersededIds: string[] = [];
    for (const old of toSupersede) {
      supersededIds.push(old.id);
      tx.set(
        db.collection("agencyProposals").doc(old.id),
        { status: "superseded", updatedAt: nowIso },
        { merge: true }
      );
    }

    tx.create(db.collection("agencyProposals").doc(id), proposal);

    const activity: AgencyActivity = stripUndefined({
      id: buildEntityId("act"),
      userId,
      opportunityId: baseDoc.opportunityId,
      type: "proposal_drafted",
      direction: "internal",
      channel: meta.channel === "web" ? "web" : "system",
      summary: `Proposal v${proposal.version} created from v${baseDoc.version}${
        supersededIds.length ? ` (superseded ${supersededIds.length} version(s))` : ""
      }`,
      metadata: {
        proposalId: id,
        parentProposalId: sourceProposalId,
        version: proposal.version,
      },
      occurredAt: nowIso,
      actor: meta.actor,
      requestId: meta.requestId,
      createdAt: nowIso,
    });
    tx.create(db.collection("agencyActivities").doc(activity.id), activity);

    writeAuditLogInTx(tx, db, { ...preLog, resourceId: id });
    if (meta.idempotency && idem && !idem.hit) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: id,
          responseStatus: 201,
          responseSnapshot: { proposal, supersededIds },
          now,
        })
      );
    }

    return { proposal, supersededIds, idempotentReplay: false };
  });
}

export async function updateAgencyProposalForUser(
  userId: string,
  proposalId: string,
  patch: UpdateProposalInput,
  meta: {
    actor: ProposalActor;
    requestId: string;
    channel: "web" | "telegram" | "whatsapp" | "cron" | "api";
    idempotency?: IdempotencyCheckInput;
  }
): Promise<{ proposal: AgencyProposal; idempotentReplay: boolean }> {
  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: meta.actor === "user" ? "user" : "ayo",
      action: "agency.proposal.update",
      resourceType: "agencyProposal",
      resourceId: proposalId,
      requestId: meta.requestId,
      channel: meta.channel,
      status: "success",
      summary: `Updated proposal ${proposalId}${patch.status ? ` (status → ${patch.status})` : ""}`,
      timestamp: nowIso,
    },
    { deterministic: true }
  );

  return db.runTransaction(async (tx) => {
    const idem = meta.idempotency
      ? await checkIdempotencyInTx(tx, db, meta.idempotency)
      : null;
    if (idem?.hit) {
      return {
        proposal: (idem.record.responseSnapshot as unknown as { proposal: AgencyProposal }).proposal,
        idempotentReplay: true,
      };
    }

    const existing = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyProposals",
      proposalId,
      userId,
      "proposal_not_found",
      "Proposal"
    )) as unknown as AgencyProposal;

    const hasContentEdit =
      patch.title !== undefined ||
      patch.scopeSummary !== undefined ||
      patch.amountMinor !== undefined ||
      patch.fxSnapshot !== undefined;

    if (hasContentEdit && existing.status !== "draft" && existing.status !== "send_failed") {
      throw new AgencyServiceError(
        409,
        "proposal_immutable",
        `Cannot edit commercial terms on a proposal in "${existing.status}" status. Create a new version instead.`
      );
    }

    let nextStatus = existing.status;
    if (patch.status && patch.status !== existing.status) {
      if (meta.actor !== "user" && (patch.status === "accepted" || patch.status === "rejected")) {
        throw new AgencyServiceError(
          403,
          "owner_only_proposal_status",
          "Only the owner may record proposal acceptance or rejection."
        );
      }
      if (!ALLOWED_MANUAL_PROPOSAL_TRANSITIONS[existing.status].includes(patch.status)) {
        throw new AgencyServiceError(
          400,
          "invalid_proposal_transition",
          `Cannot transition proposal from "${existing.status}" to "${patch.status}".`
        );
      }
      nextStatus = patch.status;
    }

    const fx = patch.fxSnapshot ? assertFxSnapshotValid(patch.fxSnapshot) : existing.fxSnapshot;
    const amountMinor = patch.amountMinor ?? existing.amountMinor;
    assertUnsignedMinorBound(amountMinor, fx.currency, "amountMinor", { allowZero: false });
    const amountNgnKobo = convertMinorToNgnKobo(amountMinor, fx.fxRateMicros, "amountNgnKobo");
    assertUnsignedMinorBound(amountNgnKobo, "NGN", "amountNgnKobo");

    const updated: AgencyProposal = stripUndefined({
      ...existing,
      title: patch.title?.trim() ?? existing.title,
      scopeSummary: patch.scopeSummary?.trim() ?? existing.scopeSummary,
      amountMinor,
      fxSnapshot: fx,
      amountNgnKobo,
      validUntil: patch.validUntil === null ? undefined : (patch.validUntil ?? existing.validUntil),
      storagePath:
        patch.storagePath === null
          ? undefined
          : (patch.storagePath?.trim() ?? existing.storagePath),
      negotiationNotes:
        patch.negotiationNotes === null
          ? undefined
          : (patch.negotiationNotes?.trim() ?? existing.negotiationNotes),
      status: nextStatus,
      respondedAt:
        nextStatus === "accepted" || nextStatus === "rejected"
          ? nowIso
          : existing.respondedAt,
      updatedAt: nowIso,
    });

    tx.set(db.collection("agencyProposals").doc(proposalId), updated);

    if (nextStatus !== existing.status) {
      // NOTE (v1.3): Accepting a proposal intentionally does NOT mark the opportunity `won`.
      const activity: AgencyActivity = stripUndefined({
        id: buildEntityId("act"),
        userId,
        opportunityId: existing.opportunityId,
        type: "proposal_status_change",
        direction: "internal",
        channel: meta.channel === "web" ? "web" : "system",
        summary: `Proposal v${existing.version} status changed: ${existing.status} → ${nextStatus}`,
        metadata: {
          proposalId,
          fromStatus: existing.status,
          toStatus: nextStatus,
        },
        occurredAt: nowIso,
        actor: meta.actor,
        requestId: meta.requestId,
        createdAt: nowIso,
      });
      tx.create(db.collection("agencyActivities").doc(activity.id), activity);
    }

    writeAuditLogInTx(tx, db, preLog);
    if (meta.idempotency && idem && !idem.hit) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: proposalId,
          responseStatus: 200,
          responseSnapshot: { proposal: updated },
          now,
        })
      );
    }

    return { proposal: updated, idempotentReplay: false };
  });
}

