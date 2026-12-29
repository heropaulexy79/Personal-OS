import { NextResponse } from "next/server";
import { z } from "zod";
import { agencyErrorResponse, requireOwnerAgencyRequest } from "@/server/services/agency-errors";
import { listAgencyExecutionsForUser } from "@/server/services/agency-execution-service";

const ListQuerySchema = z
  .object({
    status: z
      .enum([
        "pending_execution",
        "executing",
        "succeeded",
        "failed_retryable",
        "failed_terminal",
        "unknown_outcome",
        "cancelled",
      ])
      .optional(),
    opportunityId: z.string().min(1).max(128).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional().default(50),
  })
  .strict();

export async function GET(req: Request) {
  const auth = await requireOwnerAgencyRequest(req);
  if (!auth.ok) return auth.response;

  const url = new URL(req.url);
  const rawQuery: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    if (v.trim() !== "") rawQuery[k] = v.trim();
  });

  const parsed = ListQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid query parameters", code: "validation_error", details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  try {
    const res = await listAgencyExecutionsForUser(auth.user.uid, parsed.data);
    return NextResponse.json(res, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to list executions.");
  }
}

