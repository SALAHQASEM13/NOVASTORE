import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const migrationVersion = "20261223_graduation_features";
const migrationPath = fileURLToPath(
  new URL("../migrations/20261223_graduation_features.sql", import.meta.url),
);
const migrationSql = readFileSync(migrationPath, "utf8");

function assertSafePrerequisites(database) {
  if (database.pragma("foreign_keys", { simple: true }) !== 1) {
    throw new Error("GRADUATION_FEATURES_FOREIGN_KEYS_DISABLED");
  }
  for (const table of ["users", "products", "orders"]) {
    if (!database.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
    ).get(table)) {
      throw new Error(`GRADUATION_FEATURES_MISSING_TABLE:${table}`);
    }
  }
  if (!database.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='product_variants'",
  ).get()) {
    throw new Error("GRADUATION_FEATURES_VARIANTS_MISSING");
  }
  if (!database.prepare(
    "SELECT 1 FROM schema_migrations WHERE version=?",
  ).get("20261207_product_variants")) {
    throw new Error("GRADUATION_FEATURES_VARIANTS_MIGRATION_UNRECORDED");
  }
  const violations = database.prepare("PRAGMA foreign_key_check").all();
  if (violations.length) {
    throw new Error(`GRADUATION_FEATURES_FOREIGN_KEY_VIOLATIONS:${violations.length}`);
  }
}

function inspectGraduationArtifacts(database) {
  const tables = [
    "saved_addresses",
    "recently_viewed",
    "nova_notifications",
    "wishlist_price_alerts",
    "back_in_stock_watch",
    "invoices",
  ];
  const artifacts = [];
  for (const table of tables) {
    if (database.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
    ).get(table)) artifacts.push(table);
  }
  const orderColumns = new Set(
    database.prepare("PRAGMA table_info(orders)").all()
      .map((column) => column.name),
  );
  if (orderColumns.has("shipping_address_snapshot_json")) {
    artifacts.push("orders.shipping_address_snapshot_json");
  }
  return artifacts;
}

export function migrateGraduationFeatures(database) {
  const migrate = database.transaction(() => {
    database.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    if (database.prepare(
      "SELECT 1 FROM schema_migrations WHERE version=?",
    ).get(migrationVersion)) return false;
    assertSafePrerequisites(database);
    const existingArtifacts = inspectGraduationArtifacts(database);
    if (existingArtifacts.length) {
      throw new Error(`GRADUATION_FEATURES_PARTIAL_SCHEMA:${existingArtifacts.join(",")}`);
    }
    const orderColumns = new Set(
      database.prepare("PRAGMA table_info(orders)").all()
        .map((column) => column.name),
    );
    if (!orderColumns.has("shipping_address_snapshot_json")) {
      database.exec(
        "ALTER TABLE orders ADD COLUMN shipping_address_snapshot_json TEXT",
      );
    }
    database.exec(migrationSql);
    const requiredTables = [
      "saved_addresses",
      "recently_viewed",
      "nova_notifications",
      "wishlist_price_alerts",
      "back_in_stock_watch",
      "invoices",
    ];
    for (const table of requiredTables) {
      if (!database.prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
      ).get(table)) {
        throw new Error(`GRADUATION_FEATURES_MISSING_AFTER_MIGRATION:${table}`);
      }
    }
    const violations = database.prepare("PRAGMA foreign_key_check").all();
    if (violations.length) {
      throw new Error(`GRADUATION_FEATURES_FOREIGN_KEY_VIOLATIONS:${violations.length}`);
    }
    database.prepare("INSERT INTO schema_migrations(version) VALUES(?)")
      .run(migrationVersion);
    return true;
  });
  return migrate.immediate();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const databasePath = process.env.NOVA_DB_PATH;
  if (!databasePath) throw new Error("NOVA_DB_PATH is required.");
  const resolved = path.resolve(databasePath);
  const relative = path.relative(os.tmpdir(), resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative) || !/test|graduation-backup/i.test(path.basename(resolved))) {
    throw new Error("This runner only accepts an isolated graduation test/backup database.");
  }
  const database = new Database(resolved);
  database.pragma("foreign_keys=ON");
  try {
    console.log(migrateGraduationFeatures(database)
      ? `Applied ${migrationVersion}.`
      : `${migrationVersion} already applied.`);
  } finally {
    database.close();
  }
}
