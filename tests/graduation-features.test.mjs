import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { migrateGraduationFeatures } from "../scripts/migrate-graduation-features.mjs";
import { migrateProductVariants } from "../scripts/migrate-product-variants.mjs";
import { ensureNovaInvoice } from "../src/lib/invoice.ts";

function createBaseDatabase() {
  const database = new Database(":memory:");
  database.pragma("foreign_keys = ON");
  database.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL
    );
    CREATE TABLE products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      seller_name TEXT NOT NULL DEFAULT '',
      price REAL NOT NULL,
      discount REAL NOT NULL DEFAULT 0,
      stock INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'published'
    );
    CREATE TABLE product_variants (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL REFERENCES products(id),
      sku TEXT NOT NULL DEFAULT '',
      options_json TEXT NOT NULL DEFAULT '{}',
      price_override REAL,
      stock INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      customer_phone TEXT NOT NULL DEFAULT '',
      shipping_address TEXT NOT NULL DEFAULT '',
      shipping_country_code TEXT,
      shipping_city TEXT NOT NULL DEFAULT '',
      total REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id),
      product_id TEXT REFERENCES products(id),
      seller_id TEXT,
      product_name TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      unit_price REAL NOT NULL,
      variant_sku TEXT NOT NULL DEFAULT '',
      options_json TEXT NOT NULL DEFAULT '{}'
    );
  `);
  database.exec(`
    INSERT INTO users VALUES ('buyer','زبون NOVA','buyer@example.test');
    INSERT INTO products VALUES ('product-1','منتج NOVA','NOVA STORE',100,10,5,'published');
    INSERT INTO product_variants VALUES (
      'variant-1','product-1','NV-1','{"المقاس":"M"}',NULL,5,1
    );
    INSERT INTO orders (
      id,user_id,customer_phone,shipping_address,shipping_country_code,shipping_city,total
    ) VALUES ('order-1','buyer','0599000000','شارع تجريبي','PS','غزة',90);
    INSERT INTO order_items (
      id,order_id,product_id,product_name,quantity,unit_price,variant_sku,options_json
    ) VALUES (
      'item-1','order-1','product-1','منتج NOVA',1,90,'NV-1','{"المقاس":"M"}'
    );
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO schema_migrations(version) VALUES ('20261207_product_variants');
  `);
  return database;
}

test("graduation migration is repeatable and creates every feature table", () => {
  const database = createBaseDatabase();
  try {
    assert.equal(migrateGraduationFeatures(database), true);
    assert.equal(migrateGraduationFeatures(database), false);
    const tables = [
      "saved_addresses",
      "recently_viewed",
      "nova_notifications",
      "wishlist_price_alerts",
      "back_in_stock_watch",
      "invoices",
    ];
    for (const table of tables) {
      assert.equal(database.prepare(
        "SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name=?",
      ).get(table).count, 1);
    }
    assert.equal(database.pragma("quick_check", { simple: true }), "ok");
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
  }
});

test("saved addresses are owned and default addresses are unique per user", () => {
  const database = createBaseDatabase();
  try {
    migrateGraduationFeatures(database);
    database.exec(`
      INSERT INTO saved_addresses (
        id,user_id,label,country_code,city,region,street,details,phone,is_default
      ) VALUES
        ('address-1','buyer','المنزل','PS','غزة','الشارع','شارع 1','شقة 2','0599000000',1),
        ('address-2','buyer','العمل','PS','رفح','المحافظة','شارع 3','', '0599111111',0);
    `);
    database.prepare(`
      UPDATE saved_addresses SET is_default=0 WHERE user_id='buyer'
    `).run();
    database.prepare(`
      UPDATE saved_addresses SET is_default=1 WHERE id='address-2' AND user_id='buyer'
    `).run();
    assert.deepEqual(database.prepare(`
      SELECT id,is_default FROM saved_addresses
      WHERE user_id='buyer' ORDER BY id
    `).all(), [
      { id: "address-1", is_default: 0 },
      { id: "address-2", is_default: 1 },
    ]);
    assert.equal(database.prepare(
      "SELECT COUNT(*) AS count FROM saved_addresses WHERE user_id='buyer'",
    ).get().count, 2);
  } finally {
    database.close();
  }
});

test("invoice persistence is idempotent and immutable after product or user changes", () => {
  const database = createBaseDatabase();
  try {
    migrateGraduationFeatures(database);
    const first = ensureNovaInvoice(database, "order-1", "buyer");
    const second = ensureNovaInvoice(database, "order-1", "buyer");
    assert.ok(first);
    assert.ok(second);
    assert.equal(first.invoiceNumber, second.invoiceNumber);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM invoices").get().count, 1);

    database.prepare("UPDATE users SET name='اسم متغير' WHERE id='buyer'").run();
    database.prepare("UPDATE products SET name='اسم منتج متغير',price=999 WHERE id='product-1'").run();
    const reopened = ensureNovaInvoice(database, "order-1", "buyer");
    assert.ok(reopened);
    assert.equal(reopened.invoiceNumber, first.invoiceNumber);
    assert.equal(reopened.buyer.name, "زبون NOVA");
    assert.equal(reopened.items[0].productName, "منتج NOVA");
    assert.equal(reopened.items[0].unitPrice, 90);
  } finally {
    database.close();
  }
});

test("notifications and alerts do not duplicate dedupe keys", () => {
  const database = createBaseDatabase();
  try {
    migrateGraduationFeatures(database);
    database.exec(`
      INSERT INTO nova_notifications (
        id,user_id,type,title,body,dedupe_key
      ) VALUES (
        'notification-1','buyer','order','تم التأكيد','تفاصيل','order:order-1:created'
      );
      INSERT INTO wishlist_price_alerts (
        user_id,product_id,saved_price,is_active
      ) VALUES ('buyer','product-1',90,1);
      INSERT INTO back_in_stock_watch (
        id,user_id,product_id,variant_id,is_active
      ) VALUES ('watch-1','buyer','product-1','variant-1',1);
    `);
    assert.throws(() => {
      database.prepare(`
        INSERT INTO nova_notifications (
          id,user_id,type,title,body,dedupe_key
        ) VALUES (
          'notification-2','buyer','order','مكرر','تفاصيل','order:order-1:created'
        )
      `).run();
    });
    assert.throws(() => {
      database.prepare(`
        INSERT INTO wishlist_price_alerts (
          user_id,product_id,saved_price,is_active
        ) VALUES ('buyer','product-1',80,1)
      `).run();
    });
    assert.throws(() => {
      database.prepare(`
        INSERT INTO back_in_stock_watch (
          id,user_id,product_id,variant_id,is_active
        ) VALUES ('watch-2','buyer','product-1','variant-1',1)
      `).run();
    });
    assert.equal(database.pragma("quick_check", { simple: true }), "ok");
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
  }
});

test("recently viewed updates instead of duplicating a product", () => {
  const database = createBaseDatabase();
  try {
    migrateGraduationFeatures(database);
    database.prepare(`
      INSERT INTO recently_viewed(user_id,product_id,viewed_at)
      VALUES('buyer','product-1','2026-12-20')
    `).run();
    database.prepare(`
      INSERT INTO recently_viewed(user_id,product_id,viewed_at)
      VALUES('buyer','product-1','2026-12-23')
      ON CONFLICT(user_id,product_id) DO UPDATE SET viewed_at='2026-12-23'
    `).run();
    assert.equal(database.prepare(
      "SELECT COUNT(*) AS count FROM recently_viewed WHERE user_id='buyer'",
    ).get().count, 1);
  } finally {
    database.close();
  }
});

test("fresh Backup API copy can receive graduation migration in an isolated temp database", async () => {
  const sourcePath = path.resolve("data/nova-store.graduation-backup-20261223.sqlite");
  const source = new Database(sourcePath, { readonly: true, fileMustExist: true });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nova-graduation-"));
  const copyPath = path.join(directory, "graduation-copy-test.sqlite");
  await source.backup(copyPath);
  source.close();
  const copy = new Database(copyPath);
  try {
    copy.pragma("foreign_keys = ON");
    assert.equal(migrateProductVariants(copy), true);
    const migrated = migrateGraduationFeatures(copy);
    assert.equal(migrated, true);
    assert.equal(migrateGraduationFeatures(copy), false);
    assert.equal(copy.pragma("quick_check", { simple: true }), "ok");
    assert.deepEqual(copy.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    copy.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("graduation migration is fail-closed when variants dependency or partial tables exist", () => {
  const missingVariants = createBaseDatabase();
  try {
    missingVariants.exec("DROP TABLE product_variants");
    missingVariants.prepare(`
      DELETE FROM schema_migrations WHERE version='20261207_product_variants'
    `).run();
    assert.throws(
      () => migrateGraduationFeatures(missingVariants),
      /GRADUATION_FEATURES_VARIANTS_MISSING/,
    );
  } finally {
    missingVariants.close();
  }

  const partial = createBaseDatabase();
  try {
    partial.exec("CREATE TABLE saved_addresses (id TEXT PRIMARY KEY)");
    assert.throws(
      () => migrateGraduationFeatures(partial),
      /GRADUATION_FEATURES_PARTIAL_SCHEMA:saved_addresses/,
    );
  } finally {
    partial.close();
  }
});
