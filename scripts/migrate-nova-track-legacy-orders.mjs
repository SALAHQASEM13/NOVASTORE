import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const migrationVersion = "20261211_nova_track_legacy_orders";
const migrationPath = fileURLToPath(
  new URL("../migrations/20261211_nova_track_legacy_orders.sql", import.meta.url),
);
const migrationSql = readFileSync(migrationPath, "utf8");
const requiredMigrations = [
  "20261211_nova_track",
  "20261211_nova_track_shipping",
  "20261211_nova_parcels_phase1",
];

const requiredColumns = {
  orders: ["id", "shipping_city"],
  order_items: ["id", "order_id", "product_id", "seller_id"],
  users: ["id", "name"],
  companies: ["id", "trading_name"],
  products: ["id", "seller_id", "company_id", "seller_name"],
  company_orders: ["order_id", "company_id"],
  order_shipments: [
    "id",
    "order_id",
    "vendor_type",
    "seller_id",
    "company_id",
    "vendor_name",
    "status",
    "shipping_fee",
    "shipping_fee_status",
    "carrier_name",
    "tracking_number",
    "carrier_tracking_url",
    "parcel_status",
    "delivery_city",
    "parcel_status_changed_at",
  ],
  order_shipment_items: ["shipment_id", "order_item_id"],
  order_status_events: ["id", "order_id"],
};

const vendorTypeSql = `CASE
  WHEN p.company_id IS NOT NULL THEN 'company'
  WHEN p.seller_id IS NOT NULL THEN 'seller'
  ELSE 'platform'
END`;
const sellerIdSql = "CASE WHEN p.company_id IS NULL THEN p.seller_id ELSE NULL END";
const companyIdSql = "p.company_id";

function assertPrerequisites(database) {
  if (database.pragma("foreign_keys", { simple: true }) !== 1) {
    throw new Error("NOVA_TRACK_LEGACY_FOREIGN_KEYS_DISABLED");
  }

  const missingMigrations = requiredMigrations.filter((version) => !database.prepare(
    "SELECT 1 FROM schema_migrations WHERE version = ?",
  ).get(version));
  if (missingMigrations.length) {
    throw new Error(`NOVA_TRACK_LEGACY_BASE_MIGRATIONS_MISSING:${missingMigrations.join(",")}`);
  }

  for (const [table, required] of Object.entries(requiredColumns)) {
    const exists = database.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
    ).get(table);
    if (!exists) throw new Error(`NOVA_TRACK_LEGACY_SCHEMA_MISSING_TABLE:${table}`);

    const columns = new Set(
      database.prepare(`PRAGMA table_info("${table}")`).all()
        .map((column) => column.name),
    );
    const missing = required.filter((column) => !columns.has(column));
    if (missing.length) {
      throw new Error(`NOVA_TRACK_LEGACY_SCHEMA_MISSING_COLUMNS:${table}:${missing.join(",")}`);
    }
  }

  const foreignKeyViolations = database.prepare("PRAGMA foreign_key_check").all();
  if (foreignKeyViolations.length) {
    throw new Error(`NOVA_TRACK_LEGACY_FOREIGN_KEY_VIOLATIONS:${foreignKeyViolations.length}`);
  }

  const unresolvedItems = database.prepare(`
    SELECT COUNT(*) AS count
    FROM order_items oi
    LEFT JOIN products p ON p.id = oi.product_id
    LEFT JOIN users u ON u.id = p.seller_id
    LEFT JOIN companies c ON c.id = p.company_id
    WHERE p.id IS NULL
      OR oi.seller_id IS NOT p.seller_id
      OR (p.seller_id IS NOT NULL AND u.id IS NULL)
      OR (
        p.company_id IS NOT NULL
        AND (
          c.id IS NULL
          OR TRIM(c.trading_name) = ''
          OR NOT EXISTS (
            SELECT 1
            FROM company_orders co
            WHERE co.order_id = oi.order_id
              AND co.company_id = p.company_id
          )
        )
      )
  `).get().count;
  if (unresolvedItems) {
    throw new Error(`NOVA_TRACK_LEGACY_OWNER_UNRESOLVED:${unresolvedItems}`);
  }

  const unmatchedCompanyOrders = database.prepare(`
    SELECT COUNT(*) AS count
    FROM company_orders co
    WHERE EXISTS (
      SELECT 1 FROM order_items oi WHERE oi.order_id = co.order_id
    )
      AND NOT EXISTS (
        SELECT 1
        FROM order_items oi
        JOIN products p ON p.id = oi.product_id
        WHERE oi.order_id = co.order_id
          AND p.company_id = co.company_id
      )
  `).get().count;
  if (unmatchedCompanyOrders) {
    throw new Error(`NOVA_TRACK_LEGACY_COMPANY_ORDER_MISMATCH:${unmatchedCompanyOrders}`);
  }

  const mismatchedLinks = countMismatchedLinks(database);
  if (mismatchedLinks) {
    throw new Error(`NOVA_TRACK_LEGACY_EXISTING_LINK_MISMATCH:${mismatchedLinks}`);
  }

  const duplicateShipments = database.prepare(`
    SELECT COUNT(*) AS count
    FROM (
      SELECT order_id, vendor_type, seller_id, company_id
      FROM order_shipments
      GROUP BY order_id, vendor_type, seller_id, company_id
      HAVING COUNT(*) > 1
    )
  `).get().count;
  if (duplicateShipments) {
    throw new Error(`NOVA_TRACK_LEGACY_DUPLICATE_SHIPMENTS:${duplicateShipments}`);
  }

  const unmatchedShipments = database.prepare(`
    SELECT COUNT(*) AS count
    FROM order_shipments s
    WHERE EXISTS (
      SELECT 1 FROM order_items oi WHERE oi.order_id = s.order_id
    )
      AND NOT EXISTS (
        SELECT 1
        FROM order_items oi
        JOIN products p ON p.id = oi.product_id
        WHERE oi.order_id = s.order_id
          AND s.vendor_type = (${vendorTypeSql})
          AND s.seller_id IS (${sellerIdSql})
          AND s.company_id IS (${companyIdSql})
      )
  `).get().count;
  if (unmatchedShipments) {
    throw new Error(`NOVA_TRACK_LEGACY_EXISTING_SHIPMENT_OWNER_MISMATCH:${unmatchedShipments}`);
  }
}

function countMismatchedLinks(database) {
  return database.prepare(`
    SELECT COUNT(*) AS count
    FROM order_shipment_items si
    JOIN order_items oi ON oi.id = si.order_item_id
    JOIN order_shipments s ON s.id = si.shipment_id
    LEFT JOIN products p ON p.id = oi.product_id
    WHERE s.order_id <> oi.order_id
      OR p.id IS NULL
      OR s.vendor_type <> (${vendorTypeSql})
      OR s.seller_id IS NOT (${sellerIdSql})
      OR s.company_id IS NOT (${companyIdSql})
  `).get().count;
}

export function migrateNovaTrackLegacyOrders(database) {
  const migrate = database.transaction(() => {
    database.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    if (database.prepare(
      "SELECT 1 FROM schema_migrations WHERE version = ?",
    ).get(migrationVersion)) {
      return false;
    }

    assertPrerequisites(database);
    const before = {
      orders: database.prepare("SELECT COUNT(*) AS count FROM orders").get().count,
      orderItems: database.prepare("SELECT COUNT(*) AS count FROM order_items").get().count,
      statusEvents: database.prepare("SELECT COUNT(*) AS count FROM order_status_events").get().count,
    };

    database.exec(migrationSql);

    const unlinkedItems = database.prepare(`
      SELECT COUNT(*) AS count
      FROM order_items oi
      LEFT JOIN order_shipment_items si ON si.order_item_id = oi.id
      WHERE si.order_item_id IS NULL
    `).get().count;
    if (unlinkedItems) {
      throw new Error(`NOVA_TRACK_LEGACY_ITEMS_NOT_LINKED:${unlinkedItems}`);
    }

    const mismatchedLinks = countMismatchedLinks(database);
    if (mismatchedLinks) {
      throw new Error(`NOVA_TRACK_LEGACY_LINKS_NOT_MATCHED_TO_OWNER:${mismatchedLinks}`);
    }

    const after = {
      orders: database.prepare("SELECT COUNT(*) AS count FROM orders").get().count,
      orderItems: database.prepare("SELECT COUNT(*) AS count FROM order_items").get().count,
      statusEvents: database.prepare("SELECT COUNT(*) AS count FROM order_status_events").get().count,
    };
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      throw new Error("NOVA_TRACK_LEGACY_PROTECTED_COUNTS_CHANGED");
    }

    const foreignKeyViolations = database.prepare("PRAGMA foreign_key_check").all();
    if (foreignKeyViolations.length) {
      throw new Error(`NOVA_TRACK_LEGACY_FOREIGN_KEY_VIOLATIONS:${foreignKeyViolations.length}`);
    }

    database.prepare("INSERT INTO schema_migrations (version) VALUES (?)")
      .run(migrationVersion);
    return true;
  });
  return migrate.immediate();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const databasePath = process.env.NOVA_DB_PATH;
  if (!databasePath) throw new Error("NOVA_DB_PATH is required.");
  const resolvedPath = path.resolve(databasePath);
  const relativePath = path.relative(os.tmpdir(), resolvedPath);
  if (
    relativePath.startsWith("..") ||
    path.isAbsolute(relativePath) ||
    !/test/i.test(path.basename(resolvedPath))
  ) {
    throw new Error("This runner only accepts an isolated test database under the OS temp directory.");
  }

  const database = new Database(resolvedPath);
  database.pragma("foreign_keys = ON");
  try {
    console.log(
      migrateNovaTrackLegacyOrders(database)
        ? `Applied ${migrationVersion}.`
        : `${migrationVersion} already applied.`,
    );
  } finally {
    database.close();
  }
}
