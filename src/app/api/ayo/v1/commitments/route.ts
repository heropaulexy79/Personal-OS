import { NextResponse } from "next/server";
import { z } from "zod";
import { ayoAuthErrorResponse, verifyAyoRequest } from "@/server/auth/verify-ayo";
import { recordActivityLog } from "@/server/services/audit-service";
import {
  CommitmentServiceError,
  createCommitmentForUser,
  listCommitmentsForUser,
} from "@/server/services/commitment-service";

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const ListCommitmentsQuerySchema = z
  .object({
    status: z.enum(["open", "kept", "renegotiated", "missed", "cancelled"]).optional(),
    dueBefore: z.string().regex(DATE_REGEX, "dueBefore must be YYYY-MM-DD").optional(),
    dueAfter: z.string().regex(DATE_REGEX, "dueAfter must be YYYY-MM-DD").optional(),
    promisedTo: z.string().min(1).max(120).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional().default(50),
    offset: z.coerce.number().int().min(0).max(5000).optional().default(0),
  })
  .strict();

const CreateCommitmentBodySchema = z
  .object({
    title: z.string().min(1, "Commitment title is required").max(240),
    description: z.string().max(2000).optional(),
    promisedTo: z.string().min(1, "promisedTo is required").max(120),
    channel: z.enum(["telegram", "whatsapp", "meeting", "email", "web"]).optional(),
    dueDate: z.string().regex(DATE_REGEX, "dueDate must be YYYY-MM-DD").optional(),
    status: z
      .enum(["open", "kept", "renegotiated", "missed", "cancelled"])
      .optional()
      .default("open"),
    linkedTaskId: z.string().min(1).max(128).optional(),
    linkedGoalId: z.string().min(1).max(128).optional(),
    idempotencyKey: z.string().min(8).max(128).optional(),
  })
  .strict();

export async function GET(req: Request) {
  const auth = await verifyAyoRequest(req, "commitments:read");
  if (!auth.ok) return ayoAuthErrorResponse(auth);

  const { userId, requestId, channel } = auth.context;
  const url = new URL(req.url);
  const rawQuery: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    if (v.trim() !== "") rawQuery[k] = v.trim();
  });

  const parsed = ListCommitmentsQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "commitments.list",
      resourceType: "commitment",
      requestId,
      channel,
      status: "error",
      summary: "Rejected invalid commitments query parameters",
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
    const result = await listCommitmentsForUser(userId, parsed.data);
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "commitments.list",
      resourceType: "commitment",
      requestId,
      channel,
      status: "success",
      summary: `Listed ${result.commitments.length} commitment(s)`,
    }).catch(() => {});

    return NextResponse.json(
      {
        commitments: result.commitments,
        meta: {
          today: result.today,
          timezone: result.timezone,
          returned: result.commitments.length,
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
      action: "commitments.list",
      resourceType: "commitment",
      requestId,
      channel,
      status: "error",
      summary: "Failed to list commitments",
    }).catch(() => {});

    return NextResponse.json(
      { error: "Failed to list commitments", code: "internal_error" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  const auth = await verifyAyoRequest(req, "commitments:write");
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

  const parsed = CreateCommitmentBodySchema.safeParse(jsonBody);
  if (!parsed.success) {
    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "commitments.create",
      resourceType: "commitment",
      requestId,
      channel,
      status: "error",
      summary: "Rejected invalid commitment creation payload",
    }).catch(() => {});

    return NextResponse.json(
      {
        error: "Invalid commitment payload",
        code: "validation_error",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  const headerIdem = req.headers.get("idempotency-key")?.trim();
  const idempotencyKey = headerIdem || parsed.data.idempotencyKey;

  try {
    const { commitment, created } = await createCommitmentForUser(
      userId,
      {
        ...parsed.data,
        channel:
          parsed.data.channel ||
          (channel === "telegram" || channel === "whatsapp" ? channel : undefined),
      },
      { idempotencyKey }
    );

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "commitments.create",
      resourceType: "commitment",
      resourceId: commitment.id,
      requestId,
      channel,
      status: "success",
      summary: created
        ? `Recorded commitment "${commitment.title}" for ${commitment.promisedTo}`
        : `Idempotent replay returned existing commitment "${commitment.title}"`,
    }).catch(() => {});

    return NextResponse.json(
      { commitment, created, idempotentReplay: !created },
      { status: created ? 201 : 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const status = err instanceof CommitmentServiceError ? err.status : 500;
    const code = err instanceof CommitmentServiceError ? err.code : "internal_error";
    const message =
      err instanceof CommitmentServiceError
        ? err.message
        : "Failed to record commitment.";

    await recordActivityLog({
      userId,
      actor: "ayo",
      action: "commitments.create",
      resourceType: "commitment",
      requestId,
      channel,
      status: "error",
      summary: `Failed to record commitment (${code})`,
    }).catch(() => {});

    return NextResponse.json({ error: message, code }, { status });
  }
}

