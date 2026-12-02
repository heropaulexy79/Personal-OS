import { NextResponse } from "next/server";
import { z } from "zod";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { recordActivityLog } from "@/server/services/audit-service";
import {
  CommitmentServiceError,
  updateCommitmentForUser,
} from "@/server/services/commitment-service";

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const UpdateCommitmentBodySchema = z
  .object({
    title: z.string().min(1).max(240).optional(),
    description: z.string().max(2000).nullable().optional(),
    promisedTo: z.string().min(1).max(120).optional(),
    channel: z.enum(["telegram", "whatsapp", "meeting", "email", "web"]).nullable().optional(),
    dueDate: z.string().regex(DATE_REGEX, "dueDate must be YYYY-MM-DD").nullable().optional(),
    status: z.enum(["open", "kept", "renegotiated", "missed", "cancelled"]).optional(),
    linkedTaskId: z.string().min(1).max(128).nullable().optional(),
    linkedGoalId: z.string().min(1).max(128).nullable().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one updatable field must be provided.",
  });

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await verifyAyoRequest(req, "commitments:write");
  if (!auth.ok) return ayoAuthErrorResponse(auth);

  const { userId, requestId, channel, rawBody } = auth.context;
  const { id } = await context.params;

  let jsonBody: unknown;
  try {
    jsonBody = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    return NextResponse.json(
      { error: "Request body must be valid JSON", code: "invalid_json" },
      { status: 400 }
    );
  }

  const parsed = UpdateCommitmentBodySchema.safeParse(jsonBody);
  if (!parsed.success) {
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "commitments.update",
      resourceType: "commitment",
      resourceId: id,
      requestId,
      channel,
      status: "error",
      summary: "Rejected invalid commitment update payload",
    }).catch(() => {});

    return NextResponse.json(
      {
        error: "Invalid commitment update payload",
        code: "validation_error",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  try {
    const commitment = await updateCommitmentForUser(userId, id, parsed.data);

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: parsed.data.status ? "commitments.status_change" : "commitments.update",
      resourceType: "commitment",
      resourceId: commitment.id,
      requestId,
      channel,
      status: "success",
      summary: `Updated commitment "${commitment.title}" (${Object.keys(parsed.data).join(", ")})`,
    }).catch(() => {});

    return NextResponse.json(
      { commitment },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const status = err instanceof CommitmentServiceError ? err.status : 500;
    const code = err instanceof CommitmentServiceError ? err.code : "internal_error";
    const message =
      err instanceof CommitmentServiceError
        ? err.message
        : "Failed to update commitment.";

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "commitments.update",
      resourceType: "commitment",
      resourceId: id,
      requestId,
      channel,
      status: status === 404 ? "denied" : "error",
      summary: `Commitment update failed (${code})`,
    }).catch(() => {});

    return NextResponse.json({ error: message, code }, { status });
  }
}

