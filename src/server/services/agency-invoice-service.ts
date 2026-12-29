import { getTodayInTimezone } from "@/lib/recurrence";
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
  AGENCY_TIMEZONE,
  computeInvoiceBalanceAndStatus,
  computeInvoiceTotals,
  formatInvoiceNumber,
  isInvoiceOverdue,
} from "@/server/services/agency-money";
import type {
  AgencyActivity,
  AgencyCounter,
  AgencyInvoice,
  AgencyInvoiceDocKind,
  AgencyInvoiceStatus,
  AgencyProposal,
  FxSnapshot,
} from "@/types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/services/agency-invoice-service.ts must never be imported in browser code."
  );
}

export type AgencyInvoiceView = AgencyInvoice & { isOverdue: boolean };

function withOverdue(inv: AgencyInvoice, todayLagos: string): AgencyInvoiceView {
  return { ...inv, isOverdue: isInvoiceOverdue(inv, todayLagos) };
}

export async function listAgencyInvoicesForUser(
  userId: string,
  filters: {
    opportunityId?: string;
    status?: AgencyInvoiceStatus;
    docKind?: AgencyInvoiceDocKind;
    overdueOnly?: boolean;
    limit?: number;
  } = {}
): Promise<{ invoices: AgencyInvoiceView[] }> {
  const db = getAdminDb();
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 100);
  const todayLagos = getTodayInTimezone(AGENCY_TIMEZONE);

  let snap: FirebaseFirestore.QuerySnapshot;
  if (filters.opportunityId) {
    snap = await db
      .collection("agencyInvoices")
      .where("userId", "==", userId)
      .where("opportunityId", "==", filters.opportunityId)
      .orderBy("issueDate", "desc")
      .limit(limit * 2)
      .get();
  } else if (filters.status) {
    snap = await db
      .collection("agencyInvoices")
      .where("userId", "==", userId)
      .where("status", "==", filters.status)
      .orderBy("dueDate", "asc")
      .limit(limit * 2)
      .get();
  } else {
    snap = await db
      .collection("agencyInvoices")
      .where("userId", "==", userId)
      .limit(limit * 2)
      .get();
  }

  let items = snap.docs
    .map((d) => withOverdue({ ...(d.data() as AgencyInvoice), id: d.id }, todayLagos));

  if (filters.docKind) items = items.filter((i) => i.docKind === filters.docKind);
  if (filters.overdueOnly) items = items.filter((i) => i.isOverdue);
  if (!filters.opportunityId && !filters.status) {
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  return { invoices: items.slice(0, limit) };
}

export async function getAgencyInvoiceById(
  userId: string,
  invoiceId: string
): Promise<AgencyInvoiceView | null> {
  const db = getAdminDb();
  const snap = await db.collection("agencyInvoices").doc(invoiceId).get();
  if (!snap.exists) return null;
  const data = snap.data() as AgencyInvoice;
  if (data.userId !== userId) return null;
  return withOverdue({ ...data, id: snap.id }, getTodayInTimezone(AGENCY_TIMEZONE));
}

export interface CreateDraftInvoiceInput {
  opportunityId: string;
  proposalId?: string;
  issueDate?: string;
  dueDate: string;
  lineItems: Array<{
    id: string;
    description: string;
    quantityMilli: number;
    unitPriceMinor: number;
    lineTotalMinor?: number;
  }>;
  discountMinor?: number;
  taxRateBps?: number;
  taxLabel?: string;
  fxSnapshot: FxSnapshot;
}

export async function createDraftInvoiceForUser(
  userId: string,
  input: CreateDraftInvoiceInput,
  meta: { requestId: string; idempotency?: IdempotencyCheckInput }
): Promise<{ invoice: AgencyInvoiceView; idempotentReplay: boolean }> {
  const totals = computeInvoiceTotals({
    lineItems: input.lineItems,
    discountMinor: input.discountMinor ?? 0,
    taxRateBps: input.taxRateBps ?? 0,
    taxLabel: input.taxLabel,
    fxSnapshot: input.fxSnapshot,
  });

  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const todayLagos = getTodayInTimezone(AGENCY_TIMEZONE, now);
  const issueDate = input.issueDate || todayLagos;
  if (input.dueDate < issueDate) {
    throw new AgencyServiceError(400, "invalid_due_date", "dueDate cannot precede issueDate.");
  }

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: "user",
      action: "agency.invoice.create_draft",
      resourceType: "agencyInvoice",
      requestId: meta.requestId,
      channel: "web",
      status: "success",
      summary: `Created draft invoice (${totals.fxSnapshot.currency} ${totals.totalMinor} minor)`,
      timestamp: nowIso,
    },
    { deterministic: true }
  );

  return db.runTransaction(async (tx) => {
    const idem = meta.idempotency
      ? await checkIdempotencyInTx(tx, db, meta.idempotency)
      : null;
    if (idem?.hit) {
      const inv = (idem.record.responseSnapshot as unknown as { invoice: AgencyInvoice }).invoice;
      return { invoice: withOverdue(inv, todayLagos), idempotentReplay: true };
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
    if (input.proposalId) {
      const prop = (await assertDocOwnedInTx(
        tx,
        db,
        "agencyProposals",
        input.proposalId,
        userId,
        "proposal_not_found",
        "Proposal"
      )) as unknown as AgencyProposal;
      if (prop.opportunityId !== input.opportunityId) {
        throw new AgencyServiceError(
          400,
          "proposal_opportunity_mismatch",
          "Linked proposal does not belong to this opportunity."
        );
      }
    }

    const id = buildEntityId("inv");
    const invoice: AgencyInvoice = stripUndefined({
      id,
      userId,
      opportunityId: input.opportunityId,
      proposalId: input.proposalId,
      docKind: "invoice",
      invoiceNumber: "", // strictly allocated at issuance (v1.3 §4.2)
      status: "draft",
      issueDate,
      dueDate: input.dueDate,
      lineItems: totals.lineItems,
      subtotalMinor: totals.subtotalMinor,
      discountMinor: totals.discountMinor,
      taxRateBps: totals.taxRateBps,
      taxLabel: totals.taxLabel,
      taxMinor: totals.taxMinor,
      totalMinor: totals.totalMinor,
      fxSnapshot: totals.fxSnapshot,
      bookingTotalNgnKobo: totals.bookingTotalNgnKobo,
      netPaidInvoiceMinor: 0,
      creditAppliedMinor: 0,
      debitAppliedMinor: 0,
      balanceMinor: totals.totalMinor,
      bookingValueCoveredNgnKobo: 0,
      netSettledNgnKobo: 0,
      realizedFxGainLossNgnKobo: 0,
      createdBy: userId,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    tx.create(db.collection("agencyInvoices").doc(id), invoice);
    writeAuditLogInTx(tx, db, { ...preLog, resourceId: id });

    if (meta.idempotency && idem && !idem.hit) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: id,
          responseStatus: 201,
          responseSnapshot: { invoice },
          now,
        })
      );
    }

    return { invoice: withOverdue(invoice, todayLagos), idempotentReplay: false };
  });
}

export async function issueInvoiceForUser(
  userId: string,
  invoiceId: string,
  issueDateOverride: string | undefined,
  meta: { requestId: string; idempotency?: IdempotencyCheckInput }
): Promise<{ invoice: AgencyInvoiceView; idempotentReplay: boolean }> {
  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const todayLagos = getTodayInTimezone(AGENCY_TIMEZONE, now);

  // Determine WAT counter year before tx (using override or existing draft issueDate)
  const previewSnap = await db.collection("agencyInvoices").doc(invoiceId).get();
  if (!previewSnap.exists || (previewSnap.data() as AgencyInvoice).userId !== userId) {
    throw new AgencyServiceError(404, "invoice_not_found", "Invoice not found.");
  }
  const preview = previewSnap.data() as AgencyInvoice;
  const effectiveIssueDate = issueDateOverride || preview.issueDate || todayLagos;
  const year = Number(effectiveIssueDate.slice(0, 4));
  const counterRef = db.collection("agencyCounters").doc(`${userId}_${year}`);

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: "user",
      action: "agency.invoice.issue",
      resourceType: "agencyInvoice",
      resourceId: invoiceId,
      requestId: meta.requestId,
      channel: "web",
      status: "success",
      summary: `Issued invoice ${invoiceId}`,
      timestamp: nowIso,
    },
    { deterministic: true }
  );

  return db.runTransaction(async (tx) => {
    const idem = meta.idempotency
      ? await checkIdempotencyInTx(tx, db, meta.idempotency)
      : null;
    if (idem?.hit) {
      const inv = (idem.record.responseSnapshot as unknown as { invoice: AgencyInvoice }).invoice;
      return { invoice: withOverdue(inv, todayLagos), idempotentReplay: true };
    }

    const inv = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyInvoices",
      invoiceId,
      userId,
      "invoice_not_found",
      "Invoice"
    )) as unknown as AgencyInvoice;
    const counterSnap = await tx.get(counterRef);

    if (inv.docKind !== "invoice") {
      throw new AgencyServiceError(
        409,
        "wrong_doc_kind",
        "Use the credit-note or debit-note issuance endpoint for adjustment notes."
      );
    }
    if (inv.status !== "draft") {
      throw new AgencyServiceError(409, "already_issued", `Invoice is already "${inv.status}".`);
    }

    const finalIssueDate = issueDateOverride || inv.issueDate || todayLagos;
    if (Number(finalIssueDate.slice(0, 4)) !== year) {
      throw new AgencyServiceError(
        409,
        "concurrent_issue_date_changed",
        "Draft issue date changed concurrently; please retry."
      );
    }
    if (inv.dueDate < finalIssueDate) {
      throw new AgencyServiceError(400, "invalid_due_date", "dueDate cannot precede issueDate.");
    }

    const lastSeq = counterSnap.exists
      ? ((counterSnap.data() as AgencyCounter).lastInvoiceSeq || 0)
      : 0;
    const nextSeq = lastSeq + 1;
    const invoiceNumber = formatInvoiceNumber(year, nextSeq);

    const { balanceMinor, status } = computeInvoiceBalanceAndStatus({
      currentStatus: "issued",
      totalMinor: inv.totalMinor,
      netPaidInvoiceMinor: 0,
      creditAppliedMinor: 0,
      debitAppliedMinor: 0,
    });

    const updated: AgencyInvoice = stripUndefined({
      ...inv,
      invoiceNumber,
      issueDate: finalIssueDate,
      status,
      balanceMinor,
      updatedAt: nowIso,
    });

    tx.set(counterRef, {
      id: `${userId}_${year}`,
      userId,
      year,
      lastInvoiceSeq: nextSeq,
      updatedAt: nowIso,
    } satisfies AgencyCounter);
    tx.set(db.collection("agencyInvoices").doc(invoiceId), updated);

    const activity: AgencyActivity = {
      id: buildEntityId("act"),
      userId,
      opportunityId: inv.opportunityId,
      type: "invoice_issued",
      direction: "internal",
      channel: "web",
      summary: `Issued invoice ${invoiceNumber} (${inv.fxSnapshot.currency} ${inv.totalMinor} minor)`,
      metadata: { invoiceId, invoiceNumber, totalMinor: inv.totalMinor },
      occurredAt: nowIso,
      actor: "user",
      requestId: meta.requestId,
      createdAt: nowIso,
    };
    tx.create(db.collection("agencyActivities").doc(activity.id), activity);
    writeAuditLogInTx(tx, db, { ...preLog, summary: `Issued invoice ${invoiceNumber}` });

    if (meta.idempotency && idem && !idem.hit) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: invoiceId,
          responseStatus: 200,
          responseSnapshot: { invoice: updated },
          now,
        })
      );
    }

    return { invoice: withOverdue(updated, todayLagos), idempotentReplay: false };
  });
}

export async function voidInvoiceForUser(
  userId: string,
  invoiceId: string,
  voidReason: string,
  meta: { requestId: string; idempotency?: IdempotencyCheckInput }
): Promise<{ invoice: AgencyInvoiceView; idempotentReplay: boolean }> {
  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const todayLagos = getTodayInTimezone(AGENCY_TIMEZONE, now);

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: "user",
      action: "agency.invoice.void",
      resourceType: "agencyInvoice",
      resourceId: invoiceId,
      requestId: meta.requestId,
      channel: "web",
      status: "success",
      summary: `Voided invoice ${invoiceId}`,
      timestamp: nowIso,
    },
    { deterministic: true }
  );

  return db.runTransaction(async (tx) => {
    const idem = meta.idempotency
      ? await checkIdempotencyInTx(tx, db, meta.idempotency)
      : null;
    if (idem?.hit) {
      const inv = (idem.record.responseSnapshot as unknown as { invoice: AgencyInvoice }).invoice;
      return { invoice: withOverdue(inv, todayLagos), idempotentReplay: true };
    }

    const inv = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyInvoices",
      invoiceId,
      userId,
      "invoice_not_found",
      "Invoice"
    )) as unknown as AgencyInvoice;

    if (inv.docKind !== "invoice") {
      throw new AgencyServiceError(
        409,
        "wrong_doc_kind",
        "Use the adjustment void endpoint for credit/debit notes."
      );
    }
    if (inv.status === "void") {
      throw new AgencyServiceError(409, "already_void", "Invoice is already void.");
    }
    if (inv.status === "draft") {
      throw new AgencyServiceError(
        409,
        "cannot_void_draft",
        "Draft invoices have no issued number and cannot be voided."
      );
    }
    if (inv.netPaidInvoiceMinor > 0 || inv.creditAppliedMinor > 0 || inv.debitAppliedMinor > 0) {
      throw new AgencyServiceError(
        409,
        "invoice_has_activity",
        "Cannot void an invoice that has payments, credit notes, or debit notes applied."
      );
    }

    const updated: AgencyInvoice = stripUndefined({
      ...inv,
      status: "void",
      balanceMinor: 0,
      voidReason: voidReason.trim(),
      voidedAt: nowIso,
      voidedBy: userId,
      updatedAt: nowIso,
    });

    tx.set(db.collection("agencyInvoices").doc(invoiceId), updated);

    const activity: AgencyActivity = {
      id: buildEntityId("act"),
      userId,
      opportunityId: inv.opportunityId,
      type: "invoice_voided",
      direction: "internal",
      channel: "web",
      summary: `Voided invoice ${inv.invoiceNumber} (number permanently burned): ${voidReason.trim()}`,
      metadata: { invoiceId, invoiceNumber: inv.invoiceNumber },
      occurredAt: nowIso,
      actor: "user",
      requestId: meta.requestId,
      createdAt: nowIso,
    };
    tx.create(db.collection("agencyActivities").doc(activity.id), activity);
    writeAuditLogInTx(tx, db, { ...preLog, summary: `Voided invoice ${inv.invoiceNumber}` });

    if (meta.idempotency && idem && !idem.hit) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: invoiceId,
          responseStatus: 200,
          responseSnapshot: { invoice: updated },
          now,
        })
      );
    }

    return { invoice: withOverdue(updated, todayLagos), idempotentReplay: false };
  });
}

// ============================================================================
// Credit & Debit Note Lifecycle (v1.3 §7)
// ============================================================================

export interface CreateDraftAdjustmentInput {
  issueDate?: string;
  dueDate?: string;
  lineItems: Array<{
    id: string;
    description: string;
    quantityMilli: number;
    unitPriceMinor: number;
    lineTotalMinor?: number;
  }>;
  discountMinor?: number;
  taxRateBps?: number;
  taxLabel?: string;
}

export async function createDraftAdjustmentNoteForUser(
  userId: string,
  targetInvoiceId: string,
  docKind: "credit_note" | "debit_note",
  input: CreateDraftAdjustmentInput,
  meta: { requestId: string; idempotency?: IdempotencyCheckInput }
): Promise<{ note: AgencyInvoiceView; idempotentReplay: boolean }> {
  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const todayLagos = getTodayInTimezone(AGENCY_TIMEZONE, now);

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: "user",
      action: `agency.${docKind}.create_draft`,
      resourceType: "agencyInvoice",
      requestId: meta.requestId,
      channel: "web",
      status: "success",
      summary: `Created draft ${docKind} for invoice ${targetInvoiceId}`,
      timestamp: nowIso,
    },
    { deterministic: true }
  );

  return db.runTransaction(async (tx) => {
    const idem = meta.idempotency
      ? await checkIdempotencyInTx(tx, db, meta.idempotency)
      : null;
    if (idem?.hit) {
      const note = (idem.record.responseSnapshot as unknown as { note: AgencyInvoice }).note;
      return { note: withOverdue(note, todayLagos), idempotentReplay: true };
    }

    const target = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyInvoices",
      targetInvoiceId,
      userId,
      "invoice_not_found",
      "Target invoice"
    )) as unknown as AgencyInvoice;

    if (target.docKind !== "invoice") {
      throw new AgencyServiceError(
        409,
        "invalid_target_status",
        "Adjustment notes can only target a parent invoice."
      );
    }

    if (docKind === "credit_note") {
      if (target.status !== "issued" && target.status !== "partially_paid") {
        throw new AgencyServiceError(
          409,
          "invalid_target_status",
          `Cannot create credit note against invoice in "${target.status}" status.`
        );
      }
    } else {
      if (
        target.status !== "issued" &&
        target.status !== "partially_paid" &&
        target.status !== "paid" &&
        target.status !== "settled_by_credit"
      ) {
        throw new AgencyServiceError(
          409,
          "invalid_target_status",
          `Cannot create debit note against invoice in "${target.status}" status.`
        );
      }
    }

    // Notes strictly inherit parent invoice FX snapshot (v1.3 §7)
    const totals = computeInvoiceTotals({
      lineItems: input.lineItems,
      discountMinor: input.discountMinor ?? 0,
      taxRateBps: input.taxRateBps ?? 0,
      taxLabel: input.taxLabel,
      fxSnapshot: target.fxSnapshot,
    });

    if (docKind === "credit_note" && totals.totalMinor > target.balanceMinor) {
      throw new AgencyServiceError(
        409,
        "credit_exceeds_balance",
        `Credit note total (${totals.totalMinor}) exceeds invoice balance (${target.balanceMinor}).`
      );
    }

    const issueDate = input.issueDate || todayLagos;
    const dueDate = input.dueDate || issueDate;
    const noteId = buildEntityId(docKind === "credit_note" ? "cn" : "dn");
    const note: AgencyInvoice = stripUndefined({
      id: noteId,
      userId,
      opportunityId: target.opportunityId,
      proposalId: target.proposalId,
      docKind,
      adjustsInvoiceId: targetInvoiceId,
      invoiceNumber: "", // allocated strictly at issuance
      status: "draft",
      issueDate,
      dueDate,
      lineItems: totals.lineItems,
      subtotalMinor: totals.subtotalMinor,
      discountMinor: totals.discountMinor,
      taxRateBps: totals.taxRateBps,
      taxLabel: totals.taxLabel,
      taxMinor: totals.taxMinor,
      totalMinor: totals.totalMinor,
      fxSnapshot: totals.fxSnapshot,
      bookingTotalNgnKobo: totals.bookingTotalNgnKobo,
      netPaidInvoiceMinor: 0,
      creditAppliedMinor: 0,
      debitAppliedMinor: 0,
      balanceMinor: totals.totalMinor,
      bookingValueCoveredNgnKobo: 0,
      netSettledNgnKobo: 0,
      realizedFxGainLossNgnKobo: 0,
      createdBy: userId,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    tx.create(db.collection("agencyInvoices").doc(noteId), note);
    writeAuditLogInTx(tx, db, { ...preLog, resourceId: noteId });

    if (meta.idempotency && idem && !idem.hit) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: noteId,
          responseStatus: 201,
          responseSnapshot: { note },
          now,
        })
      );
    }

    return { note: withOverdue(note, todayLagos), idempotentReplay: false };
  });
}

export async function issueAdjustmentNoteForUser(
  userId: string,
  targetInvoiceId: string,
  noteId: string,
  expectedKind: "credit_note" | "debit_note",
  issueDateOverride: string | undefined,
  meta: { requestId: string; idempotency?: IdempotencyCheckInput }
): Promise<{
  note: AgencyInvoiceView;
  invoice: AgencyInvoiceView;
  idempotentReplay: boolean;
}> {
  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const todayLagos = getTodayInTimezone(AGENCY_TIMEZONE, now);

  const previewSnap = await db.collection("agencyInvoices").doc(noteId).get();
  if (!previewSnap.exists || (previewSnap.data() as AgencyInvoice).userId !== userId) {
    throw new AgencyServiceError(404, "adjustment_not_found", "Adjustment note not found.");
  }
  const preview = previewSnap.data() as AgencyInvoice;
  const effectiveIssueDate = issueDateOverride || preview.issueDate || todayLagos;
  const year = Number(effectiveIssueDate.slice(0, 4));
  const counterRef = db.collection("agencyCounters").doc(`${userId}_${year}`);

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: "user",
      action: `agency.${expectedKind}.issue`,
      resourceType: "agencyInvoice",
      resourceId: noteId,
      requestId: meta.requestId,
      channel: "web",
      status: "success",
      summary: `Issued ${expectedKind} ${noteId} against invoice ${targetInvoiceId}`,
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
        note: AgencyInvoice;
        invoice: AgencyInvoice;
      };
      return {
        note: withOverdue(snap.note, todayLagos),
        invoice: withOverdue(snap.invoice, todayLagos),
        idempotentReplay: true,
      };
    }

    const target = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyInvoices",
      targetInvoiceId,
      userId,
      "invoice_not_found",
      "Target invoice"
    )) as unknown as AgencyInvoice;

    const note = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyInvoices",
      noteId,
      userId,
      "adjustment_not_found",
      "Adjustment note"
    )) as unknown as AgencyInvoice;

    const counterSnap = await tx.get(counterRef);

    if (target.docKind !== "invoice") {
      throw new AgencyServiceError(409, "invalid_target_status", "Target is not a parent invoice.");
    }
    if (note.docKind !== expectedKind || note.adjustsInvoiceId !== targetInvoiceId) {
      throw new AgencyServiceError(
        409,
        "adjustment_mismatch",
        `Note is not a ${expectedKind} for invoice ${targetInvoiceId}.`
      );
    }
    if (note.status !== "draft") {
      throw new AgencyServiceError(409, "already_issued", `Note is already "${note.status}".`);
    }

    const finalIssueDate = issueDateOverride || note.issueDate || todayLagos;
    if (Number(finalIssueDate.slice(0, 4)) !== year) {
      throw new AgencyServiceError(
        409,
        "concurrent_issue_date_changed",
        "Note issue date changed concurrently; please retry."
      );
    }

    if (expectedKind === "credit_note") {
      if (target.status !== "issued" && target.status !== "partially_paid") {
        throw new AgencyServiceError(
          409,
          "invalid_target_status",
          `Cannot apply credit note to invoice in "${target.status}" status.`
        );
      }
      if (note.totalMinor > target.balanceMinor) {
        throw new AgencyServiceError(
          409,
          "credit_exceeds_balance",
          `Credit note total (${note.totalMinor}) exceeds remaining invoice balance (${target.balanceMinor}).`
        );
      }
    } else {
      if (
        target.status !== "issued" &&
        target.status !== "partially_paid" &&
        target.status !== "paid" &&
        target.status !== "settled_by_credit"
      ) {
        throw new AgencyServiceError(
          409,
          "invalid_target_status",
          `Cannot apply debit note to invoice in "${target.status}" status.`
        );
      }
    }

    const lastSeq = counterSnap.exists
      ? ((counterSnap.data() as AgencyCounter).lastInvoiceSeq || 0)
      : 0;
    const nextSeq = lastSeq + 1;
    const noteNumber = formatInvoiceNumber(year, nextSeq);

    const newCreditApplied =
      expectedKind === "credit_note"
        ? target.creditAppliedMinor + note.totalMinor
        : target.creditAppliedMinor;
    const newDebitApplied =
      expectedKind === "debit_note"
        ? target.debitAppliedMinor + note.totalMinor
        : target.debitAppliedMinor;

    const { balanceMinor, status } = computeInvoiceBalanceAndStatus({
      currentStatus: target.status,
      totalMinor: target.totalMinor,
      netPaidInvoiceMinor: target.netPaidInvoiceMinor,
      creditAppliedMinor: newCreditApplied,
      debitAppliedMinor: newDebitApplied,
    });

    const updatedNote: AgencyInvoice = stripUndefined({
      ...note,
      invoiceNumber: noteNumber,
      issueDate: finalIssueDate,
      status: "issued",
      balanceMinor: 0,
      updatedAt: nowIso,
    });

    const updatedTarget: AgencyInvoice = stripUndefined({
      ...target,
      creditAppliedMinor: newCreditApplied,
      debitAppliedMinor: newDebitApplied,
      balanceMinor,
      status,
      updatedAt: nowIso,
    });

    tx.set(counterRef, {
      id: `${userId}_${year}`,
      userId,
      year,
      lastInvoiceSeq: nextSeq,
      updatedAt: nowIso,
    } satisfies AgencyCounter);
    tx.set(db.collection("agencyInvoices").doc(noteId), updatedNote);
    tx.set(db.collection("agencyInvoices").doc(targetInvoiceId), updatedTarget);

    const activity: AgencyActivity = {
      id: buildEntityId("act"),
      userId,
      opportunityId: target.opportunityId,
      type: expectedKind === "credit_note" ? "credit_note_issued" : "debit_note_issued",
      direction: "internal",
      channel: "web",
      summary: `Issued ${expectedKind.replace("_", " ")} ${noteNumber} against ${target.invoiceNumber} (new status: ${status}, balance: ${balanceMinor})`,
      metadata: {
        invoiceId: targetInvoiceId,
        noteId,
        noteNumber,
        amountMinor: note.totalMinor,
        targetStatus: status,
      },
      occurredAt: nowIso,
      actor: "user",
      requestId: meta.requestId,
      createdAt: nowIso,
    };
    tx.create(db.collection("agencyActivities").doc(activity.id), activity);
    writeAuditLogInTx(tx, db, { ...preLog, summary: `Issued ${expectedKind} ${noteNumber}` });

    if (meta.idempotency && idem && !idem.hit) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: noteId,
          responseStatus: 200,
          responseSnapshot: { note: updatedNote, invoice: updatedTarget },
          now,
        })
      );
    }

    return {
      note: withOverdue(updatedNote, todayLagos),
      invoice: withOverdue(updatedTarget, todayLagos),
      idempotentReplay: false,
    };
  });
}

export async function voidAdjustmentNoteForUser(
  userId: string,
  targetInvoiceId: string,
  noteId: string,
  voidReason: string,
  meta: { requestId: string; idempotency?: IdempotencyCheckInput }
): Promise<{
  note: AgencyInvoiceView;
  invoice: AgencyInvoiceView;
  idempotentReplay: boolean;
}> {
  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const todayLagos = getTodayInTimezone(AGENCY_TIMEZONE, now);

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: "user",
      action: "agency.adjustment.void",
      resourceType: "agencyInvoice",
      resourceId: noteId,
      requestId: meta.requestId,
      channel: "web",
      status: "success",
      summary: `Voided adjustment note ${noteId}`,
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
        note: AgencyInvoice;
        invoice: AgencyInvoice;
      };
      return {
        note: withOverdue(snap.note, todayLagos),
        invoice: withOverdue(snap.invoice, todayLagos),
        idempotentReplay: true,
      };
    }

    const target = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyInvoices",
      targetInvoiceId,
      userId,
      "invoice_not_found",
      "Target invoice"
    )) as unknown as AgencyInvoice;

    const note = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyInvoices",
      noteId,
      userId,
      "adjustment_not_found",
      "Adjustment note"
    )) as unknown as AgencyInvoice;

    if (
      (note.docKind !== "credit_note" && note.docKind !== "debit_note") ||
      note.adjustsInvoiceId !== targetInvoiceId
    ) {
      throw new AgencyServiceError(409, "adjustment_mismatch", "Note does not adjust this invoice.");
    }
    if (note.status === "void") {
      throw new AgencyServiceError(409, "already_void", "Adjustment note is already void.");
    }
    if (note.status !== "issued") {
      throw new AgencyServiceError(
        409,
        "cannot_void_draft",
        "Draft adjustment notes should be deleted, not voided."
      );
    }

    if (note.docKind === "debit_note" && target.balanceMinor < note.totalMinor) {
      throw new AgencyServiceError(
        409,
        "debit_void_would_overpay",
        `Cannot void debit note (${note.totalMinor}): remaining invoice balance (${target.balanceMinor}) is smaller.`
      );
    }

    const newCreditApplied =
      note.docKind === "credit_note"
        ? target.creditAppliedMinor - note.totalMinor
        : target.creditAppliedMinor;
    const newDebitApplied =
      note.docKind === "debit_note"
        ? target.debitAppliedMinor - note.totalMinor
        : target.debitAppliedMinor;

    const { balanceMinor, status } = computeInvoiceBalanceAndStatus({
      currentStatus: target.status,
      totalMinor: target.totalMinor,
      netPaidInvoiceMinor: target.netPaidInvoiceMinor,
      creditAppliedMinor: newCreditApplied,
      debitAppliedMinor: newDebitApplied,
    });

    const updatedNote: AgencyInvoice = stripUndefined({
      ...note,
      status: "void",
      balanceMinor: 0,
      voidReason: voidReason.trim(),
      voidedAt: nowIso,
      voidedBy: userId,
      updatedAt: nowIso,
    });

    const updatedTarget: AgencyInvoice = stripUndefined({
      ...target,
      creditAppliedMinor: newCreditApplied,
      debitAppliedMinor: newDebitApplied,
      balanceMinor,
      status,
      updatedAt: nowIso,
    });

    tx.set(db.collection("agencyInvoices").doc(noteId), updatedNote);
    tx.set(db.collection("agencyInvoices").doc(targetInvoiceId), updatedTarget);

    const activity: AgencyActivity = {
      id: buildEntityId("act"),
      userId,
      opportunityId: target.opportunityId,
      type: "adjustment_voided",
      direction: "internal",
      channel: "web",
      summary: `Voided ${note.docKind.replace("_", " ")} ${note.invoiceNumber} (number burned): ${voidReason.trim()}`,
      metadata: {
        invoiceId: targetInvoiceId,
        noteId,
        noteNumber: note.invoiceNumber,
        targetStatus: status,
      },
      occurredAt: nowIso,
      actor: "user",
      requestId: meta.requestId,
      createdAt: nowIso,
    };
    tx.create(db.collection("agencyActivities").doc(activity.id), activity);
    writeAuditLogInTx(tx, db, { ...preLog, summary: `Voided ${note.invoiceNumber}` });

    if (meta.idempotency && idem && !idem.hit) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: noteId,
          responseStatus: 200,
          responseSnapshot: { note: updatedNote, invoice: updatedTarget },
          now,
        })
      );
    }

    return {
      note: withOverdue(updatedNote, todayLagos),
      invoice: withOverdue(updatedTarget, todayLagos),
      idempotentReplay: false,
    };
  });
}

export async function deleteDraftAdjustmentNoteForUser(
  userId: string,
  targetInvoiceId: string,
  noteId: string,
  meta: { requestId: string; idempotency?: IdempotencyCheckInput }
): Promise<{ deleted: true; idempotentReplay: boolean }> {
  const db = getAdminDb();
  const now = new Date();

  const preLog = buildAuditLogRecord(
    {
      userId,
      actor: "user",
      action: "agency.adjustment.delete_draft",
      resourceType: "agencyInvoice",
      resourceId: noteId,
      requestId: meta.requestId,
      channel: "web",
      status: "success",
      summary: `Deleted draft adjustment note ${noteId}`,
      timestamp: now.toISOString(),
    },
    { deterministic: true }
  );

  return db.runTransaction(async (tx) => {
    const idem = meta.idempotency
      ? await checkIdempotencyInTx(tx, db, meta.idempotency)
      : null;
    if (idem?.hit) {
      return { deleted: true as const, idempotentReplay: true };
    }

    const note = (await assertDocOwnedInTx(
      tx,
      db,
      "agencyInvoices",
      noteId,
      userId,
      "adjustment_not_found",
      "Adjustment note"
    )) as unknown as AgencyInvoice;

    if (
      (note.docKind !== "credit_note" && note.docKind !== "debit_note") ||
      note.adjustsInvoiceId !== targetInvoiceId
    ) {
      throw new AgencyServiceError(409, "adjustment_mismatch", "Note does not adjust this invoice.");
    }
    if (note.status !== "draft") {
      throw new AgencyServiceError(
        409,
        "cannot_delete_issued_note",
        "Only draft adjustment notes can be deleted. Void issued notes instead."
      );
    }

    tx.delete(db.collection("agencyInvoices").doc(noteId));
    writeAuditLogInTx(tx, db, preLog);

    if (meta.idempotency && idem && !idem.hit) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: noteId,
          responseStatus: 200,
          responseSnapshot: { deleted: true },
          now,
        })
      );
    }

    return { deleted: true as const, idempotentReplay: false };
  });
}

