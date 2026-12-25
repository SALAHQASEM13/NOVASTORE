import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { migrateNovaTrack } from "../scripts/migrate-nova-track.mjs";
import { migrateNovaTrackShipping } from "../scripts/migrate-nova-track-shipping.mjs";
import { migrateNovaParcelsPhase1 } from "../scripts/migrate-nova-parcels-phase1.mjs";
import {
  authorizeShipmentSession,
  canTransitionParcelStatus,
  inspectShipmentReturn,
  getAuthorizedShipmentDetails,
  listAuthorizedShipments,
  ParcelTransitionError,
  parcelStatuses,
  parcelStatusTransitions,
  receiveShipmentReturn,
  requestShipmentReturn,
  restockInspectedShipmentReturn,
  ShipmentAccessError,
  ShipmentReturnError,
  toLegacyShipmentStatus,
  toParcelStatus,
  updateShipmentParcelStatus,
  updateShipmentTrackingDetails,
} from "../src/lib/order-shipping.ts";

const SESSION_TOKENS = {
  admin: "test-token-admin",
  sellerA: "test-token-seller-a",
  sellerB: "test-token-seller-b",
  companyOwner: "test-token-company-owner",
  sales: "test-token-sales",
  inventory: "test-token-inventory",
  otherCompany: "test-token-other-company",
};

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

function createDatabase() {
  const database = new Database(":memory:");
  database.pragma("foreign_keys = ON");
  database.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL,
      seller_status TEXT NOT NULL DEFAULT 'none',
      account_type TEXT NOT NULL DEFAULT 'customer',
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL
    );
    CREATE TABLE companies (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id),
      trading_name TEXT NOT NULL DEFAULT '',
      verification_status TEXT NOT NULL DEFAULT 'verified',
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE company_memberships (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id),
      user_id TEXT NOT NULL REFERENCES users(id),
      member_role TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE orders (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'new',
      total REAL NOT NULL DEFAULT 0,
      payment_status TEXT NOT NULL DEFAULT 'paid',
      refund_status TEXT NOT NULL DEFAULT 'none',
      shipping_city TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE products (
      id TEXT PRIMARY KEY,
      seller_id TEXT REFERENCES users(id),
      company_id TEXT REFERENCES companies(id),
      name TEXT NOT NULL DEFAULT '',
      stock INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id TEXT REFERENCES products(id),
      seller_id TEXT REFERENCES users(id),
      product_name TEXT NOT NULL DEFAULT '',
      quantity INTEGER NOT NULL DEFAULT 1,
      unit_price REAL NOT NULL DEFAULT 0,
      variant_id TEXT
    );
    CREATE TABLE product_variants (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL REFERENCES products(id),
      stock INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE company_locations (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id),
      location_type TEXT NOT NULL DEFAULT 'warehouse',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE company_inventory (
      company_id TEXT NOT NULL REFERENCES companies(id),
      location_id TEXT NOT NULL REFERENCES company_locations(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      quantity INTEGER NOT NULL DEFAULT 0,
      updated_by TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (location_id, product_id)
    );
    CREATE TABLE company_variant_inventory (
      company_id TEXT NOT NULL REFERENCES companies(id),
      location_id TEXT NOT NULL REFERENCES company_locations(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      variant_id TEXT NOT NULL REFERENCES product_variants(id),
      quantity INTEGER NOT NULL DEFAULT 0,
      updated_by TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (location_id, variant_id)
    );
    CREATE TABLE inventory_movements (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL REFERENCES products(id),
      variant_id TEXT REFERENCES product_variants(id),
      actor_user_id TEXT REFERENCES users(id),
      movement_type TEXT NOT NULL,
      quantity_delta INTEGER NOT NULL,
      stock_before INTEGER NOT NULL,
      stock_after INTEGER NOT NULL,
      reference_id TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  migrateNovaTrack(database);
  migrateNovaTrackShipping(database);
  migrateNovaParcelsPhase1(database);

  const expiry = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const users = [
    ["admin", "admin", "platform_admin", "approved"],
    ["seller-a", "seller", "independent_seller", "approved"],
    ["seller-b", "seller", "independent_seller", "approved"],
    ["company-owner", "seller", "company", "pending"],
    ["sales-user", "customer", "company_employee", "none"],
    ["inventory-user", "customer", "company_employee", "none"],
    ["other-owner", "seller", "company", "pending"],
  ];
  const insertUser = database.prepare(`
    INSERT INTO users (id, name, email, role, account_type, seller_status)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const [id, role, accountType, sellerStatus] of users) {
    insertUser.run(id, id, `${id}@test.invalid`, role, accountType, sellerStatus);
  }
  const insertSession = database.prepare(`
    INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)
  `);
  for (const [name, token] of Object.entries(SESSION_TOKENS)) {
    const userId = {
      admin: "admin",
      sellerA: "seller-a",
      sellerB: "seller-b",
      companyOwner: "company-owner",
      sales: "sales-user",
      inventory: "inventory-user",
      otherCompany: "other-owner",
    }[name];
    insertSession.run(hashToken(token), userId, expiry);
  }
  database.exec(`
    INSERT INTO companies (id, owner_user_id, trading_name) VALUES
      ('company-a', 'company-owner', 'الشركة أ'),
      ('company-b', 'other-owner', 'الشركة ب');
    INSERT INTO company_memberships (id, company_id, user_id, member_role) VALUES
      ('sales-membership', 'company-a', 'sales-user', 'sales_manager'),
      ('inventory-membership', 'company-a', 'inventory-user', 'inventory_manager');
    INSERT INTO orders (id, user_id, status, total, payment_status, refund_status) VALUES
      ('order-multi', 'admin', 'processing', 100, 'paid', 'none'),
      ('order-company-a', 'admin', 'processing', 40, 'paid', 'none'),
      ('order-company-b', 'admin', 'processing', 40, 'paid', 'none'),
      ('order-return', 'admin', 'complete', 20, 'paid', 'none'),
      ('order-cancelled', 'admin', 'cancelled', 20, 'paid', 'none');
    INSERT INTO products (id, seller_id, name, stock) VALUES
      ('product-a', 'seller-a', 'منتج أ', 4),
      ('product-b', 'seller-b', 'منتج ب', 6),
      ('product-return', 'seller-a', 'منتج المرتجع', 8);
    INSERT INTO order_items (id, order_id, product_id, seller_id, product_name, quantity, unit_price) VALUES
      ('item-a', 'order-multi', 'product-a', 'seller-a', 'منتج أ', 1, 60),
      ('item-b', 'order-multi', 'product-b', 'seller-b', 'منتج ب', 1, 40),
      ('item-return', 'order-return', 'product-return', 'seller-a', 'منتج المرتجع', 2, 10);
    INSERT INTO products (id, company_id, name, stock) VALUES ('product-company', 'company-a', 'منتج الشركة', 2);
    INSERT INTO product_variants (id, product_id, stock) VALUES ('variant-company', 'product-company', 2);
    INSERT INTO company_locations (id, company_id, location_type) VALUES
      ('warehouse-a', 'company-a', 'warehouse'),
      ('warehouse-b', 'company-b', 'warehouse');
    INSERT INTO company_inventory (company_id, location_id, product_id, quantity) VALUES
      ('company-a', 'warehouse-a', 'product-company', 2);
    INSERT INTO company_variant_inventory (company_id, location_id, product_id, variant_id, quantity) VALUES
      ('company-a', 'warehouse-a', 'product-company', 'variant-company', 2);
    INSERT INTO order_items (id, order_id, product_id, product_name, quantity, unit_price, variant_id) VALUES
      ('item-company-a', 'order-company-a', 'product-company', 'منتج الشركة', 1, 40, 'variant-company');
    INSERT INTO order_shipments (
      id, order_id, vendor_type, seller_id, company_id, vendor_name, status
    ) VALUES
      ('shipment-a', 'order-multi', 'seller', 'seller-a', NULL, 'البائع أ', 'confirmed'),
      ('shipment-b', 'order-multi', 'seller', 'seller-b', NULL, 'البائع ب', 'confirmed'),
      ('shipment-company-a', 'order-company-a', 'company', NULL, 'company-a', 'الشركة أ', 'confirmed'),
      ('shipment-company-b', 'order-company-b', 'company', NULL, 'company-b', 'الشركة ب', 'confirmed'),
      ('shipment-return', 'order-return', 'seller', 'seller-a', NULL, 'البائع أ', 'delivered'),
      ('shipment-cancelled', 'order-cancelled', 'seller', 'seller-a', NULL, 'البائع أ', 'cancelled');
    INSERT INTO order_shipment_items (shipment_id, order_item_id) VALUES
      ('shipment-a', 'item-a'),
      ('shipment-b', 'item-b'),
      ('shipment-company-a', 'item-company-a'),
      ('shipment-return', 'item-return');
    UPDATE order_shipments SET parcel_status = 'delivered' WHERE id = 'shipment-return';
    UPDATE order_shipments SET parcel_status = 'cancelled' WHERE id = 'shipment-cancelled';
  `);
  return database;
}

function sessionInput(token, shipmentId, permission = "orders.read") {
  return { sessionToken: token, shipmentId, permission, now: new Date().toISOString() };
}

test("parcel transition matrix explicitly accepts and rejects every state pair", () => {
  for (const from of parcelStatuses) {
    for (const to of parcelStatuses) {
      assert.equal(canTransitionParcelStatus(from, to), parcelStatusTransitions[from].includes(to), `${from} -> ${to}`);
    }
  }
  assert.equal(canTransitionParcelStatus("delivered", "returned"), false);
  assert.equal(canTransitionParcelStatus("cancelled", "returned"), false);
  assert.equal(canTransitionParcelStatus("returned", "cancelled"), false);
});

test("parcel status service enforces every allowed and rejected transition", () => {
  for (const from of parcelStatuses) {
    for (const to of parcelStatuses) {
      const database = createDatabase();
      try {
        if (from !== "awaiting_preparation") {
          database.prepare("UPDATE order_shipments SET parcel_status=? WHERE id='shipment-a'").run(from);
        }
        if (to === "returned") {
          assert.throws(() => updateShipmentParcelStatus(database, {
            sessionToken: SESSION_TOKENS.sellerA,
            shipmentId: "shipment-a",
            nextStatus: to,
          }), (error) => error instanceof ParcelTransitionError && error.code === "RETURN_WORKFLOW_REQUIRED");
        } else if (from === to) {
          assert.equal(updateShipmentParcelStatus(database, {
            sessionToken: SESSION_TOKENS.sellerA,
            shipmentId: "shipment-a",
            nextStatus: to,
          }), false);
        } else if (canTransitionParcelStatus(from, to)) {
          assert.equal(updateShipmentParcelStatus(database, {
            sessionToken: SESSION_TOKENS.sellerA,
            shipmentId: "shipment-a",
            nextStatus: to,
          }), true, `${from} -> ${to}`);
        } else {
          assert.throws(() => updateShipmentParcelStatus(database, {
            sessionToken: SESSION_TOKENS.sellerA,
            shipmentId: "shipment-a",
            nextStatus: to,
          }), (error) => error instanceof ParcelTransitionError && error.code === "INVALID_PARCEL_TRANSITION");
        }
      } finally {
        database.close();
      }
    }
  }
});

test("all legacy shipment states map without changing their stored meaning", () => {
  const mapping = {
    confirmed: "awaiting_preparation",
    preparing: "preparing",
    packed: "packaging",
    shipped: "handovered_to_carrier",
    in_transit: "in_transit",
    delivered: "delivered",
    cancelled: "cancelled",
  };
  for (const [legacy, parcel] of Object.entries(mapping)) {
    assert.equal(toParcelStatus(legacy), parcel);
    assert.equal(toLegacyShipmentStatus(parcel), legacy === "packed" ? "packed" : legacy);
  }
  assert.equal(toParcelStatus("unknown"), null);
});

test("session, role, seller ownership, company membership and company permissions are enforced", () => {
  const database = createDatabase();
  try {
    assert.equal(
      authorizeShipmentSession(database, sessionInput(SESSION_TOKENS.sellerA, "shipment-a")).sellerId,
      "seller-a",
    );
    assert.throws(
      () => authorizeShipmentSession(database, sessionInput(SESSION_TOKENS.sellerA, "shipment-b")),
      (error) => error instanceof ShipmentAccessError && error.status === 403,
    );
    assert.throws(
      () => authorizeShipmentSession(database, sessionInput(SESSION_TOKENS.sellerA, "shipment-company-a")),
      (error) => error instanceof ShipmentAccessError && error.status === 403,
    );
    assert.equal(
      authorizeShipmentSession(database, sessionInput(SESSION_TOKENS.companyOwner, "shipment-company-a")).companyId,
      "company-a",
    );
    assert.equal(
      authorizeShipmentSession(database, sessionInput(SESSION_TOKENS.sales, "shipment-company-a")).actorRole,
      "sales_manager",
    );
    assert.throws(
      () => authorizeShipmentSession(database, sessionInput(SESSION_TOKENS.inventory, "shipment-company-a")),
      (error) => error instanceof ShipmentAccessError && error.status === 403,
    );
    assert.throws(
      () => authorizeShipmentSession(database, sessionInput(SESSION_TOKENS.otherCompany, "shipment-company-a")),
      (error) => error instanceof ShipmentAccessError && error.status === 403,
    );
    assert.equal(
      authorizeShipmentSession(database, sessionInput(SESSION_TOKENS.admin, "shipment-company-b")).actorRole,
      "platform_admin",
    );
    assert.throws(
      () => authorizeShipmentSession(database, {
        ...sessionInput(SESSION_TOKENS.sellerA, "shipment-a"),
        sessionToken: "missing-session",
      }),
      (error) => error instanceof ShipmentAccessError && error.status === 401,
    );
    database.prepare("UPDATE sessions SET expires_at=? WHERE token_hash=?")
      .run("2000-01-01T00:00:00.000Z", hashToken(SESSION_TOKENS.sellerA));
    assert.throws(
      () => authorizeShipmentSession(database, sessionInput(SESSION_TOKENS.sellerA, "shipment-a")),
      (error) => error instanceof ShipmentAccessError && error.status === 401,
    );
    database.prepare("UPDATE sessions SET expires_at=? WHERE token_hash=?")
      .run(new Date(Date.now() + 60_000).toISOString(), hashToken(SESSION_TOKENS.sellerA));
    database.prepare("UPDATE users SET is_active=0 WHERE id='seller-a'").run();
    assert.throws(
      () => authorizeShipmentSession(database, sessionInput(SESSION_TOKENS.sellerA, "shipment-a")),
      (error) => error instanceof ShipmentAccessError && error.status === 401,
    );
  } finally {
    database.close();
  }
});

test("seller status changes only its own parcel and never changes order, payment or refund state", () => {
  const database = createDatabase();
  try {
    const before = database.prepare(`
      SELECT status, payment_status AS paymentStatus, refund_status AS refundStatus
      FROM orders WHERE id = 'order-multi'
    `).get();
    assert.equal(updateShipmentParcelStatus(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-a",
      nextStatus: "preparing",
      now: "2026-12-11T12:00:00.000Z",
    }), true);
    assert.equal(database.prepare("SELECT parcel_status FROM order_shipments WHERE id='shipment-a'").get().parcel_status, "preparing");
    assert.equal(database.prepare("SELECT parcel_status FROM order_shipments WHERE id='shipment-b'").get().parcel_status, "awaiting_preparation");
    assert.deepEqual(
      database.prepare(`
        SELECT status, payment_status AS paymentStatus, refund_status AS refundStatus
        FROM orders WHERE id = 'order-multi'
      `).get(),
      before,
    );
    assert.throws(() => updateShipmentParcelStatus(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-a",
      nextStatus: "delivered",
    }), (error) => error instanceof ParcelTransitionError && error.code === "INVALID_PARCEL_TRANSITION");
    const events = database.prepare(`
      SELECT previous_status, parcel_status, status_domain, actor_user_id
      FROM order_status_events WHERE shipment_id = 'shipment-a'
    `).all();
    assert.deepEqual(events, [{
      previous_status: "awaiting_preparation",
      parcel_status: "preparing",
      status_domain: "shipment",
      actor_user_id: "seller-a",
    }]);
  } finally {
    database.close();
  }
});

test("shipment lists and details are scoped to seller and company permissions", () => {
  const database = createDatabase();
  try {
    const sellerShipments = listAuthorizedShipments(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      permission: "orders.read",
      filters: { query: "order-multi" },
    });
    assert.deepEqual(sellerShipments.shipments.map((shipment) => shipment.id), ["shipment-a"]);
    assert.equal(sellerShipments.pagination.total, 1);
    assert.throws(() => getAuthorizedShipmentDetails(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-b",
      permission: "orders.read",
    }), (error) => error instanceof ShipmentAccessError && error.status === 403);

    const companyShipments = listAuthorizedShipments(database, {
      sessionToken: SESSION_TOKENS.sales,
      permission: "orders.read",
    });
    assert.deepEqual(companyShipments.shipments.map((shipment) => shipment.id), [
      "shipment-company-a",
    ]);
    assert.throws(() => listAuthorizedShipments(database, {
      sessionToken: SESSION_TOKENS.inventory,
      permission: "orders.read",
    }), (error) => error instanceof ShipmentAccessError && error.status === 403);

    const adminShipments = listAuthorizedShipments(database, {
      sessionToken: SESSION_TOKENS.admin,
      permission: "orders.read",
    });
    assert.equal(adminShipments.pagination.total, 6);
  } finally {
    database.close();
  }
});

test("manual tracking changes are audited, ownership-checked and isolated from order and payment", () => {
  const database = createDatabase();
  try {
    const orderBefore = database.prepare(`
      SELECT status, payment_status AS paymentStatus, refund_status AS refundStatus
      FROM orders WHERE id = 'order-multi'
    `).get();
    assert.equal(updateShipmentTrackingDetails(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-a",
      fields: {
        carrierName: "Manual carrier",
        trackingNumber: "TRACK-123",
        trackingUrl: "https://carrier.example/track/123",
        deliveryCity: "Amman",
      },
      now: "2026-12-11T13:00:00.000Z",
    }), true);
    const shipment = database.prepare(`
      SELECT carrier_name AS carrierName, tracking_number AS trackingNumber,
        carrier_tracking_url AS trackingUrl, delivery_city AS deliveryCity,
        parcel_status AS parcelStatus
      FROM order_shipments WHERE id = 'shipment-a'
    `).get();
    assert.deepEqual(shipment, {
      carrierName: "Manual carrier",
      trackingNumber: "TRACK-123",
      trackingUrl: "https://carrier.example/track/123",
      deliveryCity: "Amman",
      parcelStatus: "awaiting_preparation",
    });
    assert.equal(database.prepare(`
      SELECT tracking_number FROM order_shipments WHERE id = 'shipment-b'
    `).get().tracking_number, "");
    assert.deepEqual(database.prepare(`
      SELECT status, payment_status AS paymentStatus, refund_status AS refundStatus
      FROM orders WHERE id = 'order-multi'
    `).get(), orderBefore);
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count FROM order_status_events
      WHERE shipment_id = 'shipment-a' AND status_domain = 'shipment'
        AND metadata_json LIKE '%trackingNumber%'
    `).get().count, 1);
    assert.throws(() => updateShipmentTrackingDetails(database, {
      sessionToken: SESSION_TOKENS.sellerB,
      shipmentId: "shipment-a",
      fields: { trackingNumber: "FORBIDDEN" },
    }), (error) => error instanceof ShipmentAccessError && error.status === 403);
    assert.throws(() => updateShipmentTrackingDetails(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-a",
      fields: { trackingUrl: "javascript:alert(1)" },
    }), /INVALID_TRACKING_URL/);
    const details = getAuthorizedShipmentDetails(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-a",
      permission: "orders.read",
    });
    assert.equal(details.events.at(-1).parcelStatus, "awaiting_preparation");
    assert.equal(details.events.at(-1).actorRole, "independent_seller");
  } finally {
    database.close();
  }
});

test("return requests and receipt do not restock; inspected returns restore once", () => {
  const database = createDatabase();
  try {
    const stockBefore = database.prepare("SELECT stock FROM products WHERE id='product-return'").get().stock;
    const orderBefore = database.prepare(`
      SELECT status, payment_status, refund_status FROM orders WHERE id='order-return'
    `).get();
    const returnId = requestShipmentReturn(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-return",
      reason: "المقاس غير مناسب",
      now: "2026-12-11T12:01:00.000Z",
    });
    assert.equal(database.prepare("SELECT status FROM shipment_returns WHERE id=?").get(returnId).status, "requested");
    assert.equal(database.prepare("SELECT stock FROM products WHERE id='product-return'").get().stock, stockBefore);
    assert.deepEqual(
      database.prepare("SELECT status, payment_status, refund_status FROM orders WHERE id='order-return'").get(),
      orderBefore,
    );
    assert.throws(() => restockInspectedShipmentReturn(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-return",
    }), (error) => error instanceof ShipmentReturnError && error.code === "RETURN_INSPECTION_REQUIRED");
    assert.throws(() => inspectShipmentReturn(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-return",
      accepted: true,
    }), (error) => error instanceof ShipmentReturnError && error.code === "INVALID_RETURN_TRANSITION");

    receiveShipmentReturn(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-return",
      now: "2026-12-11T12:02:00.000Z",
    });
    assert.equal(database.prepare("SELECT stock FROM products WHERE id='product-return'").get().stock, stockBefore);
    inspectShipmentReturn(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-return",
      accepted: true,
      now: "2026-12-11T12:03:00.000Z",
    });
    const result = restockInspectedShipmentReturn(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-return",
      now: "2026-12-11T12:04:00.000Z",
    });
    assert.equal(result.restoredQuantity, 2);
    assert.equal(database.prepare("SELECT stock FROM products WHERE id='product-return'").get().stock, stockBefore + 2);
    assert.equal(database.prepare("SELECT status FROM shipment_returns WHERE id=?").get(returnId).status, "restocked");
    assert.equal(database.prepare("SELECT parcel_status FROM order_shipments WHERE id='shipment-return'").get().parcel_status, "returned");
    assert.deepEqual(
      database.prepare("SELECT status, payment_status, refund_status FROM orders WHERE id='order-return'").get(),
      orderBefore,
    );
    assert.throws(() => restockInspectedShipmentReturn(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-return",
    }), (error) => error instanceof ShipmentReturnError && error.code === "INVALID_RETURN_TRANSITION");
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM shipment_stock_restorations WHERE return_id=?").get(returnId).count,
      1,
    );
    assert.equal(
      database.prepare("SELECT COUNT(*) AS count FROM inventory_movements WHERE reference_id=?").get(`shipment-return:${returnId}`).count,
      1,
    );
  } finally {
    database.close();
  }
});

test("company return restores allocated inventory only after inspection", () => {
  const database = createDatabase();
  try {
    database.prepare(`
      UPDATE order_shipments SET parcel_status='delivered' WHERE id='shipment-company-a'
    `).run();
    requestShipmentReturn(database, {
      sessionToken: SESSION_TOKENS.sales,
      shipmentId: "shipment-company-a",
      reason: "المنتج تالف",
    });

    receiveShipmentReturn(database, {
      sessionToken: SESSION_TOKENS.companyOwner,
      shipmentId: "shipment-company-a",
    });
    inspectShipmentReturn(database, {
      sessionToken: SESSION_TOKENS.companyOwner,
      shipmentId: "shipment-company-a",
      accepted: true,
    });
    assert.throws(() => restockInspectedShipmentReturn(database, {
      sessionToken: SESSION_TOKENS.sales,
      shipmentId: "shipment-company-a",
    }), (error) => error instanceof ShipmentAccessError && error.status === 403);
    restockInspectedShipmentReturn(database, {
      sessionToken: SESSION_TOKENS.companyOwner,
      shipmentId: "shipment-company-a",
    });
    assert.equal(database.prepare("SELECT stock FROM product_variants WHERE id='variant-company'").get().stock, 3);
    assert.equal(database.prepare("SELECT stock FROM products WHERE id='product-company'").get().stock, 3);
    assert.equal(database.prepare(`
      SELECT quantity FROM company_variant_inventory WHERE variant_id='variant-company'
    `).get().quantity, 3);
    assert.equal(database.prepare(`
      SELECT quantity FROM company_inventory WHERE product_id='product-company'
    `).get().quantity, 3);
  } finally {
    database.close();
  }
});

test("legacy return restocking works when order items have no variant column", () => {
  const database = createDatabase();
  try {
    database.exec("ALTER TABLE order_items DROP COLUMN variant_id");
    const returnId = requestShipmentReturn(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-return",
      reason: "Legacy order item",
    });
    assert.ok(returnId);
    receiveShipmentReturn(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-return",
    });
    inspectShipmentReturn(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-return",
      accepted: true,
    });
    assert.equal(restockInspectedShipmentReturn(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-return",
    }).restoredQuantity, 2);
    assert.equal(database.prepare("SELECT stock FROM products WHERE id='product-return'").get().stock, 10);
  } finally {
    database.close();
  }
});

test("cancelled shipments cannot be returned and delivered shipments cannot be cancelled", () => {
  const database = createDatabase();
  try {
    assert.throws(() => requestShipmentReturn(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-cancelled",
      reason: "تم الإلغاء سابقاً",
    }), (error) => error instanceof ShipmentReturnError && error.code === "INVALID_RETURN_TRANSITION");
    assert.throws(() => updateShipmentParcelStatus(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-return",
      nextStatus: "cancelled",
    }), (error) => error instanceof ParcelTransitionError && error.code === "INVALID_PARCEL_TRANSITION");
    assert.throws(() => updateShipmentParcelStatus(database, {
      sessionToken: SESSION_TOKENS.sellerA,
      shipmentId: "shipment-return",
      nextStatus: "returned",
    }), (error) => error instanceof ParcelTransitionError && error.code === "RETURN_WORKFLOW_REQUIRED");
  } finally {
    database.close();
  }
});
