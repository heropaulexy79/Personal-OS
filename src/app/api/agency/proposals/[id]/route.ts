import { NextResponse } from "next/server";
import { agencyErrorResponse, requireOwnerAgencyRequest } from "@/server/services/agency-errors";
import {
  getAgencyProposalById,
  updateAgencyProposalForUser,
} from "@/server/services/agency-proposal-service";
import { UPDATE_PROPOSAL_BODY_SCHEMA } from "@/server/services/agency-finance-schemas";
import {
  canonicalizeEndpoint,
  computeRequestBodyHash,
} from "@/server/services/idempotency";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireOwnerAgencyRequest(req);
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  try {
    const proposal = await getAgencyProposalById(auth.user.uid, id);
    if (!proposal) {
      return NextResponse.json({ error: "Proposal not found.", code: "proposal_not_found" }, { status: 404 });
    }
    return NextResponse.json({ proposal }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to load proposal.");
  }
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireOwnerAgencyRequest(req);
  if (!auth.ok) return auth.response;
  const { id } = await context.params;

  const rawBody = await req.text();
  let jsonBody: unknown;
  try {
    jsonBody = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON", code: "invalid_json" }, { status: 400 });
  }

  const parsed = UPDATE_PROPOSAL_BODY_SCHEMA.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid proposal update payload", code: "validation_error", details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const idemKey = req.headers.get("idempotency-key")?.trim();
  const idempotency = idemKey
    ? {
        actor: "user",
        userId: auth.user.uid,
        key: idemKey,
        httpMethod: "PATCH",
        canonicalEndpoint: canonicalizeEndpoint(req.url),
        requestBodyHash: computeRequestBodyHash(rawBody),
      }
    : undefined;

  try {
    const res = await updateAgencyProposalForUser(auth.user.uid, id, parsed.data, {
      actor: "user",
      requestId: auth.requestId,
      channel: "web",
      idempotency,
    });
    return NextResponse.json(res, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to update proposal.");
  }
}

