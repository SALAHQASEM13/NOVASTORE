import type Database from "better-sqlite3";
import type { ProductInput } from "@/lib/product-input";

type ExistingCatalogData = { category_id?: string | null; brand_id?: string | null };
type ProductSpecificationInput = { definitionId: string; value: string | number | boolean };

export type CatalogProductData = {
  categoryId: string | null;
  brandId: string | null;
  categoryName: string;
  specifications: ProductSpecificationInput[] | null;
};

function invalid(code: string): never {
  throw new Error(code);
}

export function validateCatalogProductData(
  database: Database.Database,
  input: ProductInput,
  existing?: ExistingCatalogData,
  catalogEnabled = true,
): CatalogProductData {
  const catalogFieldsSubmitted = input.categoryId !== undefined ||
    input.brandId !== undefined || input.specifications !== undefined;
  if (!catalogEnabled) {
    if (catalogFieldsSubmitted) invalid("CATALOG_SCHEMA_UNAVAILABLE");
    return { categoryId: null, brandId: null, categoryName: input.category, specifications: null };
  }

  const categoryId = input.categoryId === undefined ? existing?.category_id ?? null : input.categoryId;
  const brandId = input.brandId === undefined ? existing?.brand_id ?? null : input.brandId;
  if (!existing && !categoryId) invalid("CATALOG_CATEGORY_REQUIRED");
  let categoryName = input.category;
  if (categoryId) {
    const category = database.prepare("SELECT name FROM product_categories WHERE id=? AND is_active=1").get(categoryId) as { name: string } | undefined;
    if (!category) invalid("CATALOG_CATEGORY_INVALID");
    categoryName = category.name;
  }
  if (brandId && !database.prepare("SELECT id FROM product_brands WHERE id=? AND is_active=1").get(brandId)) {
    invalid("CATALOG_BRAND_INVALID");
  }
  if (input.specifications === undefined) {
    return { categoryId, brandId, categoryName, specifications: null };
  }
  if (!categoryId && Object.keys(input.specifications).length > 0) invalid("CATALOG_SPECIFICATION_CATEGORY_REQUIRED");

  const applicableCategories = categoryId ? database.prepare(`
    WITH RECURSIVE category_path(id,parent_id,is_active) AS (
      SELECT id,parent_id,is_active FROM product_categories WHERE id=?
      UNION ALL
      SELECT parent.id,parent.parent_id,parent.is_active
      FROM product_categories parent JOIN category_path child ON child.parent_id=parent.id
    )
    SELECT id,is_active AS active FROM category_path
  `).all(categoryId) as Array<{ id: string; active: number }> : [];
  if (applicableCategories.some((category) => category.active !== 1)) invalid("CATALOG_CATEGORY_INVALID");
  const categoryIds = applicableCategories.map((category) => category.id);
  if (categoryId && categoryIds.length === 0) invalid("CATALOG_CATEGORY_INVALID");
  const definitions = categoryIds.length
    ? database.prepare(`
      SELECT id,category_id AS categoryId,data_type AS dataType,is_required AS required
      FROM product_spec_definitions WHERE category_id IN (${categoryIds.map(() => "?").join(",")})
    `).all(...categoryIds) as Array<{
      id: string;
      categoryId: string;
      dataType: "text" | "number" | "boolean";
      required: number;
    }>
    : [];
  const byId = new Map(definitions.map((definition) => [definition.id, definition]));
  const values = Object.entries(input.specifications);
  if (values.some(([definitionId]) => !byId.has(definitionId))) invalid("CATALOG_SPECIFICATION_INVALID");
  const specifications: ProductSpecificationInput[] = [];
  for (const [definitionId, rawValue] of values) {
    const definition = byId.get(definitionId)!;
    if (definition.dataType === "text") {
      if (typeof rawValue !== "string" || !rawValue.trim() || rawValue.trim().length > 500) invalid("CATALOG_SPECIFICATION_VALUE_INVALID");
      specifications.push({ definitionId, value: rawValue.trim() });
    } else if (definition.dataType === "number") {
      if (typeof rawValue !== "number" || !Number.isFinite(rawValue) || Math.abs(rawValue) > 1_000_000_000) invalid("CATALOG_SPECIFICATION_VALUE_INVALID");
      specifications.push({ definitionId, value: rawValue });
    } else {
      if (typeof rawValue !== "boolean") invalid("CATALOG_SPECIFICATION_VALUE_INVALID");
      specifications.push({ definitionId, value: rawValue });
    }
  }
  for (const definition of definitions) {
    if (definition.required && !values.some(([definitionId, value]) =>
      definitionId === definition.id && value !== "" && value !== null && value !== undefined)) {
      invalid("CATALOG_SPECIFICATION_REQUIRED");
    }
  }
  return { categoryId, brandId, categoryName, specifications };
}

export function persistCatalogProductData(
  database: Database.Database,
  productId: string,
  catalog: CatalogProductData,
  catalogEnabled = true,
) {
  if (!catalogEnabled) return;
  database.prepare("UPDATE products SET category_id=?,brand_id=?,category=? WHERE id=?")
    .run(catalog.categoryId, catalog.brandId, catalog.categoryName, productId);
  if (catalog.specifications === null) return;
  database.prepare("DELETE FROM product_specifications WHERE product_id=?").run(productId);
  const insert = database.prepare(`
    INSERT INTO product_specifications
      (product_id,definition_id,value_text,value_number,value_boolean)
    VALUES (?,?,?,?,?)
  `);
  for (const specification of catalog.specifications) {
    insert.run(
      productId,
      specification.definitionId,
      typeof specification.value === "string" ? specification.value : null,
      typeof specification.value === "number" ? specification.value : null,
      typeof specification.value === "boolean" ? Number(specification.value) : null,
    );
  }
}
