ALTER TABLE order_shipments
  ADD COLUMN shipping_fee_status TEXT NOT NULL DEFAULT 'pending'
  CHECK (shipping_fee_status IN ('known', 'pending'));
