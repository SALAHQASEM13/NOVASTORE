import assert from "node:assert/strict";
import test from "node:test";
import {
  availableCatalogOptionValues,
  matchesCatalogProduct,
  normalizeSearchText,
  suggestCatalogProducts,
} from "../src/lib/catalog-search.ts";

const products = [
  {
    id: "shirt",
    name: "قميص أزرق",
    description: "قماش قطني للاستخدام اليومي",
    sellerName: "متجر NOVA",
    category: "ملابس",
    keywords: ["صيفي"],
    colors: ["أزرق"],
    sizes: ["S", "M"],
    variants: [{ sku: "SKU-S-BLUE", options: { size: "S", color: "أزرق" }, active: true, stock: 3 }],
  },
  {
    id: "watch",
    name: "ساعة كلاسيكية",
    description: "تصميم أنيق",
    sellerName: "متجر آخر",
    category: "ساعات",
    keywords: ["هدية"],
    colors: [],
    sizes: [],
    variants: [],
  },
];

test("Arabic search normalization folds alef forms, diacritics and tatweel", () => {
  assert.equal(normalizeSearchText("أَزْرَقـ"), "ازرق");
});

test("catalog search matches multiple terms across product options and SKU", () => {
  assert.equal(matchesCatalogProduct(products[0], "قميص SKU-S-BLUE"), true);
  assert.equal(matchesCatalogProduct(products[0], "NOVA صيفي S"), true);
  assert.equal(matchesCatalogProduct(products[1], "NOVA صيفي"), false);
});

test("catalog facets only include option values with stock", () => {
  const product = {
    ...products[0],
    colors: ["أزرق", "أحمر"],
    sizes: ["S", "M"],
    variants: [
      { sku: "BLUE-S", options: { color: "أزرق", size: "S" }, active: true, stock: 2 },
      { sku: "RED-M", options: { color: "أحمر", size: "M" }, active: true, stock: 0 },
    ],
  };
  assert.deepEqual(availableCatalogOptionValues(product, "color"), ["أزرق"]);
  assert.deepEqual(availableCatalogOptionValues(product, "size"), ["S"]);
});

test("search suggestions correct a nearby Arabic typo without suggesting exact matches", () => {
  assert.deepEqual(suggestCatalogProducts("قمص أزرق", products).map((product) => product.id), ["shirt"]);
  assert.deepEqual(suggestCatalogProducts("قميص أزرق", products), []);
  assert.deepEqual(suggestCatalogProducts("منتج لا وجود له", products), []);
});
