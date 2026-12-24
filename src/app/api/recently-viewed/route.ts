import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";

function tableExists() {
  return Boolean(db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='recently_viewed'",
  ).get());
}

export async function GET() {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  if (!tableExists()) return Response.json({ products: [], available: false });
  const rows = db.prepare(`
    SELECT p.*, rv.viewed_at AS viewedAt
    FROM recently_viewed rv
    JOIN products p ON p.id=rv.product_id
    WHERE rv.user_id=? AND p.status='published'
    ORDER BY rv.viewed_at DESC
    LIMIT 24
  `).all(guard.user.id);
  return Response.json({ products: rows, available: true });
}

export async function POST(request: Request) {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  if (!tableExists()) return Response.json({ ok: false, available: false }, { status: 503 });
  const body: unknown = await request.json().catch(() => null);
  const productId = body && typeof body === "object" ? (body as { productId?: unknown }).productId : null;
  if (typeof productId !== "string") return Response.json({ error: "معرّف المنتج غير صالح." }, { status: 400 });
  const product = db.prepare("SELECT id FROM products WHERE id=? AND status='published'")
    .get(productId);
  if (!product) return Response.json({ error: "المنتج غير متاح." }, { status: 404 });
  db.prepare(`
    INSERT INTO recently_viewed(user_id,product_id,viewed_at)
    VALUES(?,?,CURRENT_TIMESTAMP)
    ON CONFLICT(user_id,product_id) DO UPDATE SET viewed_at=CURRENT_TIMESTAMP
  `).run(guard.user.id, productId);
  return Response.json({ ok: true });
}

export async function DELETE() {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  if (!tableExists()) return Response.json({ ok: true, available: false });
  db.prepare("DELETE FROM recently_viewed WHERE user_id=?").run(guard.user.id);
  return Response.json({ ok: true });
}
