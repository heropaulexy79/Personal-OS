import { NextResponse } from "next/server";
import { z } from "zod";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { recordActivityLog } from "@/server/services/audit-service";
import { getExecutiveSummaryForUser } from "@/server/services/executive-service";

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const SummaryQuerySchema = z
  .object({
    period: z.enum(["today", "7d", "30d", "custom"]).optional().default("7d"),
    from: z.string().regex(DATE_REGEX, "from must be YYYY-MM-DD").optional(),
    to: z.string().regex(DATE_REGEX, "to must be YYYY-MM-DD").optional(),
  })
  .strict()
  .refine(
    (d) => d.period !== "custom" || (Boolean(d.from) && Boolean(d.to) && d.from! <= d.to!),
    {
      message: "custom period requires valid from and to dates (from <= to)",
    }
  );

export async function GET(req: Request) {
  const auth = await verifyAyoRequest(req, "analytics:read");
  if (!auth.ok) return ayoAuthErrorResponse(auth);

  const { userId, requestId, channel } = auth.context;
  const url = new URL(req.url);
  const rawQuery: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    if (v.trim() !== "") rawQuery[k] = v.trim();
  });

  const parsed = SummaryQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "executive.summary",
      resourceType: "analytics",
      requestId,
      channel,
      status: "error",
      summary: "Rejected invalid executive summary query parameters",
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
    const summary = await getExecutiveSummaryForUser(userId, parsed.data);

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "executive.summary",
      resourceType: "analytics",
      requestId,
      channel,
      status: "success",
      summary: `Generated executive summary (period=${parsed.data.period}, ${summary.period.startDate}..${summary.period.endDate})`,
    }).catch(() => {});

    return NextResponse.json(summary, { headers: { "Cache-Control": "no-store" } });
  } catch {
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "executive.summary",
      resourceType: "analytics",
      requestId,
      channel,
      status: "error",
      summary: "Failed to compute executive summary",
    }).catch(() => {});

    return NextResponse.json(
      { error: "Failed to generate executive summary", code: "internal_error" },
      { status: 500 }
    );
  }
}

