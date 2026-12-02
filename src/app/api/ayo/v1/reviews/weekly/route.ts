import { NextResponse } from "next/server";
import { z } from "zod";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { recordActivityLog } from "@/server/services/audit-service";
import {
  generateAndStoreWeeklyReview,
  getWeeklyReviewsForUser,
  WeeklyReviewServiceError,
} from "@/server/services/weekly-review-service";

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const GetWeeklyQuerySchema = z
  .object({
    weekEnd: z.string().regex(DATE_REGEX, "weekEnd must be YYYY-MM-DD").optional(),
    limit: z.coerce.number().int().min(1).max(52).optional().default(12),
  })
  .strict();

const PostWeeklyBodySchema = z
  .object({
    weekEnd: z.string().regex(DATE_REGEX, "weekEnd must be YYYY-MM-DD").optional(),
    summary: z.string().max(3000).optional(),
    accomplishments: z.array(z.string().min(1).max(300)).max(20).optional(),
    areasNeedingAttention: z.array(z.string().min(1).max(300)).max(20).optional(),
    nextWeekAdjustments: z.array(z.string().min(1).max(300)).max(20).optional(),
    accountabilityNotes: z.string().max(2000).optional(),
    forceOverwrite: z.boolean().optional().default(false),
  })
  .strict();

export async function GET(req: Request) {
  const auth = await verifyAyoRequest(req, "reviews:read");
  if (!auth.ok) return ayoAuthErrorResponse(auth);

  const { userId, requestId, channel } = auth.context;
  const url = new URL(req.url);
  const rawQuery: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    if (v.trim() !== "") rawQuery[k] = v.trim();
  });

  const parsed = GetWeeklyQuerySchema.safeParse(rawQuery);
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
    const result = await getWeeklyReviewsForUser(userId, parsed.data);
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "reviews.weekly.list",
      resourceType: "weeklyReview",
      requestId,
      channel,
      status: "success",
      summary: `Retrieved ${result.reviews.length} weekly review(s)`,
    }).catch(() => {});

    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "reviews.weekly.list",
      resourceType: "weeklyReview",
      requestId,
      channel,
      status: "error",
      summary: "Failed to retrieve weekly reviews",
    }).catch(() => {});
    return NextResponse.json(
      { error: "Failed to retrieve weekly reviews", code: "internal_error" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  const auth = await verifyAyoRequest(req, "reviews:write");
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

  const parsed = PostWeeklyBodySchema.safeParse(jsonBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid weekly review payload",
        code: "validation_error",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  try {
    const result = await generateAndStoreWeeklyReview(userId, {
      ...parsed.data,
      generatedBy: "ayo",
    });

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "reviews.weekly.generate",
      resourceType: "weeklyReview",
      resourceId: result.review.id,
      requestId,
      channel,
      status: "success",
      summary: `Stored weekly executive review (${result.review.weekStart}..${result.review.weekEnd})`,
    }).catch(() => {});

    return NextResponse.json(
      { review: result.review, created: result.created },
      { status: result.created ? 201 : 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const status = err instanceof WeeklyReviewServiceError ? err.status : 500;
    const code = err instanceof WeeklyReviewServiceError ? err.code : "internal_error";
    const message =
      err instanceof WeeklyReviewServiceError
        ? err.message
        : "Failed to generate weekly review.";

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "reviews.weekly.generate",
      resourceType: "weeklyReview",
      requestId,
      channel,
      status: status === 409 ? "denied" : "error",
      summary: `Weekly review generation blocked/failed (${code})`,
    }).catch(() => {});

    return NextResponse.json({ error: message, code }, { status });
  }
}

