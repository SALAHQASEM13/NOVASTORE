export type CatalogSearchProduct = {
  id: string;
  name: string;
  description: string;
  sellerName: string;
  category: string;
  keywords: string[];
  colors: string[];
  sizes: string[];
  variants?: Array<{
    sku: string;
    options: Record<string, string>;
    active: boolean;
    stock?: number;
  }>;
};

export function normalizeSearchText(value: string) {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("ar")
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ـ/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function searchableText(product: CatalogSearchProduct) {
  return normalizeSearchText([
    product.name,
    product.description,
    product.sellerName,
    product.category,
    ...product.keywords,
    ...product.colors,
    ...product.sizes,
    ...(product.variants ?? [])
      .filter((variant) => variant.active)
      .flatMap((variant) => [variant.sku, ...Object.values(variant.options)]),
  ].join(" "));
}

export function matchesCatalogProduct(product: CatalogSearchProduct, query: string) {
  const terms = normalizeSearchText(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const text = searchableText(product);
  return terms.every((term) => text.includes(term));
}

export function availableCatalogOptionValues(product: CatalogSearchProduct, key: "color" | "size") {
  const variants = product.variants ?? [];
  const aliases = key === "color" ? ["color", "colour", "اللون"] : ["size", "المقاس"];
  const hasOption = variants.some((variant) =>
    Object.keys(variant.options).some((option) => aliases.includes(option.toLocaleLowerCase())),
  );
  if (!hasOption) return key === "color" ? product.colors : product.sizes;

  return [...new Set(variants
    .filter((variant) => variant.active && (variant.stock ?? 0) > 0)
    .flatMap((variant) => Object.entries(variant.options)
      .filter(([option]) => aliases.includes(option.toLocaleLowerCase()))
      .map(([, value]) => value)))];
}

function editDistance(left: string, right: string, limit: number) {
  const a = Array.from(left);
  const b = Array.from(right);
  if (Math.abs(a.length - b.length) > limit) return limit + 1;

  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let row = 1; row <= a.length; row++) {
    const current = [row];
    let rowMinimum = row;
    for (let column = 1; column <= b.length; column++) {
      const cost = a[row - 1] === b[column - 1] ? 0 : 1;
      const distance = Math.min(
        previous[column] + 1,
        current[column - 1] + 1,
        previous[column - 1] + cost,
      );
      current.push(distance);
      rowMinimum = Math.min(rowMinimum, distance);
    }
    if (rowMinimum > limit) return limit + 1;
    previous = current;
  }
  return previous[b.length];
}

export function suggestCatalogProducts<T extends CatalogSearchProduct>(
  query: string,
  products: T[],
  limit = 3,
) {
  const terms = normalizeSearchText(query).split(/\s+/).filter((term) => term.length >= 3);
  if (terms.length === 0 || !Number.isInteger(limit) || limit < 1) return [];

  const ranked = products.map((product, index) => {
    const words = [...new Set(normalizeSearchText([
      product.name,
      product.category,
      ...product.keywords,
      ...product.colors,
      ...product.sizes,
    ].join(" ")).split(/\s+/).filter((word) => word.length >= 3))];
    let matchedTerms = 0;
    let changedTerms = 0;
    let totalDistance = 0;

    for (const term of terms) {
      const threshold = term.length >= 8 ? 2 : 1;
      const nearest = words.reduce((best, word) => {
        const distance = word === term || word.startsWith(term)
          ? 0
          : editDistance(term, word, threshold);
        const ratio = distance / Math.max(term.length, word.length, 1);
        return ratio < best.ratio ? { distance, ratio } : best;
      }, { distance: threshold + 1, ratio: Number.POSITIVE_INFINITY });
      if (nearest.distance <= threshold && nearest.ratio <= 0.3) {
        matchedTerms++;
        if (nearest.distance > 0) changedTerms++;
        totalDistance += nearest.distance;
      }
    }

    return { product, index, matchedTerms, changedTerms, totalDistance };
  });

  const minimumMatches = Math.max(1, Math.ceil(terms.length * 0.6));
  return ranked
    .filter((entry) => entry.changedTerms > 0 && entry.matchedTerms >= minimumMatches)
    .sort((left, right) =>
      right.matchedTerms - left.matchedTerms ||
      left.totalDistance - right.totalDistance ||
      left.index - right.index,
    )
    .slice(0, limit)
    .map(({ product }) => product);
}
