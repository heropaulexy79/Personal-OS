import { NextResponse } from "next/server";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { agencyErrorResponse } from "@/server/services/agency-errors";
import { sweepExpiredExecutionsForUser } from "@/server/services/agency-execution-service";
import { EXECUTION_SWEEP_BODY_SCHEMA } from "@/server/services/agency-finance-schemas";

export async function POST(req: Request) {
  const auth = await verifyAyoRequest(req, "agency:executions:write");
  if (!auth.ok) return ayoAuthErrorResponse(auth);

  const { userId, requestId, rawBody } = auth.context;
  let jsonBody: unknown = {};
  if (rawBody.trim()) {
    try {
      jsonBody = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: "Request body must be valid JSON", code: "invalid_json" }, { status: 400 });
    }
  }

  const parsed = EXECUTION_SWEEP_BODY_SCHEMA.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid sweep payload", code: "validation_error", details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  try {
    const res = await sweepExpiredExecutionsForUser(userId, parsed.data.maxBatch, {
      actor: "hermes_coordinator",
      requestId,
      channel: "cron",
    });
    return NextResponse.json(res, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to sweep expired executions.");
  }
}

