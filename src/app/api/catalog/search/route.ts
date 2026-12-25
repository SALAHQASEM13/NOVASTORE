import { currentUser } from "@/lib/auth";
import {
  catalogSchemaEnabled,
  db,
  getProductSpecifications,
  getProductVariants,
  toProduct,
  type ProductRecord,
} from "@/lib/db";
import { normalizeCountryCode } from "@/lib/countries";
import { normalizeSearchText, suggestCatalogProducts } from "@/lib/catalog-search";

type SearchRow = ProductRecord & {
  category_id: string | null;
  brand_id: string | null;
  brand_name: string | null;
  brand_slug: string | null;
  category_name: string | null;
  category_slug: string | null;
  relevance?: number;
};

function filterValue(value: string | null, label: string) {
  if (value === null || value.trim() === "") return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10_000_000) {
    throw new Error(`INVALID_${label}`);
  }
  return parsed;
}

function activeCategory(category: string) {
  const row = db.prepare(`
    SELECT id FROM product_categories WHERE is_active=1 AND (id=? OR slug=?)
  `).get(category, category) as { id: string } | undefined;
  if (!row) return null;
  const ancestry = db.prepare(`
    WITH RECURSIVE ancestors(id,parent_id,is_active) AS (
      SELECT id,parent_id,is_active FROM product_categories WHERE id=?
      UNION ALL
      SELECT parent.id,parent.parent_id,parent.is_active
      FROM product_categories parent JOIN ancestors child ON child.parent_id=parent.id
    )
    SELECT COUNT(*) AS count,SUM(is_active) AS activeCount FROM ancestors
  `).get(row.id) as { count: number; activeCount: number };
  return ancestry.count === ancestry.activeCount ? row.id : null;
}

function productRows(where: string[], parameters: Array<string | number | null>, limit: number, offset = 0, orderBy = "p.created_at DESC") {
  const rows = db.prepare(`
    SELECT p.*, c.name AS category_name, c.slug AS category_slug,
      b.name AS brand_name, b.slug AS brand_slug
    FROM products p
    LEFT JOIN product_categories c ON c.id=p.category_id
    LEFT JOIN product_brands b ON b.id=p.brand_id
    WHERE ${where.join(" AND ")}
    ORDER BY ${orderBy}
    LIMIT ? OFFSET ?
  `).all(...parameters, limit, offset) as SearchRow[];
  return rows.map((row) => ({
    ...toProduct(row, getProductVariants(row.id), getProductSpecifications(row.id)),
    categoryId: row.category_id,
    categoryPathName: row.category_name ?? row.category,
    categorySlug: row.category_slug,
    brandId: row.brand_id,
    brandName: row.brand_name,
    brandSlug: row.brand_slug,
  }));
}

export async function GET(request: Request) {
  if (!catalogSchemaEnabled) {
    return Response.json({ error: "البحث الخادمي للكتالوج غير مفعّل؛ يلزم ترحيل قاعدة الاختبار أولاً." }, { status: 503 });
  }
  const url = new URL(request.url);
  const query = normalizeSearchText(url.searchParams.get("q") ?? "").slice(0, 200);
  const words = query.split(/\s+/).filter(Boolean);
  const requestedPage = Number(url.searchParams.get("page") ?? "1");
  if (!Number.isInteger(requestedPage) || requestedPage < 1 || requestedPage > 10000) {
    return Response.json({ error: "رقم الصفحة غير صالح." }, { status: 400 });
  }
  let minimum: number | null;
  let maximum: number | null;
  try {
    minimum = filterValue(url.searchParams.get("minPrice"), "MIN_PRICE");
    maximum = filterValue(url.searchParams.get("maxPrice"), "MAX_PRICE");
  } catch {
    return Response.json({ error: "حدود السعر غير صالحة." }, { status: 400 });
  }
  if (minimum !== null && maximum !== null && minimum > maximum) {
    return Response.json({ error: "السعر الأدنى أكبر من السعر الأعلى." }, { status: 400 });
  }

  const user = await currentUser();
  const requestedCountry = url.searchParams.get("country");
  const buyerCountryCode = requestedCountry === null
    ? user?.countryCode ?? null
    : normalizeCountryCode(requestedCountry);
  if (requestedCountry !== null && !buyerCountryCode) {
    return Response.json({ error: "رمز البلد غير صالح." }, { status: 400 });
  }
  const prioritizeLocal = url.searchParams.get("prioritizeLocal") === "false"
    ? false
    : url.searchParams.get("prioritizeLocal") === "true"
      ? true
      : user?.prioritizeLocal ?? true;
  const shipping = url.searchParams.get("shipping") ?? "all";
  if (!["all", "local", "international", "ships-here"].includes(shipping)) {
    return Response.json({ error: "مرشح الشحن غير صالح." }, { status: 400 });
  }
  const stockCountry = url.searchParams.get("stockCountry");
  const normalizedStockCountry = stockCountry === null || stockCountry === ""
    ? null
    : normalizeCountryCode(stockCountry);
  if (stockCountry && !normalizedStockCountry) {
    return Response.json({ error: "رمز بلد المخزون غير صالح." }, { status: 400 });
  }
  const sort = url.searchParams.get("sort") ?? "recent";
  if (!["recent", "price-asc", "price-desc", "discount-desc"].includes(sort)) {
    return Response.json({ error: "طريقة الترتيب غير صالحة." }, { status: 400 });
  }
  const color = url.searchParams.get("color")?.trim() ?? "";
  const size = url.searchParams.get("size")?.trim() ?? "";
  if (color.length > 80 || size.length > 80) return Response.json({ error: "قيمة الخيار طويلة جداً." }, { status: 400 });
  const discountOnly = url.searchParams.get("discounted") === "true";
  const category = url.searchParams.get("category");
  const categoryId = category ? activeCategory(category) : null;
  if (category && !categoryId) return Response.json({ error: "التصنيف غير موجود أو غير متاح." }, { status: 404 });
  const brand = url.searchParams.get("brand");
  const brandId = brand
    ? (db.prepare("SELECT id FROM product_brands WHERE is_active=1 AND (id=? OR slug=?)").get(brand, brand) as { id: string } | undefined)?.id ?? null
    : null;
  if (brand && !brandId) return Response.json({ error: "العلامة التجارية غير موجودة أو غير متاحة." }, { status: 404 });

  const where: string[] = [
    "p.status='published'",
    "p.stock>0",
    "p.id NOT LIKE 'seed-%'",
    "(p.seller_id IS NULL OR p.seller_id IN (SELECT id FROM users WHERE is_active=1 AND (role!='seller' OR seller_status='approved')))",
    "(p.company_id IS NULL OR p.company_id IN (SELECT id FROM companies WHERE verification_status='verified' AND is_active=1))",
    "EXISTS (SELECT 1 FROM product_variants available WHERE available.product_id=p.id AND available.active=1 AND available.stock>0)",
    `(p.category_id IS NULL OR p.category_id IN (
      WITH RECURSIVE visible_categories(id,parent_id) AS (
        SELECT id,parent_id FROM product_categories WHERE parent_id IS NULL AND is_active=1
        UNION ALL
        SELECT child.id,child.parent_id FROM product_categories child
        JOIN visible_categories parent ON child.parent_id=parent.id WHERE child.is_active=1
      ) SELECT id FROM visible_categories
    ))`,
    "(p.brand_id IS NULL OR EXISTS (SELECT 1 FROM product_brands active_brand WHERE active_brand.id=p.brand_id AND active_brand.is_active=1))",
  ];
  const parameters: Array<string | number | null> = [];
  if (categoryId) {
    where.push(`p.category_id IN (
      WITH RECURSIVE descendants(id) AS (
        SELECT id FROM product_categories WHERE id=? AND is_active=1
        UNION ALL SELECT child.id FROM product_categories child JOIN descendants parent ON child.parent_id=parent.id WHERE child.is_active=1
      ) SELECT id FROM descendants
    )`);
    parameters.push(categoryId);
  }
  if (brandId) {
    where.push("p.brand_id=?");
    parameters.push(brandId);
  }
  if (minimum !== null || maximum !== null) {
    where.push(`EXISTS (
      SELECT 1 FROM product_variants price_variant
      WHERE price_variant.product_id=p.id AND price_variant.active=1 AND price_variant.stock>0
        AND (COALESCE(price_variant.price_override,p.price)*(100-p.discount)/100)>=COALESCE(?,0)
        AND (COALESCE(price_variant.price_override,p.price)*(100-p.discount)/100)<=COALESCE(?,10000001)
    )`);
    parameters.push(minimum, maximum);
  }
  if (discountOnly) where.push("p.discount>0");

  const optionExists = (key: "color" | "size", value: string) => {
    if (!value) return;
    const aliases = key === "color" ? ["color", "colour", "اللون"] : ["size", "المقاس"];
    const jsonColumn = key === "color" ? "p.colors" : "p.sizes";
    where.push(`EXISTS (
      SELECT 1 FROM product_variants selected_variant
      WHERE selected_variant.product_id=p.id AND selected_variant.active=1 AND selected_variant.stock>0
        AND (
          EXISTS (
            SELECT 1 FROM json_each(selected_variant.options_json) selected_option
            WHERE lower(selected_option.key) IN (${aliases.map(() => "?").join(",")})
              AND selected_option.value=?
          )
          OR (
            NOT EXISTS (
              SELECT 1 FROM product_variants any_variant,json_each(any_variant.options_json) any_option
              WHERE any_variant.product_id=p.id AND any_variant.active=1
                AND lower(any_option.key) IN (${aliases.map(() => "?").join(",")})
            )
            AND EXISTS (SELECT 1 FROM json_each(${jsonColumn}) legacy_option WHERE legacy_option.value=?)
          )
        )
    )`);
    parameters.push(...aliases, value, ...aliases, value);
  };
  optionExists("color", color);
  optionExists("size", size);

  if (normalizedStockCountry) {
    where.push("p.stock_location_verified=1 AND p.stock_country_code=?");
    parameters.push(normalizedStockCountry);
  }
  if (shipping === "local") {
    if (!buyerCountryCode) return Response.json({ error: "حدد بلد الحساب لعرض المخزون المحلي." }, { status: 400 });
    where.push("p.stock_location_verified=1 AND p.stock_country_code=?");
    parameters.push(buyerCountryCode);
  } else if (shipping === "international") {
    where.push("p.stock_location_verified=1 AND (p.stock_country_code IS NULL OR p.stock_country_code!=?)");
    parameters.push(buyerCountryCode ?? "");
  } else if (shipping === "ships-here") {
    if (!buyerCountryCode) return Response.json({ error: "حدد بلد الحساب لعرض البائعين الذين يشحنون إليه." }, { status: 400 });
    where.push("p.shipping_verified=1 AND EXISTS (SELECT 1 FROM json_each(p.shipping_country_codes) shipping_country WHERE shipping_country.value=?)");
    parameters.push(buyerCountryCode);
  }

  const specificationFilter = url.searchParams.get("specifications");
  if (specificationFilter) {
    let selectedSpecifications: unknown;
    try {
      selectedSpecifications = JSON.parse(specificationFilter);
    } catch {
      return Response.json({ error: "فلاتر المواصفات غير صالحة." }, { status: 400 });
    }
    if (!selectedSpecifications || typeof selectedSpecifications !== "object" || Array.isArray(selectedSpecifications) ||
      Object.keys(selectedSpecifications).length > 20) {
      return Response.json({ error: "فلاتر المواصفات غير صالحة." }, { status: 400 });
    }
    for (const [definitionId, rawValue] of Object.entries(selectedSpecifications as Record<string, unknown>)) {
      const definition = db.prepare(`
        SELECT definition.data_type FROM product_spec_definitions definition
        WHERE definition.id=? AND definition.is_filterable=1 AND definition.category_id IN (
          WITH RECURSIVE visible_categories(id,parent_id) AS (
            SELECT id,parent_id FROM product_categories WHERE parent_id IS NULL AND is_active=1
            UNION ALL
            SELECT child.id,child.parent_id FROM product_categories child
            JOIN visible_categories parent ON child.parent_id=parent.id WHERE child.is_active=1
          ) SELECT id FROM visible_categories
        )
      `).get(definitionId) as { data_type: string } | undefined;
      if (!definition) {
        return Response.json({ error: "مواصفة الفلتر غير متاحة." }, { status: 400 });
      }
      const column = definition.data_type === "number" ? "value_number"
        : definition.data_type === "boolean" ? "value_boolean" : "value_text";
      let value: string | number;
      if (definition.data_type === "number") {
        const numeric = typeof rawValue === "number" ? rawValue : typeof rawValue === "string" ? Number(rawValue) : Number.NaN;
        if (!Number.isFinite(numeric)) return Response.json({ error: "قيمة فلتر المواصفة الرقمية غير صالحة." }, { status: 400 });
        value = numeric;
      } else if (definition.data_type === "boolean") {
        if (typeof rawValue !== "boolean" && rawValue !== "true" && rawValue !== "false") {
          return Response.json({ error: "قيمة فلتر المواصفة غير صالحة." }, { status: 400 });
        }
        value = Number(rawValue === true || rawValue === "true");
      } else {
        if (typeof rawValue !== "string" || rawValue.length > 500) {
          return Response.json({ error: "قيمة فلتر المواصفة النصية غير صالحة." }, { status: 400 });
        }
        value = rawValue;
      }
      where.push(`EXISTS (SELECT 1 FROM product_specifications specification
        WHERE specification.product_id=p.id AND specification.definition_id=? AND specification.${column}=?)`);
      parameters.push(definitionId, value);
    }
  }

  const filteredWhere = [...where];
  const filteredParameters = [...parameters];
  const ftsQuery = words.map((word) => `"${word.replace(/"/g, '""')}"*`).join(" AND ");
  if (ftsQuery) {
    where.push("p.id IN (SELECT product_id FROM catalog_search WHERE catalog_search MATCH ?)");
    parameters.push(ftsQuery);
  }
  const pageSize = 24;
  const sortExpression = sort === "price-asc"
    ? "(SELECT MIN(COALESCE(v.price_override,p.price)*(100-p.discount)/100) FROM product_variants v WHERE v.product_id=p.id AND v.active=1 AND v.stock>0) ASC"
    : sort === "price-desc"
      ? "(SELECT MAX(COALESCE(v.price_override,p.price)*(100-p.discount)/100) FROM product_variants v WHERE v.product_id=p.id AND v.active=1 AND v.stock>0) DESC"
      : sort === "discount-desc" ? "p.discount DESC" : "p.created_at DESC";
  const localOrder = prioritizeLocal && buyerCountryCode
    ? `CASE WHEN p.stock_location_verified=1 AND p.stock_country_code=${JSON.stringify(buyerCountryCode)} THEN 0 ELSE 1 END, `
    : "";
  const orderBy = `${localOrder}${sortExpression},p.created_at DESC`;
  const total = (db.prepare(`
    SELECT COUNT(*) AS count FROM products p
    WHERE ${where.join(" AND ")}
  `).get(...parameters) as { count: number }).count;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, pageCount);
  const products = productRows(where, parameters, pageSize, (page - 1) * pageSize, orderBy);

  let suggestions: ReturnType<typeof productRows> = [];
  if (words.length > 0) {
    const exactRows = productRows(where, parameters, 5, 0, orderBy);
    if (exactRows.length > 0) {
      suggestions = exactRows;
    } else {
      const prefixTerms = words.map((word) => word.length > 3 ? word.slice(0, word.length - 1) : word)
        .map((word) => `"${word.replace(/"/g, '""')}"*`).join(" OR ");
      const candidateWhere = [...filteredWhere, "p.id IN (SELECT product_id FROM catalog_search WHERE catalog_search MATCH ?)"];
      const candidates = productRows(candidateWhere, [...filteredParameters, prefixTerms], 100);
      suggestions = suggestCatalogProducts(query, candidates, 5);
    }
  }
  return Response.json({
    products,
    suggestions,
    pagination: { page, pageSize, total, pages: pageCount },
    buyerCountryCode,
    prioritizeLocal,
  });
}
