import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const migrationVersion = "20261211_nova_track_shipping";
const migrationPath = fileURLToPath(new URL(`../migrations/${migrationVersion}.sql`, import.meta.url));
const migrationSql = readFileSync(migrationPath, "utf8");

export function migrateNovaTrackShipping(database) {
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
    database.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(migrationVersion);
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
      migrateNovaTrackShipping(database)
        ? `Applied ${migrationVersion}.`
        : `${migrationVersion} already applied.`,
    );
  } finally {
    database.close();
  }
}
