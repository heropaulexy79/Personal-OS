import { NextResponse } from "next/server";
import { z } from "zod";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { agencyErrorResponse } from "@/server/services/agency-errors";
import {
  createAgencyActivityForUser,
  listAgencyActivitiesForUser,
  type ActivityActor,
} from "@/server/services/agency-activity-service";
import {
  ACTIVITY_TYPE_SCHEMA,
  CREATE_ACTIVITY_BODY_SCHEMA,
} from "@/server/services/agency-schemas";
import {
  canonicalizeEndpoint,
  computeRequestBodyHash,
} from "@/server/services/idempotency";

const ListQuerySchema = z
  .object({
    opportunityId: z.string().min(1).max(128).optional(),
    contactId: z.string().min(1).max(128).optional(),
    type: ACTIVITY_TYPE_SCHEMA.optional(),
    limit: z.coerce.number().int().min(1).max(100).optional().default(50),
  })
  .strict();

function resolveActivityActor(actorName?: string): ActivityActor {
  return actorName === "hermes_research" ? "hermes_research" : "hermes_coordinator";
}

export async function GET(req: Request) {
  const auth = await verifyAyoRequest(req, "agency:activities:read");
  if (!auth.ok) return ayoAuthErrorResponse(auth);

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
    const res = await listAgencyActivitiesForUser(auth.context.userId, parsed.data);
    return NextResponse.json(res, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to list activities.");
  }
}

export async function POST(req: Request) {
  const auth = await verifyAyoRequest(req, "agency:activities:write");
  if (!auth.ok) return ayoAuthErrorResponse(auth);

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

  const parsed = CREATE_ACTIVITY_BODY_SCHEMA.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid activity payload", code: "validation_error", details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const actor = resolveActivityActor(actorName);
  const idemKey = req.headers.get("idempotency-key")?.trim();
  const idempotency = idemKey
    ? {
        actor,
        userId,
        key: idemKey,
        httpMethod: "POST",
        canonicalEndpoint: canonicalizeEndpoint(req.url),
        requestBodyHash: computeRequestBodyHash(rawBody),
      }
    : undefined;

  try {
    const res = await createAgencyActivityForUser(userId, parsed.data, {
      actor,
      requestId,
      channel,
      idempotency,
    });
    return NextResponse.json(res, {
      status: res.created && !res.idempotentReplay ? 201 : 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to create activity.");
  }
}

