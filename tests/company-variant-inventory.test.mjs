import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { migrateProductVariants } from "../scripts/migrate-product-variants.mjs";
import { canonicalOptions, updateProductVariants } from "../src/lib/product-variants.ts";

test("company variants can be redistributed across warehouses without changing totals", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "nova-company-variants-"));
  const database = new Database(path.join(directory, "company-test.sqlite"));
  try {
    database.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE users (id TEXT PRIMARY KEY);
      CREATE TABLE products (
        id TEXT PRIMARY KEY, seller_id TEXT, company_id TEXT, stock INTEGER NOT NULL,
        colors TEXT NOT NULL DEFAULT '[]', sizes TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE companies (id TEXT PRIMARY KEY);
      CREATE TABLE company_locations (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL REFERENCES companies(id),
        location_type TEXT NOT NULL DEFAULT 'warehouse',
        is_active INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE orders (id TEXT PRIMARY KEY);
      CREATE TABLE order_items (
        id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id),
        product_id TEXT REFERENCES products(id), size TEXT NOT NULL DEFAULT ''
      );
      INSERT INTO users (id) VALUES ('owner');
      INSERT INTO companies (id) VALUES ('company');
      INSERT INTO company_locations (id, company_id) VALUES ('warehouse-a', 'company'), ('warehouse-b', 'company');
      INSERT INTO products (id, company_id, stock, sizes) VALUES ('shirt', 'company', 8, '["S","M","L"]');
      CREATE TABLE company_inventory (
        company_id TEXT NOT NULL REFERENCES companies(id),
        location_id TEXT NOT NULL REFERENCES company_locations(id),
        product_id TEXT NOT NULL REFERENCES products(id),
        quantity INTEGER NOT NULL CHECK (quantity >= 0),
        updated_by TEXT REFERENCES users(id),
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY(location_id, product_id)
      );
      INSERT INTO company_inventory (company_id, location_id, product_id, quantity) VALUES
        ('company', 'warehouse-a', 'shirt', 3), ('company', 'warehouse-b', 'shirt', 5);
    `);
    migrateProductVariants(database);
    const definitions = [
      { options: { color: "Blue", size: "S" }, stock: 3, priceOverride: null },
      { options: { color: "Blue", size: "M" }, stock: 0, priceOverride: null },
      { options: { color: "Blue", size: "L" }, stock: 5, priceOverride: null },
    ];
    const allocations = {
      [canonicalOptions(definitions[0].options)]: [
        { locationId: "warehouse-a", quantity: 2 }, { locationId: "warehouse-b", quantity: 1 },
      ],
      [canonicalOptions(definitions[1].options)]: [
        { locationId: "warehouse-a", quantity: 0 }, { locationId: "warehouse-b", quantity: 0 },
      ],
      [canonicalOptions(definitions[2].options)]: [
        { locationId: "warehouse-a", quantity: 2 }, { locationId: "warehouse-b", quantity: 3 },
      ],
    };
    updateProductVariants(database, "shirt", "owner", definitions, allocations);
    assert.deepEqual(
      database.prepare("SELECT location_id, SUM(quantity) AS quantity FROM company_variant_inventory GROUP BY location_id ORDER BY location_id").all(),
      [{ location_id: "warehouse-a", quantity: 4 }, { location_id: "warehouse-b", quantity: 4 }],
    );
    assert.equal(database.prepare("SELECT SUM(quantity) AS quantity FROM company_variant_inventory").get().quantity, 8);
    assert.equal(database.prepare("SELECT stock FROM products WHERE id = 'shirt'").get().stock, 8);

    const invalidAllocations = { ...allocations, [canonicalOptions(definitions[2].options)]: [
      { locationId: "warehouse-a", quantity: 1 }, { locationId: "warehouse-b", quantity: 3 },
    ] };
    assert.throws(() => updateProductVariants(database, "shirt", "owner", definitions, invalidAllocations), {
      message: "INVALID_COMPANY_ALLOCATION",
    });
    assert.equal(database.prepare("SELECT SUM(quantity) AS quantity FROM company_variant_inventory").get().quantity, 8);
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
