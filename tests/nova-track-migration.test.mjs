import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { migrateNovaTrack } from "../scripts/migrate-nova-track.mjs";

function createDatabase() {
  const database = new Database(":memory:");
  database.pragma("foreign_keys = ON");
  database.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY);
    CREATE TABLE companies (id TEXT PRIMARY KEY);
    CREATE TABLE orders (
      id TEXT PRIMARY KEY,
      total REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'new',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE
    );
  `);
  assert.equal(migrateNovaTrack(database), true);
  return database;
}

test("NOVA TRACK migration is repeatable and defaults legacy payment data safely", () => {
  const database = createDatabase();
  try {
    assert.equal(migrateNovaTrack(database), false);
    database.prepare("INSERT INTO orders (id, total) VALUES ('order-1', 120)").run();
    assert.equal(
      database.prepare("SELECT payment_method FROM orders WHERE id = 'order-1'").get().payment_method,
      "not_recorded",
    );
    for (const table of ["order_shipments", "order_shipment_items", "order_status_events"]) {
      assert.ok(database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
    }
  } finally {
    database.close();
  }
});

test("NOVA TRACK supports separate seller shipments and timestamped status events", () => {
  const database = createDatabase();
  try {
    database.exec(`
      INSERT INTO users (id) VALUES ('buyer'), ('seller-a'), ('seller-b');
      INSERT INTO companies (id) VALUES ('company-a');
      INSERT INTO orders (id, total) VALUES ('order-1', 300);
      INSERT INTO order_items (id, order_id) VALUES ('item-a', 'order-1'), ('item-b', 'order-1');
      INSERT INTO order_shipments (
        id, order_id, vendor_type, seller_id, vendor_name, status, shipping_fee, tracking_number
      ) VALUES
        ('shipment-a', 'order-1', 'seller', 'seller-a', 'البائع أ', 'preparing', 15, ''),
        ('shipment-b', 'order-1', 'seller', 'seller-b', 'البائع ب', 'shipped', 20, 'NOVA-TRACK-2');
      INSERT INTO order_shipment_items (shipment_id, order_item_id)
        VALUES ('shipment-a', 'item-a'), ('shipment-b', 'item-b');
      INSERT INTO order_status_events (id, order_id, shipment_id, status, actor_user_id)
        VALUES ('event-a', 'order-1', 'shipment-a', 'preparing', 'seller-a'),
               ('event-b', 'order-1', 'shipment-b', 'shipped', 'seller-b');
    `);

    const shipments = database.prepare(`
      SELECT s.vendor_name, s.status, s.shipping_fee, s.tracking_number, i.order_item_id
      FROM order_shipments s
      JOIN order_shipment_items i ON i.shipment_id = s.id
      WHERE s.order_id = ?
      ORDER BY s.id
    `).all("order-1");
    assert.deepEqual(shipments, [
      {
        vendor_name: "البائع أ",
        status: "preparing",
        shipping_fee: 15,
        tracking_number: "",
        order_item_id: "item-a",
      },
      {
        vendor_name: "البائع ب",
        status: "shipped",
        shipping_fee: 20,
        tracking_number: "NOVA-TRACK-2",
        order_item_id: "item-b",
      },
    ]);
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM order_status_events WHERE order_id = 'order-1'").get().count,
      2,
    );
  } finally {
    database.close();
  }
});

test("NOVA TRACK rejects invalid shipment state and negative shipping fees", () => {
  const database = createDatabase();
  try {
    database.exec(`
      INSERT INTO users (id) VALUES ('seller-a');
      INSERT INTO orders (id, total) VALUES ('order-1', 100);
    `);
    assert.throws(() => database.prepare(`
      INSERT INTO order_shipments (id, order_id, vendor_type, seller_id, vendor_name, status)
      VALUES ('shipment-invalid', 'order-1', 'seller', 'seller-a', 'البائع أ', 'moving_live')
    `).run());
    assert.throws(() => database.prepare(`
      INSERT INTO order_shipments (id, order_id, vendor_type, seller_id, vendor_name, shipping_fee)
      VALUES ('shipment-invalid-fee', 'order-1', 'seller', 'seller-a', 'البائع أ', -1)
    `).run());
  } finally {
    database.close();
  }
});
