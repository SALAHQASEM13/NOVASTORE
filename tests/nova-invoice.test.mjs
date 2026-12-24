import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { buildNovaInvoice } from "../src/lib/invoice.ts";
import { cancelCustomerOrder } from "../src/lib/order-cancellation.ts";

test("invoice helper preserves purchase snapshots and reports COD without fake payment", () => {
  const database = new Database(":memory:");
  database.pragma("foreign_keys = ON");
  database.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL
    );
    CREATE TABLE orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      customer_phone TEXT NOT NULL,
      shipping_address TEXT NOT NULL,
      shipping_country_code TEXT,
      shipping_city TEXT NOT NULL,
      total REAL NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id),
      product_name TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      unit_price REAL NOT NULL,
      variant_sku TEXT NOT NULL DEFAULT '',
      options_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE order_shipments (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id),
      shipping_fee REAL NOT NULL,
      shipping_fee_status TEXT NOT NULL
    );
  `);
  database.exec(`
    INSERT INTO users (id,name,email) VALUES ('buyer','زبون NOVA','buyer@example.test');
    INSERT INTO orders (
      id,user_id,customer_phone,shipping_address,shipping_country_code,shipping_city,total,created_at
    ) VALUES (
      'abcdef12-legacy-order','buyer','0599000000','شارع الاختبار','PS','غزة',180,'2026-12-12 10:00:00'
    );
    INSERT INTO order_items (
      id,order_id,product_name,quantity,unit_price,variant_sku,options_json
    ) VALUES
      ('item-1','abcdef12-legacy-order','قميص NOVA',2,40,'SHIRT-M-BLU','{"المقاس":"M","اللون":"أزرق"}'),
      ('item-2','abcdef12-legacy-order','حذاء NOVA',1,100,'SHOE-42','{"المقاس":"42"}');
    INSERT INTO order_shipments (
      id,order_id,shipping_fee,shipping_fee_status
    ) VALUES ('shipment-1','abcdef12-legacy-order',25,'known');
  `);

  try {
    const invoice = buildNovaInvoice(database, "abcdef12-legacy-order", "buyer");
    assert.ok(invoice);
    assert.equal(invoice.invoiceNumber, "INV-ABCDEF12");
    assert.equal(invoice.buyer.name, "زبون NOVA");
    assert.equal(invoice.items.length, 2);
    assert.deepEqual(invoice.items[0].options, { المقاس: "M", اللون: "أزرق" });
    assert.equal(invoice.items[0].sku, "SHIRT-M-BLU");
    assert.equal(invoice.subtotal, 180);
    assert.equal(invoice.shipping.status, "known");
    assert.equal(invoice.shipping.fee, 25);
    assert.equal(invoice.total, 205);
    assert.deepEqual(invoice.payment, { method: "COD", status: "pending_collection" });

    assert.equal(buildNovaInvoice(database, "missing", "buyer"), null);
    assert.equal(buildNovaInvoice(database, "abcdef12-legacy-order", "other"), null);
  } finally {
    database.close();
  }
});

test("invoice uses pending shipping without inventing a known fee", () => {
  const database = new Database(":memory:");
  database.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY,name TEXT NOT NULL,email TEXT NOT NULL);
    CREATE TABLE orders (
      id TEXT PRIMARY KEY,user_id TEXT NOT NULL,customer_phone TEXT NOT NULL,
      shipping_address TEXT NOT NULL,shipping_country_code TEXT,
      shipping_city TEXT NOT NULL,total REAL NOT NULL,created_at TEXT NOT NULL
    );
    CREATE TABLE order_items (
      id TEXT PRIMARY KEY,order_id TEXT NOT NULL,product_name TEXT NOT NULL,
      quantity INTEGER NOT NULL,unit_price REAL NOT NULL
    );
  `);
  database.exec(`
    INSERT INTO users VALUES ('buyer','زبون','buyer@example.test');
    INSERT INTO orders VALUES (
      'order-1','buyer','0599000000','عنوان','PS','غزة',50,'2026-12-12'
    );
    INSERT INTO order_items VALUES ('item-1','order-1','منتج قديم',1,50);
  `);
  try {
    const invoice = buildNovaInvoice(database, "order-1", "buyer");
    assert.ok(invoice);
    assert.equal(invoice.items[0].sku, "");
    assert.equal(invoice.subtotal, 50);
    assert.equal(invoice.shipping.status, "pending");
    assert.equal(invoice.shipping.fee, 0);
    assert.equal(invoice.total, 50);
  } finally {
    database.close();
  }
});

test("customer cancellation restores stock once and cancels shipment atomically", () => {
  const database = new Database(":memory:");
  database.pragma("foreign_keys = ON");
  database.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY);
    CREATE TABLE products (
      id TEXT PRIMARY KEY,
      company_id TEXT,
      stock INTEGER NOT NULL,
      updated_at TEXT
    );
    CREATE TABLE orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      status TEXT NOT NULL
    );
    CREATE TABLE order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id),
      product_id TEXT REFERENCES products(id),
      variant_id TEXT,
      quantity INTEGER NOT NULL
    );
    CREATE TABLE product_variants (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL REFERENCES products(id),
      active INTEGER NOT NULL,
      stock INTEGER NOT NULL,
      updated_at TEXT
    );
    CREATE TABLE inventory_movements (
      id TEXT PRIMARY KEY,
      product_id TEXT,
      variant_id TEXT,
      actor_user_id TEXT,
      movement_type TEXT NOT NULL,
      quantity_delta INTEGER NOT NULL,
      stock_before INTEGER NOT NULL,
      stock_after INTEGER NOT NULL,
      reference_id TEXT
    );
    CREATE TABLE order_shipments (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id),
      status TEXT NOT NULL,
      updated_at TEXT,
      parcel_status TEXT,
      parcel_status_changed_at TEXT,
      cancelled_at TEXT
    );
  `);
  database.exec(`
    INSERT INTO users VALUES ('buyer'), ('other');
    INSERT INTO products VALUES ('product-1', NULL, 5, '2026-12-12');
    INSERT INTO product_variants VALUES ('variant-1', 'product-1', 1, 2, '2026-12-12');
    INSERT INTO orders VALUES ('order-1', 'buyer', 'new');
    INSERT INTO order_items VALUES ('item-1', 'order-1', 'product-1', 'variant-1', 3);
    INSERT INTO order_shipments VALUES (
      'shipment-1','order-1','confirmed','2026-12-12','awaiting_preparation',NULL,NULL
    );
  `);
  try {
    database.prepare("UPDATE product_variants SET stock=stock-3 WHERE id='variant-1'")
      .run();
    database.prepare("UPDATE products SET stock=stock-3 WHERE id='product-1'")
      .run();

    cancelCustomerOrder(database, {
      orderId: "order-1",
      buyerId: "buyer",
      actorId: "buyer",
    });
    assert.throws(
      () => cancelCustomerOrder(database, {
        orderId: "order-1",
        buyerId: "buyer",
        actorId: "buyer",
      }),
      /ORDER_CANNOT_CANCEL/,
    );
  } finally {
    const status = database.prepare("SELECT status FROM orders WHERE id='order-1'")
      .get().status;
    const variantStock = database.prepare("SELECT stock FROM product_variants WHERE id='variant-1'")
      .get().stock;
    const productStock = database.prepare("SELECT stock FROM products WHERE id='product-1'")
      .get().stock;
    const adjustments = database.prepare(`
      SELECT COUNT(*) AS count FROM inventory_movements
      WHERE reference_id='order-1' AND movement_type='adjustment'
    `).get().count;
    const shipment = database.prepare(
      "SELECT status, parcel_status FROM order_shipments WHERE id='shipment-1'",
    ).get();
    assert.equal(status, "cancelled");
    assert.equal(variantStock, 2);
    assert.equal(productStock, 5);
    assert.equal(adjustments, 1);
    assert.deepEqual(shipment, { status: "cancelled", parcel_status: "cancelled" });
    database.close();
  }
});
