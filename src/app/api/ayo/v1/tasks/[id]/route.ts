import { NextResponse } from "next/server";
import { z } from "zod";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { recordActivityLog } from "@/server/services/audit-service";
import {
  getTaskDetailForUser,
  TaskServiceError,
  updateTaskForUser,
} from "@/server/services/task-service";

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const SubtaskSchema = z.object({
  id: z.string().min(1).max(80),
  title: z.string().min(1).max(200),
  completed: z.boolean(),
});

const UpdateTaskBodySchema = z
  .object({
    title: z.string().min(1).max(240).optional(),
    description: z.string().max(4000).nullable().optional(),
    notes: z.string().max(4000).nullable().optional(),
    priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
    status: z.enum(["todo", "in_progress", "done", "deferred"]).optional(),
    dueDate: z.string().regex(DATE_REGEX, "dueDate must be YYYY-MM-DD").nullable().optional(),
    scheduledDate: z
      .string()
      .regex(DATE_REGEX, "scheduledDate must be YYYY-MM-DD")
      .nullable()
      .optional(),
    estimatedMinutes: z.number().int().min(1).max(1440).optional(),
    actualMinutes: z.number().int().min(0).max(10000).optional(),
    category: z.string().min(1).max(80).optional(),
    goalId: z.string().min(1).max(128).nullable().optional(),
    projectId: z.string().min(1).max(128).nullable().optional(),
    recurrence: z.enum(["none", "daily", "weekdays", "weekly", "monthly"]).optional(),
    subtasks: z.array(SubtaskSchema).max(50).optional(),
    whyItMatters: z.string().max(500).nullable().optional(),
    isTopPriority: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one updatable field must be provided.",
  });

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await verifyAyoRequest(req, "tasks:read");
  if (!auth.ok) return ayoAuthErrorResponse(auth);

  const { userId, requestId, channel } = auth.context;
  const { id } = await context.params;

  try {
    const task = await getTaskDetailForUser(userId, id);
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "tasks.get",
      resourceType: "task",
      resourceId: task.id,
      requestId,
      channel,
      status: "success",
      summary: `Retrieved task "${task.title}"`,
    }).catch(() => {});

    return NextResponse.json({ task }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const status = err instanceof TaskServiceError ? err.status : 500;
    const code = err instanceof TaskServiceError ? err.code : "internal_error";
    const message = err instanceof TaskServiceError ? err.message : "Failed to get task.";

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "tasks.get",
      resourceType: "task",
      resourceId: id,
      requestId,
      channel,
      status: status === 404 ? "denied" : "error",
      summary: `Task retrieval failed (${code})`,
    }).catch(() => {});

    return NextResponse.json({ error: message, code }, { status });
  }
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await verifyAyoRequest(req, "tasks:write");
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

  const parsed = UpdateTaskBodySchema.safeParse(jsonBody);
  if (!parsed.success) {
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "tasks.update",
      resourceType: "task",
      resourceId: id,
      requestId,
      channel,
      status: "error",
      summary: "Rejected invalid task update payload",
    }).catch(() => {});
    return NextResponse.json(
      {
        error: "Invalid task update payload",
        code: "validation_error",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  try {
    const task = await updateTaskForUser(userId, id, parsed.data);
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "tasks.update",
      resourceType: "task",
      resourceId: task.id,
      requestId,
      channel,
      status: "success",
      summary: `Updated task "${task.title}" (${Object.keys(parsed.data).join(", ")})`,
    }).catch(() => {});

    return NextResponse.json({ task }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const status = err instanceof TaskServiceError ? err.status : 500;
    const code = err instanceof TaskServiceError ? err.code : "internal_error";
    const message = err instanceof TaskServiceError ? err.message : "Failed to update task.";

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "tasks.update",
      resourceType: "task",
      resourceId: id,
      requestId,
      channel,
      status: status === 404 ? "denied" : "error",
      summary: `Task update failed (${code})`,
    }).catch(() => {});

    return NextResponse.json({ error: message, code }, { status });
  }
}

