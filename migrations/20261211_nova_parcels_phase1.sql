ALTER TABLE order_shipments
  ADD COLUMN parcel_status TEXT NOT NULL DEFAULT 'awaiting_preparation'
  CHECK (parcel_status IN (
    'awaiting_preparation',
    'preparing',
    'packaging',
    'ready_to_ship',
    'handovered_to_carrier',
    'in_transit',
    'at_distribution_area',
    'out_for_delivery',
    'delivered',
    'delivery_failed',
    'cancelled',
    'returned'
  ));

ALTER TABLE order_shipments
  ADD COLUMN carrier_tracking_url TEXT NOT NULL DEFAULT '';

ALTER TABLE order_shipments
  ADD COLUMN delivery_city TEXT NOT NULL DEFAULT '';

ALTER TABLE order_shipments
  ADD COLUMN delivery_issue TEXT NOT NULL DEFAULT '';

ALTER TABLE order_shipments
  ADD COLUMN internal_notes TEXT NOT NULL DEFAULT '';

ALTER TABLE order_shipments
  ADD COLUMN parcel_status_changed_at TEXT NOT NULL DEFAULT '';

ALTER TABLE order_shipments
  ADD COLUMN parcel_status_changed_by TEXT REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE order_shipments
  ADD COLUMN cancelled_at TEXT;

ALTER TABLE order_shipments
  ADD COLUMN returned_at TEXT;

ALTER TABLE order_status_events
  ADD COLUMN previous_status TEXT;

ALTER TABLE order_status_events
  ADD COLUMN parcel_status TEXT;

ALTER TABLE order_status_events
  ADD COLUMN status_domain TEXT NOT NULL DEFAULT 'shipment';

ALTER TABLE order_status_events
  ADD COLUMN actor_role TEXT NOT NULL DEFAULT '';

ALTER TABLE order_status_events
  ADD COLUMN reason TEXT NOT NULL DEFAULT '';

ALTER TABLE order_status_events
  ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{}';

UPDATE order_shipments
SET parcel_status = CASE status
  WHEN 'confirmed' THEN 'awaiting_preparation'
  WHEN 'preparing' THEN 'preparing'
  WHEN 'packed' THEN 'packaging'
  WHEN 'shipped' THEN 'handovered_to_carrier'
  WHEN 'in_transit' THEN 'in_transit'
  WHEN 'delivered' THEN 'delivered'
  WHEN 'cancelled' THEN 'cancelled'
  ELSE 'awaiting_preparation'
END,
parcel_status_changed_at = COALESCE(updated_at, created_at, CURRENT_TIMESTAMP);

UPDATE order_status_events
SET parcel_status = CASE status
  WHEN 'confirmed' THEN 'awaiting_preparation'
  WHEN 'preparing' THEN 'preparing'
  WHEN 'packed' THEN 'packaging'
  WHEN 'shipped' THEN 'handovered_to_carrier'
  WHEN 'in_transit' THEN 'in_transit'
  WHEN 'delivered' THEN 'delivered'
  WHEN 'cancelled' THEN 'cancelled'
  ELSE 'awaiting_preparation'
END,
previous_status = CASE status
  WHEN 'confirmed' THEN NULL
  WHEN 'preparing' THEN 'confirmed'
  WHEN 'packed' THEN 'preparing'
  WHEN 'shipped' THEN 'packed'
  WHEN 'in_transit' THEN 'shipped'
  WHEN 'delivered' THEN 'in_transit'
  WHEN 'cancelled' THEN NULL
  ELSE NULL
END,
status_domain = 'shipment';

CREATE TABLE IF NOT EXISTS shipment_returns (
  id TEXT PRIMARY KEY,
  shipment_id TEXT NOT NULL UNIQUE REFERENCES order_shipments(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'received', 'inspected', 'restocked', 'rejected')),
  reason TEXT NOT NULL DEFAULT '',
  requested_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  requested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  received_at TEXT,
  inspected_at TEXT,
  inspected_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  restocked_at TEXT,
  restocked_by TEXT REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS shipment_stock_restorations (
  id TEXT PRIMARY KEY,
  return_id TEXT NOT NULL UNIQUE REFERENCES shipment_returns(id) ON DELETE CASCADE,
  shipment_id TEXT NOT NULL REFERENCES order_shipments(id) ON DELETE CASCADE,
  restored_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  restored_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS order_shipments_parcel_status
  ON order_shipments(parcel_status, updated_at);

CREATE INDEX IF NOT EXISTS order_shipments_seller_status
  ON order_shipments(seller_id, parcel_status, updated_at);

CREATE INDEX IF NOT EXISTS order_shipments_company_status
  ON order_shipments(company_id, parcel_status, updated_at);

CREATE INDEX IF NOT EXISTS order_status_events_status_domain
  ON order_status_events(status_domain, occurred_at);

CREATE INDEX IF NOT EXISTS shipment_returns_status
  ON shipment_returns(status, requested_at);

CREATE TRIGGER IF NOT EXISTS order_status_events_immutable_update
BEFORE UPDATE ON order_status_events
BEGIN
  SELECT RAISE(ABORT, 'shipment status history is immutable');
END;

CREATE TRIGGER IF NOT EXISTS order_status_events_immutable_delete
BEFORE DELETE ON order_status_events
BEGIN
  SELECT RAISE(ABORT, 'shipment status history is immutable');
END;

CREATE TRIGGER IF NOT EXISTS shipment_returns_stock_restore_unique_insert
BEFORE INSERT ON shipment_stock_restorations
WHEN NOT EXISTS (
  SELECT 1
  FROM shipment_returns
  WHERE id = NEW.return_id
    AND shipment_id = NEW.shipment_id
    AND status = 'inspected'
)
BEGIN
  SELECT RAISE(ABORT, 'stock can only be restored after return inspection');
END;

CREATE TRIGGER IF NOT EXISTS shipment_returns_stock_restore_immutable_update
BEFORE UPDATE ON shipment_stock_restorations
BEGIN
  SELECT RAISE(ABORT, 'stock restoration records are immutable');
END;

CREATE TRIGGER IF NOT EXISTS shipment_returns_stock_restore_immutable_delete
BEFORE DELETE ON shipment_stock_restorations
BEGIN
  SELECT RAISE(ABORT, 'stock restoration records are immutable');
END;

CREATE TRIGGER IF NOT EXISTS shipment_cancel_return_states_separate
BEFORE UPDATE OF parcel_status ON order_shipments
WHEN
  (OLD.parcel_status = 'cancelled' AND NEW.parcel_status = 'returned')
  OR
  (OLD.parcel_status = 'returned' AND NEW.parcel_status = 'cancelled')
BEGIN
  SELECT RAISE(ABORT, 'cancelled and returned are separate shipment states');
END;
