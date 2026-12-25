import { catalogSchemaEnabled, db, getProductSpecifications, getProductVariants, productVariantsEnabled, toProduct, variantPriceRequestsEnabled, type ProductRecord } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { parseProductInput } from "@/lib/product-input";
import { ensureSellerLimits, writeAuditLog } from "@/lib/company";
import { validateCatalogProductData, persistCatalogProductData } from "@/lib/catalog-product-data";
import { refreshCatalogSearchIndex } from "@/lib/catalog-index";
import { createNotification } from "@/lib/notifications";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  const catalogEligibility = catalogSchemaEnabled ? `
      AND (
        p.category_id IS NULL OR p.category_id IN (
          WITH RECURSIVE visible_categories(id,parent_id) AS (
            SELECT id,parent_id FROM product_categories WHERE parent_id IS NULL AND is_active=1
            UNION ALL
            SELECT child.id,child.parent_id FROM product_categories child
            JOIN visible_categories parent ON child.parent_id=parent.id WHERE child.is_active=1
          ) SELECT id FROM visible_categories
        )
      )
      AND (p.brand_id IS NULL OR p.brand_id IN (SELECT id FROM product_brands WHERE is_active=1))
  ` : "";
  const catalogSelection = catalogSchemaEnabled ? `
    LEFT JOIN product_categories category ON category.id=p.category_id
    LEFT JOIN product_brands brand ON brand.id=p.brand_id
  ` : "";
  const catalogColumns = catalogSchemaEnabled
    ? ",category.name AS category_name,category.slug AS category_slug,brand.name AS brand_name,brand.slug AS brand_slug"
    : "";
  const product = db.prepare(`
    SELECT p.*${catalogColumns} FROM products p
    ${catalogSelection}
    WHERE p.id = ? AND p.id NOT LIKE 'seed-%' AND p.status = 'published' AND p.stock > 0
      AND (
        p.seller_id IS NULL OR p.seller_id IN (
          SELECT id FROM users
          WHERE is_active = 1 AND (role != 'seller' OR seller_status = 'approved')
        )
      )
      AND (
        p.company_id IS NULL OR p.company_id IN (
          SELECT id FROM companies WHERE verification_status = 'verified' AND is_active = 1
        )
      )
      ${catalogEligibility}
  `).get(id) as ProductRecord | undefined;
  if (!product) return Response.json({ error: "المنتج غير متاح." }, { status: 404 });
  return Response.json({ product: toProduct(product, getProductVariants(product.id), getProductSpecifications(product.id)) });
}

export async function PATCH(request: Request, context: RouteContext) {
  const guard = await requireUser(["admin", "seller"]);
  if (!guard.user) return guard.response;
  if (guard.user.accountType === "company" || guard.user.accountType === "company_employee") {
    return Response.json({ error: "تدار منتجات الشركة من واجهة الشركة وتخضع لموافقة المنصة." }, { status: 403 });
  }
  if (guard.user.role === "seller" && guard.user.sellerStatus !== "approved") {
    return Response.json({ error: "يجب اعتماد حساب البائع أولاً." }, { status: 403 });
  }

  const { id } = await context.params;
  const existing = db.prepare("SELECT * FROM products WHERE id = ?").get(id) as ProductRecord | undefined;
  if (!existing) return Response.json({ error: "المنتج غير موجود." }, { status: 404 });
  if (guard.user.role === "seller" && existing.seller_id !== guard.user.id) {
    return Response.json({ error: "لا يمكنك تعديل منتج بائع آخر." }, { status: 403 });
  }

  const product = parseProductInput(await request.json().catch(() => null));
  if (!product) return Response.json({ error: "تحقق من بيانات المنتج والصور." }, { status: 400 });
  let catalogData;
  try {
    catalogData = validateCatalogProductData(db, product, existing, catalogSchemaEnabled);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const errors: Record<string, string> = {
      CATALOG_SCHEMA_UNAVAILABLE: "كتالوج الاختبار غير مهيأ بعد.",
      CATALOG_CATEGORY_INVALID: "التصنيف غير موجود أو غير متاح.",
      CATALOG_CATEGORY_REQUIRED: "اختر تصنيفاً صالحاً للمنتج.",
      CATALOG_BRAND_INVALID: "العلامة التجارية غير موجودة أو غير متاحة.",
      CATALOG_SPECIFICATION_CATEGORY_REQUIRED: "اختر تصنيفاً قبل إدخال المواصفات.",
      CATALOG_SPECIFICATION_INVALID: "تتضمن المواصفات حقلاً غير معرّف لهذا التصنيف.",
      CATALOG_SPECIFICATION_VALUE_INVALID: "إحدى قيم المواصفات لا تطابق نوعها أو طولها.",
      CATALOG_SPECIFICATION_REQUIRED: "أكمل المواصفات المطلوبة لهذا التصنيف.",
    };
    return Response.json({ error: errors[message] ?? "تعذر حفظ بيانات الكتالوج." }, { status: message === "CATALOG_SCHEMA_UNAVAILABLE" ? 503 : 400 });
  }
  const variants = productVariantsEnabled
    ? db.prepare("SELECT id, options_json, stock FROM product_variants WHERE product_id = ? AND active = 1")
      .all(id) as Array<{ id: string; options_json: string; stock: number }>
    : [];
  const hasConfiguredVariants = variants.some((variant) => Object.keys(JSON.parse(variant.options_json) as object).length > 0);
  if (hasConfiguredVariants && product.stock !== existing.stock) {
    return Response.json({ error: "عدّل كمية كل تركيبة من إدارة الخيارات والمخزون." }, { status: 409 });
  }
  if (guard.user.role === "seller") {
    const limits = ensureSellerLimits(guard.user.id);
    if (product.images.length > limits.maxImagesPerProduct) {
      return Response.json({ error: "تجاوزت حد الصور المسموح به في باقتك." }, { status: 409 });
    }
  }
  const updateProduct = db.transaction(() => {
    db.prepare(`
      UPDATE products SET
        name = ?, description = ?, price = ?, discount = ?, category = ?, images = ?,
        colors = ?, sizes = ?, keywords = ?, stock = ?, status = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      product.name,
      product.description,
      product.price,
      product.discount,
      product.category,
      JSON.stringify(product.images),
      JSON.stringify(product.colors),
      JSON.stringify(product.sizes),
      JSON.stringify(product.keywords),
      hasConfiguredVariants ? existing.stock : product.stock,
      product.status,
      id,
    );
    if (catalogSchemaEnabled) persistCatalogProductData(db, id, catalogData, catalogSchemaEnabled);
    if (!hasConfiguredVariants && variants.length === 1 && variants[0].stock !== product.stock) {
      db.prepare(`
        UPDATE product_variants SET stock = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND product_id = ?
      `).run(product.stock, variants[0].id, id);
      db.prepare(`
        INSERT INTO inventory_movements (
          id, product_id, variant_id, actor_user_id, movement_type,
          quantity_delta, stock_before, stock_after, reference_id
        ) VALUES (?, ?, ?, ?, 'adjustment', ?, ?, ?, 'product-edit')
      `).run(crypto.randomUUID(), id, variants[0].id, guard.user.id,
        product.stock - variants[0].stock, variants[0].stock, product.stock);
    }
    if (catalogSchemaEnabled) refreshCatalogSearchIndex(db, id);
  });
  updateProduct.immediate();
  const updated = db.prepare("SELECT * FROM products WHERE id = ?").get(id) as ProductRecord;
  writeAuditLog({
    actorId: guard.user.id,
    actorRole: guard.user.role === "admin" ? "platform_admin" : "independent_seller",
    action: "product.updated",
    entityType: "product",
    entityId: id,
    changes: { fields: "product" },
  });
  const alertTable = db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='wishlist_price_alerts'",
  ).get();
  if (alertTable) {
    const currentPrice = Math.round(
      updated.price * (1 - updated.discount / 100) * 100,
    ) / 100;
    const alerts = db.prepare(`
      SELECT user_id AS userId,saved_price AS savedPrice,last_alerted_price AS lastAlerted
      FROM wishlist_price_alerts
      WHERE product_id=? AND is_active=1
    `).all(id) as Array<{ userId: string; savedPrice: number; lastAlerted: number | null }>;
    for (const alert of alerts) {
      if (currentPrice < alert.savedPrice &&
          (alert.lastAlerted === null || currentPrice < alert.lastAlerted)) {
        createNotification(db, {
          userId: alert.userId,
          type: "price_alert",
          title: "انخفض سعر منتج في مفضلتك",
          body: `${updated.name} أصبح بسعر ${currentPrice} ₪ بدلاً من ${alert.savedPrice} ₪.`,
          entityType: "product",
          entityId: id,
          dedupeKey: `price:${id}:${currentPrice}`,
        });
        db.prepare(`
          UPDATE wishlist_price_alerts
          SET last_alerted_price=?,updated_at=CURRENT_TIMESTAMP
          WHERE user_id=? AND product_id=? 
        `).run(currentPrice, alert.userId, id);
      }
    }
  }
  return Response.json({ product: toProduct(updated, getProductVariants(id), getProductSpecifications(id)) });
}

export async function DELETE(_request: Request, context: RouteContext) {
  const guard = await requireUser(["admin", "seller"]);
  if (!guard.user) return guard.response;
  if (guard.user.accountType === "company" || guard.user.accountType === "company_employee") {
    return Response.json({ error: "تدار منتجات الشركة من واجهة الشركة وتخضع لموافقة المنصة." }, { status: 403 });
  }
  if (guard.user.role === "seller" && guard.user.sellerStatus !== "approved") {
    return Response.json({ error: "يجب اعتماد حساب البائع أولاً." }, { status: 403 });
  }
  const { id } = await context.params;
  const existing = db.prepare("SELECT seller_id FROM products WHERE id = ?").get(id) as
    | { seller_id: string | null }
    | undefined;
  if (!existing) return Response.json({ error: "المنتج غير موجود." }, { status: 404 });
  if (guard.user.role === "seller" && existing.seller_id !== guard.user.id) {
    return Response.json({ error: "لا يمكنك حذف منتج بائع آخر." }, { status: 403 });
  }
  if (variantPriceRequestsEnabled &&
    db.prepare("SELECT 1 FROM variant_price_requests WHERE product_id=? LIMIT 1").get(id)) {
    return Response.json({ error: "للمنتج سجل طلبات أسعار محفوظ؛ غيّر حالته إلى مخفي بدلاً من حذفه." }, { status: 409 });
  }
  if (catalogSchemaEnabled) db.prepare("DELETE FROM catalog_search WHERE product_id=?").run(id);
  db.prepare("DELETE FROM products WHERE id = ?").run(id);
  writeAuditLog({
    actorId: guard.user.id,
    actorRole: guard.user.role === "admin" ? "platform_admin" : "independent_seller",
    action: "product.deleted",
    entityType: "product",
    entityId: id,
  });
  return Response.json({ ok: true });
}
