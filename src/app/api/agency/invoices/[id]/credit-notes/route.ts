import { NextResponse } from "next/server";
import { agencyErrorResponse, requireOwnerAgencyRequest } from "@/server/services/agency-errors";
import { createDraftAdjustmentNoteForUser } from "@/server/services/agency-invoice-service";
import { CREATE_ADJUSTMENT_NOTE_BODY_SCHEMA } from "@/server/services/agency-finance-schemas";
import {
  canonicalizeEndpoint,
  computeRequestBodyHash,
} from "@/server/services/idempotency";

export async function POST(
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

  const parsed = CREATE_ADJUSTMENT_NOTE_BODY_SCHEMA.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid credit note payload", code: "validation_error", details: parsed.error.flatten().fieldErrors },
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
    const res = await createDraftAdjustmentNoteForUser(auth.user.uid, id, "credit_note", parsed.data, {
      requestId: auth.requestId,
      idempotency,
    });
    return NextResponse.json(res, {
      status: res.idempotentReplay ? 200 : 201,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to create draft credit note.");
  }
}

