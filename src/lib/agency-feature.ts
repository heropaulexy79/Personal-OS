/**
 * Feature flag for Agency CRM UI and navigation.
 * Enabled by default in local/staging unless explicitly set to "false".
 * Production can roll out dark by setting NEXT_PUBLIC_AGENCY_CRM_ENABLED=false.
 */
export function isAgencyCrmEnabled(): boolean {
  return process.env.NEXT_PUBLIC_AGENCY_CRM_ENABLED !== "false";
}

export function formatMinorCurrency(minor: number, currency: "NGN" | "USD" | "GBP" = "NGN"): string {
  const isNeg = minor < 0;
  const absMajor = Math.abs(minor) / 100;
  const formatted = absMajor.toLocaleString("en-NG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const symbol = currency === "NGN" ? "₦" : currency === "USD" ? "$" : "£";
  return `${isNeg ? "-" : ""}${symbol}${formatted}`;
}

export function parseMajorToMinor(raw: string): number {
  const cleaned = raw.replace(/[^0-9.]/g, "");
  if (!cleaned) return 0;
  const [whole, frac = ""] = cleaned.split(".");
  const w = Number.parseInt(whole || "0", 10);
  const f = Number.parseInt((frac + "00").slice(0, 2), 10);
  if (!Number.isFinite(w) || !Number.isFinite(f)) return 0;
  return w * 100 + f;
}

