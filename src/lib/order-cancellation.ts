import type Database from "better-sqlite3";
import { restoreVariantSaleIdempotent } from "./product-variants.ts";
import { createNotification } from "./notifications.ts";

export type CustomerCancellationErrorCode =
  | "ORDER_NOT_FOUND"
  | "ORDER_NOT_OWNER"
  | "ORDER_CANNOT_CANCEL";

export class CustomerCancellationError extends Error {
  readonly code: CustomerCancellationErrorCode;
  constructor(code: CustomerCancellationErrorCode) {
    super(code);
    this.code = code;
  }
}

export function cancelCustomerOrder(
  database: Database.Database,
  input: { orderId: string; buyerId: string; actorId: string },
) {
  const cancel = database.transaction(() => {
    const order = database.prepare(`
      SELECT id, user_id, status
      FROM orders
      WHERE id = ?
    `).get(input.orderId) as
      | { id: string; user_id: string; status: string }
      | undefined;
    if (!order) throw new CustomerCancellationError("ORDER_NOT_FOUND");
    if (order.user_id !== input.buyerId) throw new CustomerCancellationError("ORDER_NOT_OWNER");
    if (!["new", "processing"].includes(order.status)) {
      throw new CustomerCancellationError("ORDER_CANNOT_CANCEL");
    }

    database.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?")
      .run(input.orderId);
    restoreVariantSaleIdempotent(database, {
      orderId: input.orderId,
      actorId: input.actorId,
    });

    const shipmentTable = database.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='order_shipments'",
    ).get();
    if (shipmentTable) {
      const shipmentColumns = new Set(
        (
          database.prepare("PRAGMA table_info(order_shipments)").all() as Array<{ name: string }>
        ).map((column) => column.name),
      );
      if (shipmentColumns.has("status")) {
        if (shipmentColumns.has("updated_at")) {
          database.prepare(`
            UPDATE order_shipments
            SET status='cancelled', updated_at=CURRENT_TIMESTAMP
            WHERE order_id=? AND status!='cancelled'
          `).run(input.orderId);
        } else {
          database.prepare(`
            UPDATE order_shipments
            SET status='cancelled'
            WHERE order_id=? AND status!='cancelled'
          `).run(input.orderId);
        }
      }
      createNotification(database, {
        userId: input.buyerId,
        type: "order_cancelled",
        title: "تم إلغاء الطلب",
        body: `أُلغِي الطلب #${input.orderId.slice(0, 8)} وأُعيدت كميات المخزون المخصّصة آلياً.`,
        entityType: "order",
        entityId: input.orderId,
        dedupeKey: `order:${input.orderId}:cancelled`,
      });
      if (shipmentColumns.has("parcel_status")) {
        database.prepare(`
          UPDATE order_shipments
          SET parcel_status='cancelled',
            parcel_status_changed_at=CURRENT_TIMESTAMP,
            cancelled_at=COALESCE(cancelled_at,CURRENT_TIMESTAMP)
          WHERE order_id=? AND parcel_status NOT IN ('cancelled','delivered','returned')
        `).run(input.orderId);
      }
    }
  });
  cancel.immediate();
}
