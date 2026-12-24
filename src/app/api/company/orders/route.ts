import { db } from "@/lib/db";
import { requireCompanyPermission, writeAuditLog } from "@/lib/company";
import { restoreVariantSaleIdempotent } from "@/lib/product-variants";

const orderStatuses = ["new", "processing", "shipped", "complete", "cancelled"];

export async function GET() {
  const guard = await requireCompanyPermission("orders.read");
  if (!guard.user || !guard.company) return guard.response;
  const canSeeCustomers = guard.company.permissions.includes("customers.read");
  const canSeeFinancials = guard.company.permissions.includes("finance.read");
  const orders = db.prepare(`
    SELECT o.id, o.created_at AS createdAt, co.status,
      ${canSeeCustomers ? "u.name" : "NULL"} AS customerName,
      ${canSeeFinancials ? "SUM(oi.unit_price * oi.quantity)" : "NULL"} AS total,
      GROUP_CONCAT(
        oi.product_name || CASE WHEN oi.size != '' THEN ' (' || oi.size || ')' ELSE '' END,
        ' | '
      ) AS productNames,
      SUM(oi.quantity) AS itemCount
    FROM company_orders co
    JOIN orders o ON o.id = co.order_id
    JOIN users u ON u.id = o.user_id
    JOIN order_items oi ON oi.order_id = o.id
    JOIN products p ON p.id = oi.product_id AND p.company_id = co.company_id
    WHERE co.company_id = ?
    GROUP BY o.id, co.status
    ORDER BY o.created_at DESC LIMIT 200
  `).all(guard.company.id);
  return Response.json({ orders });
}

export async function PATCH(request: Request) {
  const guard = await requireCompanyPermission("orders.write");
  if (!guard.user || !guard.company) return guard.response;
  const body: unknown = await request.json().catch(() => null);
  const values = body && typeof body === "object"
    ? body as { orderId?: unknown; status?: unknown }
    : {};
  if (typeof values.orderId !== "string" || typeof values.status !== "string" || !orderStatuses.includes(values.status)) {
    return Response.json({ error: "رقم الطلب أو الحالة غير صالح." }, { status: 400 });
  }
  const existing = db.prepare(`
    SELECT status FROM company_orders WHERE company_id = ? AND order_id = ?
  `).get(guard.company.id, values.orderId) as { status: string } | undefined;
  if (!existing) return Response.json({ error: "الطلب غير موجود ضمن طلبات شركتك." }, { status: 404 });
  db.transaction(() => {
    db.prepare(`
      UPDATE company_orders SET status = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
      WHERE company_id = ? AND order_id = ?
    `).run(values.status, guard.user!.id, guard.company!.id, values.orderId);
    if (values.status === "cancelled" && existing.status !== "cancelled") {
      db.prepare("UPDATE orders SET status='cancelled' WHERE id=?").run(values.orderId);
      restoreVariantSaleIdempotent(db,{orderId:values.orderId as string,actorId:guard.user!.id});
    }
    writeAuditLog({
      companyId: guard.company!.id,
      actorId: guard.user!.id,
      actorRole: guard.company!.memberRole,
      action: "order.status.changed",
      entityType: "order",
      entityId: values.orderId as string,
      changes: { from: existing.status, to: values.status as string },
    });
  })();
  return Response.json({ ok: true });
}
