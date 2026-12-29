import { NextResponse } from "next/server";
import { z } from "zod";
import {
  agencyErrorResponse,
  requireOwnerAgencyRequest,
} from "@/server/services/agency-errors";
import {
  createAgencyOpportunityForUser,
  listAgencyOpportunitiesForUser,
} from "@/server/services/agency-opportunity-service";
import {
  CREATE_OPPORTUNITY_BODY_SCHEMA,
  DATE_REGEX,
  OPPORTUNITY_STAGE_SCHEMA,
  SOURCE_TYPE_SCHEMA,
} from "@/server/services/agency-schemas";
import {
  canonicalizeEndpoint,
  computeRequestBodyHash,
} from "@/server/services/idempotency";

const ListQuerySchema = z
  .object({
    stage: OPPORTUNITY_STAGE_SCHEMA.optional(),
    sourceType: SOURCE_TYPE_SCHEMA.optional(),
    archived: z
      .enum(["true", "false"])
      .optional()
      .transform((v) => v === "true"),
    followUpBefore: z.string().regex(DATE_REGEX).optional(),
    search: z.string().max(120).optional(),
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
    const res = await listAgencyOpportunitiesForUser(auth.user.uid, parsed.data);
    return NextResponse.json(res, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to list opportunities.");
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
    return NextResponse.json(
      { error: "Request body must be valid JSON", code: "invalid_json" },
      { status: 400 }
    );
  }

  const parsed = CREATE_OPPORTUNITY_BODY_SCHEMA.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid opportunity payload", code: "validation_error", details: parsed.error.flatten().fieldErrors },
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
    const res = await createAgencyOpportunityForUser(auth.user.uid, parsed.data, {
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
    return agencyErrorResponse(err, "Failed to create opportunity.");
  }
}

