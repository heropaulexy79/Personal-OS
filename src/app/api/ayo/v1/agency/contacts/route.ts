import { NextResponse } from "next/server";
import { z } from "zod";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { agencyErrorResponse } from "@/server/services/agency-errors";
import {
  createAgencyContactForUser,
  listAgencyContactsForUser,
  updateAgencyContactForUser,
  type ContactActor,
} from "@/server/services/agency-contact-service";
import {
  AGENT_PATCH_CONTACT_BODY_SCHEMA,
  CREATE_CONTACT_BODY_SCHEMA,
} from "@/server/services/agency-schemas";
import {
  canonicalizeEndpoint,
  computeRequestBodyHash,
} from "@/server/services/idempotency";

const ListQuerySchema = z
  .object({
    search: z.string().max(120).optional(),
    isDecisionMaker: z
      .enum(["true", "false"])
      .optional()
      .transform((v) => (v === undefined ? undefined : v === "true")),
    opportunityId: z.string().min(1).max(128).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional().default(50),
  })
  .strict();

function resolveContactActor(actorName?: string): ContactActor {
  return actorName === "hermes_research" ? "hermes_research" : "hermes_coordinator";
}

export async function GET(req: Request) {
  const auth = await verifyAyoRequest(req, "agency:contacts:read");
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
    const res = await listAgencyContactsForUser(auth.context.userId, parsed.data);
    return NextResponse.json(res, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to list contacts.");
  }
}

export async function POST(req: Request) {
  const auth = await verifyAyoRequest(req, "agency:contacts:write");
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

  const parsed = CREATE_CONTACT_BODY_SCHEMA.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid contact payload", code: "validation_error", details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const actor = resolveContactActor(actorName);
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
    const res = await createAgencyContactForUser(userId, parsed.data, {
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
    return agencyErrorResponse(err, "Failed to create contact.");
  }
}

export async function PATCH(req: Request) {
  const auth = await verifyAyoRequest(req, "agency:contacts:write");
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

  const parsed = AGENT_PATCH_CONTACT_BODY_SCHEMA.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid contact update payload", code: "validation_error", details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const { contactId, ...patch } = parsed.data;
  const actor = resolveContactActor(actorName);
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
    const res = await updateAgencyContactForUser(userId, contactId, patch, {
      actor,
      requestId,
      channel,
      idempotency,
    });
    return NextResponse.json(res, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to update contact.");
  }
}
