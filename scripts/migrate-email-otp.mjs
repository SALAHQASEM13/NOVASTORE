import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const migrationVersion = "20261223_email_otp";
const migrationPath = fileURLToPath(
  new URL("../migrations/20261223_email_otp.sql", import.meta.url),
);
const migrationSql = readFileSync(migrationPath, "utf8");

export function migrateEmailOtp(database) {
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

    if (database.pragma("foreign_keys", { simple: true }) !== 1) {
      throw new Error("EMAIL_OTP_FOREIGN_KEYS_DISABLED");
    }
    if (!database.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'",
    ).get()) throw new Error("EMAIL_OTP_USERS_TABLE_MISSING");

    const userColumns = new Set(
      database.prepare("PRAGMA table_info(users)").all().map((column) => column.name),
    );
    if (!userColumns.has("email_verified")) {
      database.exec(migrationSql);
    } else if (!database.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='otp_challenges'",
    ).get()) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS otp_challenges (
          id TEXT PRIMARY KEY,
          user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
          email TEXT NOT NULL,
          purpose TEXT NOT NULL CHECK (purpose IN ('register','login','password_reset')),
          code_hash TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          resend_at TEXT NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
          used_at TEXT,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE UNIQUE INDEX IF NOT EXISTS otp_challenges_active_unique
          ON otp_challenges(email,purpose) WHERE used_at IS NULL;
        CREATE INDEX IF NOT EXISTS otp_challenges_expiry ON otp_challenges(expires_at);
      `);
    }

    const violations = database.prepare("PRAGMA foreign_key_check").all();
    if (violations.length) {
      throw new Error(`EMAIL_OTP_FOREIGN_KEY_VIOLATIONS:${violations.length}`);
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
  if (relative.startsWith("..") || path.isAbsolute(relative) || !/test|otp|backup/i.test(path.basename(resolved))) {
    throw new Error("This runner only accepts isolated OTP test/backup databases.");
  }
  const database = new Database(resolved);
  database.pragma("foreign_keys=ON");
  try {
    console.log(migrateEmailOtp(database)
      ? `Applied ${migrationVersion}.`
      : `${migrationVersion} already applied.`);
  } finally {
    database.close();
  }
}
