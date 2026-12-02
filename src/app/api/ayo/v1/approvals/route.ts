import { NextResponse } from "next/server";
import { z } from "zod";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { recordActivityLog } from "@/server/services/audit-service";
import {
  ApprovalServiceError,
  createApprovalRequestForUser,
  listApprovalsForUser,
} from "@/server/services/approval-service";

const ListApprovalsQuerySchema = z
  .object({
    status: z.enum(["pending", "approved", "rejected", "expired"]).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional().default(50),
  })
  .strict();

const CreateApprovalBodySchema = z
  .object({
    actionType: z.string().min(2).max(100),
    summary: z.string().min(3).max(280),
    rationale: z.string().min(3).max(1000),
    payload: z.record(z.string(), z.unknown()),
    expiresInMinutes: z.number().int().min(5).max(10080).optional().default(1440),
    idempotencyKey: z.string().min(8).max(128).optional(),
  })
  .strict();

export async function GET(req: Request) {
  const auth = await verifyAyoRequest(req, "approvals:read");
  if (!auth.ok) return ayoAuthErrorResponse(auth);

  const { userId, requestId, channel } = auth.context;
  const url = new URL(req.url);
  const rawQuery: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    if (v.trim() !== "") rawQuery[k] = v.trim();
  });

  const parsed = ListApprovalsQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid query parameters",
        code: "validation_error",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  try {
    const result = await listApprovalsForUser(userId, parsed.data);
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "approvals.list",
      resourceType: "approvalRequest",
      requestId,
      channel,
      status: "success",
      summary: `Listed ${result.approvals.length} approval request(s) (${result.pendingCount} pending)`,
    }).catch(() => {});

    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json(
      { error: "Failed to list approval requests", code: "internal_error" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  const auth = await verifyAyoRequest(req, "approvals:write");
  if (!auth.ok) return ayoAuthErrorResponse(auth);

  const { userId, requestId, channel, rawBody } = auth.context;

  let jsonBody: unknown;
  try {
    jsonBody = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    return NextResponse.json(
      { error: "Request body must be valid JSON", code: "invalid_json" },
      { status: 400 }
    );
  }

  const parsed = CreateApprovalBodySchema.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid approval request payload",
        code: "validation_error",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  const headerIdem = req.headers.get("idempotency-key")?.trim();
  const idempotencyKey = headerIdem || parsed.data.idempotencyKey;

  try {
    const result = await createApprovalRequestForUser(userId, parsed.data, {
      idempotencyKey,
    });

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "approvals.create",
      resourceType: "approvalRequest",
      resourceId: result.approval.id,
      requestId,
      channel,
      status: "success",
      summary: `Submitted approval request (${result.approval.actionType}): ${result.approval.summary}`,
    }).catch(() => {});

    return NextResponse.json(
      {
        approval: result.approval,
        created: result.created,
        idempotentReplay: !result.created,
      },
      { status: result.created ? 201 : 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const status = err instanceof ApprovalServiceError ? err.status : 500;
    const code = err instanceof ApprovalServiceError ? err.code : "internal_error";
    const message =
      err instanceof ApprovalServiceError
        ? err.message
        : "Failed to create approval request.";
    return NextResponse.json({ error: message, code }, { status });
  }
}

