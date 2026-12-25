import "server-only";

import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";

const databasePath =
  process.env.NOVA_DB_PATH ?? path.join(process.cwd(), "data", "nova-store.sqlite");

mkdirSync(path.dirname(databasePath), { recursive: true });

export const db = new Database(databasePath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 5000");
export const productVariantsEnabled = !!db.prepare(
  "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'product_variants'",
).get();
export const variantPriceRequestsEnabled = !!db.prepare(
  "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'variant_price_requests'",
).get();
export const catalogSchemaEnabled = !!db.prepare(
  "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'product_categories'",
).get();

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'seller', 'customer')),
    seller_status TEXT NOT NULL DEFAULT 'none' CHECK (seller_status IN ('none', 'pending', 'approved', 'rejected')),
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    seller_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    seller_name TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    price REAL NOT NULL CHECK (price >= 0),
    discount REAL NOT NULL DEFAULT 0 CHECK (discount >= 0 AND discount <= 100),
    category TEXT NOT NULL,
    images TEXT NOT NULL DEFAULT '[]',
    colors TEXT NOT NULL DEFAULT '[]',
    sizes TEXT NOT NULL DEFAULT '[]',
    keywords TEXT NOT NULL DEFAULT '[]',
    stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'hidden')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS favorites (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, product_id)
  );
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    customer_phone TEXT NOT NULL DEFAULT '',
    shipping_address TEXT NOT NULL DEFAULT '',
    total REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'processing', 'shipped', 'complete', 'cancelled')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS order_items (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id TEXT REFERENCES products(id) ON DELETE SET NULL,
    seller_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    product_name TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_price REAL NOT NULL,
    size TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS products_status_category ON products(status, category);
  CREATE INDEX IF NOT EXISTS sessions_user_id ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS order_items_seller_id ON order_items(seller_id);
`);

const userColumns = db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
if (!userColumns.some((column) => column.name === "is_active")) {
  db.exec("ALTER TABLE users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1");
}
const productColumns = db.prepare("PRAGMA table_info(products)").all() as Array<{ name: string }>;
if (!productColumns.some((column) => column.name === "keywords")) {
  db.exec("ALTER TABLE products ADD COLUMN keywords TEXT NOT NULL DEFAULT '[]'");
}
const orderColumns = db.prepare("PRAGMA table_info(orders)").all() as Array<{ name: string }>;
if (!orderColumns.some((column) => column.name === "customer_phone")) {
  db.exec("ALTER TABLE orders ADD COLUMN customer_phone TEXT NOT NULL DEFAULT ''");
}
const orderItemColumns = db.prepare("PRAGMA table_info(order_items)").all() as Array<{ name: string }>;
if (!orderItemColumns.some((column) => column.name === "size")) {
  db.exec("ALTER TABLE order_items ADD COLUMN size TEXT NOT NULL DEFAULT ''");
}
if (!orderColumns.some((column) => column.name === "shipping_address")) {
  db.exec("ALTER TABLE orders ADD COLUMN shipping_address TEXT NOT NULL DEFAULT ''");
}
const userColumnsAfterBaseMigration = db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
if (!userColumnsAfterBaseMigration.some((column) => column.name === "account_type")) {
  db.exec("ALTER TABLE users ADD COLUMN account_type TEXT NOT NULL DEFAULT 'customer'");
  db.exec(`
    UPDATE users SET account_type = CASE role
      WHEN 'admin' THEN 'platform_admin'
      WHEN 'seller' THEN 'independent_seller'
      ELSE 'customer'
    END
  `);
}
const productColumnsAfterBaseMigration = db.prepare("PRAGMA table_info(products)").all() as Array<{ name: string }>;
if (!productColumnsAfterBaseMigration.some((column) => column.name === "company_id")) {
  db.exec("ALTER TABLE products ADD COLUMN company_id TEXT REFERENCES companies(id) ON DELETE SET NULL");
}

db.exec(`
  CREATE TABLE IF NOT EXISTS companies (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE RESTRICT,
    legal_name TEXT NOT NULL,
    trading_name TEXT NOT NULL,
    registration_number TEXT NOT NULL,
    business_activity TEXT NOT NULL,
    verification_status TEXT NOT NULL DEFAULT 'pending'
      CHECK (verification_status IN ('pending', 'verified', 'rejected')),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    review_reason TEXT NOT NULL DEFAULT '',
    reviewed_by TEXT,
    reviewed_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE UNIQUE INDEX IF NOT EXISTS companies_registration_number
    ON companies(registration_number);
  CREATE TABLE IF NOT EXISTS company_documents (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    uploaded_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    document_type TEXT NOT NULL CHECK (document_type IN ('commercial_registration', 'tax_document', 'other')),
    storage_key TEXT NOT NULL UNIQUE,
    content_type TEXT NOT NULL CHECK (content_type IN ('application/pdf', 'image/jpeg', 'image/png')),
    byte_size INTEGER NOT NULL CHECK (byte_size > 0),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS company_memberships (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    member_role TEXT NOT NULL CHECK (member_role IN (
      'company_admin', 'product_manager', 'inventory_manager',
      'sales_manager', 'customer_support', 'accountant'
    )),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(company_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS company_invitations (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    email TEXT NOT NULL COLLATE NOCASE,
    member_role TEXT NOT NULL CHECK (member_role IN (
      'company_admin', 'product_manager', 'inventory_manager',
      'sales_manager', 'customer_support', 'accountant'
    )),
    token_hash TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked')),
    expires_at TEXT NOT NULL,
    invited_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    accepted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS company_invitations_lookup
    ON company_invitations(company_id, status, expires_at);
  CREATE UNIQUE INDEX IF NOT EXISTS company_memberships_one_active_company
    ON company_memberships(user_id) WHERE is_active = 1;
  CREATE TABLE IF NOT EXISTS seller_limits (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    tier TEXT NOT NULL DEFAULT 'standard',
    max_products INTEGER NOT NULL DEFAULT 100 CHECK (max_products BETWEEN 0 AND 100000),
    max_images_per_product INTEGER NOT NULL DEFAULT 5 CHECK (max_images_per_product BETWEEN 0 AND 20),
    max_employees INTEGER NOT NULL DEFAULT 5 CHECK (max_employees BETWEEN 0 AND 500),
    max_locations INTEGER NOT NULL DEFAULT 3 CHECK (max_locations BETWEEN 0 AND 500),
    updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS company_locations (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    location_type TEXT NOT NULL CHECK (location_type IN ('branch', 'warehouse')),
    name TEXT NOT NULL,
    address TEXT NOT NULL DEFAULT '',
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS company_inventory (
    company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    location_id TEXT NOT NULL REFERENCES company_locations(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(location_id, product_id)
  );
  CREATE TABLE IF NOT EXISTS company_orders (
    company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'new'
      CHECK (status IN ('new', 'processing', 'shipped', 'complete', 'cancelled')),
    updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(company_id, order_id)
  );
  INSERT OR IGNORE INTO company_orders (company_id, order_id, status)
    SELECT DISTINCT p.company_id, oi.order_id, o.status
    FROM order_items oi
    JOIN products p ON p.id = oi.product_id
    JOIN orders o ON o.id = oi.order_id
    WHERE p.company_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS product_change_requests (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    requested_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    change_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    review_reason TEXT NOT NULL DEFAULT '',
    reviewed_by TEXT,
    reviewed_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS product_change_requests_status
    ON product_change_requests(status, created_at);
  CREATE TABLE IF NOT EXISTS company_support_cases (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    customer_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    case_type TEXT NOT NULL CHECK (case_type IN ('return', 'complaint')),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_review', 'resolved', 'rejected')),
    message TEXT NOT NULL,
    resolution TEXT NOT NULL DEFAULT '',
    handled_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
    actor_user_id TEXT,
    actor_role TEXT NOT NULL,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    changes_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS audit_logs_company_time
    ON audit_logs(company_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS audit_logs_actor_time
    ON audit_logs(actor_user_id, created_at DESC);
  CREATE TRIGGER IF NOT EXISTS audit_logs_immutable_update
    BEFORE UPDATE ON audit_logs BEGIN
      SELECT RAISE(ABORT, 'audit logs are immutable');
    END;
  CREATE TRIGGER IF NOT EXISTS audit_logs_immutable_delete
    BEFORE DELETE ON audit_logs BEGIN
      SELECT RAISE(ABORT, 'audit logs are immutable');
    END;
`);

const companyColumns = db.prepare("PRAGMA table_info(companies)").all() as Array<{ name: string }>;
if (!companyColumns.some((column) => column.name === "is_active")) {
  db.exec("ALTER TABLE companies ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))");
}

if (!productColumnsAfterBaseMigration.some((column) => column.name === "company_id")) {
  db.exec("CREATE INDEX IF NOT EXISTS products_company_status ON products(company_id, status)");
}

const userColumnsForLocation = db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
const userLocationMigrations = [
  ["country_code", "TEXT"],
  ["city", "TEXT NOT NULL DEFAULT ''"],
  ["address", "TEXT NOT NULL DEFAULT ''"],
  ["prioritize_local", "INTEGER NOT NULL DEFAULT 1 CHECK (prioritize_local IN (0, 1))"],
  ["inventory_country_code", "TEXT"],
  ["inventory_city", "TEXT NOT NULL DEFAULT ''"],
  ["inventory_address", "TEXT NOT NULL DEFAULT ''"],
  ["inventory_verified", "INTEGER NOT NULL DEFAULT 0 CHECK (inventory_verified IN (0, 1))"],
  ["shipping_country_codes", "TEXT NOT NULL DEFAULT '[]'"],
  ["shipping_verified", "INTEGER NOT NULL DEFAULT 0 CHECK (shipping_verified IN (0, 1))"],
] as const;
for (const [name, definition] of userLocationMigrations) {
  if (!userColumnsForLocation.some((column) => column.name === name)) {
    db.exec(`ALTER TABLE users ADD COLUMN ${name} ${definition}`);
  }
}

const productColumnsForLocation = db.prepare("PRAGMA table_info(products)").all() as Array<{ name: string }>;
const productLocationMigrations = [
  ["stock_country_code", "TEXT"],
  ["stock_city", "TEXT NOT NULL DEFAULT ''"],
  ["stock_location_verified", "INTEGER NOT NULL DEFAULT 0 CHECK (stock_location_verified IN (0, 1))"],
  ["shipping_country_codes", "TEXT NOT NULL DEFAULT '[]'"],
  ["shipping_verified", "INTEGER NOT NULL DEFAULT 0 CHECK (shipping_verified IN (0, 1))"],
] as const;
for (const [name, definition] of productLocationMigrations) {
  if (!productColumnsForLocation.some((column) => column.name === name)) {
    db.exec(`ALTER TABLE products ADD COLUMN ${name} ${definition}`);
  }
}

const companyLocationColumns = db.prepare("PRAGMA table_info(company_locations)").all() as Array<{ name: string }>;
if (!companyLocationColumns.some((column) => column.name === "country_code")) {
  db.exec("ALTER TABLE company_locations ADD COLUMN country_code TEXT NOT NULL DEFAULT ''");
}
if (!companyLocationColumns.some((column) => column.name === "city")) {
  db.exec("ALTER TABLE company_locations ADD COLUMN city TEXT NOT NULL DEFAULT ''");
}
if (!companyLocationColumns.some((column) => column.name === "location_verified")) {
  db.exec("ALTER TABLE company_locations ADD COLUMN location_verified INTEGER NOT NULL DEFAULT 0 CHECK (location_verified IN (0, 1))");
}

const orderLocationColumns = db.prepare("PRAGMA table_info(orders)").all() as Array<{ name: string }>;
if (!orderLocationColumns.some((column) => column.name === "shipping_country_code")) {
  db.exec("ALTER TABLE orders ADD COLUMN shipping_country_code TEXT NOT NULL DEFAULT ''");
}
if (!orderLocationColumns.some((column) => column.name === "shipping_city")) {
  db.exec("ALTER TABLE orders ADD COLUMN shipping_city TEXT NOT NULL DEFAULT ''");
}

db.exec(`
  CREATE INDEX IF NOT EXISTS products_stock_country
    ON products(stock_location_verified, stock_country_code, status);
`);

const seedProducts = [
  ["قميص رجالي أنيق", "قميص قطني بقصة عصرية مناسب للإطلالات اليومية.", 35, 10, "ملابس", "/products/shirt.jpg", 18],
  ["حذاء رياضي عصري", "حذاء مريح وخفيف للمشي والاستخدام اليومي.", 65, 0, "أحذية", "/products/shoes.jfif", 12],
  ["حقيبة يد أنيقة", "حقيبة عملية بتصميم أنيق ولمسات ذهبية.", 45, 15, "حقائب", "/categories/bags.jpg", 9],
  ["ساعة كلاسيكية", "ساعة بتصميم كلاسيكي وسوار معدني.", 80, 0, "ساعات", "/categories/watches.jpg", 6],
  ["سماعات لاسلكية", "صوت واضح واتصال لاسلكي سريع.", 55, 5, "إلكترونيات", "/categories/electronics.jpg", 14],
  ["كنبة منزلية مريحة", "كنبة عصرية تضيف لمسة دافئة إلى منزلك.", 450, 0, "أثاث", "/categories/furniture.jpg", 3],
  ["فستان نسائي", "فستان أنيق بقماش ناعم وتفاصيل بسيطة.", 70, 10, "ملابس", "/categories/clothes.jpg", 8],
  ["حقيبة ظهر", "حقيبة ظهر واسعة مناسبة للعمل والجامعة.", 60, 0, "حقائب", "/categories/bags.jpg", 11],
  ["ساعة رياضية", "ساعة خفيفة لإطلالة يومية عملية.", 110, 0, "ساعات", "/categories/watches.jpg", 5],
  ["طاولة عصرية", "طاولة بتصميم بسيط لغرفة المعيشة.", 220, 0, "أثاث", "/categories/furniture.jpg", 4],
] as const;

const productCount = db.prepare("SELECT COUNT(*) AS count FROM products").get() as {
  count: number;
};

if (productCount.count === 0) {
  const insertSeed = db.prepare(`
    INSERT INTO products
      (id, seller_name, name, description, price, discount, category, images, colors, sizes, stock, status)
    VALUES (?, 'NOVA STORE', ?, ?, ?, ?, ?, ?, '[]', '[]', ?, 'published')
  `);
  const seed = db.transaction(() => {
    for (const [name, description, price, discount, category, image, stock] of seedProducts) {
      insertSeed.run(
        `seed-${crypto.randomUUID()}`,
        name,
        description,
        price,
        discount,
        category,
        JSON.stringify([image]),
        stock,
      );
    }
  });
  seed();
}

export type UserRole = "admin" | "seller" | "customer";
export type AccountType = "platform_admin" | "customer" | "independent_seller" | "company" | "company_employee";
export type SellerStatus = "none" | "pending" | "approved" | "rejected";
export type ProductStatus = "draft" | "published" | "hidden";

export type SafeUser = {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  sellerStatus: SellerStatus;
  accountType: AccountType;
  countryCode: string | null;
  city: string;
  address: string;
  prioritizeLocal: boolean;
  inventoryCountryCode: string | null;
  inventoryCity: string;
  inventoryAddress: string;
  inventoryVerified: boolean;
  shippingCountryCodes: string[];
  shippingVerified: boolean;
};

export type ProductRecord = {
  id: string;
  company_id?: string | null;
  category_id?: string | null;
  brand_id?: string | null;
  category_name?: string | null;
  category_slug?: string | null;
  brand_name?: string | null;
  brand_slug?: string | null;
  seller_id: string | null;
  seller_name: string;
  name: string;
  description: string;
  price: number;
  discount: number;
  category: string;
  images: string;
  colors: string;
  sizes: string;
  keywords: string;
  stock: number;
  status: ProductStatus;
  created_at: string;
  stock_country_code?: string | null;
  stock_city?: string;
  stock_location_verified?: number;
  shipping_country_codes?: string;
  shipping_verified?: number;
};

export type ProductVariantRecord = {
  id: string;
  product_id: string;
  sku: string;
  options_json: string;
  price_override: number | null;
  stock: number;
  active: number;
};

export function getProductSpecifications(productId: string) {
  if (!catalogSchemaEnabled) return {};
  const rows = db.prepare(`
    SELECT specification.definition_id AS definitionId,
      specification.value_text AS textValue,
      specification.value_number AS numberValue,
      specification.value_boolean AS booleanValue
    FROM product_specifications specification
    WHERE specification.product_id=?
  `).all(productId) as Array<{
    definitionId: string;
    textValue: string | null;
    numberValue: number | null;
    booleanValue: number | null;
  }>;
  return Object.fromEntries(rows.map((row) => [
    row.definitionId,
    row.textValue !== null ? row.textValue : row.numberValue !== null ? row.numberValue : row.booleanValue === 1,
  ]));
}

export function getProductVariants(productId: string) {
  if (!productVariantsEnabled) {
    const product = db.prepare("SELECT stock FROM products WHERE id = ?").get(productId) as { stock: number } | undefined;
    return product ? [{
      id: `legacy:${productId}`,
      sku: `LEGACY-${productId}`,
      options: {},
      priceOverride: null,
      stock: product.stock,
      active: true,
    }] : [];
  }
  const variants = db.prepare(`
    SELECT id, product_id, sku, options_json, price_override, stock, active
    FROM product_variants WHERE product_id = ? ORDER BY created_at, id
  `).all(productId) as ProductVariantRecord[];
  return variants.map((variant) => ({
    id: variant.id,
    sku: variant.sku,
    options: JSON.parse(variant.options_json) as Record<string, string>,
    priceOverride: variant.price_override,
    stock: variant.stock,
    active: variant.active === 1,
  }));
}

export function toProduct(
  product: ProductRecord,
  variants = getProductVariants(product.id),
  specifications: Record<string, string | number | boolean> = {},
) {
  const stockLocationVerified = product.stock_location_verified === 1;
  const shippingVerified = product.shipping_verified === 1;
  return {
    id: product.id,
    sellerId: product.seller_id,
    sellerName: product.seller_name,
    name: product.name,
    description: product.description,
    price: product.price,
    discount: product.discount,
    category: product.category,
    categoryId: product.category_id ?? null,
    categoryPathName: product.category_name ?? product.category,
    categorySlug: product.category_slug ?? null,
    brandId: product.brand_id ?? null,
    brandName: product.brand_name ?? null,
    brandSlug: product.brand_slug ?? null,
    images: JSON.parse(product.images) as string[],
    colors: JSON.parse(product.colors) as string[],
    sizes: JSON.parse(product.sizes) as string[],
    keywords: JSON.parse(product.keywords) as string[],
    stock: product.stock,
    status: product.status,
    createdAt: product.created_at,
    stockCountryCode: stockLocationVerified ? product.stock_country_code ?? null : null,
    stockCity: stockLocationVerified ? product.stock_city ?? "" : "",
    stockLocationVerified,
    shippingCountryCodes: shippingVerified
      ? JSON.parse(product.shipping_country_codes ?? "[]") as string[]
      : [],
    shippingVerified,
    variants,
    specifications,
  };
}
