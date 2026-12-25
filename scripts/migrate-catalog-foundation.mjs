import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeSearchText } from "../src/lib/catalog-search.ts";
import { refreshAllCatalogSearchIndexes } from "../src/lib/catalog-index.ts";
import { migrateProductVariants } from "./migrate-product-variants.mjs";

const migrationVersion = "20261209_catalog_foundation";
const migrationPath = fileURLToPath(new URL(`../migrations/${migrationVersion}.sql`, import.meta.url));
const migrationSql = readFileSync(migrationPath, "utf8");

function hasTable(database, name) {
  return !!database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

export function migrateCatalogFoundation(database) {
  for (const table of ["users", "companies", "products", "product_variants", "orders", "order_items"]) {
    if (!hasTable(database, table)) throw new Error(`BASE_TABLE_MISSING:${table}`);
  }
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  const migrate = database.transaction(() => {
    if (database.prepare("SELECT 1 FROM schema_migrations WHERE version = ?").get(migrationVersion)) {
      return false;
    }
    database.exec(migrationSql);

    const categories = database.prepare(`
      SELECT DISTINCT category FROM products WHERE trim(category) != '' ORDER BY category
    `).all();
    const insertCategory = database.prepare(`
      INSERT OR IGNORE INTO product_categories
        (id, name, name_normalized, slug, sort_order)
      VALUES (?, ?, ?, ?, ?)
    `);
    const findCategory = database.prepare(`
      SELECT id FROM product_categories WHERE parent_id IS NULL AND name_normalized = ?
    `);
    const linkProducts = database.prepare(`
      UPDATE products SET category_id = ?
      WHERE category_id IS NULL AND category = ?
    `);
    categories.forEach(({ category }, index) => {
      const name = String(category).trim();
      const normalized = normalizeSearchText(name);
      if (!normalized) return;
      const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 16);
      const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(normalized)
        ? `legacy-${normalized}`
        : `legacy-${digest}`;
      insertCategory.run(`legacy-${digest}`, name, normalized, slug, index);
      const saved = findCategory.get(normalized);
      if (saved) linkProducts.run(saved.id, category);
    });

    refreshAllCatalogSearchIndexes(database);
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
  database.pragma("foreign_keys = ON");
  database.pragma("busy_timeout = 10000");
  try {
    migrateProductVariants(database);
    const applied = migrateCatalogFoundation(database);
    console.log(applied ? `Applied ${migrationVersion}.` : `${migrationVersion} is already applied.`);
  } finally {
    database.close();
  }
}
