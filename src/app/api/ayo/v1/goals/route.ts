import { NextResponse } from "next/server";
import { z } from "zod";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { recordActivityLog } from "@/server/services/audit-service";
import { listGoalsForUser } from "@/server/services/goal-service";

const ListGoalsQuerySchema = z.object({
  status: z.enum(["active", "completed", "paused", "archived"]).optional(),
  category: z.string().min(1).max(80).optional(),
  includeTasks: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v !== "false"),
});

export async function GET(req: Request) {
  const auth = await verifyAyoRequest(req, "goals:read");
  if (!auth.ok) return ayoAuthErrorResponse(auth);

  const { userId, requestId, channel } = auth.context;
  const url = new URL(req.url);
  const rawQuery: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    if (v.trim() !== "") rawQuery[k] = v.trim();
  });

  const parsed = ListGoalsQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "goals.list",
      resourceType: "goal",
      requestId,
      channel,
      status: "error",
      summary: "Rejected invalid goals query parameters",
    }).catch(() => {});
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
    const result = await listGoalsForUser(userId, parsed.data);
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "goals.list",
      resourceType: "goal",
      requestId,
      channel,
      status: "success",
      summary: `Retrieved ${result.goals.length} goals and ${result.unlinkedProjects.length} unlinked projects`,
    }).catch(() => {});

    return NextResponse.json(
      {
        goals: result.goals,
        unlinkedProjects: result.unlinkedProjects,
        meta: {
          count: result.goals.length,
          includeTasks: parsed.data.includeTasks,
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "goals.list",
      resourceType: "goal",
      requestId,
      channel,
      status: "error",
      summary: "Failed to retrieve goals",
    }).catch(() => {});
    return NextResponse.json(
      { error: "Failed to retrieve goals", code: "internal_error" },
      { status: 500 }
    );
  }
}

