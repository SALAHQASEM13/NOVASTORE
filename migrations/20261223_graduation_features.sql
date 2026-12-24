CREATE TABLE IF NOT EXISTS saved_addresses (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '',
  country_code TEXT NOT NULL,
  city TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT '',
  street TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS saved_addresses_user_default
  ON saved_addresses(user_id,is_default,created_at);

CREATE TABLE IF NOT EXISTS recently_viewed (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  viewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(user_id,product_id)
);

CREATE INDEX IF NOT EXISTS recently_viewed_user_time
  ON recently_viewed(user_id,viewed_at DESC);

CREATE TABLE IF NOT EXISTS nova_notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN (
    'order','order_cancelled','return','shipment','price_alert','back_in_stock','system'
  )),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0,1)),
  dedupe_key TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id,dedupe_key)
);

CREATE INDEX IF NOT EXISTS nova_notifications_user_read
  ON nova_notifications(user_id,is_read,created_at DESC);

CREATE TABLE IF NOT EXISTS wishlist_price_alerts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  saved_price REAL NOT NULL CHECK (saved_price >= 0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  last_alerted_price REAL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(user_id,product_id)
);

CREATE TABLE IF NOT EXISTS back_in_stock_watch (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  variant_id TEXT REFERENCES product_variants(id) ON DELETE CASCADE,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  notified_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id,product_id,variant_id)
);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  invoice_number TEXT NOT NULL UNIQUE,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE RESTRICT,
  buyer_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  buyer_snapshot_json TEXT NOT NULL,
  items_snapshot_json TEXT NOT NULL,
  shipping_snapshot_json TEXT NOT NULL,
  subtotal REAL NOT NULL CHECK (subtotal >= 0),
  shipping_fee REAL NOT NULL CHECK (shipping_fee >= 0),
  total REAL NOT NULL CHECK (total >= 0),
  payment_method TEXT NOT NULL DEFAULT 'COD' CHECK (payment_method='COD'),
  payment_status TEXT NOT NULL DEFAULT 'pending_collection'
    CHECK (payment_status='pending_collection'),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS invoices_buyer_created
  ON invoices(buyer_id,created_at DESC);
