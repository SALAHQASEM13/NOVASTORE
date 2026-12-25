import { db, toProduct, type ProductRecord } from "@/lib/db";
import { requireUser } from "@/lib/auth";

export async function GET() {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  const rows = db.prepare(`
    SELECT p.* FROM favorites f JOIN products p ON p.id = f.product_id
    WHERE f.user_id = ? AND p.status = 'published'
  `).all(guard.user.id) as ProductRecord[];
  const products = rows.map((product) => toProduct(product));
  return Response.json({ productIds: products.map((product) => product.id), products });
}

export async function POST(request: Request) {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  const body: unknown = await request.json().catch(() => null);
  const productId = body && typeof body === "object" ? (body as { productId?: unknown }).productId : null;
  if (typeof productId !== "string") {
    return Response.json({ error: "معرّف المنتج غير صالح." }, { status: 400 });
  }
  const product = db.prepare("SELECT id FROM products WHERE id = ? AND status = 'published'").get(productId);
  if (!product) return Response.json({ error: "المنتج غير متاح." }, { status: 404 });

  const existing = db.prepare("SELECT 1 FROM favorites WHERE user_id = ? AND product_id = ?")
    .get(guard.user.id, productId);
  if (existing) {
    db.prepare("DELETE FROM favorites WHERE user_id = ? AND product_id = ?").run(guard.user.id, productId);
    return Response.json({ favorite: false });
  }
  db.prepare("INSERT INTO favorites (user_id, product_id) VALUES (?, ?)").run(guard.user.id, productId);
  const alertTable = db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='wishlist_price_alerts'",
  ).get();
  if (alertTable) {
    const current = db.prepare("SELECT price,discount FROM products WHERE id=?").get(productId) as
      | { price: number; discount: number }
      | undefined;
    if (current) {
      const savedPrice = Math.round(current.price * (1 - current.discount / 100) * 100) / 100;
      db.prepare(`
        INSERT INTO wishlist_price_alerts(user_id,product_id,saved_price,is_active)
        VALUES(?,?,?,1)
        ON CONFLICT(user_id,product_id) DO UPDATE SET
          saved_price=excluded.saved_price,is_active=1,updated_at=CURRENT_TIMESTAMP
      `).run(guard.user.id, productId, savedPrice);
    }
  }
  return Response.json({ favorite: true });
}
