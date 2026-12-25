import { db, getProductSpecifications, getProductVariants, toProduct, type ProductRecord } from "@/lib/db";

export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  const ids = body && typeof body === "object" ? (body as { ids?: unknown }).ids : null;
  if (!Array.isArray(ids) || ids.length < 2 || ids.length > 4 ||
      ids.some((id) => typeof id !== "string" || id.length > 100)) {
    return Response.json({ error: "اختر من 2 إلى 4 منتجات للمقارنة." }, { status: 400 });
  }
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length !== ids.length) {
    return Response.json({ error: "لا تكرر المنتج في المقارنة." }, { status: 400 });
  }
  const placeholders = uniqueIds.map(() => "?").join(",");
  const rows = db.prepare(`
    SELECT p.* FROM products p
    WHERE p.id IN (${placeholders})
      AND p.status='published'
      AND p.stock>=0
  `).all(...uniqueIds) as ProductRecord[];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const products = uniqueIds
    .filter((id) => byId.has(id))
    .map((id) => toProduct(byId.get(id)!, getProductVariants(id), getProductSpecifications(id)));
  return Response.json({ products });
}
