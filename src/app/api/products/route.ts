import { catalogSchemaEnabled, db, getProductSpecifications, getProductVariants, productVariantsEnabled, toProduct, type ProductRecord } from "@/lib/db";
import { currentUser, requireUser } from "@/lib/auth";
import { parseProductInput } from "@/lib/product-input";
import { ensureSellerLimits, writeAuditLog } from "@/lib/company";
import { normalizeCountryCode } from "@/lib/countries";
import { prioritizeProducts } from "@/lib/product-location";
import { randomUUID } from "node:crypto";
import { validateCatalogProductData, persistCatalogProductData } from "@/lib/catalog-product-data";
import { refreshCatalogSearchIndex } from "@/lib/catalog-index";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const manage = url.searchParams.get("manage") === "1";
  if (!manage) {
    const user = await currentUser();
    const requestedCountry = url.searchParams.get("country");
    const buyerCountryCode = requestedCountry === null
      ? user?.countryCode ?? null
      : normalizeCountryCode(requestedCountry);
    if (requestedCountry !== null && !buyerCountryCode) {
      return Response.json({ error: "رمز البلد غير صالح." }, { status: 400 });
    }
    const preferLocalParam = url.searchParams.get("prioritizeLocal");
    const prioritizeLocal = preferLocalParam === "true"
      ? true
      : preferLocalParam === "false"
        ? false
        : user?.prioritizeLocal ?? true;
    const shippingFilter = url.searchParams.get("shipping");
    if (shippingFilter && !["local", "international", "ships-here"].includes(shippingFilter)) {
      return Response.json({ error: "مرشح الشحن غير صالح." }, { status: 400 });
    }
    const stockCountryFilter = url.searchParams.get("stockCountry");
    const normalizedStockCountry = stockCountryFilter === null ? null : normalizeCountryCode(stockCountryFilter);
    if (stockCountryFilter !== null && !normalizedStockCountry) {
      return Response.json({ error: "رمز بلد المخزون غير صالح." }, { status: 400 });
    }

    const catalogEligibility = catalogSchemaEnabled ? `
        AND (
          category_id IS NULL OR category_id IN (
            WITH RECURSIVE visible_categories(id,parent_id) AS (
              SELECT id,parent_id FROM product_categories WHERE parent_id IS NULL AND is_active=1
              UNION ALL
              SELECT child.id,child.parent_id FROM product_categories child
              JOIN visible_categories parent ON child.parent_id=parent.id WHERE child.is_active=1
            ) SELECT id FROM visible_categories
          )
        )
        AND (brand_id IS NULL OR brand_id IN (SELECT id FROM product_brands WHERE is_active=1))
    ` : "";
    const products = db.prepare(`
      SELECT * FROM products
      WHERE status = 'published' AND stock > 0 AND id NOT LIKE 'seed-%'
        AND (
          seller_id IS NULL OR seller_id IN (
            SELECT id FROM users
            WHERE is_active = 1 AND (role != 'seller' OR seller_status = 'approved')
          )
        )
        AND (
          company_id IS NULL OR company_id IN (
            SELECT id FROM companies WHERE verification_status = 'verified' AND is_active = 1
          )
        )
        ${catalogEligibility}
      ORDER BY created_at DESC
    `).all() as ProductRecord[];
    let mapped = products.map((product) => toProduct(product, getProductVariants(product.id)));
    if (normalizedStockCountry) {
        mapped = mapped.filter((product) =>
          product.stockLocationVerified && product.stockCountryCode === normalizedStockCountry);
    }
    if (shippingFilter === "local") {
        mapped = mapped.filter((product) =>
          !!buyerCountryCode && product.stockLocationVerified && product.stockCountryCode === buyerCountryCode);
    } else if (shippingFilter === "international") {
        mapped = mapped.filter((product) =>
          product.stockLocationVerified && (!buyerCountryCode || product.stockCountryCode !== buyerCountryCode));
    } else if (shippingFilter === "ships-here") {
        mapped = mapped.filter((product) =>
          !!buyerCountryCode &&
          product.shippingVerified &&
          product.shippingCountryCodes.includes(buyerCountryCode));
    }
    return Response.json({
        products: prioritizeProducts(mapped, buyerCountryCode, prioritizeLocal),
        buyerCountryCode,
        prioritizeLocal,
    });
  }

  const guard = await requireUser(["admin", "seller"]);
  if (!guard.user) return guard.response;
  if (guard.user.accountType === "company" || guard.user.accountType === "company_employee") {
    return Response.json({ error: "تدار منتجات الشركة من واجهة الشركة وتخضع لموافقة المنصة." }, { status: 403 });
  }
  if (guard.user.role === "seller" && guard.user.sellerStatus !== "approved") {
    return Response.json({ error: "يجب اعتماد حساب البائع قبل إدارة المنتجات." }, { status: 403 });
  }

  const products = guard.user.role === "admin"
    ? db.prepare("SELECT * FROM products ORDER BY created_at DESC").all() as ProductRecord[]
    : db.prepare("SELECT * FROM products WHERE seller_id = ? ORDER BY created_at DESC").all(guard.user.id) as ProductRecord[];
  return Response.json({ products: products.map((product) =>
    toProduct(product, getProductVariants(product.id), getProductSpecifications(product.id))) });
}

export async function POST(request: Request) {
  const guard = await requireUser(["admin", "seller"]);
  if (!guard.user) return guard.response;
  if (guard.user.accountType === "company" || guard.user.accountType === "company_employee") {
    return Response.json({ error: "تدار منتجات الشركة من واجهة الشركة وتخضع لموافقة المنصة." }, { status: 403 });
  }
  if (guard.user.role === "seller" && guard.user.sellerStatus !== "approved") {
    return Response.json({ error: "يجب اعتماد حساب البائع قبل نشر المنتجات." }, { status: 403 });
  }

  const body: unknown = await request.json().catch(() => null);
  const product = parseProductInput(body);
  if (!product) return Response.json({ error: "تحقق من بيانات المنتج والصور." }, { status: 400 });
  let catalogData;
  try {
    catalogData = validateCatalogProductData(db, product, undefined, catalogSchemaEnabled);
  } catch (error) {
    return catalogProductError(error);
  }
  if (guard.user.role === "seller") {
    const limits = ensureSellerLimits(guard.user.id);
    const count = (db.prepare("SELECT COUNT(*) AS count FROM products WHERE seller_id = ? AND company_id IS NULL").get(guard.user.id) as { count: number }).count;
    if (count >= limits.maxProducts || product.images.length > limits.maxImagesPerProduct) {
      return Response.json({ error: "تجاوزت حد المنتجات أو الصور المسموح به في باقتك." }, { status: 409 });
    }
  }

  const id = crypto.randomUUID();
  const sellerLocation = guard.user.role === "seller" && guard.user.inventoryVerified
    ? {
      countryCode: guard.user.inventoryCountryCode,
      city: guard.user.inventoryCity,
      shippingCountryCodes: guard.user.shippingVerified ? guard.user.shippingCountryCodes : [],
      shippingVerified: guard.user.shippingVerified,
    }
    : null;
  const variantId = randomUUID();
  const sku = `NV-${randomUUID().replaceAll("-", "").slice(0, 20).toUpperCase()}`;
  const createProduct = db.transaction(() => {
    db.prepare(`
    INSERT INTO products
      (
        id, seller_id, seller_name, name, description, price, discount, category,
        images, colors, sizes, keywords, stock, status,
        stock_country_code, stock_city, stock_location_verified, shipping_country_codes, shipping_verified
      )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
    id,
    guard.user.role === "seller" ? guard.user.id : null,
    guard.user.role === "seller" ? guard.user.name : "NOVA STORE",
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
    product.status,
    sellerLocation?.countryCode ?? null,
    sellerLocation?.city ?? "",
    sellerLocation ? 1 : 0,
    JSON.stringify(sellerLocation?.shippingCountryCodes ?? []),
    sellerLocation?.shippingVerified ? 1 : 0,
    );
    if (catalogSchemaEnabled) persistCatalogProductData(db, id, catalogData, catalogSchemaEnabled);
    if (productVariantsEnabled) {
      db.prepare(`
      INSERT INTO product_variants (id, product_id, sku, options_json, stock)
      VALUES (?, ?, ?, '{}', ?)
      `).run(variantId, id, sku, product.stock);
    }
    if (productVariantsEnabled && product.stock > 0) {
      db.prepare(`
        INSERT INTO inventory_movements (
          id, product_id, variant_id, actor_user_id, movement_type,
          quantity_delta, stock_before, stock_after, reference_id
        ) VALUES (?, ?, ?, ?, 'adjustment', ?, 0, ?, 'product-created')
      `).run(randomUUID(), id, variantId, guard.user.id, product.stock, product.stock);
    }
    if (catalogSchemaEnabled) refreshCatalogSearchIndex(db, id);
  });
  try {
    createProduct.immediate();
  } catch (error) {
    if (error instanceof Error && "code" in error && String(error.code).startsWith("SQLITE_CONSTRAINT")) {
      return Response.json({ error: "تعذر ربط المنتج بالتصنيف أو العلامة أو المواصفات المحددة." }, { status: 409 });
    }
    throw error;
  }
  const created = db.prepare("SELECT * FROM products WHERE id = ?").get(id) as ProductRecord;
  writeAuditLog({
    actorId: guard.user.id,
    actorRole: guard.user.role === "admin" ? "platform_admin" : "independent_seller",
    action: "product.created",
    entityType: "product",
    entityId: id,
    changes: { status: product.status, stock: product.stock },
  });
  return Response.json({ product: toProduct(created, getProductVariants(id), getProductSpecifications(id)) }, { status: 201 });
}

function catalogProductError(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  const messages: Record<string, { text: string; status: number }> = {
    CATALOG_SCHEMA_UNAVAILABLE: { text: "كتالوج الاختبار غير مهيأ بعد.", status: 503 },
    CATALOG_CATEGORY_INVALID: { text: "التصنيف غير موجود أو غير متاح.", status: 400 },
    CATALOG_CATEGORY_REQUIRED: { text: "اختر تصنيفاً صالحاً للمنتج.", status: 400 },
    CATALOG_BRAND_INVALID: { text: "العلامة التجارية غير موجودة أو غير متاحة.", status: 400 },
    CATALOG_SPECIFICATION_CATEGORY_REQUIRED: { text: "اختر تصنيفاً قبل إدخال المواصفات.", status: 400 },
    CATALOG_SPECIFICATION_INVALID: { text: "تتضمن المواصفات حقلاً غير معرّف لهذا التصنيف.", status: 400 },
    CATALOG_SPECIFICATION_VALUE_INVALID: { text: "إحدى قيم المواصفات لا تطابق نوعها أو طولها.", status: 400 },
    CATALOG_SPECIFICATION_REQUIRED: { text: "أكمل المواصفات المطلوبة لهذا التصنيف.", status: 400 },
  };
  const result = messages[message];
  return Response.json({ error: result?.text ?? "تعذر حفظ بيانات الكتالوج." }, { status: result?.status ?? 400 });
}
