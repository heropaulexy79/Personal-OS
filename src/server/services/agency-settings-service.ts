import { getAdminDb } from "@/server/firebase-admin";
import {
  buildAuditLogRecord,
  writeAuditLogInTx,
} from "@/server/services/audit-service";
import {
  checkIdempotencyInTx,
  writeIdempotencyInTx,
  buildIdempotencyRecord,
  type IdempotencyCheckInput,
} from "@/server/services/idempotency";
import { stripUndefined } from "@/server/services/agency-errors";
import type { AgencySettings, CurrencyCode } from "@/types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/server/services/agency-settings-service.ts must never be imported in browser code."
  );
}

export const DEFAULT_MONTHLY_REVENUE_TARGET_NGN_KOBO = 200_000_000; // ₦2,000,000

export function buildDefaultAgencySettings(userId: string, nowIso: string): AgencySettings {
  return {
    id: userId,
    userId,
    monthlyRevenueTargetNgnKobo: DEFAULT_MONTHLY_REVENUE_TARGET_NGN_KOBO,
    defaultCurrency: "NGN",
    invoicePrefix: "INV",
    defaultTaxRateBps: 0,
    defaultTaxLabel: "VAT",
    defaultPaymentTermsDays: 14,
    defaultFxRatesToNgn: {
      NGN: { rate: 1, fxRateMicros: 1_000_000, asOfDate: nowIso.slice(0, 10) },
    },
    updatedAt: nowIso,
    updatedBy: userId,
  };
}

export interface UpdateAgencySettingsInput {
  monthlyRevenueTargetNgnKobo?: number;
  defaultCurrency?: CurrencyCode;
  defaultTaxRateBps?: number;
  defaultTaxLabel?: string;
  defaultPaymentTermsDays?: number;
  defaultFxRatesToNgn?: Partial<
    Record<CurrencyCode, { rate: number; fxRateMicros: number; asOfDate: string }>
  >;
}

export async function getAgencySettingsForUser(userId: string): Promise<AgencySettings> {
  const db = getAdminDb();
  const snap = await db.collection("agencySettings").doc(userId).get();
  if (!snap.exists) {
    return buildDefaultAgencySettings(userId, new Date().toISOString());
  }
  const defaults = buildDefaultAgencySettings(userId, new Date().toISOString());
  return { ...defaults, ...(snap.data() as Partial<AgencySettings>), id: userId, userId };
}

export async function updateAgencySettingsForUser(
  userId: string,
  patch: UpdateAgencySettingsInput,
  meta: { requestId: string; idempotency?: IdempotencyCheckInput }
): Promise<{ settings: AgencySettings; idempotentReplay: boolean }> {
  const db = getAdminDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const auditLog = buildAuditLogRecord(
    {
      userId,
      actor: "user",
      action: "agency.settings.update",
      resourceType: "agencySettings",
      resourceId: userId,
      requestId: meta.requestId,
      channel: "web",
      status: "success",
      summary: `Updated agency settings (${Object.keys(patch).join(", ")})`,
      timestamp: nowIso,
    },
    { deterministic: true }
  );

  const settingsRef = db.collection("agencySettings").doc(userId);

  return db.runTransaction(async (tx) => {
    // Phase 1: ALL reads before writes
    const idemRes = meta.idempotency
      ? await checkIdempotencyInTx(tx, db, meta.idempotency)
      : null;
    if (idemRes?.hit) {
      const existingSnap = await tx.get(settingsRef);
      const settings = existingSnap.exists
        ? (existingSnap.data() as AgencySettings)
        : buildDefaultAgencySettings(userId, nowIso);
      return { settings, idempotentReplay: true };
    }

    const snap = await tx.get(settingsRef);
    const base = snap.exists
      ? { ...buildDefaultAgencySettings(userId, nowIso), ...(snap.data() as Partial<AgencySettings>) }
      : buildDefaultAgencySettings(userId, nowIso);

    const updated: AgencySettings = {
      ...base,
      id: userId,
      userId,
      invoicePrefix: "INV", // locked canonical prefix (v1.3 D-16)
      monthlyRevenueTargetNgnKobo:
        patch.monthlyRevenueTargetNgnKobo ?? base.monthlyRevenueTargetNgnKobo,
      defaultCurrency: patch.defaultCurrency ?? base.defaultCurrency,
      defaultTaxRateBps: patch.defaultTaxRateBps ?? base.defaultTaxRateBps,
      defaultTaxLabel: patch.defaultTaxLabel?.trim() || base.defaultTaxLabel || "VAT",
      defaultPaymentTermsDays:
        patch.defaultPaymentTermsDays ?? base.defaultPaymentTermsDays,
      defaultFxRatesToNgn: patch.defaultFxRatesToNgn
        ? { ...base.defaultFxRatesToNgn, ...patch.defaultFxRatesToNgn }
        : base.defaultFxRatesToNgn,
      updatedAt: nowIso,
      updatedBy: userId,
    };

    // Phase 2: ALL writes
    tx.set(settingsRef, stripUndefined(updated));
    writeAuditLogInTx(tx, db, auditLog);
    if (meta.idempotency) {
      writeIdempotencyInTx(
        tx,
        db,
        buildIdempotencyRecord({
          ...meta.idempotency,
          resourceId: userId,
          responseStatus: 200,
          responseSnapshot: { id: userId },
          now,
        })
      );
    }

    return { settings: updated, idempotentReplay: false };
  });
}

