import { NextResponse } from "next/server";
import { agencyErrorResponse, requireOwnerAgencyRequest } from "@/server/services/agency-errors";
import { deleteDraftAdjustmentNoteForUser } from "@/server/services/agency-invoice-service";
import {
  canonicalizeEndpoint,
  computeRequestBodyHash,
} from "@/server/services/idempotency";

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string; noteId: string }> }
) {
  const auth = await requireOwnerAgencyRequest(req);
  if (!auth.ok) return auth.response;
  const { id, noteId } = await context.params;

  const idemKey = req.headers.get("idempotency-key")?.trim();
  const idempotency = idemKey
    ? {
        actor: "user",
        userId: auth.user.uid,
        key: idemKey,
        httpMethod: "DELETE",
        canonicalEndpoint: canonicalizeEndpoint(req.url),
        requestBodyHash: computeRequestBodyHash(""),
      }
    : undefined;

  try {
    const res = await deleteDraftAdjustmentNoteForUser(auth.user.uid, id, noteId, {
      requestId: auth.requestId,
      idempotency,
    });
    return NextResponse.json(res, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to delete draft adjustment note.");
  }
}

