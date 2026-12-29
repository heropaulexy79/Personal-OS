import { NextResponse } from "next/server";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { agencyErrorResponse } from "@/server/services/agency-errors";
import { claimExecutionForUser } from "@/server/services/agency-execution-service";
import { EXECUTION_CLAIM_BODY_SCHEMA } from "@/server/services/agency-finance-schemas";
import {
  canonicalizeEndpoint,
  computeRequestBodyHash,
} from "@/server/services/idempotency";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await verifyAyoRequest(req, "agency:executions:write");
  if (!auth.ok) return ayoAuthErrorResponse(auth);
  const { id } = await context.params;

  const { userId, requestId, channel, rawBody } = auth.context;
  let jsonBody: unknown = {};
  if (rawBody.trim()) {
    try {
      jsonBody = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: "Request body must be valid JSON", code: "invalid_json" }, { status: 400 });
    }
  }

  const parsed = EXECUTION_CLAIM_BODY_SCHEMA.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid retry-claim payload", code: "validation_error", details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const idemKey = req.headers.get("idempotency-key")?.trim();
  const idempotency = idemKey
    ? {
        actor: auth.context.actorName || "hermes_coordinator",
        userId,
        key: idemKey,
        httpMethod: "POST",
        canonicalEndpoint: canonicalizeEndpoint(req.url),
        requestBodyHash: computeRequestBodyHash(rawBody),
      }
    : undefined;

  try {
    const res = await claimExecutionForUser(userId, id, "retry", parsed.data, {
      actor: "hermes_coordinator",
      requestId,
      channel,
      idempotency,
    });
    return NextResponse.json(res, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to claim execution retry.");
  }
}

