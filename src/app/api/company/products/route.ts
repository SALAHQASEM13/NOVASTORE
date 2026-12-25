import { randomUUID } from "node:crypto";
import { catalogSchemaEnabled, db, getProductSpecifications, productVariantsEnabled, toProduct, type ProductRecord } from "@/lib/db";
import { ensureSellerLimits, requireCompanyPermission, syncCompanyProductLocations, writeAuditLog } from "@/lib/company";
import { parseProductInput } from "@/lib/product-input";
import { persistCatalogProductData, validateCatalogProductData } from "@/lib/catalog-product-data";
import { refreshCatalogSearchIndex } from "@/lib/catalog-index";

export async function GET() {
  const guard = await requireCompanyPermission("products.read");
  if (!guard.user || !guard.company) return guard.response;
  const rows = db.prepare(`
    SELECT * FROM products WHERE company_id = ? ORDER BY created_at DESC
  `).all(guard.company.id) as ProductRecord[];
  return Response.json({ products: rows.map((product) =>
    toProduct(product, undefined, getProductSpecifications(product.id))) });
}

export async function POST(request: Request) {
  const guard = await requireCompanyPermission("products.write");
  if (!guard.user || !guard.company) return guard.response;
  const product = parseProductInput(await request.json().catch(() => null));
  if (!product) return Response.json({ error: "تحقق من بيانات المنتج والصور." }, { status: 400 });
  let catalogData;
  try {
    catalogData = validateCatalogProductData(db, product, undefined, catalogSchemaEnabled);
  } catch (reason) {
    return Response.json({ error: reason instanceof Error ? reason.message : "بيانات الكتالوج غير صالحة." }, { status: 400 });
  }

  const limits = ensureSellerLimits(guard.company.ownerUserId);
  if (product.images.length > limits.maxImagesPerProduct) {
    return Response.json({ error: `حد الصور لهذا الحساب ${limits.maxImagesPerProduct} صور لكل منتج.` }, { status: 409 });
  }
  const count = (db.prepare("SELECT COUNT(*) AS count FROM products WHERE company_id = ?").get(guard.company.id) as { count: number }).count;
  if (count >= limits.maxProducts) {
    return Response.json({ error: "تم بلوغ حد المنتجات المسموح به في باقة الشركة." }, { status: 409 });
  }

  const id = randomUUID();
  const variantId = randomUUID();
  const sku = `NV-${randomUUID().replaceAll("-", "").slice(0, 20).toUpperCase()}`;
  const requestId = randomUUID();
  const requestedStatus = product.status === "hidden" ? "hidden" : "published";
  db.transaction(() => {
    db.prepare(`
      INSERT INTO products
        (id, seller_id, seller_name, name, description, price, discount, category, images,
         colors, sizes, keywords, stock, status, company_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)
    `).run(
      id,
      guard.company!.ownerUserId,
      guard.company!.name,
      product.name,
      product.description,
      product.price,
      product.discount,
      product.category,
      JSON.stringify(product.images),
      JSON.stringify(product.colors),
      JSON.stringify(product.sizes),
      JSON.stringify(product.keywords),
      product.stock,
      guard.company!.id,
    );
    if (catalogSchemaEnabled) persistCatalogProductData(db, id, catalogData, catalogSchemaEnabled);
    if (productVariantsEnabled) {
      db.prepare(`
        INSERT INTO product_variants (id, product_id, sku, options_json, stock)
        VALUES (?, ?, ?, '{}', ?)
      `).run(variantId, id, sku, product.stock);
      if (product.stock > 0) {
        db.prepare(`
          INSERT INTO inventory_movements (
            id, product_id, variant_id, actor_user_id, movement_type,
            quantity_delta, stock_before, stock_after, reference_id
          ) VALUES (?, ?, ?, ?, 'adjustment', ?, 0, ?, 'company-product-created')
        `).run(randomUUID(), id, variantId, guard.user!.id, product.stock, product.stock);
      }
    }
    if (catalogSchemaEnabled) refreshCatalogSearchIndex(db, id);
    const primaryWarehouse = db.prepare(`
      SELECT id FROM company_locations
      WHERE company_id = ? AND location_type = 'warehouse' AND is_active = 1
      ORDER BY created_at ASC LIMIT 1
    `).get(guard.company!.id) as { id: string } | undefined;
    if (primaryWarehouse) {
      db.prepare(`
        INSERT INTO company_inventory (company_id, location_id, product_id, quantity)
        VALUES (?, ?, ?, ?)
      `).run(guard.company!.id, primaryWarehouse.id, id, product.stock);
      if (productVariantsEnabled) {
        db.prepare(`
          INSERT INTO company_variant_inventory (
            company_id, location_id, product_id, variant_id, quantity, updated_by
          ) VALUES (?, ?, ?, ?, ?, ?)
        `).run(guard.company!.id, primaryWarehouse.id, id, variantId, product.stock, guard.user!.id);
      }
    }
    syncCompanyProductLocations(guard.company!.id);
    db.prepare(`
      INSERT INTO product_change_requests
        (id, company_id, product_id, requested_by, change_json)
      VALUES (?, ?, ?, ?, ?)
    `).run(requestId, guard.company!.id, id, guard.user!.id, JSON.stringify({ status: requestedStatus }));
    writeAuditLog({
      companyId: guard.company!.id,
      actorId: guard.user!.id,
      actorRole: guard.company!.memberRole,
      action: "product.created.pending_approval",
      entityType: "product",
      entityId: id,
      changes: { approvalRequestId: requestId, status: "draft" },
    });
  })();
  const row = db.prepare("SELECT * FROM products WHERE id = ?").get(id) as ProductRecord;
  return Response.json({ product: toProduct(row, undefined, getProductSpecifications(id)), approvalRequestId: requestId, approvalRequired: true }, { status: 201 });
}
