import { db } from "@/lib/db";
import { requireCompanyPermission } from "@/lib/company";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const report = url.searchParams.get("type") ?? "sales";
  if (report !== "sales" && report !== "inventory") {
    return Response.json({ error: "نوع التقرير غير مدعوم." }, { status: 400 });
  }
  const permission = report === "sales" ? "reports.read" : "inventory.read";
  const guard = await requireCompanyPermission(permission);
  if (!guard.user || !guard.company) return guard.response;

  if (report === "inventory") {
    const inventory = db.prepare(`
      SELECT p.id AS productId, p.name AS productName, p.stock AS totalStock,
        l.id AS locationId, l.name AS locationName, ci.quantity
      FROM products p
      LEFT JOIN company_inventory ci ON ci.product_id = p.id AND ci.company_id = p.company_id
      LEFT JOIN company_locations l ON l.id = ci.location_id AND l.is_active = 1
      WHERE p.company_id = ?
      ORDER BY p.name, l.name
    `).all(guard.company.id);
    return Response.json({ report: "inventory", inventory });
  }

  const sales = db.prepare(`
    SELECT co.status, COUNT(DISTINCT co.order_id) AS orders,
      SUM(oi.quantity) AS units,
      SUM(oi.unit_price * oi.quantity) AS grossSales
    FROM company_orders co
    JOIN order_items oi ON oi.order_id = co.order_id
    JOIN products p ON p.id = oi.product_id AND p.company_id = co.company_id
    WHERE co.company_id = ?
    GROUP BY co.status ORDER BY co.status
  `).all(guard.company.id);
  const totals = db.prepare(`
    SELECT COUNT(DISTINCT co.order_id) AS orders,
      COALESCE(SUM(oi.quantity), 0) AS units,
      COALESCE(SUM(oi.unit_price * oi.quantity), 0) AS grossSales
    FROM company_orders co
    JOIN order_items oi ON oi.order_id = co.order_id
    JOIN products p ON p.id = oi.product_id AND p.company_id = co.company_id
    WHERE co.company_id = ? AND co.status <> 'cancelled'
  `).get(guard.company.id) as { orders: number; units: number; grossSales: number };
  return Response.json({ report: "sales", totals, byStatus: sales });
}
