import { db, productVariantsEnabled } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { writeAuditLog } from "@/lib/company";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  const guard = await requireUser(["admin"]);
  if (!guard.user) return guard.response;
  const { id } = await context.params;
  const body: unknown = await request.json().catch(() => null);
  const values = body && typeof body === "object"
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
  const approval = db.prepare(`
    SELECT r.id, r.company_id, r.product_id, r.change_json, r.status, c.verification_status, c.is_active
    FROM product_change_requests r JOIN companies c ON c.id = r.company_id
    WHERE r.id = ?
  `).get(id) as {
    id: string; company_id: string; product_id: string; change_json: string;
    status: string; verification_status: string; is_active: number;
  } | undefined;
  if (!approval) return Response.json({ error: "طلب الموافقة غير موجود." }, { status: 404 });
  if (approval.status !== "pending") return Response.json({ error: "تمت معالجة هذا الطلب مسبقاً." }, { status: 409 });

  let changes: unknown;
  try {
    changes = JSON.parse(approval.change_json);
  } catch {
    return Response.json({ error: "بيانات طلب التغيير تالفة." }, { status: 409 });
  }
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
    return Response.json({ error: "بيانات طلب التغيير غير صالحة." }, { status: 409 });
  }
  const requested = changes as {
    price?: unknown;
    discount?: unknown;
    status?: unknown;
    action?: unknown;
    variantPrices?: unknown;
  };
  const variantPrices = requested.variantPrices;
  if (
    (requested.price !== undefined && (typeof requested.price !== "number" || !Number.isFinite(requested.price) || requested.price < 0)) ||
    (requested.discount !== undefined && (typeof requested.discount !== "number" || requested.discount < 0 || requested.discount > 100)) ||
    (requested.status !== undefined && !["draft", "published", "hidden"].includes(String(requested.status))) ||
    (requested.action !== undefined && requested.action !== "delete") ||
    (variantPrices !== undefined && (!Array.isArray(variantPrices) || variantPrices.length > 120 || variantPrices.some((entry) => {
      if (!entry || typeof entry !== "object") return true;
      const value = entry as { variantId?: unknown; priceOverride?: unknown };
      return typeof value.variantId !== "string" || value.variantId.length > 100 ||
        (value.priceOverride !== null && (typeof value.priceOverride !== "number" || !Number.isFinite(value.priceOverride) || value.priceOverride < 0));
    })))
  ) {
    return Response.json({ error: "طلب التغيير يحتوي حقولاً غير مدعومة." }, { status: 409 });
  }
  if (decision === "approved" && requested.status === "published" &&
      (approval.verification_status !== "verified" || approval.is_active !== 1)) {
    return Response.json({ error: "لا يمكن نشر منتج شركة غير موثقة أو موقوفة." }, { status: 409 });
  }

  try {
    db.transaction(() => {
    if (decision === "approved") {
      const current = db.prepare("SELECT price, discount, status FROM products WHERE id = ? AND company_id = ?")
        .get(approval.product_id, approval.company_id) as { price: number; discount: number; status: string } | undefined;
      if (!current) throw new Error("PRODUCT_NOT_FOUND");
      db.prepare(`
        UPDATE products SET price = ?, discount = ?, status = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND company_id = ?
      `).run(
        requested.price ?? current.price,
        requested.discount ?? current.discount,
        requested.action === "delete" ? "hidden" : requested.status ?? current.status,
        approval.product_id,
        approval.company_id,
      );
      if (Array.isArray(variantPrices) && productVariantsEnabled) {
        for (const entry of variantPrices as Array<{ variantId: string; priceOverride: number | null }>) {
          const result = db.prepare(`
            UPDATE product_variants SET price_override = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND product_id = ? AND active = 1
          `).run(entry.priceOverride, entry.variantId, approval.product_id);
          if (result.changes !== 1) throw new Error("VARIANT_NOT_FOUND");
        }
      }
    }
    db.prepare(`
      UPDATE product_change_requests SET status = ?, review_reason = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'pending'
    `).run(decision, decision === "rejected" ? reason : "", guard.user!.id, id);
    writeAuditLog({
      companyId: approval.company_id,
      actorId: guard.user!.id,
      actorRole: "platform_admin",
      action: decision === "approved" ? "product.change.approved" : "product.change.rejected",
      entityType: "product",
      entityId: approval.product_id,
      changes: { approvalId: id, decision },
    });
    })();
  } catch (error) {
    if (error instanceof Error && error.message === "VARIANT_NOT_FOUND") {
      return Response.json({ error: "إحدى تركيبات السعر لم تعد موجودة." }, { status: 409 });
    }
    if (error instanceof Error && error.message === "PRODUCT_NOT_FOUND") {
      return Response.json({ error: "المنتج المطلوب لم يعد موجوداً." }, { status: 404 });
    }
    throw error;
  }
  return Response.json({ ok: true, decision });
}
