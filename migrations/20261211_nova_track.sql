ALTER TABLE orders
  ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'not_recorded';

CREATE TABLE order_shipments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  vendor_type TEXT NOT NULL CHECK (vendor_type IN ('seller', 'company', 'platform')),
  seller_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
  vendor_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed'
    CHECK (status IN ('confirmed', 'preparing', 'packed', 'shipped', 'in_transit', 'delivered', 'cancelled')),
  shipping_fee REAL NOT NULL DEFAULT 0 CHECK (shipping_fee >= 0),
  carrier_name TEXT NOT NULL DEFAULT '',
  tracking_number TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  delivered_at TEXT,
  CHECK (
    (vendor_type = 'seller' AND seller_id IS NOT NULL AND company_id IS NULL) OR
    (vendor_type = 'company' AND seller_id IS NULL AND company_id IS NOT NULL) OR
    (vendor_type = 'platform' AND seller_id IS NULL AND company_id IS NULL)
  )
);

CREATE UNIQUE INDEX order_shipments_seller_unique
  ON order_shipments(order_id, seller_id)
  WHERE vendor_type = 'seller';

CREATE UNIQUE INDEX order_shipments_company_unique
  ON order_shipments(order_id, company_id)
  WHERE vendor_type = 'company';

CREATE UNIQUE INDEX order_shipments_platform_unique
  ON order_shipments(order_id)
  WHERE vendor_type = 'platform';

CREATE TABLE order_shipment_items (
  shipment_id TEXT NOT NULL REFERENCES order_shipments(id) ON DELETE CASCADE,
  order_item_id TEXT NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
  PRIMARY KEY (shipment_id, order_item_id),
  UNIQUE (order_item_id)
);

CREATE TABLE order_status_events (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  shipment_id TEXT REFERENCES order_shipments(id) ON DELETE CASCADE,
  status TEXT NOT NULL
    CHECK (status IN ('confirmed', 'preparing', 'packed', 'shipped', 'in_transit', 'delivered', 'cancelled')),
  note TEXT NOT NULL DEFAULT '',
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  occurred_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX order_status_events_order_time
  ON order_status_events(order_id, occurred_at, id);

CREATE INDEX order_status_events_shipment_time
  ON order_status_events(shipment_id, occurred_at, id);
