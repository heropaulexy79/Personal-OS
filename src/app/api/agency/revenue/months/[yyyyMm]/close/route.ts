import { NextResponse } from "next/server";
import { agencyErrorResponse, requireOwnerAgencyRequest } from "@/server/services/agency-errors";
import { closeRevenueMonthForUser } from "@/server/services/agency-payment-service";
import { MONTH_REGEX } from "@/server/services/agency-finance-schemas";

export async function POST(
  req: Request,
  context: { params: Promise<{ yyyyMm: string }> }
) {
  const auth = await requireOwnerAgencyRequest(req);
  if (!auth.ok) return auth.response;
  const { yyyyMm } = await context.params;
  if (!MONTH_REGEX.test(yyyyMm)) {
    return NextResponse.json(
      { error: "Month parameter must be YYYY-MM.", code: "validation_error" },
      { status: 400 }
    );
  }
  try {
    const res = await closeRevenueMonthForUser(auth.user.uid, yyyyMm, {
      requestId: auth.requestId,
    });
    return NextResponse.json(res, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to close reporting month.");
  }
}

