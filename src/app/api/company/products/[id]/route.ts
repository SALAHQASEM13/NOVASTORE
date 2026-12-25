import { randomUUID } from "node:crypto";
import { catalogSchemaEnabled, db, getProductSpecifications, toProduct, type ProductRecord } from "@/lib/db";
import { ensureSellerLimits, requireCompanyPermission, writeAuditLog } from "@/lib/company";
import { parseProductInput } from "@/lib/product-input";
import { persistCatalogProductData, validateCatalogProductData } from "@/lib/catalog-product-data";
import { refreshCatalogSearchIndex } from "@/lib/catalog-index";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const guard = await requireCompanyPermission("products.read");
  if (!guard.user || !guard.company) return guard.response;
  const { id } = await context.params;
  const product = db.prepare("SELECT * FROM products WHERE id = ? AND company_id = ?")
    .get(id, guard.company.id) as ProductRecord | undefined;
  if (!product) return Response.json({ error: "المنتج غير موجود في شركتك." }, { status: 404 });
  return Response.json({ product: toProduct(product, undefined, getProductSpecifications(id)) });
}

export async function PATCH(request: Request, context: RouteContext) {
  const guard = await requireCompanyPermission("products.write");
  if (!guard.user || !guard.company) return guard.response;
  const { id } = await context.params;
  const existing = db.prepare("SELECT * FROM products WHERE id = ? AND company_id = ?").get(id, guard.company.id) as
    | ProductRecord
    | undefined;
  if (!existing) return Response.json({ error: "المنتج غير موجود في شركتك." }, { status: 404 });
  const product = parseProductInput(await request.json().catch(() => null));
  if (!product) return Response.json({ error: "تحقق من بيانات المنتج والصور." }, { status: 400 });
  let catalogData;
  try {
    catalogData = validateCatalogProductData(db, product, existing, catalogSchemaEnabled);
  } catch (reason) {
    return Response.json({ error: reason instanceof Error ? reason.message : "بيانات الكتالوج غير صالحة." }, { status: 400 });
  }
  if (product.stock !== existing.stock) {
    return Response.json({ error: "تغيير المخزون يتطلب صلاحية مسؤول المخزون ويُجرى عبر إدارة المخزون." }, { status: 403 });
  }
  const limits = ensureSellerLimits(guard.company.ownerUserId);
  if (product.images.length > limits.maxImagesPerProduct) {
    return Response.json({ error: `حد الصور لهذا الحساب ${limits.maxImagesPerProduct} صور لكل منتج.` }, { status: 409 });
  }

  const sensitive: Record<string, string | number> = {};
  if (product.price !== existing.price) sensitive.price = product.price;
  if (product.discount !== existing.discount) sensitive.discount = product.discount;
  const desiredStatus = product.status;
  if (desiredStatus !== existing.status) sensitive.status = desiredStatus;
  if (Object.keys(sensitive).length > 0) {
    if (db.prepare(`
      SELECT 1 FROM product_change_requests WHERE product_id = ? AND status = 'pending'
    `).get(id)) {
      return Response.json({ error: "لدى هذا المنتج تغيير حساس قيد المراجعة بالفعل." }, { status: 409 });
    }
    const requestId = randomUUID();
    db.transaction(() => {
      db.prepare(`
        UPDATE products SET name = ?, description = ?, category = ?, images = ?,
          colors = ?, sizes = ?, keywords = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND company_id = ?
      `).run(
        product.name,
        product.description,
        product.category,
        JSON.stringify(product.images),
        JSON.stringify(product.colors),
        JSON.stringify(product.sizes),
        JSON.stringify(product.keywords),
        id,
        guard.company!.id,
      );
      if (catalogSchemaEnabled) persistCatalogProductData(db, id, catalogData, catalogSchemaEnabled);
      if (catalogSchemaEnabled) refreshCatalogSearchIndex(db, id);
      db.prepare(`
        INSERT INTO product_change_requests
          (id, company_id, product_id, requested_by, change_json)
        VALUES (?, ?, ?, ?, ?)
      `).run(requestId, guard.company!.id, id, guard.user!.id, JSON.stringify(sensitive));
      writeAuditLog({
        companyId: guard.company!.id,
        actorId: guard.user!.id,
        actorRole: guard.company!.memberRole,
        action: "product.sensitive_change.requested",
        entityType: "product",
        entityId: id,
        changes: { approvalRequestId: requestId, requested: true },
      });
    })();
    const updated = db.prepare("SELECT * FROM products WHERE id = ?").get(id) as ProductRecord;
    return Response.json({ product: toProduct(updated, undefined, getProductSpecifications(id)), approvalRequestId: requestId, approvalRequired: true });
  }

  const update = db.transaction(() => {
    db.prepare(`
      UPDATE products SET name = ?, description = ?, category = ?, images = ?,
        colors = ?, sizes = ?, keywords = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND company_id = ?
    `).run(
      product.name,
      product.description,
      product.category,
      JSON.stringify(product.images),
      JSON.stringify(product.colors),
      JSON.stringify(product.sizes),
      JSON.stringify(product.keywords),
      id,
      guard.company!.id,
    );
    if (catalogSchemaEnabled) persistCatalogProductData(db, id, catalogData, catalogSchemaEnabled);
    if (catalogSchemaEnabled) refreshCatalogSearchIndex(db, id);
  });
  update.immediate();
  writeAuditLog({
    companyId: guard.company.id,
    actorId: guard.user.id,
    actorRole: guard.company.memberRole,
    action: "product.updated",
    entityType: "product",
    entityId: id,
    changes: { fields: "details" },
  });
  const updated = db.prepare("SELECT * FROM products WHERE id = ?").get(id) as ProductRecord;
  return Response.json({ product: toProduct(updated, undefined, getProductSpecifications(id)), approvalRequired: false });
}

export async function DELETE(_request: Request, context: RouteContext) {
  const guard = await requireCompanyPermission("products.write");
  if (!guard.user || !guard.company) return guard.response;
  const { id } = await context.params;
  const existing = db.prepare("SELECT id FROM products WHERE id = ? AND company_id = ?").get(id, guard.company.id);
  if (!existing) return Response.json({ error: "المنتج غير موجود في شركتك." }, { status: 404 });
  if (db.prepare("SELECT 1 FROM product_change_requests WHERE product_id = ? AND status = 'pending'").get(id)) {
    return Response.json({ error: "لدى هذا المنتج تغيير قيد المراجعة بالفعل." }, { status: 409 });
  }
  const requestId = randomUUID();
  db.prepare(`
    INSERT INTO product_change_requests (id, company_id, product_id, requested_by, change_json)
    VALUES (?, ?, ?, ?, ?)
  `).run(requestId, guard.company.id, id, guard.user.id, JSON.stringify({ status: "hidden", action: "delete" }));
  writeAuditLog({
    companyId: guard.company.id,
    actorId: guard.user.id,
    actorRole: guard.company.memberRole,
    action: "product.deletion.requested",
    entityType: "product",
    entityId: id,
    changes: { approvalRequestId: requestId },
  });
  return Response.json({ ok: true, approvalRequestId: requestId, approvalRequired: true }, { status: 202 });
}
