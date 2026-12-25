import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const migrationVersion = "20261211_nova_parcels_phase1";
const migrationPath = fileURLToPath(
  new URL("../migrations/20261211_nova_parcels_phase1.sql", import.meta.url),
);
const migrationSql = readFileSync(migrationPath, "utf8");

const requiredColumns = {
  order_shipments: [
    "id",
    "order_id",
    "seller_id",
    "company_id",
    "status",
    "created_at",
    "updated_at",
    "parcel_status",
    "carrier_tracking_url",
    "delivery_city",
    "delivery_issue",
    "internal_notes",
    "parcel_status_changed_at",
    "parcel_status_changed_by",
    "cancelled_at",
    "returned_at",
  ],
  order_status_events: [
    "id",
    "order_id",
    "shipment_id",
    "status",
    "occurred_at",
    "previous_status",
    "parcel_status",
    "status_domain",
    "actor_role",
    "reason",
    "metadata_json",
  ],
  shipment_returns: [
    "id",
    "shipment_id",
    "order_id",
    "status",
    "reason",
    "requested_by",
    "requested_at",
    "received_at",
    "inspected_by",
    "inspected_at",
    "restocked_at",
    "restocked_by",
  ],
  shipment_stock_restorations: [
    "id",
    "return_id",
    "shipment_id",
    "restored_by",
    "restored_at",
  ],
};

const requiredIndexes = [
  "order_shipments_parcel_status",
  "order_shipments_seller_status",
  "order_shipments_company_status",
  "order_status_events_status_domain",
  "shipment_returns_status",
];
const requiredTriggers = [
  "order_status_events_immutable_update",
  "order_status_events_immutable_delete",
  "shipment_returns_stock_restore_unique_insert",
  "shipment_returns_stock_restore_immutable_update",
  "shipment_returns_stock_restore_immutable_delete",
  "shipment_cancel_return_states_separate",
];

function tableExists(database, table) {
  return Boolean(database.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
  ).get(table));
}

function inspectParcelSchema(database) {
  const missing = [];
  const artifacts = [];

  for (const [table, columns] of Object.entries(requiredColumns)) {
    const exists = tableExists(database, table);
    if (table === "shipment_returns" || table === "shipment_stock_restorations") {
      if (exists) artifacts.push(`table:${table}`);
    }
    if (!exists) {
      missing.push(`table:${table}`);
      continue;
    }

    const existingColumns = new Set(
      database.prepare(`PRAGMA table_info("${table}")`).all()
        .map((column) => column.name),
    );
    for (const column of columns) {
      if (existingColumns.has(column)) {
        if (column !== "id" && column !== "order_id" && column !== "status"
          && column !== "created_at" && column !== "updated_at"
          && column !== "shipment_id" && column !== "occurred_at"
          && column !== "seller_id" && column !== "company_id") {
          artifacts.push(`column:${table}.${column}`);
        }
      } else {
        missing.push(`column:${table}.${column}`);
      }
    }
  }

  for (const [type, names] of [["index", requiredIndexes], ["trigger", requiredTriggers]]) {
    for (const name of names) {
      const exists = Boolean(database.prepare(
        "SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?",
      ).get(type, name));
      if (exists) artifacts.push(`${type}:${name}`);
      else missing.push(`${type}:${name}`);
    }
  }

  return { complete: missing.length === 0, missing, artifacts };
}

function assertBaseSchema(database) {
  const requiredBaseColumns = {
    orders: ["id"],
    users: ["id"],
    companies: ["id"],
    order_shipments: [
      "id",
      "order_id",
      "seller_id",
      "company_id",
      "status",
      "created_at",
      "updated_at",
    ],
    order_status_events: ["id", "order_id", "shipment_id", "status", "occurred_at"],
  };
  const missing = [];
  for (const [table, columns] of Object.entries(requiredBaseColumns)) {
    if (!tableExists(database, table)) {
      missing.push(`table:${table}`);
      continue;
    }
    const existingColumns = new Set(
      database.prepare(`PRAGMA table_info("${table}")`).all()
        .map((column) => column.name),
    );
    for (const column of columns) {
      if (!existingColumns.has(column)) missing.push(`column:${table}.${column}`);
    }
  }
  if (missing.length) {
    throw new Error(`NOVA_PARCELS_BASE_SCHEMA_INCOMPLETE:${missing.join(",")}`);
  }
}

export function migrateNovaParcelsPhase1(database) {
  const migrate = database.transaction(() => {
    database.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);

    const recorded = Boolean(database.prepare(
      "SELECT 1 FROM schema_migrations WHERE version = ?",
    ).get(migrationVersion));
    const before = inspectParcelSchema(database);
    if (recorded) {
      if (!before.complete) {
        throw new Error(
          `NOVA_PARCELS_RECORDED_SCHEMA_INCOMPLETE:${before.missing.join(",")}`,
        );
      }
      return false;
    }

    if (before.artifacts.length) {
      const code = before.complete
        ? "NOVA_PARCELS_SCHEMA_COMPLETE_WITHOUT_VERSION"
        : "NOVA_PARCELS_PARTIAL_SCHEMA";
      throw new Error(`${code}:${before.missing.join(",")}`);
    }

    assertBaseSchema(database);
    database.exec(migrationSql);
    const after = inspectParcelSchema(database);
    if (!after.complete) {
      throw new Error(`NOVA_PARCELS_MIGRATION_SCHEMA_INCOMPLETE:${after.missing.join(",")}`);
    }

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
      migrateNovaParcelsPhase1(database)
        ? `Applied ${migrationVersion}.`
        : `${migrationVersion} already applied.`,
    );
  } finally {
    database.close();
  }
}
