import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { migrateNovaTrack } from "../scripts/migrate-nova-track.mjs";
import { migrateNovaTrackShipping } from "../scripts/migrate-nova-track-shipping.mjs";
import { migrateNovaParcelsPhase1 } from "../scripts/migrate-nova-parcels-phase1.mjs";
import { migrateNovaTrackLegacyOrders } from "../scripts/migrate-nova-track-legacy-orders.mjs";

const legacyMigrationVersion = "20261211_nova_track_legacy_orders";

function createDatabase() {
  const database = new Database(":memory:");
  database.pragma("foreign_keys = ON");
  database.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT NOT NULL
    );
    CREATE TABLE companies (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT REFERENCES users(id),
      trading_name TEXT NOT NULL
    );
    CREATE TABLE products (
      id TEXT PRIMARY KEY,
      seller_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
      seller_name TEXT NOT NULL,
      price REAL NOT NULL,
      stock INTEGER NOT NULL
    );
    CREATE TABLE company_inventory (
      company_id TEXT NOT NULL,
      location_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      PRIMARY KEY (company_id, location_id, product_id)
    );
    CREATE TABLE orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      shipping_address TEXT NOT NULL DEFAULT '',
      shipping_country_code TEXT NOT NULL DEFAULT '',
      shipping_city TEXT NOT NULL DEFAULT '',
      total REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'new',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id TEXT REFERENCES products(id) ON DELETE SET NULL,
      seller_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      product_name TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price REAL NOT NULL
    );
    CREATE TABLE company_orders (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'new',
      PRIMARY KEY (company_id, order_id)
    );
  `);
  migrateNovaTrack(database);
  migrateNovaTrackShipping(database);
  migrateNovaParcelsPhase1(database);
  database.exec(`
    INSERT INTO users (id, name, role) VALUES
      ('buyer', 'Buyer', 'customer'),
      ('seller-a', 'Seller A', 'seller'),
      ('seller-b', 'Seller B', 'seller');
    INSERT INTO companies (id, owner_user_id, trading_name)
      VALUES ('company-a', 'seller-a', 'Company A');
    INSERT INTO products (id, seller_id, company_id, seller_name, price, stock) VALUES
      ('product-a', 'seller-a', NULL, 'Seller A Store', 50, 8),
      ('product-b', 'seller-b', NULL, 'Seller B Store', 70, 5),
      ('product-company', 'seller-a', 'company-a', 'Company A Listing', 80, 6),
      ('product-platform', NULL, NULL, 'NOVA STORE', 30, 20);
    INSERT INTO company_inventory (company_id, location_id, product_id, quantity)
      VALUES ('company-a', 'warehouse-a', 'product-company', 12);
    INSERT INTO orders (
      id, user_id, shipping_address, shipping_country_code, shipping_city, total, status
    ) VALUES
      ('order-multi', 'buyer', 'Address A', 'PS', 'غزة', 280, 'processing'),
      ('order-single', 'buyer', 'Address B', 'PS', 'رفح', 50, 'new'),
      ('order-existing', 'buyer', 'Address C', 'PS', 'خان يونس', 140, 'new'),
      ('order-platform-existing', 'buyer', 'Address D', 'PS', 'غزة', 60, 'processing');
    INSERT INTO order_items (
      id, order_id, product_id, seller_id, product_name, quantity, unit_price
    ) VALUES
      ('item-a1', 'order-multi', 'product-a', 'seller-a', 'Product A', 1, 50),
      ('item-a2', 'order-multi', 'product-a', 'seller-a', 'Product A', 1, 50),
      ('item-b1', 'order-multi', 'product-b', 'seller-b', 'Product B', 1, 70),
      ('item-company', 'order-multi', 'product-company', 'seller-a', 'Company Product', 1, 80),
      ('item-platform', 'order-multi', 'product-platform', NULL, 'Platform Product', 1, 30),
      ('item-a3', 'order-single', 'product-a', 'seller-a', 'Product A', 1, 50),
      ('item-b2', 'order-existing', 'product-b', 'seller-b', 'Product B', 1, 70),
      ('item-b3', 'order-existing', 'product-b', 'seller-b', 'Product B', 1, 70),
      ('item-platform-existing-1', 'order-platform-existing', 'product-platform', NULL, 'Platform Product', 1, 30),
      ('item-platform-existing-2', 'order-platform-existing', 'product-platform', NULL, 'Platform Product', 1, 30);
    INSERT INTO company_orders (company_id, order_id, status)
      VALUES ('company-a', 'order-multi', 'processing');
  `);
  return database;
}

function seedPartiallyLinkedShipments(database) {
  database.exec(`
    INSERT INTO order_shipments (
      id, order_id, vendor_type, seller_id, company_id, vendor_name, status,
      shipping_fee, shipping_fee_status, carrier_name, tracking_number,
      carrier_tracking_url, parcel_status, delivery_city, parcel_status_changed_at
    ) VALUES
      ('shipment-existing-seller', 'order-existing', 'seller', 'seller-b', NULL, 'Seller B',
        'in_transit', 9, 'known', 'Carrier', 'TRACK-EXISTING', 'https://carrier.example/track',
        'in_transit', 'خان يونس', '2026-12-10 12:00:00'),
      ('shipment-existing-company', 'order-multi', 'company', NULL, 'company-a', 'Company A',
        'packed', 12, 'known', 'Company Carrier', 'COMPANY-123', 'https://carrier.example/company',
        'packaging', 'غزة', '2026-12-10 13:00:00'),
      ('shipment-existing-platform', 'order-platform-existing', 'platform', NULL, NULL, 'NOVA STORE',
        'confirmed', 0, 'pending', '', '', '', 'awaiting_preparation', 'غزة',
        '2026-12-10 14:00:00');
    INSERT INTO order_shipment_items (shipment_id, order_item_id) VALUES
      ('shipment-existing-seller', 'item-b2'),
      ('shipment-existing-company', 'item-company'),
      ('shipment-existing-platform', 'item-platform-existing-1');
    INSERT INTO order_status_events (id, order_id, shipment_id, status, note, actor_user_id)
      VALUES ('historical-event', 'order-multi', NULL, 'confirmed', 'Existing historical event', 'buyer');
  `);
}

function protectedSnapshot(database) {
  return {
    orders: database.prepare("SELECT * FROM orders ORDER BY id").all(),
    orderItems: database.prepare("SELECT * FROM order_items ORDER BY id").all(),
    products: database.prepare("SELECT * FROM products ORDER BY id").all(),
    companyOrders: database.prepare("SELECT * FROM company_orders ORDER BY company_id, order_id").all(),
    companyInventory: database.prepare(
      "SELECT * FROM company_inventory ORDER BY company_id, location_id, product_id",
    ).all(),
    statusEvents: database.prepare("SELECT * FROM order_status_events ORDER BY id").all(),
  };
}

function assertDatabaseIntegrity(database) {
  assert.equal(database.pragma("quick_check", { simple: true }), "ok");
  assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
}

test("legacy seller, company, and platform items are grouped and linked to their matching shipments", () => {
  const database = createDatabase();
  try {
    seedPartiallyLinkedShipments(database);
    const before = protectedSnapshot(database);
    const existingShipmentsBefore = database.prepare(`
      SELECT * FROM order_shipments
      WHERE id IN (
        'shipment-existing-seller',
        'shipment-existing-company',
        'shipment-existing-platform'
      )
      ORDER BY id
    `).all();
    const shipmentCountBefore = database.prepare(
      "SELECT COUNT(*) AS count FROM order_shipments",
    ).get().count;
    const eventCountBefore = database.prepare(
      "SELECT COUNT(*) AS count FROM order_status_events",
    ).get().count;
    const orderCountBefore = database.prepare("SELECT COUNT(*) AS count FROM orders").get().count;
    const itemCountBefore = database.prepare("SELECT COUNT(*) AS count FROM order_items").get().count;

    assert.equal(migrateNovaTrackLegacyOrders(database), true);

    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM orders").get().count, orderCountBefore);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_items").get().count, itemCountBefore);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_shipments").get().count, shipmentCountBefore + 4);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_shipment_items").get().count, 10);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_status_events").get().count, eventCountBefore);
    assert.deepEqual(protectedSnapshot(database), before);
    assert.deepEqual(database.prepare(`
      SELECT * FROM order_shipments
      WHERE id IN (
        'shipment-existing-seller',
        'shipment-existing-company',
        'shipment-existing-platform'
      )
      ORDER BY id
    `).all(), existingShipmentsBefore);

    const newShipments = database.prepare(`
      SELECT order_id AS orderId, vendor_type AS vendorType, seller_id AS sellerId,
        company_id AS companyId, vendor_name AS vendorName, status,
        shipping_fee AS shippingFee, shipping_fee_status AS shippingFeeStatus,
        carrier_name AS carrierName, tracking_number AS trackingNumber,
        carrier_tracking_url AS trackingUrl, parcel_status AS parcelStatus,
        delivery_city AS deliveryCity, parcel_status_changed_at AS statusChangedAt
      FROM order_shipments
      WHERE id NOT IN (
        'shipment-existing-seller',
        'shipment-existing-company',
        'shipment-existing-platform'
      )
      ORDER BY order_id, vendor_type, seller_id
    `).all();
    assert.deepEqual(newShipments.map((shipment) => ({
      orderId: shipment.orderId,
      vendorType: shipment.vendorType,
      sellerId: shipment.sellerId,
      companyId: shipment.companyId,
      vendorName: shipment.vendorName,
      status: shipment.status,
      shippingFee: shipment.shippingFee,
      shippingFeeStatus: shipment.shippingFeeStatus,
      carrierName: shipment.carrierName,
      trackingNumber: shipment.trackingNumber,
      trackingUrl: shipment.trackingUrl,
      parcelStatus: shipment.parcelStatus,
      deliveryCity: shipment.deliveryCity,
      hasStatusTimestamp: Boolean(shipment.statusChangedAt),
    })), [
      {
        orderId: "order-multi",
        vendorType: "platform",
        sellerId: null,
        companyId: null,
        vendorName: "NOVA STORE",
        status: "confirmed",
        shippingFee: 0,
        shippingFeeStatus: "pending",
        carrierName: "",
        trackingNumber: "",
        trackingUrl: "",
        parcelStatus: "awaiting_preparation",
        deliveryCity: "غزة",
        hasStatusTimestamp: true,
      },
      {
        orderId: "order-multi",
        vendorType: "seller",
        sellerId: "seller-a",
        companyId: null,
        vendorName: "Seller A Store",
        status: "confirmed",
        shippingFee: 0,
        shippingFeeStatus: "pending",
        carrierName: "",
        trackingNumber: "",
        trackingUrl: "",
        parcelStatus: "awaiting_preparation",
        deliveryCity: "غزة",
        hasStatusTimestamp: true,
      },
      {
        orderId: "order-multi",
        vendorType: "seller",
        sellerId: "seller-b",
        companyId: null,
        vendorName: "Seller B Store",
        status: "confirmed",
        shippingFee: 0,
        shippingFeeStatus: "pending",
        carrierName: "",
        trackingNumber: "",
        trackingUrl: "",
        parcelStatus: "awaiting_preparation",
        deliveryCity: "غزة",
        hasStatusTimestamp: true,
      },
      {
        orderId: "order-single",
        vendorType: "seller",
        sellerId: "seller-a",
        companyId: null,
        vendorName: "Seller A Store",
        status: "confirmed",
        shippingFee: 0,
        shippingFeeStatus: "pending",
        carrierName: "",
        trackingNumber: "",
        trackingUrl: "",
        parcelStatus: "awaiting_preparation",
        deliveryCity: "رفح",
        hasStatusTimestamp: true,
      },
    ]);

    assert.deepEqual(database.prepare(`
      SELECT oi.id AS itemId, s.vendor_type AS vendorType,
        s.seller_id AS shipmentSellerId, s.company_id AS shipmentCompanyId
      FROM order_shipment_items si
      JOIN order_items oi ON oi.id = si.order_item_id
      JOIN order_shipments s ON s.id = si.shipment_id
      ORDER BY oi.id
    `).all(), [
      { itemId: "item-a1", vendorType: "seller", shipmentSellerId: "seller-a", shipmentCompanyId: null },
      { itemId: "item-a2", vendorType: "seller", shipmentSellerId: "seller-a", shipmentCompanyId: null },
      { itemId: "item-a3", vendorType: "seller", shipmentSellerId: "seller-a", shipmentCompanyId: null },
      { itemId: "item-b1", vendorType: "seller", shipmentSellerId: "seller-b", shipmentCompanyId: null },
      { itemId: "item-b2", vendorType: "seller", shipmentSellerId: "seller-b", shipmentCompanyId: null },
      { itemId: "item-b3", vendorType: "seller", shipmentSellerId: "seller-b", shipmentCompanyId: null },
      { itemId: "item-company", vendorType: "company", shipmentSellerId: null, shipmentCompanyId: "company-a" },
      { itemId: "item-platform", vendorType: "platform", shipmentSellerId: null, shipmentCompanyId: null },
      { itemId: "item-platform-existing-1", vendorType: "platform", shipmentSellerId: null, shipmentCompanyId: null },
      { itemId: "item-platform-existing-2", vendorType: "platform", shipmentSellerId: null, shipmentCompanyId: null },
    ]);

    assert.equal(migrateNovaTrackLegacyOrders(database), false);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_shipments").get().count, shipmentCountBefore + 4);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_shipment_items").get().count, 10);

    database.prepare("DELETE FROM schema_migrations WHERE version = ?")
      .run(legacyMigrationVersion);
    assert.equal(migrateNovaTrackLegacyOrders(database), true);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_shipments").get().count, shipmentCountBefore + 4);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_shipment_items").get().count, 10);
    assertDatabaseIntegrity(database);
  } finally {
    database.close();
  }
});

test("migration rejects items with missing products or a seller snapshot that disagrees with product ownership", () => {
  const database = createDatabase();
  try {
    database.exec(`
      INSERT INTO orders (id, user_id, total, status)
        VALUES ('order-unresolved', 'buyer', 25, 'new');
      INSERT INTO order_items (
        id, order_id, product_id, seller_id, product_name, quantity, unit_price
      ) VALUES
        ('item-product-missing', 'order-unresolved', NULL, 'seller-a', 'Unknown Product', 1, 10),
        ('item-owner-mismatch', 'order-unresolved', 'product-a', 'seller-b', 'Product A', 1, 15);
    `);

    assert.throws(
      () => migrateNovaTrackLegacyOrders(database),
      /NOVA_TRACK_LEGACY_OWNER_UNRESOLVED:2/,
    );
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_shipments").get().count, 0);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_shipment_items").get().count, 0);
    assert.equal(database.prepare(
      "SELECT COUNT(*) AS count FROM schema_migrations WHERE version = ?",
    ).get(legacyMigrationVersion).count, 0);
    assertDatabaseIntegrity(database);
  } finally {
    database.close();
  }
});

test("migration rejects company-order history that conflicts with current item ownership", () => {
  const database = createDatabase();
  try {
    database.prepare(`
      INSERT INTO company_orders (company_id, order_id, status)
      VALUES ('company-a', 'order-single', 'new')
    `).run();

    assert.throws(
      () => migrateNovaTrackLegacyOrders(database),
      /NOVA_TRACK_LEGACY_COMPANY_ORDER_MISMATCH:1/,
    );
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_shipments").get().count, 0);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_shipment_items").get().count, 0);
    assertDatabaseIntegrity(database);
  } finally {
    database.close();
  }
});

test("migration refuses an existing shipment with no matching order-item owner", () => {
  const database = createDatabase();
  try {
    database.prepare(`
      INSERT INTO order_shipments (
        id, order_id, vendor_type, seller_id, company_id, vendor_name, status,
        shipping_fee, shipping_fee_status, carrier_name, tracking_number,
        carrier_tracking_url, parcel_status, delivery_city, parcel_status_changed_at
      ) VALUES (
        'stale-platform-shipment', 'order-single', 'platform', NULL, NULL,
        'NOVA STORE', 'confirmed', 0, 'pending', '', '', '',
        'awaiting_preparation', 'رفح', '2026-12-10 14:00:00'
      )
    `).run();

    assert.throws(
      () => migrateNovaTrackLegacyOrders(database),
      /NOVA_TRACK_LEGACY_EXISTING_SHIPMENT_OWNER_MISMATCH:1/,
    );
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_shipments").get().count, 1);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_shipment_items").get().count, 0);
    assertDatabaseIntegrity(database);
  } finally {
    database.close();
  }
});

test("a link failure rolls back every newly created shipment and link", () => {
  const database = createDatabase();
  try {
    seedPartiallyLinkedShipments(database);
    const before = protectedSnapshot(database);
    const shipmentCountBefore = database.prepare(
      "SELECT COUNT(*) AS count FROM order_shipments",
    ).get().count;
    const linksBefore = database.prepare(
      "SELECT * FROM order_shipment_items ORDER BY order_item_id",
    ).all();
    const existingShipmentsBefore = database.prepare(
      "SELECT * FROM order_shipments ORDER BY id",
    ).all();
    database.exec(`
      CREATE TRIGGER injected_shipment_link_failure
      BEFORE INSERT ON order_shipment_items
      WHEN NEW.order_item_id = 'item-a1'
      BEGIN
        SELECT RAISE(ABORT, 'injected_link_failure');
      END;
    `);

    assert.throws(
      () => migrateNovaTrackLegacyOrders(database),
      /injected_link_failure/,
    );
    assert.deepEqual(protectedSnapshot(database), before);
    assert.deepEqual(database.prepare("SELECT * FROM order_shipments ORDER BY id").all(), existingShipmentsBefore);
    assert.deepEqual(
      database.prepare("SELECT * FROM order_shipment_items ORDER BY order_item_id").all(),
      linksBefore,
    );
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_shipments").get().count, shipmentCountBefore);
    assert.equal(database.prepare(
      "SELECT COUNT(*) AS count FROM order_shipment_items",
    ).get().count, linksBefore.length);
    assert.equal(database.prepare(
      "SELECT COUNT(*) AS count FROM schema_migrations WHERE version = ?",
    ).get(legacyMigrationVersion).count, 0);
    assertDatabaseIntegrity(database);
  } finally {
    database.close();
  }
});

test("migration refuses to run when a base shipment migration is unrecorded", () => {
  const database = createDatabase();
  try {
    database.prepare("DELETE FROM schema_migrations WHERE version = ?")
      .run("20261211_nova_parcels_phase1");

    assert.throws(
      () => migrateNovaTrackLegacyOrders(database),
      /NOVA_TRACK_LEGACY_BASE_MIGRATIONS_MISSING:20261211_nova_parcels_phase1/,
    );
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_shipments").get().count, 0);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM order_shipment_items").get().count, 0);
    assert.equal(database.prepare(
      "SELECT COUNT(*) AS count FROM schema_migrations WHERE version = ?",
    ).get(legacyMigrationVersion).count, 0);
    assertDatabaseIntegrity(database);
  } finally {
    database.close();
  }
});
