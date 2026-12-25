CREATE TABLE IF NOT EXISTS seller_store_profiles (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  company_id TEXT UNIQUE REFERENCES companies(id) ON DELETE CASCADE,
  store_name TEXT NOT NULL,
  store_slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
  logo_url TEXT NOT NULL DEFAULT '',
  banner_url TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  business_type TEXT NOT NULL DEFAULT '',
  contact_email TEXT NOT NULL DEFAULT '',
  contact_phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  country_code TEXT,
  city TEXT NOT NULL DEFAULT '',
  shipping_policy TEXT NOT NULL DEFAULT '',
  return_policy TEXT NOT NULL DEFAULT '',
  exchange_policy TEXT NOT NULL DEFAULT '',
  warranty_policy TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','suspended','rejected')),
  review_reason TEXT NOT NULL DEFAULT '',
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS store_commission_rules (
  id TEXT PRIMARY KEY,
  store_profile_id TEXT REFERENCES seller_store_profiles(id) ON DELETE CASCADE,
  category_id TEXT REFERENCES product_categories(id) ON DELETE CASCADE,
  commission_percent REAL NOT NULL CHECK (commission_percent >= 0 AND commission_percent <= 100),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((store_profile_id IS NULL) <> (category_id IS NULL))
);

CREATE TABLE IF NOT EXISTS commission_ledger (
  id TEXT PRIMARY KEY,
  store_profile_id TEXT NOT NULL REFERENCES seller_store_profiles(id) ON DELETE RESTRICT,
  order_id TEXT NOT NULL,
  order_item_id TEXT NOT NULL,
  gross_amount REAL NOT NULL CHECK (gross_amount >= 0),
  commission_percent REAL NOT NULL CHECK (commission_percent >= 0 AND commission_percent <= 100),
  commission_amount REAL NOT NULL CHECK (commission_amount >= 0),
  net_amount REAL NOT NULL CHECK (net_amount >= 0),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','settleable','settled','returned','cancelled')),
  note TEXT NOT NULL DEFAULT '',
  settled_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  settled_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(order_item_id)
);

CREATE TABLE IF NOT EXISTS store_shipping_zones (
  id TEXT PRIMARY KEY,
  store_profile_id TEXT NOT NULL REFERENCES seller_store_profiles(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL,
  city TEXT NOT NULL DEFAULT '',
  excluded INTEGER NOT NULL DEFAULT 0 CHECK (excluded IN (0,1)),
  shipping_fee REAL NOT NULL DEFAULT 0 CHECK (shipping_fee >= 0),
  free_shipping_min REAL,
  minimum_order REAL NOT NULL DEFAULT 0 CHECK (minimum_order >= 0),
  estimated_days_min INTEGER CHECK (estimated_days_min IS NULL OR estimated_days_min >= 0),
  estimated_days_max INTEGER CHECK (estimated_days_max IS NULL OR estimated_days_max >= estimated_days_min),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS store_shipping_zones_unique
  ON store_shipping_zones(store_profile_id, country_code, city, excluded);

CREATE TABLE IF NOT EXISTS inventory_alert_settings (
  id TEXT PRIMARY KEY,
  store_profile_id TEXT NOT NULL REFERENCES seller_store_profiles(id) ON DELETE CASCADE,
  variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  low_stock_threshold INTEGER NOT NULL DEFAULT 5 CHECK (low_stock_threshold >= 0),
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(store_profile_id, variant_id)
);

CREATE TABLE IF NOT EXISTS inventory_alert_events (
  id TEXT PRIMARY KEY,
  store_profile_id TEXT NOT NULL REFERENCES seller_store_profiles(id) ON DELETE CASCADE,
  variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  alert_type TEXT NOT NULL CHECK (alert_type IN ('low','out')),
  stock_after INTEGER NOT NULL CHECK (stock_after >= 0),
  acknowledged_at TEXT,
  acknowledged_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS inventory_reservations (
  id TEXT PRIMARY KEY,
  store_profile_id TEXT NOT NULL REFERENCES seller_store_profiles(id) ON DELETE CASCADE,
  location_id TEXT NOT NULL REFERENCES company_locations(id) ON DELETE RESTRICT,
  product_id TEXT NOT NULL,
  variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  reference_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','consumed','released','cancelled')),
  released_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  released_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(reference_id, variant_id)
);

CREATE INDEX IF NOT EXISTS inventory_reservations_status
  ON inventory_reservations(store_profile_id,status,created_at);
