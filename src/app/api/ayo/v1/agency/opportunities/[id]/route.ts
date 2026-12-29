import { NextResponse } from "next/server";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { agencyErrorResponse } from "@/server/services/agency-errors";
import {
  getAgencyOpportunityById,
  updateAgencyOpportunityForUser,
  type OpportunityActor,
} from "@/server/services/agency-opportunity-service";
import { UPDATE_OPPORTUNITY_BODY_SCHEMA } from "@/server/services/agency-schemas";
import {
  canonicalizeEndpoint,
  computeRequestBodyHash,
} from "@/server/services/idempotency";

function resolveOppActor(actorName?: string): OpportunityActor {
  return actorName === "hermes_research" ? "hermes_research" : "hermes_coordinator";
}

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await verifyAyoRequest(req, "agency:opportunities:read");
  if (!auth.ok) return ayoAuthErrorResponse(auth);

  const { id } = await context.params;
  try {
    const opportunity = await getAgencyOpportunityById(auth.context.userId, id);
    return NextResponse.json({ opportunity }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to retrieve opportunity.");
  }
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await verifyAyoRequest(req, "agency:opportunities:write");
  if (!auth.ok) return ayoAuthErrorResponse(auth);

  const { id } = await context.params;
  const { userId, requestId, channel, rawBody, actorName } = auth.context;
  let jsonBody: unknown;
  try {
    jsonBody = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    return NextResponse.json(
      { error: "Request body must be valid JSON", code: "invalid_json" },
      { status: 400 }
    );
  }

  const parsed = UPDATE_OPPORTUNITY_BODY_SCHEMA.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid opportunity update payload", code: "validation_error", details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const actor = resolveOppActor(actorName);
  const idemKey = req.headers.get("idempotency-key")?.trim();
  const idempotency = idemKey
    ? {
        actor,
        userId,
        key: idemKey,
        httpMethod: "PATCH",
        canonicalEndpoint: canonicalizeEndpoint(req.url),
        requestBodyHash: computeRequestBodyHash(rawBody),
      }
    : undefined;

  try {
    const res = await updateAgencyOpportunityForUser(userId, id, parsed.data, {
      actor,
      requestId,
      channel,
      idempotency,
    });
    return NextResponse.json(res, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to update opportunity.");
  }
}

