import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { migrateNovaTrack } from "../scripts/migrate-nova-track.mjs";
import { migrateNovaTrackShipping } from "../scripts/migrate-nova-track-shipping.mjs";
import { migrateNovaParcelsPhase1 } from "../scripts/migrate-nova-parcels-phase1.mjs";
import {
  buildOrderShipmentPlans,
  calculateShipmentShipping,
  OrderShippingError,
  orderShipmentVendorKey,
  persistOrderShipmentPlans,
  summarizeOrderShipmentStatus,
  toLegacyOrderStatus,
  toOrderTrackingStatus,
  updateOrderShipmentStatuses,
} from "../src/lib/order-shipping.ts";

function createZone(overrides = {}) {
  return {
    id: "zone",
    countryCode: "PS",
    city: "",
    excluded: false,
    shippingFee: 20,
    freeShippingMin: null,
    minimumOrder: 0,
    active: true,
    ...overrides,
  };
}

function createDatabase({ includeShippingMigration = true } = {}) {
  const database = new Database(":memory:");
  database.pragma("foreign_keys = ON");
  database.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      role TEXT NOT NULL DEFAULT 'seller',
      account_type TEXT NOT NULL DEFAULT 'independent_seller',
      seller_status TEXT NOT NULL DEFAULT 'approved',
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      expires_at TEXT NOT NULL
    );
    CREATE TABLE companies (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT,
      verification_status TEXT NOT NULL DEFAULT 'verified',
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE company_memberships (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      member_role TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1
    );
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
  migrateNovaTrack(database);
  if (includeShippingMigration) migrateNovaTrackShipping(database);
  migrateNovaParcelsPhase1(database);
  return database;
}

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

test("exact city shipping zone takes precedence over the country-wide zone", () => {
  const result = calculateShipmentShipping({
    zones: [
      createZone({ id: "country-wide", shippingFee: 30 }),
      createZone({ id: "city", city: "غزة", shippingFee: 12 }),
    ],
    countryCode: "ps",
    city: " غزة ",
    shipmentSubtotal: 100,
    orderSubtotal: 100,
  });

  assert.equal(result.status, "known");
  assert.equal(result.zone.id, "city");
  assert.equal(result.fee, 12);
});

test("an explicit city exclusion rejects delivery even when a country zone exists", () => {
  const result = calculateShipmentShipping({
    zones: [
      createZone({ id: "country-wide", shippingFee: 30 }),
      createZone({ id: "excluded-city", city: "غزة", excluded: true }),
    ],
    countryCode: "PS",
    city: "غزة",
    shipmentSubtotal: 100,
    orderSubtotal: 100,
  });

  assert.deepEqual(result, { status: "rejected", reason: "destination_excluded" });
});

test("minimum order applies per shipment and free shipping threshold uses whole order", () => {
  const result = calculateShipmentShipping({
    zones: [createZone({ minimumOrder: 50, freeShippingMin: 200 })],
    countryCode: "PS",
    city: "خان يونس",
    shipmentSubtotal: 60,
    orderSubtotal: 220,
  });

  assert.equal(result.status, "known");
  assert.equal(result.fee, 0);

  const belowMinimum = calculateShipmentShipping({
    zones: [createZone({ minimumOrder: 50, freeShippingMin: 200 })],
    countryCode: "PS",
    city: "خان يونس",
    shipmentSubtotal: 40,
    orderSubtotal: 220,
  });
  assert.deepEqual(belowMinimum, { status: "rejected", reason: "minimum_order_not_met" });
});

test("missing shipping configuration remains explicitly pending, not free", () => {
  const result = calculateShipmentShipping({
    zones: [],
    countryCode: "PS",
    city: "غزة",
    shipmentSubtotal: 100,
    orderSubtotal: 100,
  });

  assert.deepEqual(result, { status: "pending", fee: null, zone: null });
});

test("shipment planning groups each vendor and applies the whole-order free threshold", () => {
  const sellerA = orderShipmentVendorKey("seller", "seller-a");
  const sellerB = orderShipmentVendorKey("seller", "seller-b");
  const plans = buildOrderShipmentPlans({
    items: [
      { orderItemId: "item-a1", sellerId: "seller-a", companyId: null, vendorName: "البائع أ", quantity: 1, unitPrice: 70 },
      { orderItemId: "item-a2", sellerId: "seller-a", companyId: null, vendorName: "البائع أ", quantity: 1, unitPrice: 50 },
      { orderItemId: "item-b1", sellerId: "seller-b", companyId: null, vendorName: "البائع ب", quantity: 1, unitPrice: 30 },
    ],
    zonesByVendor: new Map([
      [sellerA, [createZone({ id: "zone-a", minimumOrder: 100, freeShippingMin: 140, shippingFee: 20 })]],
      [sellerB, [createZone({ id: "zone-b", minimumOrder: 20, shippingFee: 8 })]],
    ]),
    countryCode: "PS",
    city: "غزة",
    orderSubtotal: 150,
  });

  assert.equal(plans.length, 2);
  assert.deepEqual(plans.map((plan) => ({
    vendorName: plan.vendorName,
    itemIds: plan.itemIds,
    subtotal: plan.subtotal,
    shippingFee: plan.shippingFee,
    shippingFeeStatus: plan.shippingFeeStatus,
  })), [
    { vendorName: "البائع أ", itemIds: ["item-a1", "item-a2"], subtotal: 120, shippingFee: 0, shippingFeeStatus: "known" },
    { vendorName: "البائع ب", itemIds: ["item-b1"], subtotal: 30, shippingFee: 8, shippingFeeStatus: "known" },
  ]);
});

test("company shipments take precedence over their owner seller identity", () => {
  const companyKey = orderShipmentVendorKey("company", "company-a");
  const plans = buildOrderShipmentPlans({
    items: [
      { orderItemId: "item-company", sellerId: "owner-a", companyId: "company-a", vendorName: "شركة أ", quantity: 1, unitPrice: 50 },
    ],
    zonesByVendor: new Map([[companyKey, [createZone({ id: "company-zone", shippingFee: 12 })]]]),
    countryCode: "PS",
    city: "غزة",
    orderSubtotal: 50,
  });

  assert.equal(plans[0].vendorType, "company");
  assert.equal(plans[0].sellerId, null);
  assert.equal(plans[0].companyId, "company-a");
  assert.equal(plans[0].shippingFee, 12);
});

test("shipment planning rejects excluded destinations and per-shipment minimums", () => {
  const vendorKey = orderShipmentVendorKey("seller", "seller-a");
  const item = {
    orderItemId: "item-a",
    sellerId: "seller-a",
    companyId: null,
    vendorName: "البائع أ",
    quantity: 1,
    unitPrice: 40,
  };
  const base = {
    items: [item],
    countryCode: "PS",
    city: "غزة",
    orderSubtotal: 100,
  };

  assert.throws(() => buildOrderShipmentPlans({
    ...base,
    zonesByVendor: new Map([[vendorKey, [createZone({ excluded: true })]]]),
  }), (error) => error instanceof OrderShippingError && error.code === "DESTINATION_EXCLUDED");
  assert.throws(() => buildOrderShipmentPlans({
    ...base,
    zonesByVendor: new Map([[vendorKey, [createZone({ minimumOrder: 50 })]]]),
  }), (error) => error instanceof OrderShippingError && error.code === "MINIMUM_ORDER_NOT_MET");
});

test("shipment persistence links every order item and records confirmation events atomically", () => {
  const database = createDatabase();
  try {
    database.exec(`
      INSERT INTO users (id) VALUES ('buyer'), ('seller-a'), ('seller-b');
      INSERT INTO orders (id, total) VALUES ('order-1', 150);
      INSERT INTO order_items (id, order_id) VALUES
        ('item-a1', 'order-1'), ('item-a2', 'order-1'), ('item-b1', 'order-1');
    `);
    const plans = buildOrderShipmentPlans({
      items: [
        { orderItemId: "item-a1", sellerId: "seller-a", companyId: null, vendorName: "البائع أ", quantity: 1, unitPrice: 70 },
        { orderItemId: "item-a2", sellerId: "seller-a", companyId: null, vendorName: "البائع أ", quantity: 1, unitPrice: 50 },
        { orderItemId: "item-b1", sellerId: "seller-b", companyId: null, vendorName: "البائع ب", quantity: 1, unitPrice: 30 },
      ],
      zonesByVendor: new Map([
        [orderShipmentVendorKey("seller", "seller-a"), [createZone({ id: "zone-a", shippingFee: 20 })]],
        [orderShipmentVendorKey("seller", "seller-b"), []],
      ]),
      countryCode: "PS",
      city: "غزة",
      orderSubtotal: 150,
    });

    const persisted = database.transaction(() => persistOrderShipmentPlans(database, {
      orderId: "order-1",
      actorId: "buyer",
      plans,
    }))();

    assert.equal(persisted.length, 2);
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM order_shipment_items").get().count,
      3,
    );
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM order_status_events WHERE order_id='order-1' AND status='confirmed'").get().count,
      3,
    );
    assert.equal(
      database.prepare("SELECT shipping_fee_status FROM order_shipments WHERE vendor_type='seller' AND seller_id='seller-b'").get().shipping_fee_status,
      "pending",
    );
    assert.equal(
      database.prepare("SELECT shipping_fee FROM order_shipments WHERE vendor_type='seller' AND seller_id='seller-b'").get().shipping_fee,
      0,
    );
  } finally {
    database.close();
  }
});

test("seller status changes affect only that seller shipment and append events once", () => {
  const database = createDatabase();
  try {
    database.exec(`
      INSERT INTO users (id) VALUES ('buyer'), ('seller-a'), ('seller-b');
      INSERT INTO orders (id, total) VALUES ('order-1', 150);
      INSERT INTO order_shipments (id, order_id, vendor_type, seller_id, vendor_name)
        VALUES ('shipment-a', 'order-1', 'seller', 'seller-a', 'البائع أ'),
               ('shipment-b', 'order-1', 'seller', 'seller-b', 'البائع ب');
    `);
    database.prepare(`
      INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)
    `).run(hashToken("seller-a-token"), "seller-a", new Date(Date.now() + 60_000).toISOString());
    const changed = database.transaction(() => updateOrderShipmentStatuses(database, {
      sessionToken: "seller-a-token",
      shipmentId: "shipment-a",
      status: "preparing",
    }))();
    const repeated = database.transaction(() => updateOrderShipmentStatuses(database, {
      sessionToken: "seller-a-token",
      shipmentId: "shipment-a",
      status: "preparing",
    }))();

    assert.equal(changed, true);
    assert.equal(repeated, false);
    assert.equal(database.prepare("SELECT parcel_status FROM order_shipments WHERE id='shipment-a'").get().parcel_status, "preparing");
    assert.equal(database.prepare("SELECT parcel_status FROM order_shipments WHERE id='shipment-b'").get().parcel_status, "awaiting_preparation");
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM order_status_events WHERE shipment_id='shipment-a' AND status='preparing'").get().count,
      1,
    );
    assert.equal(summarizeOrderShipmentStatus(database, "order-1"), "processing");
  } finally {
    database.close();
  }
});

test("tracking stage mapping preserves legacy order status values", () => {
  assert.equal(toOrderTrackingStatus("complete"), "delivered");
  assert.equal(toOrderTrackingStatus("in_transit"), "in_transit");
  assert.equal(toOrderTrackingStatus("invalid"), null);
  assert.equal(toLegacyOrderStatus("packed"), "processing");
  assert.equal(toLegacyOrderStatus("in_transit"), "shipped");
});

test("shipping fee status migration is idempotent and defaults to pending", () => {
  const database = createDatabase({ includeShippingMigration: false });
  try {
    assert.equal(migrateNovaTrackShipping(database), true);
    assert.equal(migrateNovaTrackShipping(database), false);
    database.exec(`
      INSERT INTO orders (id, total) VALUES ('order-1', 100);
      INSERT INTO users (id) VALUES ('seller-1');
      INSERT INTO order_shipments (id, order_id, vendor_type, seller_id, vendor_name)
        VALUES ('shipment-1', 'order-1', 'seller', 'seller-1', 'البائع أ');
    `);
    assert.equal(
      database.prepare("SELECT shipping_fee_status FROM order_shipments WHERE id='shipment-1'").get().shipping_fee_status,
      "pending",
    );
  } finally {
    database.close();
  }
});
