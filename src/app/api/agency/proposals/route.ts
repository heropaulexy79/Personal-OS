import { NextResponse } from "next/server";
import { z } from "zod";
import { agencyErrorResponse, requireOwnerAgencyRequest } from "@/server/services/agency-errors";
import {
  createAgencyProposalForUser,
  listAgencyProposalsForUser,
} from "@/server/services/agency-proposal-service";
import { CREATE_PROPOSAL_BODY_SCHEMA } from "@/server/services/agency-finance-schemas";
import {
  canonicalizeEndpoint,
  computeRequestBodyHash,
} from "@/server/services/idempotency";

const ListQuerySchema = z
  .object({
    opportunityId: z.string().min(1).max(128).optional(),
    status: z
      .enum([
        "draft",
        "pending_approval",
        "approved_internal",
        "sending",
        "sent",
        "send_failed",
        "viewed",
        "negotiating",
        "accepted",
        "rejected",
        "expired",
        "superseded",
        "withdrawn",
      ])
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).optional().default(50),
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

  const parsed = ListQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid query parameters", code: "validation_error", details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  try {
    const res = await listAgencyProposalsForUser(auth.user.uid, parsed.data);
    return NextResponse.json(res, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to list proposals.");
  }
}

export async function POST(req: Request) {
  const auth = await requireOwnerAgencyRequest(req);
  if (!auth.ok) return auth.response;

  const rawBody = await req.text();
  let jsonBody: unknown;
  try {
    jsonBody = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON", code: "invalid_json" }, { status: 400 });
  }

  const parsed = CREATE_PROPOSAL_BODY_SCHEMA.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid proposal payload", code: "validation_error", details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const idemKey = req.headers.get("idempotency-key")?.trim();
  const idempotency = idemKey
    ? {
        actor: "user",
        userId: auth.user.uid,
        key: idemKey,
        httpMethod: "POST",
        canonicalEndpoint: canonicalizeEndpoint(req.url),
        requestBodyHash: computeRequestBodyHash(rawBody),
      }
    : undefined;

  try {
    const res = await createAgencyProposalForUser(auth.user.uid, parsed.data, {
      actor: "user",
      requestId: auth.requestId,
      channel: "web",
      idempotency,
    });
    return NextResponse.json(res, {
      status: res.created && !res.idempotentReplay ? 201 : 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to create proposal.");
  }
}

