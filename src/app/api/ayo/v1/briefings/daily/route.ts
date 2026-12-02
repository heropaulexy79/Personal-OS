import { NextResponse } from "next/server";
import { z } from "zod";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { recordActivityLog } from "@/server/services/audit-service";
import {
  generateAndStoreDailyBriefing,
  getDailyBriefingForUser,
} from "@/server/services/briefing-service";

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const GetBriefingQuerySchema = z
  .object({
    date: z.string().regex(DATE_REGEX, "date must be YYYY-MM-DD").optional(),
  })
  .strict();

const PostBriefingBodySchema = z
  .object({
    date: z.string().regex(DATE_REGEX, "date must be YYYY-MM-DD").optional(),
    customSummary: z.string().max(2000).optional(),
    deliveredVia: z.array(z.enum(["telegram", "whatsapp", "web"])).max(3).optional(),
    idempotencyKey: z.string().min(8).max(128).optional(),
  })
  .strict();

export async function GET(req: Request) {
  const auth = await verifyAyoRequest(req, "briefings:read");
  if (!auth.ok) return ayoAuthErrorResponse(auth);

  const { userId, requestId, channel } = auth.context;
  const url = new URL(req.url);
  const rawQuery: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    if (v.trim() !== "") rawQuery[k] = v.trim();
  });

  const parsed = GetBriefingQuerySchema.safeParse(rawQuery);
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
    const result = await getDailyBriefingForUser(userId, parsed.data.date);
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "briefings.daily.get",
      resourceType: "dailyPlan",
      resourceId: `plan_${userId}_${result.date}`,
      requestId,
      channel,
      status: "success",
      summary: `Retrieved daily briefing for ${result.date} (found=${Boolean(result.briefing)})`,
    }).catch(() => {});

    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "briefings.daily.get",
      resourceType: "dailyPlan",
      requestId,
      channel,
      status: "error",
      summary: "Failed to retrieve daily briefing",
    }).catch(() => {});
    return NextResponse.json(
      { error: "Failed to retrieve daily briefing", code: "internal_error" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  const auth = await verifyAyoRequest(req, "briefings:write");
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

  const parsed = PostBriefingBodySchema.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid daily briefing payload",
        code: "validation_error",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  const headerIdem = req.headers.get("idempotency-key")?.trim();
  const idempotencyKey = headerIdem || parsed.data.idempotencyKey;

  try {
    const result = await generateAndStoreDailyBriefing(userId, {
      date: parsed.data.date,
      customSummary: parsed.data.customSummary,
      deliveredVia: parsed.data.deliveredVia,
      idempotencyKey,
      generatedBy: "ayo",
    });

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "briefings.daily.generate",
      resourceType: "dailyPlan",
      resourceId: result.planId,
      requestId,
      channel,
      status: "success",
      summary: result.idempotentReplay
        ? `Idempotent replay for daily briefing ${result.briefing.date}`
        : `Generated daily executive briefing for ${result.briefing.date}`,
    }).catch(() => {});

    return NextResponse.json(
      {
        briefing: result.briefing,
        planId: result.planId,
        idempotentReplay: result.idempotentReplay,
      },
      {
        status: result.idempotentReplay ? 200 : 201,
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch {
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "briefings.daily.generate",
      resourceType: "dailyPlan",
      requestId,
      channel,
      status: "error",
      summary: "Failed to generate daily briefing",
    }).catch(() => {});
    return NextResponse.json(
      { error: "Failed to generate daily briefing", code: "internal_error" },
      { status: 500 }
    );
  }
}

