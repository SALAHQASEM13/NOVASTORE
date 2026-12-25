import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { copyFileSync, existsSync, unlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { migrateNovaParcelsPhase1 } from "../scripts/migrate-nova-parcels-phase1.mjs";

function createLegacyDatabase() {
  const directory = process.env.TMPDIR ?? process.env.TEMP ?? os.tmpdir();
  const suffix = `${process.pid}-${Date.now()}`;
  const dbPath = path.join(directory, `nova-parcels-phase1-${suffix}-test.sqlite`);
  const backupPath = `${dbPath}.backup`;
  const database = new Database(dbPath);
  database.pragma("foreign_keys = ON");
  database.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY
    );
    CREATE TABLE companies (
      id TEXT PRIMARY KEY
    );
    CREATE TABLE orders (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      total REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE order_shipments (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      vendor_type TEXT NOT NULL,
      seller_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
      vendor_name TEXT NOT NULL,
      status TEXT NOT NULL,
      shipping_fee REAL NOT NULL DEFAULT 0,
      carrier_name TEXT NOT NULL DEFAULT '',
      tracking_number TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      delivered_at TEXT
    );
    CREATE TABLE order_shipment_items (
      shipment_id TEXT NOT NULL REFERENCES order_shipments(id) ON DELETE CASCADE,
      order_item_id TEXT NOT NULL,
      PRIMARY KEY (shipment_id, order_item_id)
    );
    CREATE TABLE order_status_events (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      shipment_id TEXT REFERENCES order_shipments(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      occurred_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  database.exec(`
    INSERT INTO users (id) VALUES ('seller-a'), ('seller-b'), ('buyer');
    INSERT INTO companies (id) VALUES ('company-a');
    INSERT INTO orders (id, status, total) VALUES
      ('order-old', 'processing', 120),
      ('order-cancelled', 'cancelled', 80);
    INSERT INTO order_shipments (
      id, order_id, vendor_type, seller_id, company_id, vendor_name, status,
      shipping_fee, carrier_name, tracking_number
    ) VALUES
      ('shipment-confirmed', 'order-old', 'seller', 'seller-a', NULL, 'البائع أ', 'confirmed', 10, '', ''),
      ('shipment-packed', 'order-old', 'seller', 'seller-b', NULL, 'البائع ب', 'packed', 12, 'Carrier', 'OLD-123'),
      ('shipment-cancelled', 'order-cancelled', 'company', NULL, 'company-a', 'الشركة أ', 'cancelled', 0, '', '');
    INSERT INTO order_status_events (
      id, order_id, shipment_id, status, note, actor_user_id
    ) VALUES
      ('event-confirmed', 'order-old', 'shipment-confirmed', 'confirmed', 'تم التأكيد', 'buyer'),
      ('event-packed', 'order-old', 'shipment-packed', 'packed', 'تم التغليف', 'seller-b'),
      ('event-cancelled', 'order-cancelled', 'shipment-cancelled', 'cancelled', 'تم الإلغاء', 'buyer');
  `);
  return { database, dbPath, backupPath };
}

test("phase 1 migration is repeatable and preserves a backup and legacy data", () => {
  const { database, dbPath, backupPath } = createLegacyDatabase();
  try {
    const beforeShipments = database.prepare("SELECT COUNT(*) AS count FROM order_shipments").get().count;
    const beforeEvents = database.prepare("SELECT COUNT(*) AS count FROM order_status_events").get().count;
    copyFileSync(dbPath, backupPath);
    assert.equal(existsSync(backupPath), true);

    assert.equal(migrateNovaParcelsPhase1(database), true);
    assert.equal(migrateNovaParcelsPhase1(database), false);

    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_shipments").get().count, beforeShipments);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_status_events").get().count, beforeEvents);
    assert.equal(database.prepare("SELECT status FROM order_shipments WHERE id='shipment-cancelled'").get().status, "cancelled");

    const mappings = database.prepare(`
      SELECT id, status, parcel_status
      FROM order_shipments
      ORDER BY id
    `).all();
    assert.deepEqual(mappings, [
      { id: "shipment-cancelled", status: "cancelled", parcel_status: "cancelled" },
      { id: "shipment-confirmed", status: "confirmed", parcel_status: "awaiting_preparation" },
      { id: "shipment-packed", status: "packed", parcel_status: "packaging" },
    ]);

    assert.deepEqual(
      database.prepare(`
        SELECT status, parcel_status
        FROM order_status_events
        ORDER BY id
      `).all(),
      [
        { status: "cancelled", parcel_status: "cancelled" },
        { status: "confirmed", parcel_status: "awaiting_preparation" },
        { status: "packed", parcel_status: "packaging" },
      ],
    );

    const backup = new Database(backupPath, { readonly: true });
    try {
      assert.equal(backup.prepare("SELECT COUNT(*) AS count FROM order_shipments").get().count, beforeShipments);
      assert.equal(backup.prepare("SELECT status FROM order_shipments WHERE id='shipment-packed'").get().status, "packed");
    } finally {
      backup.close();
    }
  } finally {
    database.close();
    for (const filePath of [dbPath, backupPath, `${dbPath}-shm`, `${dbPath}-wal`]) {
      if (existsSync(filePath)) unlinkSync(filePath);
    }
  }
});

test("phase 1 separates cancelled and returned and prevents duplicate stock restorations", () => {
  const { database, dbPath, backupPath } = createLegacyDatabase();
  try {
    migrateNovaParcelsPhase1(database);
    assert.throws(() => {
      database.prepare("UPDATE order_shipments SET parcel_status='returned' WHERE id='shipment-cancelled'")
        .run();
    });
    database.exec(`
      INSERT INTO shipment_returns (
        id, shipment_id, order_id, status, reason, requested_by
      ) VALUES (
        'return-1', 'shipment-confirmed', 'order-old',
        'inspected', 'تم استلام المنتج وفحصه', 'buyer'
      );
    `);

    database.prepare(`
      INSERT INTO shipment_stock_restorations (
        id, return_id, shipment_id, restored_by
      ) VALUES (?, ?, ?, ?)
    `).run("restore-1", "return-1", "shipment-confirmed", "buyer");

    assert.throws(() => {
      database.prepare(`
        INSERT INTO shipment_stock_restorations (
          id, return_id, shipment_id, restored_by
        ) VALUES (?, ?, ?, ?)
      `).run("restore-2", "return-1", "shipment-confirmed", "buyer");
    });

    assert.throws(() => {
      database.prepare("UPDATE order_status_events SET note='changed' WHERE id='event-packed'")
        .run();
    });
  } finally {
    database.close();
    for (const filePath of [dbPath, backupPath, `${dbPath}-shm`, `${dbPath}-wal`]) {
      if (existsSync(filePath)) unlinkSync(filePath);
    }
  }
});

test("phase 1 refuses to record a partially present parcel schema", () => {
  const { database, dbPath, backupPath } = createLegacyDatabase();
  try {
    database.exec("ALTER TABLE order_shipments ADD COLUMN parcel_status TEXT");

    assert.throws(
      () => migrateNovaParcelsPhase1(database),
      /NOVA_PARCELS_PARTIAL_SCHEMA:/,
    );
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count
      FROM sqlite_master
      WHERE type = 'table' AND name = 'shipment_returns'
    `).get().count, 0);
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count
      FROM sqlite_master
      WHERE type = 'table' AND name = 'schema_migrations'
    `).get().count, 0);
    assert.equal(database.pragma("quick_check", { simple: true }), "ok");
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
    for (const filePath of [dbPath, backupPath, `${dbPath}-shm`, `${dbPath}-wal`]) {
      if (existsSync(filePath)) unlinkSync(filePath);
    }
  }
});

test("a recorded parcel migration with missing required columns fails closed", () => {
  const { database, dbPath, backupPath } = createLegacyDatabase();
  try {
    database.exec(`
      ALTER TABLE order_shipments ADD COLUMN parcel_status TEXT;
      CREATE TABLE schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO schema_migrations (version)
        VALUES ('20261211_nova_parcels_phase1');
    `);

    assert.throws(
      () => migrateNovaParcelsPhase1(database),
      /NOVA_PARCELS_RECORDED_SCHEMA_INCOMPLETE:/,
    );
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count FROM schema_migrations
      WHERE version = '20261211_nova_parcels_phase1'
    `).get().count, 1);
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count
      FROM sqlite_master
      WHERE type = 'table' AND name = 'shipment_returns'
    `).get().count, 0);
    assert.equal(database.pragma("quick_check", { simple: true }), "ok");
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
    for (const filePath of [dbPath, backupPath, `${dbPath}-shm`, `${dbPath}-wal`]) {
      if (existsSync(filePath)) unlinkSync(filePath);
    }
  }
});
