import { db, variantPriceRequestsEnabled } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { writeAuditLog } from "@/lib/company";
import { decideVariantPriceRequest } from "@/lib/variant-price-requests";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  const guard = await requireUser(["admin"]);
  if (!guard.user) return guard.response;
  if (!variantPriceRequestsEnabled) {
    return Response.json({ error: "يلزم تطبيق ترحيل الكتالوج على قاعدة اختبار منفصلة أولاً." }, { status: 503 });
  }
  const body: unknown = await request.json().catch(() => null);
  const values = body && typeof body === "object" && !Array.isArray(body)
    ? body as { decision?: unknown; reason?: unknown }
    : {};
  if (values.decision !== "approved" && values.decision !== "rejected") {
    return Response.json({ error: "اختر الموافقة أو الرفض." }, { status: 400 });
  }
  const decision: "approved" | "rejected" = values.decision;
  const reason = typeof values.reason === "string" ? values.reason.trim() : "";
  if (decision === "rejected" && (reason.length < 3 || reason.length > 500)) {
    return Response.json({ error: "أدخل سبباً واضحاً للرفض (3 إلى 500 حرف)." }, { status: 400 });
  }
  const { id } = await context.params;
  try {
    const review = db.transaction(() => {
      const result = decideVariantPriceRequest(db, {
        requestId: id,
        decision,
        adminId: guard.user!.id,
        adminName: guard.user!.name,
        reason,
      });
      writeAuditLog({
        companyId: result.companyId ?? undefined,
        actorId: guard.user!.id,
        actorRole: "platform_admin",
        action: `variant.price.${decision}`,
        entityType: "variant_price_request",
        entityId: id,
        changes: { productId: result.productId, variantId: result.variantId, oldPrice: result.oldPrice, newPrice: result.newPrice },
      });
      return result;
    }).immediate();
    return Response.json({ ok: true, review });
  } catch (error) {
    if (error instanceof Error && error.message === "PRICE_REQUEST_NOT_FOUND") {
      return Response.json({ error: "طلب تغيير السعر غير موجود." }, { status: 404 });
    }
    if (error instanceof Error && error.message === "PRICE_REQUEST_ALREADY_REVIEWED") {
      return Response.json({ error: "تمت معالجة هذا الطلب مسبقاً." }, { status: 409 });
    }
    if (error instanceof Error && error.message === "PRICE_REQUEST_STALE") {
      return Response.json({ error: "تغير السعر الأساسي أو سعر التركيبة بعد تقديم الطلب؛ راجع القيمة الحالية قبل الموافقة." }, { status: 409 });
    }
    if (error instanceof Error && error.message === "VARIANT_NOT_FOUND") {
      return Response.json({ error: "التركيبة لم تعد متاحة." }, { status: 409 });
    }
    throw error;
  }
}
