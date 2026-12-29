import { NextResponse } from "next/server";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { agencyErrorResponse } from "@/server/services/agency-errors";
import { recordLateProviderReceiptForUser } from "@/server/services/agency-execution-service";
import { EXECUTION_LATE_RECEIPT_BODY_SCHEMA } from "@/server/services/agency-finance-schemas";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await verifyAyoRequest(req, "agency:executions:write");
  if (!auth.ok) return ayoAuthErrorResponse(auth);
  const { id } = await context.params;

  const { userId, requestId, channel, rawBody } = auth.context;
  let jsonBody: unknown;
  try {
    jsonBody = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON", code: "invalid_json" }, { status: 400 });
  }

  const parsed = EXECUTION_LATE_RECEIPT_BODY_SCHEMA.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid late-receipt payload", code: "validation_error", details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  try {
    const res = await recordLateProviderReceiptForUser(userId, id, parsed.data, {
      requestId,
      channel,
    });
    return NextResponse.json(
      { status: "accepted_for_reconciliation", ...res },
      { status: 202, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return agencyErrorResponse(err, "Failed to record late provider receipt.");
  }
}

