import { db, toProduct, getProductVariants, getProductSpecifications, type ProductRecord } from "@/lib/db";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const productId = url.searchParams.get("productId");
  if (!productId || productId.length > 100) {
    return Response.json({ products: [] });
  }
  const exists = db.prepare("SELECT 1 FROM products WHERE id=? AND status='published'")
    .get(productId);
  if (!exists) return Response.json({ products: [] });

  const cooccurrences = db.prepare(`
    SELECT other.product_id AS productId, COUNT(DISTINCT other.order_id) AS frequency
    FROM order_items current
    JOIN order_items other
      ON other.order_id=current.order_id AND other.product_id<>current.product_id
    JOIN products p ON p.id=other.product_id
    WHERE current.product_id=? AND p.status='published'
    GROUP BY other.product_id
    HAVING COUNT(DISTINCT other.order_id)>=2
    ORDER BY frequency DESC
    LIMIT 8
  `).all(productId) as Array<{ productId: string; frequency: number }>;
  if (cooccurrences.length === 0) return Response.json({ products: [] });
  const placeholders = cooccurrences.map(() => "?").join(",");
  const rows = db.prepare(`
    SELECT * FROM products WHERE id IN (${placeholders}) AND status='published'
  `).all(...cooccurrences.map((row) => row.productId)) as ProductRecord[];
  const frequency = new Map(cooccurrences.map((row) => [row.productId, row.frequency]));
  const products = rows
    .sort((left, right) => (frequency.get(right.id) ?? 0) - (frequency.get(left.id) ?? 0))
    .map((row) => toProduct(row, getProductVariants(row.id), getProductSpecifications(row.id)));
  return Response.json({ products });
}
