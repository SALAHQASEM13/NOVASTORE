CREATE TABLE IF NOT EXISTS product_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_normalized TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  parent_id TEXT REFERENCES product_categories(id) ON DELETE RESTRICT,
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (length(trim(name)) BETWEEN 2 AND 100),
  CHECK (parent_id IS NULL OR parent_id != id)
);

CREATE UNIQUE INDEX IF NOT EXISTS product_categories_root_name
  ON product_categories(name_normalized) WHERE parent_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS product_categories_child_name
  ON product_categories(parent_id, name_normalized) WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS product_categories_parent_order
  ON product_categories(parent_id, is_active, sort_order, name);

CREATE TABLE IF NOT EXISTS product_brands (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_normalized TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  logo_url TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (length(trim(name)) BETWEEN 2 AND 100)
);
CREATE INDEX IF NOT EXISTS product_brands_active_name
  ON product_brands(is_active, name);

CREATE TABLE IF NOT EXISTS product_spec_definitions (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL REFERENCES product_categories(id) ON DELETE RESTRICT,
  spec_key TEXT NOT NULL,
  name TEXT NOT NULL,
  data_type TEXT NOT NULL CHECK (data_type IN ('text', 'number', 'boolean')),
  unit TEXT NOT NULL DEFAULT '',
  is_filterable INTEGER NOT NULL DEFAULT 0 CHECK (is_filterable IN (0, 1)),
  is_required INTEGER NOT NULL DEFAULT 0 CHECK (is_required IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(category_id, spec_key),
  CHECK (length(trim(spec_key)) BETWEEN 2 AND 60),
  CHECK (length(trim(name)) BETWEEN 2 AND 100)
);
CREATE INDEX IF NOT EXISTS product_spec_definitions_category
  ON product_spec_definitions(category_id, is_filterable, sort_order);

CREATE TABLE IF NOT EXISTS product_specifications (
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  definition_id TEXT NOT NULL REFERENCES product_spec_definitions(id) ON DELETE RESTRICT,
  value_text TEXT,
  value_number REAL,
  value_boolean INTEGER CHECK (value_boolean IS NULL OR value_boolean IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(product_id, definition_id),
  CHECK (
    (value_text IS NOT NULL) +
    (value_number IS NOT NULL) +
    (value_boolean IS NOT NULL) = 1
  )
);
CREATE INDEX IF NOT EXISTS product_specifications_number
  ON product_specifications(definition_id, value_number);
CREATE INDEX IF NOT EXISTS product_specifications_text
  ON product_specifications(definition_id, value_text);

CREATE TABLE IF NOT EXISTS variant_price_requests (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
  seller_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  company_id TEXT REFERENCES companies(id) ON DELETE RESTRICT,
  requested_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  requester_name TEXT NOT NULL,
  base_price REAL NOT NULL CHECK (base_price >= 0),
  old_override REAL CHECK (old_override IS NULL OR old_override >= 0),
  requested_override REAL CHECK (requested_override IS NULL OR requested_override >= 0),
  old_price REAL NOT NULL CHECK (old_price >= 0),
  requested_price REAL NOT NULL CHECK (requested_price >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewer_name TEXT NOT NULL DEFAULT '',
  review_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_at TEXT,
  CHECK (
    (seller_id IS NOT NULL AND company_id IS NULL) OR
    (seller_id IS NULL AND company_id IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS variant_price_requests_one_pending
  ON variant_price_requests(variant_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS variant_price_requests_product_status
  ON variant_price_requests(product_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS variant_price_requests_company_status
  ON variant_price_requests(company_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS variant_price_requests_seller_status
  ON variant_price_requests(seller_id, status, created_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS catalog_search USING fts5(
  product_id UNINDEXED,
  search_text,
  tokenize = 'unicode61 remove_diacritics 2'
);

ALTER TABLE products ADD COLUMN category_id TEXT REFERENCES product_categories(id) ON DELETE RESTRICT;
ALTER TABLE products ADD COLUMN brand_id TEXT REFERENCES product_brands(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS products_category_status_created
  ON products(category_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS products_brand_status_created
  ON products(brand_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS products_status_price_created
  ON products(status, price, created_at DESC);
