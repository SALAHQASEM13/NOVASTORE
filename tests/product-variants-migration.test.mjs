import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { migrateProductVariants } from "../scripts/migrate-product-variants.mjs";

function createLegacyDatabase(database) {
  database.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE users (id TEXT PRIMARY KEY);
    CREATE TABLE products (
      id TEXT PRIMARY KEY,
      stock INTEGER NOT NULL CHECK (stock >= 0),
      colors TEXT NOT NULL DEFAULT '[]',
      sizes TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE companies (id TEXT PRIMARY KEY);
    CREATE TABLE company_locations (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id)
    );
    ALTER TABLE products ADD COLUMN company_id TEXT REFERENCES companies(id);
    CREATE TABLE company_inventory (
      company_id TEXT NOT NULL REFERENCES companies(id),
      location_id TEXT NOT NULL REFERENCES company_locations(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL,
      updated_by TEXT REFERENCES users(id),
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(location_id, product_id)
    );
    CREATE TABLE orders (id TEXT PRIMARY KEY);
    CREATE TABLE order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id),
      product_id TEXT REFERENCES products(id),
      size TEXT NOT NULL DEFAULT ''
    );
    INSERT INTO products (id, stock, colors, sizes) VALUES
      ('shirt-old', 7, '["أحمر","أزرق"]', '["S","M","L"]'),
      ('lamp-old', 0, '[]', '[]');
    INSERT INTO companies (id) VALUES ('company-old');
    INSERT INTO company_locations (id, company_id) VALUES ('warehouse-a', 'company-old'), ('warehouse-b', 'company-old');
    INSERT INTO products (id, stock, company_id) VALUES ('company-shirt', 7, 'company-old');
    INSERT INTO company_inventory (company_id, location_id, product_id, quantity) VALUES
      ('company-old', 'warehouse-a', 'company-shirt', 3),
      ('company-old', 'warehouse-b', 'company-shirt', 4);
    INSERT INTO orders (id) VALUES ('order-old');
    INSERT INTO order_items (id, order_id, product_id, size)
      VALUES ('item-old', 'order-old', 'shirt-old', 'M');
  `);
}

test("migration preserves existing products, stock, and order items; repeat is harmless", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "nova-variants-migration-"));
  const database = new Database(path.join(directory, "isolated.sqlite"));
  try {
    createLegacyDatabase(database);
    assert.equal(migrateProductVariants(database), true);
    assert.equal(migrateProductVariants(database), false);
    assert.deepEqual(
      database.prepare("SELECT id, stock FROM products ORDER BY id").all(),
      [{ id: "company-shirt", stock: 7 }, { id: "lamp-old", stock: 0 }, { id: "shirt-old", stock: 7 }],
    );
    assert.deepEqual(
      database.prepare("SELECT id, product_id, size, variant_sku, options_json FROM order_items").get(),
      { id: "item-old", product_id: "shirt-old", size: "M", variant_sku: "", options_json: "{}" },
    );
    assert.deepEqual(
      database.prepare("SELECT product_id, stock, options_json FROM product_variants ORDER BY product_id").all(),
      [
        { product_id: "company-shirt", stock: 7, options_json: "{}" },
        { product_id: "lamp-old", stock: 0, options_json: "{}" },
        { product_id: "shirt-old", stock: 7, options_json: "{}" },
      ],
    );
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM inventory_movements WHERE movement_type = 'opening'").get().count, 2);
    assert.deepEqual(
      database.prepare("SELECT location_id, variant_id, quantity FROM company_variant_inventory ORDER BY location_id").all(),
      [
        { location_id: "warehouse-a", variant_id: "legacy:company-shirt", quantity: 3 },
        { location_id: "warehouse-b", variant_id: "legacy:company-shirt", quantity: 4 },
      ],
    );
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
