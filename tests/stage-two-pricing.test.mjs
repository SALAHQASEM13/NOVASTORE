import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { migrateProductVariants } from "../scripts/migrate-product-variants.mjs";
import { migrateCatalogFoundation } from "../scripts/migrate-catalog-foundation.mjs";
import { createVariantPriceRequests, decideVariantPriceRequest } from "../src/lib/variant-price-requests.ts";
import { updateProductVariants } from "../src/lib/product-variants.ts";
import { parseProductInput } from "../src/lib/product-input.ts";
import { persistCatalogProductData, validateCatalogProductData } from "../src/lib/catalog-product-data.ts";
import { refreshCatalogSearchIndex } from "../src/lib/catalog-index.ts";

function fixture() {
  const database = new Database(":memory:");
  database.pragma("foreign_keys = ON");
  database.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL, seller_status TEXT NOT NULL DEFAULT 'approved'
    );
    CREATE TABLE companies (
      id TEXT PRIMARY KEY, trading_name TEXT NOT NULL
    );
    CREATE TABLE products (
      id TEXT PRIMARY KEY, seller_id TEXT REFERENCES users(id), company_id TEXT REFERENCES companies(id),
      seller_name TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL,
      price REAL NOT NULL, discount REAL NOT NULL DEFAULT 0, category TEXT NOT NULL,
      images TEXT NOT NULL DEFAULT '[]', colors TEXT NOT NULL DEFAULT '[]',
      sizes TEXT NOT NULL DEFAULT '[]', keywords TEXT NOT NULL DEFAULT '[]',
      stock INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'published',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE orders (id TEXT PRIMARY KEY);
    CREATE TABLE order_items (
      id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id),
      product_id TEXT REFERENCES products(id), product_name TEXT NOT NULL,
      quantity INTEGER NOT NULL, unit_price REAL NOT NULL, size TEXT NOT NULL DEFAULT ''
    );
    INSERT INTO users (id,name,email,role) VALUES
      ('owner','بائع المالك','owner@example.test','seller'),
      ('other','بائع آخر','other@example.test','seller'),
      ('admin','مدير الاختبار','admin@example.test','admin'),
      ('buyer','مشتري الاختبار','buyer@example.test','customer'),
      ('company-user','موظف الشركة','company@example.test','seller');
    INSERT INTO companies (id,trading_name) VALUES ('company-1','شركة الاختبار');
    INSERT INTO products
      (id,seller_id,seller_name,name,description,price,category,stock,status)
      VALUES ('shirt','owner','بائع المالك','قميص أزرق','قميص قطني','80','ملابس',5,'published'),
      ('company-shirt','owner','شركة الاختبار','قميص شركة','قميص قطني','90','ملابس',2,'published');
    UPDATE products SET company_id='company-1', seller_id=NULL WHERE id='company-shirt';
    INSERT INTO orders (id) VALUES ('old-order');
  `);
  migrateProductVariants(database);
  updateProductVariants(database, "shirt", "owner", [
    { options: { color: "أزرق", size: "S" }, priceOverride: 50, stock: 2 },
    { options: { color: "أزرق", size: "M" }, priceOverride: 60, stock: 3 },
  ]);
  updateProductVariants(database, "company-shirt", "company-user", [
    { options: { color: "أحمر", size: "S" }, priceOverride: null, stock: 2 },
  ]);
  const medium = database.prepare("SELECT id,sku FROM product_variants WHERE product_id='shirt' AND options_json='{\"color\":\"أزرق\",\"size\":\"M\"}'").get();
  database.prepare(`
    INSERT INTO order_items (id,order_id,product_id,product_name,quantity,unit_price,size,variant_id,variant_sku)
    VALUES ('old-item','old-order','shirt','قميص أزرق',1,60,'M',? ,?)
  `).run(medium.id, medium.sku);
  migrateCatalogFoundation(database);
  return database;
}

test("catalog migration is idempotent and preserves legacy product categories", () => {
  const database = fixture();
  try {
    assert.equal(migrateCatalogFoundation(database), false);
    const category = database.prepare("SELECT name FROM product_categories WHERE id=(SELECT category_id FROM products WHERE id='shirt')").get();
    assert.equal(category.name, "ملابس");
    assert.equal(database.prepare("SELECT category FROM products WHERE id='shirt'").get().category, "ملابس");
    assert.equal(database.prepare("SELECT count(*) AS count FROM catalog_search").get().count, 2);
    assert.equal(database.prepare("SELECT count(*) AS count FROM product_variants WHERE product_id='shirt' AND active=1").get().count, 2);
  } finally {
    database.close();
  }
});

test("seller price changes remain pending until admin approval and do not alter sibling prices or old orders", () => {
  const database = fixture();
  try {
    const small = database.prepare("SELECT id FROM product_variants WHERE product_id='shirt' AND options_json='{\"color\":\"أزرق\",\"size\":\"S\"}'").get();
    const requestIds = createVariantPriceRequests(database, {
      actorId: "owner",
      actorName: "بائع المالك",
      productId: "shirt",
      changes: [{ variantId: small.id, priceOverride: 42 }],
    });
    assert.equal(requestIds.length, 1);
    assert.equal(database.prepare("SELECT price_override AS price FROM product_variants WHERE id=?").get(small.id).price, 50);
    assert.equal(database.prepare("SELECT stock FROM product_variants WHERE id=?").get(small.id).stock, 2);
    assert.throws(() => createVariantPriceRequests(database, {
      actorId: "other", actorName: "بائع آخر", productId: "shirt",
      changes: [{ variantId: small.id, priceOverride: 41 }],
    }), { message: "PRODUCT_NOT_OWNED" });
    assert.throws(() => createVariantPriceRequests(database, {
      actorId: "owner", actorName: "بائع المالك", productId: "shirt",
      changes: [{ variantId: small.id, priceOverride: 41 }],
    }), { message: "PRICE_REQUEST_PENDING" });

    decideVariantPriceRequest(database, {
      requestId: requestIds[0], decision: "approved", adminId: "admin",
      adminName: "مدير الاختبار", reason: "",
    });
    assert.equal(database.prepare("SELECT price_override AS price FROM product_variants WHERE id=?").get(small.id).price, 42);
    assert.equal(database.prepare("SELECT price_override AS price FROM product_variants WHERE product_id='shirt' AND options_json='{\"color\":\"أزرق\",\"size\":\"M\"}'").get().price, 60);
    assert.equal(database.prepare("SELECT unit_price FROM order_items WHERE id='old-item'").get().unit_price, 60);
    assert.deepEqual(database.prepare("SELECT status,requester_name AS requesterName,reviewer_name AS reviewerName,old_price AS oldPrice,requested_price AS requestedPrice FROM variant_price_requests WHERE id=?").get(requestIds[0]), {
      status: "approved", requesterName: "بائع المالك", reviewerName: "مدير الاختبار", oldPrice: 50, requestedPrice: 42,
    });
  } finally {
    database.close();
  }
});

test("rejection and stale approvals never publish an unapproved price", () => {
  const database = fixture();
  try {
    const small = database.prepare("SELECT id FROM product_variants WHERE product_id='shirt' AND options_json='{\"color\":\"أزرق\",\"size\":\"S\"}'").get();
    const [rejectedId] = createVariantPriceRequests(database, {
      actorId: "owner", actorName: "بائع المالك", productId: "shirt",
      changes: [{ variantId: small.id, priceOverride: 44 }],
    });
    decideVariantPriceRequest(database, {
      requestId: rejectedId, decision: "rejected", adminId: "admin",
      adminName: "مدير الاختبار", reason: "السعر يحتاج مراجعة",
    });
    assert.equal(database.prepare("SELECT price_override FROM product_variants WHERE id=?").get(small.id).price_override, 50);
    assert.equal(database.prepare("SELECT review_reason FROM variant_price_requests WHERE id=?").get(rejectedId).review_reason, "السعر يحتاج مراجعة");

    const [staleId] = createVariantPriceRequests(database, {
      actorId: "owner", actorName: "بائع المالك", productId: "shirt",
      changes: [{ variantId: small.id, priceOverride: 43 }],
    });
    database.prepare("UPDATE product_variants SET price_override=51 WHERE id=?").run(small.id);
    assert.throws(() => decideVariantPriceRequest(database, {
      requestId: staleId, decision: "approved", adminId: "admin",
      adminName: "مدير الاختبار", reason: "",
    }), { message: "PRICE_REQUEST_STALE" });
    assert.equal(database.prepare("SELECT status FROM variant_price_requests WHERE id=?").get(staleId).status, "pending");
    assert.equal(database.prepare("SELECT price_override FROM product_variants WHERE id=?").get(small.id).price_override, 51);
  } finally {
    database.close();
  }
});

test("company variant price requests are associated with the verified company owner", () => {
  const database = fixture();
  try {
    const variant = database.prepare("SELECT id FROM product_variants WHERE product_id='company-shirt' AND active=1").get();
    const [requestId] = createVariantPriceRequests(database, {
      actorId: "company-user",
      actorName: "موظف الشركة",
      productId: "company-shirt",
      companyId: "company-1",
      changes: [{ variantId: variant.id, priceOverride: 72 }],
    });
    const request = database.prepare("SELECT company_id AS companyId,seller_id AS sellerId,status FROM variant_price_requests WHERE id=?").get(requestId);
    assert.deepEqual(request, { companyId: "company-1", sellerId: null, status: "pending" });
  } finally {
    database.close();
  }
});

test("catalog product fields validate by category, persist typed values and refresh search text", () => {
  const database = fixture();
  try {
    const root = database.prepare("SELECT id FROM product_categories WHERE name='ملابس'").get();
    const childId = "women-clothing";
    database.prepare(`
      INSERT INTO product_categories (id,name,name_normalized,slug,parent_id)
      VALUES (?, 'نسائية', 'نسائيه', 'women-clothing', ?)
    `).run(childId, root.id);
    database.prepare(`
      INSERT INTO product_brands (id,name,name_normalized,slug)
      VALUES ('brand-1','نوفا أصلية','نوفا اصليه','nova-original')
    `).run();
    database.prepare(`
      INSERT INTO product_spec_definitions
        (id,category_id,spec_key,name,data_type,is_required,is_filterable)
      VALUES ('spec-size',?,'size','المقاس','text',1,1),
        ('spec-weight',?,'weight','الوزن','number',0,1),
        ('spec-recycled',?,'recycled','معاد التدوير','boolean',0,0)
    `).run(childId, root.id, childId);

    const input = parseProductInput({
      name: "قميص نسائي",
      description: "قميص قطني خفيف",
      price: 80,
      discount: 0,
      category: "نسائية",
      categoryId: childId,
      brandId: "brand-1",
      specifications: { "spec-size": "S", "spec-weight": 0.4, "spec-recycled": false },
      images: [],
      colors: ["أزرق"],
      sizes: ["S"],
      keywords: ["قطن"],
      stock: 2,
      status: "published",
    });
    assert.ok(input);
    const catalog = validateCatalogProductData(database, input, undefined, true);
    persistCatalogProductData(database, "shirt", catalog, true);
    refreshCatalogSearchIndex(database, "shirt");
    const product = database.prepare("SELECT category_id AS categoryId,brand_id AS brandId,category FROM products WHERE id='shirt'").get();
    assert.deepEqual(product, { categoryId: childId, brandId: "brand-1", category: "نسائية" });
    assert.deepEqual(database.prepare(`
      SELECT definition_id AS definitionId,value_text AS textValue,value_number AS numberValue,value_boolean AS booleanValue
      FROM product_specifications WHERE product_id='shirt' ORDER BY definition_id
    `).all(), [
      { definitionId: "spec-recycled", textValue: null, numberValue: null, booleanValue: 0 },
      { definitionId: "spec-size", textValue: "S", numberValue: null, booleanValue: null },
      { definitionId: "spec-weight", textValue: null, numberValue: 0.4, booleanValue: null },
    ]);
    assert.equal(database.prepare("SELECT count(*) AS count FROM catalog_search WHERE catalog_search MATCH 'نوفا'").get().count, 1);
    assert.equal(database.prepare("SELECT count(*) AS count FROM catalog_search WHERE catalog_search MATCH 'الوزن'").get().count, 1);
  } finally {
    database.close();
  }
});

test("catalog product validation rejects inactive categories, unknown specs and missing required values", () => {
  const database = fixture();
  try {
    const category = database.prepare("SELECT id FROM product_categories WHERE name='ملابس'").get();
    database.prepare(`
      INSERT INTO product_spec_definitions (id,category_id,spec_key,name,data_type,is_required)
      VALUES ('required-size',?,'size','المقاس','text',1)
    `).run(category.id);
    const validBase = {
      name: "قميص", description: "قميص للاختبار", price: 20, discount: 0,
      category: "ملابس", categoryId: category.id, images: [], colors: [], sizes: [],
      keywords: [], stock: 1, status: "published",
    };
    const missing = parseProductInput({ ...validBase, specifications: {} });
    assert.ok(missing);
    assert.throws(() => validateCatalogProductData(database, missing, undefined, true), { message: "CATALOG_SPECIFICATION_REQUIRED" });
    const unknown = parseProductInput({ ...validBase, specifications: { "unknown-spec": "L" } });
    assert.ok(unknown);
    assert.throws(() => validateCatalogProductData(database, unknown, undefined, true), { message: "CATALOG_SPECIFICATION_INVALID" });
    database.prepare("UPDATE product_categories SET is_active=0 WHERE id=?").run(category.id);
    const inactive = parseProductInput({ ...validBase, specifications: { "required-size": "L" } });
    assert.ok(inactive);
    assert.throws(() => validateCatalogProductData(database, inactive, undefined, true), { message: "CATALOG_CATEGORY_INVALID" });
  } finally {
    database.close();
  }
});
