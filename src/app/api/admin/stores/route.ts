import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { writeAuditLog } from "@/lib/company";

export async function GET() {
  const guard = await requireUser(["admin"]);
  if (!guard.user) return guard.response;
  const stores = db.prepare(`
    SELECT p.id,p.owner_user_id AS ownerUserId,p.company_id AS companyId,p.store_name AS storeName,
      p.store_slug AS storeSlug,p.status,p.review_reason AS reviewReason,p.reviewed_at AS reviewedAt,
      u.name AS ownerName,u.email AS ownerEmail,p.created_at AS createdAt,
      (SELECT COUNT(*) FROM products pr WHERE pr.seller_id=p.owner_user_id OR pr.company_id=p.company_id) AS productCount
    FROM seller_store_profiles p JOIN users u ON u.id=p.owner_user_id
    ORDER BY p.created_at DESC
  `).all();
  const rules=db.prepare(`
    SELECT r.id,r.store_profile_id AS storeProfileId,p.store_name AS storeName,
      r.category_id AS categoryId,r.commission_percent AS commissionPercent,
      r.is_active AS active,r.created_at AS createdAt
    FROM store_commission_rules r
    LEFT JOIN seller_store_profiles p ON p.id=r.store_profile_id
    ORDER BY r.created_at DESC
  `).all();
  const ledger=db.prepare(`
    SELECT l.id,l.store_profile_id AS storeProfileId,p.store_name AS storeName,
      l.order_id AS orderId,l.gross_amount AS grossAmount,l.commission_amount AS commissionAmount,
      l.net_amount AS netAmount,l.status,l.settled_at AS settledAt,l.created_at AS createdAt
    FROM commission_ledger l JOIN seller_store_profiles p ON p.id=l.store_profile_id
    ORDER BY l.created_at DESC
  `).all();
  const inventoryMovements = db.prepare(`
    SELECT m.id,m.product_id AS productId,m.variant_id AS variantId,m.movement_type AS movementType,
      m.quantity_delta AS quantityDelta,m.stock_before AS stockBefore,m.stock_after AS stockAfter,
      m.reference_id AS referenceId,m.created_at AS createdAt,
      p.name AS productName,c.trading_name AS companyName
    FROM inventory_movements m
    LEFT JOIN products p ON p.id=m.product_id
    LEFT JOIN companies c ON c.id=p.company_id
    ORDER BY m.created_at DESC
    LIMIT 200
  `).all();
  return Response.json({ stores,rules,ledger,inventoryMovements });
}

export async function PATCH(request: Request) {
  const guard = await requireUser(["admin"]);
  if (!guard.user) return guard.response;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return Response.json({ error: "بيانات القرار غير صالحة." }, { status: 400 });
  const values = body as { id?: unknown; status?: unknown; reason?: unknown };
  if (typeof values.id !== "string" || !["active","suspended","rejected","pending"].includes(String(values.status))) {
    return Response.json({ error: "اختر المتجر والحالة المطلوبة." }, { status: 400 });
  }
  const status = values.status as "active"|"suspended"|"rejected"|"pending";
  const reason = typeof values.reason === "string" ? values.reason.trim() : "";
  if ((status === "suspended" || status === "rejected") && (reason.length < 3 || reason.length > 500)) {
    return Response.json({ error: "أدخل سبباً واضحاً للإيقاف أو الرفض." }, { status: 400 });
  }
  const store = db.prepare("SELECT id,owner_user_id FROM seller_store_profiles WHERE id=?").get(values.id) as
    | { id: string; owner_user_id: string } | undefined;
  if (!store) return Response.json({ error: "المتجر غير موجود." }, { status: 404 });
  db.transaction(() => {
    db.prepare(`
      UPDATE seller_store_profiles SET status=?,review_reason=?,reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP,
        updated_at=CURRENT_TIMESTAMP WHERE id=?
    `).run(status,status=== "active" ? "" : reason,guard.user!.id,values.id);
    if (status === "suspended" || status === "rejected") {
      db.prepare("UPDATE users SET seller_status=? WHERE id=?").run(status === "rejected" ? "rejected" : "pending",store.owner_user_id);
    }
    writeAuditLog({
      companyId: null,
      actorId: guard.user!.id,
      actorRole: "platform_admin",
      action: `store.${status}`,
      entityType: "store_profile",
      entityId: store.id,
      changes: { status, reason },
    });
  })();
  return Response.json({ ok: true });
}
