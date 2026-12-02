import { NextResponse } from "next/server";
import { z } from "zod";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { recordActivityLog } from "@/server/services/audit-service";
import { listAuthorizedNotesForUser } from "@/server/services/notes-service";

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const ListNotesQuerySchema = z
  .object({
    type: z
      .enum(["daily_reflection", "weekly_review", "freeform", "lesson", "idea"])
      .optional(),
    tag: z.string().min(1).max(60).optional(),
    from: z.string().regex(DATE_REGEX, "from must be YYYY-MM-DD").optional(),
    to: z.string().regex(DATE_REGEX, "to must be YYYY-MM-DD").optional(),
    limit: z.coerce.number().int().min(1).max(50).optional().default(20),
    offset: z.coerce.number().int().min(0).max(5000).optional().default(0),
  })
  .strict()
  .refine((d) => !d.from || !d.to || d.from <= d.to, {
    message: "from date must be on or before to date",
  });

export async function GET(req: Request) {
  const auth = await verifyAyoRequest(req, "notes:read_authorized");
  if (!auth.ok) return ayoAuthErrorResponse(auth);

  const { userId, requestId, channel } = auth.context;
  const url = new URL(req.url);
  const rawQuery: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    if (v.trim() !== "") rawQuery[k] = v.trim();
  });

  const parsed = ListNotesQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "notes.list_authorized",
      resourceType: "journalEntry",
      requestId,
      channel,
      status: "error",
      summary: "Rejected invalid authorised notes query parameters",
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
    const result = await listAuthorizedNotesForUser(userId, parsed.data);

    // Log count and filter metadata only — NEVER log journal note content
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "notes.list_authorized",
      resourceType: "journalEntry",
      requestId,
      channel,
      status: "success",
      summary: `Retrieved ${result.notes.length} authorised journal note(s) (offset=${result.offset}, limit=${result.limit})`,
    }).catch(() => {});

    return NextResponse.json(
      {
        notes: result.notes,
        meta: {
          returned: result.notes.length,
          totalMatched: result.totalMatched,
          limit: result.limit,
          offset: result.offset,
          hasMore: result.hasMore,
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "notes.list_authorized",
      resourceType: "journalEntry",
      requestId,
      channel,
      status: "error",
      summary: "Failed to retrieve authorised journal notes",
    }).catch(() => {});

    return NextResponse.json(
      { error: "Failed to retrieve authorised notes", code: "internal_error" },
      { status: 500 }
    );
  }
}

