import { NextResponse } from "next/server";
import { z } from "zod";
import { agencyErrorResponse, requireOwnerAgencyRequest } from "@/server/services/agency-errors";
import { getAgencyRevenueSummaryForUser } from "@/server/services/agency-payment-service";
import { MONTH_REGEX } from "@/server/services/agency-finance-schemas";

const QuerySchema = z
  .object({
    month: z.string().regex(MONTH_REGEX).optional(),
  })
  .strict();

export async function GET(req: Request) {
  const auth = await requireOwnerAgencyRequest(req);
  if (!auth.ok) return auth.response;

  const url = new URL(req.url);
  const rawQuery: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    if (v.trim() !== "") rawQuery[k] = v.trim();
  });

  const parsed = QuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid month parameter (expected YYYY-MM).", code: "validation_error" },
      { status: 400 }
    );
  }

  try {
    const summary = await getAgencyRevenueSummaryForUser(auth.user.uid, parsed.data.month);
    return NextResponse.json(summary, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to load revenue summary.");
  }
}

