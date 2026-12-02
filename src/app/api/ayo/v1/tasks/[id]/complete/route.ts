import { NextResponse } from "next/server";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { recordActivityLog } from "@/server/services/audit-service";
import { completeTaskForUser, TaskServiceError } from "@/server/services/task-service";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await verifyAyoRequest(req, "tasks:write");
  if (!auth.ok) return ayoAuthErrorResponse(auth);

  const { userId, requestId, channel } = auth.context;
  const { id } = await context.params;

  try {
    const result = await completeTaskForUser(userId, id);

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "tasks.complete",
      resourceType: "task",
      resourceId: result.task.id,
      requestId,
      channel,
      status: "success",
      summary: result.alreadyCompleted
        ? `Task "${result.task.title}" was already completed (idempotent replay)`
        : result.nextOccurrence
        ? `Completed "${result.task.title}" and scheduled next occurrence (${result.nextOccurrence.dueDate})`
        : `Completed task "${result.task.title}"`,
    }).catch(() => {});

    return NextResponse.json(
      {
        task: result.task,
        nextOccurrence: result.nextOccurrence,
        alreadyCompleted: result.alreadyCompleted,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const status = err instanceof TaskServiceError ? err.status : 500;
    const code = err instanceof TaskServiceError ? err.code : "internal_error";
    const message =
      err instanceof TaskServiceError ? err.message : "Failed to complete task.";

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "tasks.complete",
      resourceType: "task",
      resourceId: id,
      requestId,
      channel,
      status: status === 404 ? "denied" : "error",
      summary: `Task completion failed (${code})`,
    }).catch(() => {});

    return NextResponse.json({ error: message, code }, { status });
  }
}

