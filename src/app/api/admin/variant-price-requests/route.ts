import { db, variantPriceRequestsEnabled } from "@/lib/db";
import { requireUser } from "@/lib/auth";

export async function GET(request: Request) {
  const guard = await requireUser(["admin"]);
  if (!guard.user) return guard.response;
  if (!variantPriceRequestsEnabled) {
    return Response.json({ error: "يلزم تطبيق ترحيل الكتالوج على قاعدة اختبار منفصلة أولاً." }, { status: 503 });
  }
  const url = new URL(request.url);
  const status = url.searchParams.get("status") ?? "all";
  if (!["all", "pending", "approved", "rejected"].includes(status)) {
    return Response.json({ error: "حالة الطلب غير صالحة." }, { status: 400 });
  }
  const rows = db.prepare(`
    SELECT r.id, r.product_id AS productId, p.name AS productName,
      r.variant_id AS variantId, v.sku, v.options_json AS optionsJson,
      r.seller_id AS sellerId, r.company_id AS companyId,
      COALESCE(c.trading_name, seller.name, p.seller_name) AS ownerName,
      r.requester_name AS requesterName,
      r.base_price AS basePrice, r.old_override AS oldOverride,
      r.requested_override AS requestedOverride, r.old_price AS oldPrice,
      r.requested_price AS requestedPrice, r.status, r.created_at AS createdAt,
      r.reviewer_name AS reviewerName, r.reviewed_at AS reviewedAt,
      r.review_reason AS reviewReason
    FROM variant_price_requests r
    JOIN products p ON p.id = r.product_id
    JOIN product_variants v ON v.id = r.variant_id
    LEFT JOIN companies c ON c.id = r.company_id
    LEFT JOIN users seller ON seller.id = r.seller_id
    WHERE (? = 'all' OR r.status = ?)
    ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END,
      r.created_at DESC, r.id DESC
    LIMIT 1000
  `).all(status, status) as Array<Record<string, unknown> & { optionsJson: string }>;
  return Response.json({
    requests: rows.map(({ optionsJson, ...row }) => ({
      ...row,
      options: JSON.parse(optionsJson) as Record<string, string>,
    })),
  });
}
