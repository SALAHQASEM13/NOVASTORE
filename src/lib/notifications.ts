import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";

export type NovaNotificationType =
  | "order"
  | "order_cancelled"
  | "return"
  | "shipment"
  | "price_alert"
  | "back_in_stock"
  | "system";

export function notificationsAvailable(database: Database.Database) {
  return Boolean(database.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='nova_notifications'",
  ).get());
}

export function createNotification(
  database: Database.Database,
  input: {
    userId: string;
    type: NovaNotificationType;
    title: string;
    body: string;
    entityType?: string;
    entityId?: string;
    dedupeKey?: string;
  },
) {
  if (!notificationsAvailable(database)) return false;
  if (input.dedupeKey) {
    const existing = database.prepare(`
      SELECT 1 FROM nova_notifications
      WHERE user_id=? AND dedupe_key=?
    `).get(input.userId, input.dedupeKey);
    if (existing) return false;
  }
  database.prepare(`
    INSERT INTO nova_notifications (
      id,user_id,type,title,body,entity_type,entity_id,dedupe_key
    ) VALUES (?,?,?,?,?,?,?,?)
  `).run(
    randomUUID(),
    input.userId,
    input.type,
    input.title,
    input.body,
    input.entityType ?? "",
    input.entityId ?? "",
    input.dedupeKey ?? null,
  );
  return true;
}
