import { NextResponse } from "next/server";
import { z } from "zod";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { recordActivityLog } from "@/server/services/audit-service";
import {
  recordWorkflowRunForUser,
  WorkflowServiceError,
} from "@/server/services/workflow-service";

const RecordWorkflowRunBodySchema = z
  .object({
    runId: z.string().min(6).max(128).optional(),
    status: z.enum(["success", "failed", "skipped"]),
    summary: z.string().min(1).max(400),
    deliveryChannel: z.enum(["telegram", "whatsapp", "web"]).optional(),
  })
  .strict();

export async function POST(
  req: Request,
  context: { params: Promise<{ key: string }> }
) {
  const auth = await verifyAyoRequest(req, "workflows:write");
  if (!auth.ok) return ayoAuthErrorResponse(auth);

  const { userId, requestId, channel, rawBody } = auth.context;
  const { key } = await context.params;

  let jsonBody: unknown;
  try {
    jsonBody = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    return NextResponse.json(
      { error: "Request body must be valid JSON", code: "invalid_json" },
      { status: 400 }
    );
  }

  const parsed = RecordWorkflowRunBodySchema.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid workflow run payload",
        code: "validation_error",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  const headerIdem = req.headers.get("idempotency-key")?.trim();
  const runId = headerIdem || parsed.data.runId || requestId;

  try {
    const result = await recordWorkflowRunForUser(userId, key, {
      runId,
      status: parsed.data.status,
      summary: parsed.data.summary,
      deliveryChannel: parsed.data.deliveryChannel,
    });

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: `workflows.run.${key}`,
      resourceType: "scheduledWorkflow",
      resourceId: result.workflow.id,
      requestId,
      channel,
      status: parsed.data.status === "failed" ? "error" : "success",
      summary: result.idempotentReplay
        ? `Idempotent replay for workflow ${key} (runId=${runId})`
        : `Recorded workflow ${key} run (${parsed.data.status}): ${parsed.data.summary}`,
    }).catch(() => {});

    return NextResponse.json(
      {
        workflow: result.workflow,
        idempotentReplay: result.idempotentReplay,
      },
      {
        status: result.idempotentReplay ? 200 : 201,
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch (err) {
    const status = err instanceof WorkflowServiceError ? err.status : 500;
    const code = err instanceof WorkflowServiceError ? err.code : "internal_error";
    const message =
      err instanceof WorkflowServiceError
        ? err.message
        : "Failed to record workflow run.";

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "workflows.run.rejected",
      resourceType: "scheduledWorkflow",
      requestId,
      channel,
      status: "denied",
      summary: `Rejected workflow run for key "${key}" (${code})`,
    }).catch(() => {});

    return NextResponse.json({ error: message, code }, { status });
  }
}

