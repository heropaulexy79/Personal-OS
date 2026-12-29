import { NextResponse } from "next/server";
import { z } from "zod";
import { unauthorizedResponse, verifyUserRequest } from "@/server/auth/verify-user";
import { recordActivityLog } from "@/server/services/audit-service";
import {
  ApprovalServiceError,
  decideApprovalRequestForOwner,
} from "@/server/services/approval-service";
import { createExecutionFromApprovalInTx } from "@/server/services/agency-execution-service";
import { AgencyServiceError } from "@/server/services/agency-errors";

const DecideBodySchema = z
  .object({
    decision: z.enum(["approved", "rejected"]),
  })
  .strict();

/**
 * Owner-only approval decision endpoint.
 * Authenticates strictly via Firebase ID Token — Ayo API keys are NEVER accepted here,
 * preventing Ayo from approving its own requests.
 */
export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const verified = await verifyUserRequest(req);
  if (!verified.ok) {
    return unauthorizedResponse(verified);
  }

  const { id } = await context.params;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Request body must be valid JSON", code: "invalid_json" },
      { status: 400 }
    );
  }

  const parsed = DecideBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "decision must be 'approved' or 'rejected'",
        code: "validation_error",
      },
      { status: 400 }
    );
  }

  try {
    const approval = await decideApprovalRequestForOwner(
      verified.user.uid,
      id,
      parsed.data.decision,
      {
        decidedVia: "web",
        onApprovedInTx: async (tx, approved) =>
          createExecutionFromApprovalInTx(tx, approved),
      }
    );

    await recordActivityLog({
      userId: verified.user.uid,
      actor: "user",
      action: `approvals.${parsed.data.decision}`,
      resourceType: "approvalRequest",
      resourceId: approval.id,
      requestId: `web_${Date.now().toString(36)}`,
      channel: "web",
      status: "success",
      summary: `Owner ${parsed.data.decision} Ayo request (${approval.actionType})`,
    }).catch(() => {});

    return NextResponse.json(
      { approval },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof AgencyServiceError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status }
      );
    }
    const status = err instanceof ApprovalServiceError ? err.status : 500;
    const code = err instanceof ApprovalServiceError ? err.code : "internal_error";
    const message =
      err instanceof ApprovalServiceError
        ? err.message
        : "Failed to record approval decision.";
    return NextResponse.json({ error: message, code }, { status });
  }
}

