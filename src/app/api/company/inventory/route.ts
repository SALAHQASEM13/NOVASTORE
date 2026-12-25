import { db, productVariantsEnabled } from "@/lib/db";
import { requireCompanyPermission, syncCompanyProductLocations, writeAuditLog } from "@/lib/company";
import { randomUUID } from "node:crypto";

export async function GET() {
  const guard = await requireCompanyPermission("inventory.read");
  if (!guard.user || !guard.company) return guard.response;
  const variantInventory = productVariantsEnabled ? db.prepare(`
    SELECT l.id AS locationId,l.name AS locationName,p.id AS productId,p.name AS productName,
      v.id AS variantId,v.sku,v.options_json AS optionsJson,cvi.quantity,cvi.updated_at AS updatedAt
    FROM company_variant_inventory cvi
    JOIN company_locations l ON l.id=cvi.location_id AND l.company_id=cvi.company_id AND l.is_active=1
    JOIN products p ON p.id=cvi.product_id AND p.company_id=cvi.company_id
    JOIN product_variants v ON v.id=cvi.variant_id AND v.product_id=cvi.product_id AND v.active=1
    WHERE cvi.company_id=? ORDER BY l.name,p.name,v.sku
  `).all(guard.company.id) : [];
  const inventory = db.prepare(`
    SELECT l.id AS locationId, l.name AS locationName,
      p.id AS productId, p.name AS productName, ci.quantity, ci.updated_at AS updatedAt
    FROM company_inventory ci
    JOIN company_locations l ON l.id = ci.location_id AND l.company_id = ci.company_id AND l.is_active = 1
    JOIN products p ON p.id = ci.product_id AND p.company_id = ci.company_id
    WHERE ci.company_id = ? ORDER BY l.name, p.name
  `).all(guard.company.id);
  const unassigned = db.prepare(`
    SELECT p.id AS productId, p.name AS productName, p.stock
    FROM products p
    WHERE p.company_id = ? AND NOT EXISTS (
      SELECT 1 FROM company_inventory ci WHERE ci.product_id = p.id AND ci.company_id = p.company_id
    )
  `).all(guard.company.id);
  return Response.json({ inventory, variantInventory, unassigned });
}

export async function POST(request: Request) {
  const guard = await requireCompanyPermission("inventory.write");
  if (!guard.user || !guard.company) return guard.response;
  const body: unknown = await request.json().catch(() => null);
  const values = body && typeof body === "object"
    ? body as { locationId?: unknown; productId?: unknown; quantity?: unknown }
    : {};
  if (
    typeof values.locationId !== "string" ||
    typeof values.productId !== "string" ||
    !Number.isInteger(values.quantity) ||
    (values.quantity as number) < 0 ||
    (values.quantity as number) > 1_000_000
  ) {
    return Response.json({ error: "حدد المستودع والمنتج وكمية صحيحة." }, { status: 400 });
  }
  const location = db.prepare(`
    SELECT id FROM company_locations
    WHERE id = ? AND company_id = ? AND location_type = 'warehouse' AND is_active = 1
  `).get(values.locationId, guard.company.id);
  const product = db.prepare(`
    SELECT id, stock FROM products WHERE id = ? AND company_id = ?
  `).get(values.productId, guard.company.id) as { id: string; stock: number } | undefined;
  if (!location || !product) {
    return Response.json({ error: "المستودع أو المنتج غير موجود ضمن شركتك." }, { status: 404 });
  }
  if (productVariantsEnabled && db.prepare(`
    SELECT 1 FROM product_variants WHERE product_id = ? AND active = 1 AND options_json != '{}' LIMIT 1
  `).get(product.id)) {
    return Response.json({ error: "هذا المنتج يستخدم مخزونًا مستقلاً للتركيبات؛ حدّثه من إدارة خيارات المنتج." }, { status: 409 });
  }

  const previous = db.prepare(`
    SELECT quantity FROM company_inventory WHERE location_id = ? AND product_id = ? AND company_id = ?
  `).get(values.locationId, values.productId, guard.company.id) as { quantity: number } | undefined;
  const updateInventory = db.transaction(() => {
    db.prepare(`
      INSERT INTO company_inventory (company_id, location_id, product_id, quantity, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(location_id, product_id) DO UPDATE SET
        quantity = excluded.quantity, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP
    `).run(guard.company!.id, values.locationId, values.productId, values.quantity, guard.user!.id);
    const total = (db.prepare(`
      SELECT COALESCE(SUM(quantity), 0) AS quantity
      FROM company_inventory WHERE company_id = ? AND product_id = ?
    `).get(guard.company!.id, values.productId) as { quantity: number }).quantity;
    db.prepare("UPDATE products SET stock = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND company_id = ?")
      .run(total, values.productId, guard.company!.id);
    if (productVariantsEnabled) {
      const variant = db.prepare(`
        SELECT id, stock FROM product_variants
        WHERE product_id = ? AND active = 1 AND options_json = '{}'
      `).get(values.productId) as { id: string; stock: number } | undefined;
      if (variant && variant.stock !== total) {
        db.prepare(`
          UPDATE product_variants SET stock = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND product_id = ?
        `).run(total, variant.id, values.productId);
        db.prepare(`
          INSERT INTO inventory_movements (
            id, product_id, variant_id, actor_user_id, movement_type,
            quantity_delta, stock_before, stock_after, reference_id
          ) VALUES (?, ?, ?, ?, 'adjustment', ?, ?, ?, 'company-location-adjustment')
        `).run(randomUUID(), values.productId, variant.id, guard.user!.id,
          total - variant.stock, variant.stock, total);
      }
      if (variant) {
        db.prepare(`
          INSERT INTO company_variant_inventory (
            company_id, location_id, product_id, variant_id, quantity, updated_by, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(location_id, variant_id) DO UPDATE SET
            quantity = excluded.quantity, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP
        `).run(guard.company!.id, values.locationId, values.productId, variant.id,
          values.quantity, guard.user!.id);
      }
    }
    syncCompanyProductLocations(guard.company!.id);
    writeAuditLog({
      companyId: guard.company!.id,
      actorId: guard.user!.id,
      actorRole: guard.company!.memberRole,
      action: "inventory.quantity.changed",
      entityType: "inventory",
      entityId: `${values.locationId}:${values.productId}`,
      changes: { from: previous?.quantity ?? 0, to: values.quantity as number },
    });
  });
  updateInventory.immediate();
  return Response.json({ ok: true, productStock: (db.prepare("SELECT stock FROM products WHERE id = ?").get(values.productId) as { stock: number }).stock });
}
