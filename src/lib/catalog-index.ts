import type Database from "better-sqlite3";
import { normalizeSearchText } from "./catalog-search.ts";

type SearchProduct = {
  id: string;
  name: string;
  description: string;
  seller_name: string;
  category: string;
  keywords: string;
  colors: string;
  sizes: string;
  categoryName: string | null;
  brandName: string | null;
};

function parseList(value: string) {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function refreshCatalogSearchIndex(database: Database.Database, productId: string) {
  const exists = database.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'catalog_search'
  `).get();
  if (!exists) return false;

  const product = database.prepare(`
    SELECT p.id, p.name, p.description, p.seller_name, p.category,
      p.keywords, p.colors, p.sizes, c.name AS categoryName, b.name AS brandName
    FROM products p
    LEFT JOIN product_categories c ON c.id = p.category_id
    LEFT JOIN product_brands b ON b.id = p.brand_id
    WHERE p.id = ?
  `).get(productId) as SearchProduct | undefined;
  database.prepare("DELETE FROM catalog_search WHERE product_id = ?").run(productId);
  if (!product) return true;

  const variants = database.prepare(`
    SELECT sku, options_json FROM product_variants
    WHERE product_id = ? AND active = 1
  `).all(productId) as Array<{ sku: string; options_json: string }>;
  const specifications = database.prepare(`
    SELECT d.name, d.spec_key, d.unit, s.value_text, s.value_number, s.value_boolean
    FROM product_specifications s
    JOIN product_spec_definitions d ON d.id = s.definition_id
    WHERE s.product_id = ?
  `).all(productId) as Array<{
    name: string;
    spec_key: string;
    unit: string;
    value_text: string | null;
    value_number: number | null;
    value_boolean: number | null;
  }>;
  const optionText = variants.flatMap((variant) => {
    let options: Record<string, unknown> = {};
    try {
      options = JSON.parse(variant.options_json) as Record<string, unknown>;
    } catch {
      options = {};
    }
    return [
      variant.sku,
      ...Object.values(options).filter((value): value is string => typeof value === "string"),
    ];
  });
  const specificationText = specifications.flatMap((specification) => [
    specification.name,
    specification.spec_key,
    specification.unit,
    specification.value_text ?? "",
    specification.value_number === null ? "" : String(specification.value_number),
    specification.value_boolean === null ? "" : specification.value_boolean ? "نعم" : "لا",
  ]);
  const searchText = normalizeSearchText([
    product.name,
    product.description,
    product.seller_name,
    product.category,
    product.categoryName ?? "",
    product.brandName ?? "",
    ...parseList(product.keywords),
    ...parseList(product.colors),
    ...parseList(product.sizes),
    ...optionText,
    ...specificationText,
  ].join(" "));
  database.prepare("INSERT INTO catalog_search (product_id, search_text) VALUES (?, ?)")
    .run(product.id, searchText);
  return true;
}

export function refreshAllCatalogSearchIndexes(database: Database.Database) {
  const hasIndex = database.prepare(`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'catalog_search'
  `).get();
  if (!hasIndex) return 0;
  const products = database.prepare("SELECT id FROM products").all() as Array<{ id: string }>;
  const refresh = database.transaction(() => {
    for (const product of products) refreshCatalogSearchIndex(database, product.id);
  });
  refresh();
  return products.length;
}
