import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { ensureNovaInvoice } from "@/lib/invoice";

type RouteContext = { params: Promise<{ orderId: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const guard = await requireUser(["customer"]);
  if (!guard.user) return guard.response;
  const { orderId } = await context.params;
  if (!orderId || orderId.length > 100) {
    return Response.json({ error: "رقم الطلب غير صالح." }, { status: 400 });
  }
  const invoice = ensureNovaInvoice(db, orderId, guard.user.id);
  if (!invoice) return Response.json({ error: "الطلب غير موجود." }, { status: 404 });
  return Response.json({ invoice }, { headers: { "Cache-Control": "private, no-store" } });
}
