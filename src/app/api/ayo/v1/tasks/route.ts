import { NextResponse } from "next/server";
import { z } from "zod";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { recordActivityLog } from "@/server/services/audit-service";
import {
  createTaskForUser,
  listTasksForUser,
  TaskServiceError,
} from "@/server/services/task-service";

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const ListTasksQuerySchema = z.object({
  view: z.enum(["today", "overdue", "upcoming", "all"]).optional().default("all"),
  status: z.enum(["todo", "in_progress", "done", "deferred"]).optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  goalId: z.string().min(1).max(128).optional(),
  category: z.string().min(1).max(80).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

const SubtaskSchema = z.object({
  id: z.string().min(1).max(80).optional(),
  title: z.string().min(1).max(200),
  completed: z.boolean().optional().default(false),
});

const CreateTaskBodySchema = z
  .object({
    title: z.string().min(1, "Task title is required").max(240),
    description: z.string().max(4000).optional(),
    notes: z.string().max(4000).optional(),
    priority: z.enum(["low", "medium", "high", "urgent"]).optional().default("medium"),
    status: z.enum(["todo", "in_progress", "done", "deferred"]).optional().default("todo"),
    dueDate: z.string().regex(DATE_REGEX, "dueDate must be YYYY-MM-DD").optional(),
    scheduledDate: z
      .string()
      .regex(DATE_REGEX, "scheduledDate must be YYYY-MM-DD")
      .optional(),
    estimatedMinutes: z.number().int().min(1).max(1440).optional().default(30),
    category: z.string().min(1).max(80).optional().default("Personal Development"),
    goalId: z.string().min(1).max(128).optional(),
    projectId: z.string().min(1).max(128).optional(),
    recurrence: z
      .enum(["none", "daily", "weekdays", "weekly", "monthly"])
      .optional()
      .default("none"),
    subtasks: z.array(SubtaskSchema).max(50).optional().default([]),
    whyItMatters: z.string().max(500).optional(),
    isTopPriority: z.boolean().optional(),
    idempotencyKey: z.string().min(8).max(128).optional(),
  })
  .strict();

export async function GET(req: Request) {
  const auth = await verifyAyoRequest(req, "tasks:read");
  if (!auth.ok) {
    return ayoAuthErrorResponse(auth);
  }

  const { userId, requestId, channel } = auth.context;
  const url = new URL(req.url);
  const rawQuery: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    if (v.trim() !== "") rawQuery[k] = v.trim();
  });

  const parsedQuery = ListTasksQuerySchema.safeParse(rawQuery);
  if (!parsedQuery.success) {
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "tasks.list",
      resourceType: "task",
      requestId,
      channel,
      status: "error",
      summary: "Rejected invalid tasks query parameters",
    }).catch(() => {});
    return NextResponse.json(
      {
        error: "Invalid query parameters",
        code: "validation_error",
        details: parsedQuery.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  try {
    const result = await listTasksForUser(userId, parsedQuery.data);
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "tasks.list",
      resourceType: "task",
      requestId,
      channel,
      status: "success",
      summary: `Listed ${result.tasks.length} tasks (view=${parsedQuery.data.view})`,
    }).catch(() => {});

    return NextResponse.json(
      {
        tasks: result.tasks,
        meta: {
          view: parsedQuery.data.view,
          today: result.today,
          timezone: result.timezone,
          returned: result.tasks.length,
          totalMatched: result.totalMatched,
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const status = err instanceof TaskServiceError ? err.status : 500;
    const code = err instanceof TaskServiceError ? err.code : "internal_error";
    const message =
      err instanceof TaskServiceError ? err.message : "Failed to list tasks.";

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "tasks.list",
      resourceType: "task",
      requestId,
      channel,
      status: "error",
      summary: `Failed to list tasks (${code})`,
    }).catch(() => {});

    return NextResponse.json({ error: message, code }, { status });
  }
}

export async function POST(req: Request) {
  const auth = await verifyAyoRequest(req, "tasks:write");
  if (!auth.ok) {
    return ayoAuthErrorResponse(auth);
  }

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

  const parsed = CreateTaskBodySchema.safeParse(jsonBody);
  if (!parsed.success) {
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "tasks.create",
      resourceType: "task",
      requestId,
      channel,
      status: "error",
      summary: "Rejected invalid task creation payload",
    }).catch(() => {});
    return NextResponse.json(
      {
        error: "Invalid task payload",
        code: "validation_error",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  const headerIdemKey = req.headers.get("idempotency-key")?.trim();
  const idempotencyKey = headerIdemKey || parsed.data.idempotencyKey;

  try {
    const { task, created } = await createTaskForUser(
      userId,
      {
        ...parsed.data,
        subtasks: parsed.data.subtasks.map((s) => ({
          id: s.id || "",
          title: s.title,
          completed: s.completed,
        })),
      },
      { idempotencyKey }
    );

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "tasks.create",
      resourceType: "task",
      resourceId: task.id,
      requestId,
      channel,
      status: "success",
      summary: created
        ? `Created task "${task.title}"`
        : `Idempotent replay returned existing task "${task.title}"`,
    }).catch(() => {});

    return NextResponse.json(
      { task, created, idempotentReplay: !created },
      { status: created ? 201 : 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const status = err instanceof TaskServiceError ? err.status : 500;
    const code = err instanceof TaskServiceError ? err.code : "internal_error";
    const message =
      err instanceof TaskServiceError ? err.message : "Failed to create task.";

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "tasks.create",
      resourceType: "task",
      requestId,
      channel,
      status: "error",
      summary: `Failed to create task (${code})`,
    }).catch(() => {});

    return NextResponse.json({ error: message, code }, { status });
  }
}

