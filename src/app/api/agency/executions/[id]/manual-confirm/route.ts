import { NextResponse } from "next/server";
import { agencyErrorResponse, requireOwnerAgencyRequest } from "@/server/services/agency-errors";
import { manualConfirmExecutionForUser } from "@/server/services/agency-execution-service";
import { EXECUTION_MANUAL_CONFIRM_BODY_SCHEMA } from "@/server/services/agency-finance-schemas";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireOwnerAgencyRequest(req);
  if (!auth.ok) return auth.response;
  const { id } = await context.params;

  let jsonBody: unknown;
  try {
    jsonBody = await req.json();
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON", code: "invalid_json" }, { status: 400 });
  }

  const parsed = EXECUTION_MANUAL_CONFIRM_BODY_SCHEMA.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid manual confirmation payload", code: "validation_error", details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  try {
    const res = await manualConfirmExecutionForUser(auth.user.uid, id, parsed.data, {
      requestId: auth.requestId,
    });
    return NextResponse.json(res, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to confirm manual execution.");
  }
}

