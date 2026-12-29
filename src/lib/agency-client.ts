"use client";

import { authFetch } from "@/lib/api-client";

export interface RevenueSummaryResponse {
  month: string;
  timezone: string;
  monthStatus: "open" | "closing" | "closed";
  closedAt: string | null;
  cashBasis: {
    grossCollectedNgnKobo: number;
    refundsNgnKobo: number;
    reversalsNgnKobo: number;
    netCollectedNgnKobo: number;
    targetNgnKobo: number;
    targetAttainmentPct: number | null;
    remainingToTargetNgnKobo: number;
    realizedFxGainLossNgnKobo: number;
    paymentCount: number;
    refundCount: number;
    reversalCount: number;
    sha256Checksum: string;
  };
  accountsReceivable: {
    openInvoiceCount: number;
    overdueInvoiceCount: number;
    settledByCreditCount: number;
    outstandingArBookingNgnKobo: number;
    overdueArBookingNgnKobo: number;
  };
}

/**
 * Typed wrapper around owner-only `/api/agency/*` routes.
 * Sends Firebase ID token via `authFetch` and parses structured error responses.
 */
export async function agencyApiFetch<T>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await authFetch(path, { ...init, headers });
  const text = await res.text();
  let json: unknown = {};
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { error: text };
    }
  }
  if (!res.ok) {
    const errObj = json as { error?: string; code?: string };
    const err = new Error(errObj.error || `Request failed (${res.status})`);
    (err as Error & { status?: number; code?: string }).status = res.status;
    (err as Error & { status?: number; code?: string }).code = errObj.code;
    throw err;
  }
  return json as T;
}

export function newIdempotencyKey(prefix = "ui"): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

