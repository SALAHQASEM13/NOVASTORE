import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const migrationVersion = "20261207_product_variants";
const migrationPath = fileURLToPath(new URL(`../migrations/${migrationVersion}.sql`, import.meta.url));
const migrationSql = readFileSync(migrationPath, "utf8");

export function migrateProductVariants(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  const migrate = database.transaction(() => {
    if (database.prepare("SELECT 1 FROM schema_migrations WHERE version = ?").get(migrationVersion)) return false;

    database.exec(migrationSql);
    const itemColumns = database.prepare("PRAGMA table_info(order_items)").all();
    const addColumn = (name, definition) => {
      if (!itemColumns.some((column) => column.name === name)) {
        database.exec(`ALTER TABLE order_items ADD COLUMN ${name} ${definition}`);
      }
    };
    addColumn("variant_id", "TEXT REFERENCES product_variants(id) ON DELETE SET NULL");
    addColumn("variant_sku", "TEXT NOT NULL DEFAULT ''");
    addColumn("options_json", "TEXT NOT NULL DEFAULT '{}'");

    database.exec(`
      INSERT INTO product_variants (id, product_id, sku, options_json, stock)
      SELECT 'legacy:' || p.id, p.id, 'LEGACY-' || p.id, '{}', p.stock
      FROM products p
      WHERE NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id)
    `);
    database.prepare(`
      INSERT INTO inventory_movements (
        id, product_id, variant_id, movement_type, quantity_delta, stock_before, stock_after, reference_id
      )
      SELECT 'opening:' || v.id, v.product_id, v.id, 'opening', v.stock, 0, v.stock, 'migration:' || ?
      FROM product_variants v
      WHERE v.stock > 0
        AND NOT EXISTS (SELECT 1 FROM inventory_movements m WHERE m.variant_id = v.id)
    `).run(migrationVersion);
    const hasCompanyInventory = database.prepare(`
      SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'company_inventory'
    `).get();
    if (hasCompanyInventory) {
      database.exec(`
        INSERT OR IGNORE INTO company_variant_inventory (
          company_id, location_id, product_id, variant_id, quantity, updated_by, updated_at
        )
        SELECT ci.company_id, ci.location_id, ci.product_id, v.id, ci.quantity, ci.updated_by, ci.updated_at
        FROM company_inventory ci
        JOIN product_variants v ON v.product_id = ci.product_id AND v.options_json = '{}' AND v.active = 1
      `);
    }
    database.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(migrationVersion);
    return true;
  });
  return migrate.immediate();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const databasePath = process.env.NOVA_DB_PATH;
  if (!databasePath) {
    throw new Error("NOVA_DB_PATH must point to an isolated database file; the migration has no production default.");
  }
  const resolvedPath = path.resolve(databasePath);
  const tempRelativePath = path.relative(os.tmpdir(), resolvedPath);
  if (tempRelativePath.startsWith("..") || path.isAbsolute(tempRelativePath) || !/test/i.test(path.basename(resolvedPath))) {
    throw new Error("For safety, this migration runner only accepts a test database under the operating-system temp directory.");
  }
  const database = new Database(resolvedPath);
  try {
    const applied = migrateProductVariants(database);
    console.log(applied ? `Applied ${migrationVersion}.` : `${migrationVersion} is already applied.`);
  } finally {
    database.close();
  }
}
