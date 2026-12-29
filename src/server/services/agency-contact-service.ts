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
  normalizeEmail,
  normalizePhoneE164,
  stripUndefined,
} from "@/server/services/agency-errors";
import type { AgencyContact } from "@/types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/services/agency-contact-service.ts must never be imported in browser code."
  );
}

export type ContactActor = "user" | "hermes_research" | "hermes_coordinator";

export interface ListContactsFilter {
  search?: string;
  isDecisionMaker?: boolean;
  opportunityId?: string;
  limit?: number;
}

export interface CreateContactInput {
  fullName: string;
  companyName?: string;
  roleTitle?: string;
  isDecisionMaker?: boolean;
  email?: string;
  phoneE164?: string;
  whatsappJid?: string;
  linkedinUrl?: string;
  preferredChannel?: AgencyContact["preferredChannel"];
  doNotContact?: boolean;
  doNotContactReason?: string;
  opportunityIds?: string[];
  notes?: string;
}

export interface UpdateContactInput {
  expectedVersion?: number;
  fullName?: string;
  companyName?: string | null;
  roleTitle?: string | null;
  isDecisionMaker?: boolean;
  email?: string | null;
  phoneE164?: string | null;
  whatsappJid?: string | null;
  linkedinUrl?: string | null;
  preferredChannel?: AgencyContact["preferredChannel"] | null;
  doNotContact?: boolean;
  doNotContactReason?: string | null;
  opportunityIds?: string[];
  notes?: string | null;
}

export async function listAgencyContactsForUser(
  userId: string,
  filters: ListContactsFilter = {}
): Promise<{ contacts: AgencyContact[]; totalMatched: number }> {
  const db = getAdminDb();
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);
  const snap = await db
    .collection("agencyContacts")
    .where("userId", "==", userId)
    .orderBy("updatedAt", "desc")
    .limit(limit * 2)
    .get();

  let items = snap.docs.map((d) => ({ ...(d.data() as AgencyContact), id: d.id }));
  if (filters.isDecisionMaker !== undefined) {
    items = items.filter((c) => c.isDecisionMaker === filters.isDecisionMaker);
  }
  if (filters.opportunityId) {
    items = items.filter((c) => (c.opportunityIds || []).includes(filters.opportunityId!));
  }
  if (filters.search?.trim()) {
    const q = filters.search.trim().toLowerCase();
    items = items.filter(
      (c) =>
        c.fullName.toLowerCase().includes(q) ||
        (c.companyName || "").toLowerCase().includes(q) ||
        (c.emailLower || "").includes(q) ||
        (c.phoneE164 || "").includes(q)
    );
  }

  return {
    contacts: items.slice(0, limit),
    totalMatched: items.length,
  };
}

export async function getAgencyContactById(
  userId: string,
  contactId: string
): Promise<AgencyContact> {
  const db = getAdminDb();
  const snap = await db.collection("agencyContacts").doc(contactId).get();
  if (!snap.exists || snap.data()?.userId !== userId) {
    throw new AgencyServiceError(404, "contact_not_found", "Contact not found.");
  }
  return { ...(snap.data() as AgencyContact), id: snap.id };
}

export async function createAgencyContactForUser(
  userId: string,
  input: CreateContactInput,
  meta: {
    actor: ContactActor;
    requestId: string;
    channel: "web" | "telegram" | "whatsapp" | "cron" | "api";
    idempotency?: IdempotencyCheckInput;
  }
): Promise<{ contact: AgencyContact; created: boolean; idempotentReplay: boolean }> {
  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const emailLower = normalizeEmail(input.email);
  const phoneE164 = normalizePhoneE164(input.phoneE164);
  const whatsappJid = input.whatsappJid?.trim() || undefined;
  const oppIds = Array.from(new Set((input.opportunityIds || []).filter(Boolean)));

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: meta.actor === "user" ? "user" : "ayo",
      action: "agency.contact.create",
      resourceType: "agencyContact",
      requestId: meta.requestId,
      channel: meta.channel,
      status: "success",
      summary: `Created contact "${input.fullName.trim()}"`,
      timestamp: nowIso,
    },
    { deterministic: true }
  );

  // Dedupe lookup outside transaction using composite indexes
  let existingDupId: string | null = null;
  if (emailLower) {
    const dup = await db
      .collection("agencyContacts")
      .where("userId", "==", userId)
      .where("emailLower", "==", emailLower)
      .limit(1)
      .get();
    if (!dup.empty) existingDupId = dup.docs[0].id;
  }
  if (!existingDupId && phoneE164) {
    const dup = await db
      .collection("agencyContacts")
      .where("userId", "==", userId)
      .where("phoneE164", "==", phoneE164)
      .limit(1)
      .get();
    if (!dup.empty) existingDupId = dup.docs[0].id;
  }
  if (!existingDupId && whatsappJid) {
    const dup = await db
      .collection("agencyContacts")
      .where("userId", "==", userId)
      .where("whatsappJid", "==", whatsappJid)
      .limit(1)
      .get();
    if (!dup.empty) existingDupId = dup.docs[0].id;
  }

  return db.runTransaction(async (tx) => {
    // Phase 1: ALL reads before writes
    const idemRes = meta.idempotency
      ? await checkIdempotencyInTx(tx, db, meta.idempotency)
      : null;
    if (idemRes?.hit) {
      const existingSnap = await tx.get(
        db.collection("agencyContacts").doc(idemRes.record.resourceId)
      );
      if (!existingSnap.exists) {
        throw new AgencyServiceError(404, "contact_not_found", "Contact not found.");
      }
      return {
        contact: { ...(existingSnap.data() as AgencyContact), id: existingSnap.id },
        created: false,
        idempotentReplay: true,
      };
    }

    if (existingDupId) {
      const dupSnap = await tx.get(db.collection("agencyContacts").doc(existingDupId));
      if (dupSnap.exists && dupSnap.data()?.userId === userId) {
        const existing = { ...(dupSnap.data() as AgencyContact), id: dupSnap.id };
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
        return { contact: existing, created: false, idempotentReplay: false };
      }
    }

    for (const oppId of oppIds) {
      await assertDocOwnedInTx(
        tx,
        db,
        "agencyOpportunities",
        oppId,
        userId,
        "invalid_opportunity_id",
        "Referenced opportunity"
      );
    }

    const contactId = buildEntityId("cnt");
    const contact: AgencyContact = {
      id: contactId,
      userId,
      fullName: input.fullName.trim(),
      companyName: input.companyName?.trim() || undefined,
      roleTitle: input.roleTitle?.trim() || undefined,
      isDecisionMaker: Boolean(input.isDecisionMaker),
      email: input.email?.trim() || undefined,
      emailLower,
      phoneE164,
      whatsappJid,
      linkedinUrl: input.linkedinUrl?.trim() || undefined,
      preferredChannel: input.preferredChannel,
      // Explicit safe boolean default on every new contact (v1.3 C-05)
      doNotContact: input.doNotContact === true,
      doNotContactReason: input.doNotContactReason?.trim() || undefined,
      opportunityIds: oppIds,
      notes: input.notes?.trim() || undefined,
      createdBy: meta.actor,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    // Phase 2: ALL writes
    tx.set(db.collection("agencyContacts").doc(contactId), stripUndefined(contact));
    writeAuditLogInTx(tx, db, { ...preLog, resourceId: contactId });
    if (meta.idempotency) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: contactId,
          responseStatus: 201,
          responseSnapshot: { id: contactId },
          now,
        })
      );
    }

    return { contact, created: true, idempotentReplay: false };
  });
}

export async function updateAgencyContactForUser(
  userId: string,
  contactId: string,
  patch: UpdateContactInput,
  meta: {
    actor: ContactActor;
    requestId: string;
    channel: "web" | "telegram" | "whatsapp" | "cron" | "api";
    idempotency?: IdempotencyCheckInput;
  }
): Promise<{ contact: AgencyContact; idempotentReplay: boolean }> {
  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: meta.actor === "user" ? "user" : "ayo",
      action: "agency.contact.update",
      resourceType: "agencyContact",
      resourceId: contactId,
      requestId: meta.requestId,
      channel: meta.channel,
      status: "success",
      summary: `Updated contact ${contactId} (${Object.keys(patch).join(", ")})`,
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
      const existingSnap = await tx.get(db.collection("agencyContacts").doc(contactId));
      if (!existingSnap.exists) {
        throw new AgencyServiceError(404, "contact_not_found", "Contact not found.");
      }
      return {
        contact: { ...(existingSnap.data() as AgencyContact), id: existingSnap.id },
        idempotentReplay: true,
      };
    }

    const ref = db.collection("agencyContacts").doc(contactId);
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data()?.userId !== userId) {
      throw new AgencyServiceError(404, "contact_not_found", "Contact not found.");
    }
    const existing = { ...(snap.data() as AgencyContact), id: snap.id };

    if (
      patch.expectedVersion !== undefined &&
      existing.version !== patch.expectedVersion
    ) {
      throw new AgencyServiceError(
        409,
        "version_conflict",
        "Contact has been modified by another request. Reload and retry."
      );
    }

    // Fail-closed rule: agents CANNOT clear doNotContact (true OR missing/malformed -> false)
    const currentlyRestricted = existing.doNotContact !== false;
    if (meta.actor !== "user" && currentlyRestricted && patch.doNotContact === false) {
      throw new AgencyServiceError(
        403,
        "cannot_clear_do_not_contact",
        "Only the owner may clear a contact's do-not-contact restriction."
      );
    }

    const nextOppIds =
      patch.opportunityIds !== undefined
        ? Array.from(new Set(patch.opportunityIds.filter(Boolean)))
        : existing.opportunityIds || [];
    for (const oppId of nextOppIds) {
      if (!(existing.opportunityIds || []).includes(oppId)) {
        await assertDocOwnedInTx(
          tx,
          db,
          "agencyOpportunities",
          oppId,
          userId,
          "invalid_opportunity_id",
          "Referenced opportunity"
        );
      }
    }

    const nextEmail =
      patch.email === null
        ? undefined
        : patch.email !== undefined
        ? patch.email.trim() || undefined
        : existing.email;

    const updated: AgencyContact = {
      ...existing,
      id: existing.id,
      userId: existing.userId,
      fullName: patch.fullName !== undefined ? patch.fullName.trim() : existing.fullName,
      companyName:
        patch.companyName === null
          ? undefined
          : patch.companyName !== undefined
          ? patch.companyName.trim() || undefined
          : existing.companyName,
      roleTitle:
        patch.roleTitle === null
          ? undefined
          : patch.roleTitle !== undefined
          ? patch.roleTitle.trim() || undefined
          : existing.roleTitle,
      isDecisionMaker: patch.isDecisionMaker ?? existing.isDecisionMaker,
      email: nextEmail,
      emailLower: normalizeEmail(nextEmail),
      phoneE164:
        patch.phoneE164 === null
          ? undefined
          : patch.phoneE164 !== undefined
          ? normalizePhoneE164(patch.phoneE164)
          : existing.phoneE164,
      whatsappJid:
        patch.whatsappJid === null
          ? undefined
          : patch.whatsappJid !== undefined
          ? patch.whatsappJid.trim() || undefined
          : existing.whatsappJid,
      linkedinUrl:
        patch.linkedinUrl === null
          ? undefined
          : patch.linkedinUrl !== undefined
          ? patch.linkedinUrl.trim() || undefined
          : existing.linkedinUrl,
      preferredChannel:
        patch.preferredChannel === null
          ? undefined
          : patch.preferredChannel !== undefined
          ? patch.preferredChannel
          : existing.preferredChannel,
      doNotContact:
        patch.doNotContact !== undefined
          ? patch.doNotContact
          : currentlyRestricted,
      doNotContactReason:
        patch.doNotContactReason === null
          ? undefined
          : patch.doNotContactReason !== undefined
          ? patch.doNotContactReason.trim() || undefined
          : existing.doNotContactReason,
      opportunityIds: nextOppIds,
      notes:
        patch.notes === null
          ? undefined
          : patch.notes !== undefined
          ? patch.notes.trim() || undefined
          : existing.notes,
      version: (existing.version || 1) + 1,
      updatedAt: nowIso,
    };

    // Phase 2: ALL writes
    tx.set(ref, stripUndefined(updated));
    writeAuditLogInTx(tx, db, preLog);
    if (meta.idempotency) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: contactId,
          responseStatus: 200,
          responseSnapshot: { id: contactId, version: updated.version },
          now,
        })
      );
    }

    return { contact: updated, idempotentReplay: false };
  });
}

