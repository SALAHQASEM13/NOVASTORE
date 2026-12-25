import "server-only";

import { db, toProduct, type ProductRecord } from "@/lib/db";
import { countryName } from "@/lib/countries";
import { prioritizeProducts, productLocationRank, productShippingLabel } from "@/lib/product-location";
import { normalizeSearchText } from "@/lib/catalog-search";

export function getAvailableAiProducts(buyerCountryCode: string | null = null, prioritizeLocal = true) {
  const records = db.prepare(`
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
    ORDER BY
      CASE WHEN ? = 1 AND ? IS NOT NULL AND stock_location_verified = 1 AND stock_country_code = ? THEN 0 ELSE 1 END,
      created_at DESC
    LIMIT 80
  `).all(prioritizeLocal ? 1 : 0, buyerCountryCode, buyerCountryCode) as ProductRecord[];

  const products = records.map((record) => {
    const product = toProduct(record);
    return {
      ...product,
      actualPrice: Math.round(product.price * (1 - product.discount / 100) * 100) / 100,
      description: product.description.slice(0, 320),
      stockCountry: product.stockCountryCode ? countryName(product.stockCountryCode) : "",
      shippingStatus: productShippingLabel(product, buyerCountryCode),
    };
  });
  return prioritizeProducts(products, buyerCountryCode, prioritizeLocal);
}

export function rankAiProducts(
  query: string,
  products: ReturnType<typeof getAvailableAiProducts>,
  buyerCountryCode: string | null = null,
  prioritizeLocal = true,
) {
  const queryTerms = new Set(normalizeSearchText(query).split(/\s+/).filter((term) => term.length > 1));
  if (queryTerms.size === 0) return [];

  const ranked = products
    .map((product, index) => {
      const productTerms = new Set(normalizeSearchText([
        product.name,
        product.description,
        product.category,
        product.keywords.join(" "),
        product.colors.join(" "),
        product.sizes.join(" "),
      ].join(" ")).split(/\s+/));
      const score = [...queryTerms].filter((term) => productTerms.has(term)).length;
      return { product, index, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((left, right) =>
      right.score - left.score ||
      (prioritizeLocal
        ? productLocationRank(left.product, buyerCountryCode) - productLocationRank(right.product, buyerCountryCode)
        : 0) ||
      left.index - right.index,
    );

  const bestScore = ranked[0]?.score ?? 0;
  return ranked.filter((entry) => entry.score === bestScore).slice(0, 6).map(({ product }) => product);
}

export function productsForIds<T extends { id: string }>(ids: unknown, products: T[]) {
  if (!Array.isArray(ids)) return [];
  const available = new Map(products.map((product) => [product.id, product]));
  const selected: T[] = [];
  for (const id of ids) {
    if (typeof id !== "string") continue;
    const product = available.get(id);
    if (product && !selected.some((item) => item.id === id)) selected.push(product);
    if (selected.length === 6) break;
  }
  return selected;
}

export function aiCatalogText(products: ReturnType<typeof getAvailableAiProducts>) {
  return JSON.stringify(products.map((product) => ({
    id: product.id,
    name: product.name,
    description: product.description,
    category: product.category,
    price: product.price,
    discountPercent: product.discount,
    actualPrice: product.actualPrice,
    seller: product.sellerName,
    stockCountry: product.stockCountry,
    shippingStatus: product.shippingStatus,
    colors: product.colors.slice(0, 8),
    sizes: product.sizes.slice(0, 8),
    keywords: product.keywords,
    stock: product.stock,
  })));
}

