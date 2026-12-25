import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Worker } from "node:worker_threads";
import Database from "better-sqlite3";
import { migrateProductVariants } from "../scripts/migrate-product-variants.mjs";
import {
  canManageIndependentInventory,
  parseVariantDefinitions,
  reserveVariantStock,
  updateProductVariants,
} from "../src/lib/product-variants.ts";

function fixture(directory) {
  const database = new Database(path.join(directory, "variants.sqlite"));
  database.pragma("journal_mode = WAL");
  database.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 10000;
    CREATE TABLE users (id TEXT PRIMARY KEY);
    CREATE TABLE products (
      id TEXT PRIMARY KEY,
      seller_id TEXT REFERENCES users(id),
      company_id TEXT,
      stock INTEGER NOT NULL CHECK (stock >= 0),
      colors TEXT NOT NULL DEFAULT '[]',
      sizes TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE orders (id TEXT PRIMARY KEY);
    CREATE TABLE order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id),
      product_id TEXT REFERENCES products(id),
      product_name TEXT NOT NULL DEFAULT '',
      quantity INTEGER NOT NULL DEFAULT 1,
      unit_price REAL NOT NULL DEFAULT 0,
      size TEXT NOT NULL DEFAULT ''
    );
    INSERT INTO users (id) VALUES ('owner'), ('buyer'), ('other');
    INSERT INTO products (id, seller_id, stock, colors, sizes)
      VALUES ('shirt', 'owner', 8, '[]', '["S","M","L"]');
  `);
  migrateProductVariants(database);
  updateProductVariants(database, "shirt", "owner", [
    { options: { color: "Blue", size: "S" }, stock: 3, priceOverride: null },
    { options: { color: "Blue", size: "M" }, stock: 0, priceOverride: 28 },
    { options: { color: "Blue", size: "L" }, stock: 5, priceOverride: null },
  ]);
  return database;
}

function runWorker(databasePath, variantId, referenceId) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./variant-stock-worker.mjs", import.meta.url), {
      workerData: { databasePath, productId: "shirt", variantId, referenceId },
    });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => { if (code !== 0) reject(new Error(`Worker exited ${code}`)); });
  });
}

test("size options have independent stock and option prices", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "nova-variants-stock-"));
  const database = fixture(directory);
  try {
    const rows = database.prepare(`SELECT id, sku, options_json, price_override, stock FROM product_variants
      WHERE product_id = 'shirt' AND active = 1 ORDER BY options_json`).all();
    assert.equal(rows.length, 3);
    assert.equal(new Set(rows.map((row) => row.sku)).size, 3);
    assert.equal(database.prepare("SELECT stock FROM product_variants WHERE product_id = 'shirt' AND options_json = '{\"color\":\"Blue\",\"size\":\"M\"}'").get().stock, 0);
    assert.equal(database.prepare("SELECT stock FROM product_variants WHERE product_id = 'shirt' AND options_json = '{\"color\":\"Blue\",\"size\":\"S\"}'").get().stock, 3);
    assert.equal(database.prepare("SELECT price_override FROM product_variants WHERE product_id = 'shirt' AND options_json = '{\"color\":\"Blue\",\"size\":\"M\"}'").get().price_override, 28);
    assert.throws(() => database.transaction(() => reserveVariantStock(database, {
      productId: "shirt", variantId: rows.find((row) => row.options_json.includes("M")).id,
      quantity: 1, actorId: "buyer", referenceId: "no-stock",
    }))(), { message: "INSUFFICIENT_STOCK" });
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("selected color and size persist with SKU in an order item snapshot", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "nova-variants-order-"));
  const database = fixture(directory);
  try {
    database.exec("ALTER TABLE products ADD COLUMN name TEXT NOT NULL DEFAULT 'Shirt'; INSERT INTO orders (id) VALUES ('order-1')");
    const variant = database.prepare(`SELECT id, sku FROM product_variants
      WHERE product_id = 'shirt' AND options_json = '{\"color\":\"Blue\",\"size\":\"S\"}'`).get();
    const cartSnapshot = {
      product: { id: "shirt" }, quantity: 1, variantId: variant.id,
      options: { color: "Blue", size: "S" }, size: "S",
    };
    const storedCart = JSON.parse(JSON.stringify([cartSnapshot]));
    assert.deepEqual(storedCart[0], cartSnapshot);
    const options = JSON.stringify(storedCart[0].options);
    database.prepare(`INSERT INTO order_items (
      id, order_id, product_id, product_name, quantity, unit_price, size, variant_id, variant_sku, options_json
    ) VALUES ('item-1', 'order-1', 'shirt', 'Shirt', 1, 40, 'S', ?, ?, ?)`).run(variant.id, variant.sku, options);
    assert.deepEqual(database.prepare("SELECT size, variant_sku, options_json FROM order_items WHERE id = 'item-1'").get(), {
      size: "S", variant_sku: variant.sku, options_json: options,
    });
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("quantities above variant stock are rejected and sales are logged", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "nova-variants-quantity-"));
  const database = fixture(directory);
  try {
    const variant = database.prepare("SELECT id FROM product_variants WHERE product_id = 'shirt' AND options_json = '{\"color\":\"Blue\",\"size\":\"L\"}'").get();
    assert.throws(() => database.transaction(() => reserveVariantStock(database, {
      productId: "shirt", variantId: variant.id, quantity: 6, actorId: "buyer", referenceId: "excess",
    }))(), { message: "INSUFFICIENT_STOCK" });
    database.transaction(() => reserveVariantStock(database, {
      productId: "shirt", variantId: variant.id, quantity: 2, actorId: "buyer", referenceId: "sale-1",
    })).immediate();
    assert.equal(database.prepare("SELECT stock FROM product_variants WHERE id = ?").get(variant.id).stock, 3);
    assert.deepEqual(database.prepare("SELECT movement_type, quantity_delta, stock_before, stock_after FROM inventory_movements WHERE reference_id = 'sale-1'").get(), {
      movement_type: "sale", quantity_delta: -2, stock_before: 5, stock_after: 3,
    });
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("two simultaneous buyers cannot reserve the last unit", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "nova-variants-concurrency-"));
  const database = fixture(directory);
  const variant = database.prepare("SELECT id FROM product_variants WHERE product_id = 'shirt' AND options_json = '{\"color\":\"Blue\",\"size\":\"M\"}'").get();
  database.prepare("UPDATE product_variants SET stock = 1 WHERE id = ?").run(variant.id);
  database.prepare("UPDATE products SET stock = 9 WHERE id = 'shirt'").run();
  database.close();
  try {
    const outcomes = await Promise.all([
      runWorker(path.join(directory, "variants.sqlite"), variant.id, "race-a"),
      runWorker(path.join(directory, "variants.sqlite"), variant.id, "race-b"),
    ]);
    assert.equal(outcomes.filter((result) => result.result === "reserved").length, 1);
    assert.equal(outcomes.filter((result) => result.result === "INSUFFICIENT_STOCK").length, 1);
    const verify = new Database(path.join(directory, "variants.sqlite"));
    assert.equal(verify.prepare("SELECT stock FROM product_variants WHERE id = ?").get(variant.id).stock, 0);
    assert.equal(verify.prepare("SELECT COUNT(*) AS count FROM inventory_movements WHERE movement_type = 'sale'").get().count, 1);
    verify.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("only an administrator or the approved owning seller can edit inventory", () => {
  const product = { id: "p", seller_id: "owner", company_id: null };
  assert.equal(canManageIndependentInventory({ id: "buyer", role: "customer" }, product), false);
  assert.equal(canManageIndependentInventory({ id: "other", role: "seller", sellerStatus: "approved" }, product), false);
  assert.equal(canManageIndependentInventory({ id: "owner", role: "seller", sellerStatus: "pending" }, product), false);
  assert.equal(canManageIndependentInventory({ id: "owner", role: "seller", sellerStatus: "approved" }, product), true);
  assert.equal(canManageIndependentInventory({ id: "admin", role: "admin" }, product), true);
});

test("variant payload validation rejects duplicate option combinations", () => {
  assert.equal(parseVariantDefinitions([
    { options: { size: "M" }, stock: 1, priceOverride: null },
    { options: { size: "M" }, stock: 2, priceOverride: null },
  ]), null);
});
