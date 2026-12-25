import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { randomUUID } from "node:crypto";

function tableExists() {
  return Boolean(db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='back_in_stock_watch'",
  ).get());
}

export async function GET() {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  if (!tableExists()) return Response.json({ watches: [], available: false });
  const watches = db.prepare(`
    SELECT w.product_id AS productId,w.variant_id AS variantId,w.is_active AS active,
      w.notified_at AS notifiedAt,w.created_at AS createdAt,p.name AS productName
    FROM back_in_stock_watch w JOIN products p ON p.id=w.product_id
    WHERE w.user_id=? ORDER BY w.created_at DESC
  `).all(guard.user.id);
  return Response.json({ watches, available: true });
}

export async function POST(request: Request) {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  if (!tableExists()) return Response.json({ error: "ميزة تنبيهات المخزون غير مفعلة بعد." }, { status: 503 });
  const body: unknown = await request.json().catch(() => null);
  const values = body && typeof body === "object" ? body as { productId?: unknown; variantId?: unknown } : {};
  if (typeof values.productId !== "string") return Response.json({ error: "معرّف المنتج غير صالح." }, { status: 400 });
  if (values.variantId !== undefined && typeof values.variantId !== "string") {
    return Response.json({ error: "معرّف التركيبة غير صالح." }, { status: 400 });
  }
  const product = db.prepare("SELECT id FROM products WHERE id=?").get(values.productId);
  if (!product) return Response.json({ error: "المنتج غير موجود." }, { status: 404 });
  const variantId = typeof values.variantId === "string" ? values.variantId : null;
  if (variantId) {
    const variant = db.prepare("SELECT id,stock FROM product_variants WHERE id=? AND product_id=?")
      .get(variantId, values.productId) as { id: string; stock: number } | undefined;
    if (!variant) return Response.json({ error: "التركيبة غير موجودة." }, { status: 404 });
    if (variant.stock > 0) return Response.json({ error: "التركيبة متوفرة حالياً ولا تحتاج متابعة." }, { status: 409 });
  }
  db.prepare(`
    INSERT INTO back_in_stock_watch(id,user_id,product_id,variant_id,is_active)
    VALUES(?,?,?,?,1)
    ON CONFLICT(user_id,product_id,variant_id) DO UPDATE SET
      is_active=1,notified_at=NULL
  `).run(randomUUID(), guard.user.id, values.productId, variantId);
  return Response.json({ ok: true });
}
