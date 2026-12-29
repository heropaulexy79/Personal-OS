import { NextResponse } from "next/server";
import { agencyErrorResponse, requireOwnerAgencyRequest } from "@/server/services/agency-errors";
import { getAgencyInvoiceById } from "@/server/services/agency-invoice-service";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireOwnerAgencyRequest(req);
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  try {
    const invoice = await getAgencyInvoiceById(auth.user.uid, id);
    if (!invoice) {
      return NextResponse.json({ error: "Invoice not found.", code: "invoice_not_found" }, { status: 404 });
    }
    return NextResponse.json({ invoice }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return agencyErrorResponse(err, "Failed to load invoice.");
  }
}

