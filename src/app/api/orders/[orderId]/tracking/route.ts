import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { orderParcelTrackingSchemaEnabled } from "@/lib/order-shipping";

type RouteContext = { params: Promise<{ orderId: string }> };
type OrderRecord = {
  id: string;
  status: string;
  createdAt: string;
  total: number;
};
type ShipmentRecord = {
  id: string;
  vendorName: string;
  shippingFee: number;
  shippingFeeStatus: "known" | "pending";
  carrierName: string;
  trackingNumber: string;
  trackingUrl: string;
  parcelStatus: string;
  deliveryCity: string;
};

export async function GET(_request: Request, context: RouteContext) {
  const guard = await requireUser(["customer"]);
  if (!guard.user) return guard.response;

  const { orderId } = await context.params;
  const order = db.prepare(`
    SELECT id, status, created_at AS createdAt, total
    FROM orders
    WHERE id = ? AND user_id = ?
  `).get(orderId, guard.user.id) as OrderRecord | undefined;
  if (!order) return Response.json({ error: "الطلب غير موجود." }, { status: 404 });

  if (!orderParcelTrackingSchemaEnabled(db)) {
    return Response.json(
      { error: "بيانات التتبع غير مهيأة لهذا المتجر حالياً." },
      { status: 503 },
    );
  }

  const shipmentRows = db.prepare(`
    SELECT id, vendor_name AS vendorName,
      shipping_fee AS shippingFee, shipping_fee_status AS shippingFeeStatus,
      carrier_name AS carrierName, tracking_number AS trackingNumber,
      carrier_tracking_url AS trackingUrl, parcel_status AS parcelStatus,
      delivery_city AS deliveryCity
    FROM order_shipments
    WHERE order_id = ?
    ORDER BY created_at, id
  `).all(orderId) as ShipmentRecord[];
  const getItems = db.prepare(`
    SELECT oi.id, oi.product_name AS productName, oi.quantity
    FROM order_shipment_items si
    JOIN order_items oi ON oi.id = si.order_item_id
    WHERE si.shipment_id = ?
    ORDER BY oi.id
  `);
  const getEvents = db.prepare(`
    SELECT id, status, parcel_status AS parcelStatus,
      note, occurred_at AS occurredAt
    FROM order_status_events
    WHERE order_id = ? AND shipment_id = ?
    ORDER BY occurred_at, id
  `);
  const shipments = shipmentRows.map((shipment) => ({
    id: shipment.id,
    vendorName: shipment.vendorName,
    shippingFee: shipment.shippingFee,
    shippingFeeStatus: shipment.shippingFeeStatus,
    carrierName: shipment.carrierName,
    trackingNumber: shipment.trackingNumber,
    trackingUrl: shipment.trackingUrl,
    parcelStatus: shipment.parcelStatus,
    deliveryCity: shipment.deliveryCity,
    items: getItems.all(shipment.id) as Array<{
      id: string;
      productName: string;
      quantity: number;
    }>,
    events: getEvents.all(orderId, shipment.id) as Array<{
      id: string;
      status: string;
      parcelStatus: string | null;
      note: string;
      occurredAt: string;
    }>,
  }));

  return Response.json({
    order: {
      ...order,
    },
    shipments,
  }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
