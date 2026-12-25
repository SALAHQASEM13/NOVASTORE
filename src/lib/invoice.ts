import type Database from "better-sqlite3";
import { countryName } from "./countries.ts";

export type NovaInvoice = {
  invoiceNumber: string;
  orderNumber: string;
  createdAt: string;
  buyer: { name: string; email: string; phone: string; country: string; city: string; address: string };
  items: Array<{
    id: string;
    productName: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    sku: string;
    options: Record<string, string>;
  }>;
  shipping: { status: "known" | "pending"; fee: number };
  subtotal: number;
  total: number;
  payment: { method: "COD"; status: "pending_collection" };
};

export function buildNovaInvoice(
  database: Database.Database,
  orderId: string,
  buyerId: string,
): NovaInvoice | null {
  const order = database.prepare(`
    SELECT o.id, o.created_at AS createdAt, o.customer_phone AS phone,
      o.shipping_country_code AS countryCode, o.shipping_city AS city,
      o.shipping_address AS address, o.total,
      u.name AS buyerName, u.email AS buyerEmail
    FROM orders o
    JOIN users u ON u.id = o.user_id
    WHERE o.id = ? AND o.user_id = ?
  `).get(orderId, buyerId) as
    | {
        id: string;
        createdAt: string;
        phone: string;
        countryCode: string | null;
        city: string;
        address: string;
        total: number;
        buyerName: string;
        buyerEmail: string;
      }
    | undefined;
  if (!order) return null;

  const itemColumns = new Set(
    (
      database.prepare("PRAGMA table_info(order_items)").all() as Array<{ name: string }>
    ).map((column) => column.name),
  );
  const hasVariantColumns =
    itemColumns.has("variant_sku") && itemColumns.has("options_json");
  const itemRows = hasVariantColumns
    ? database.prepare(`
        SELECT id, product_name AS productName, quantity, unit_price AS unitPrice,
          variant_sku AS sku, options_json AS optionsJson
        FROM order_items
        WHERE order_id = ?
        ORDER BY id
      `).all(orderId) as Array<{ id: string; productName: string; quantity: number; unitPrice: number; sku: string; optionsJson: string }>
    : database.prepare(`
        SELECT id, product_name AS productName, quantity, unit_price AS unitPrice,
          '' AS sku, '{}' AS optionsJson
        FROM order_items
        WHERE order_id = ?
        ORDER BY id
      `).all(orderId) as Array<{ id: string; productName: string; quantity: number; unitPrice: number; sku: string; optionsJson: string }>;

  const items = itemRows.map((item) => {
    let options: Record<string, string> = {};
    try {
      const parsed: unknown = JSON.parse(item.optionsJson || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        options = Object.fromEntries(
          Object.entries(parsed as Record<string, unknown>)
            .filter((entry): entry is [string, string] => typeof entry[1] === "string"),
        );
      }
    } catch {
      options = {};
    }
    const unitPrice = Math.round(item.unitPrice * 100) / 100;
    return {
      id: item.id,
      productName: item.productName,
      quantity: item.quantity,
      unitPrice,
      lineTotal: Math.round(unitPrice * item.quantity * 100) / 100,
      sku: item.sku,
      options,
    };
  });
  const subtotal = Math.round(items.reduce((sum, item) => sum + item.lineTotal, 0) * 100) / 100;

  let shippingFee = 0;
  let shippingStatus: "known" | "pending" = "pending";
  const shipmentTable = database.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='order_shipments'",
  ).get();
  if (shipmentTable) {
    const shipmentColumns = new Set(
      (
        database.prepare("PRAGMA table_info(order_shipments)").all() as Array<{ name: string }>
      ).map((column) => column.name),
    );
    if (shipmentColumns.has("shipping_fee") && shipmentColumns.has("shipping_fee_status")) {
      const shippingRows = database.prepare(`
        SELECT shipping_fee AS fee, shipping_fee_status AS status
        FROM order_shipments
        WHERE order_id = ?
      `).all(orderId) as Array<{ fee: number; status: "known" | "pending" }>;
      if (shippingRows.length > 0) {
        shippingStatus = shippingRows.some((shipment) => shipment.status !== "known")
          ? "pending"
          : "known";
        shippingFee = shippingStatus === "known"
          ? Math.round(shippingRows.reduce((sum, shipment) => sum + shipment.fee, 0) * 100) / 100
          : 0;
      }
    }
  }

  return {
    invoiceNumber: `INV-${order.id.slice(0, 8).toUpperCase()}`,
    orderNumber: order.id,
    createdAt: order.createdAt,
    buyer: {
      name: order.buyerName,
      email: order.buyerEmail,
      phone: order.phone,
      country: order.countryCode ? countryName(order.countryCode) : "",
      city: order.city,
      address: order.address,
    },
    items,
    shipping: { status: shippingStatus, fee: shippingFee },
    subtotal,
    total: Math.round((subtotal + shippingFee) * 100) / 100,
    payment: { method: "COD", status: "pending_collection" },
  };
}

export function ensureNovaInvoice(
  database: Database.Database,
  orderId: string,
  buyerId: string,
): NovaInvoice | null {
  const invoiceTable = database.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='invoices'",
  ).get();
  if (!invoiceTable) return buildNovaInvoice(database, orderId, buyerId);

  const existing = database.prepare(`
    SELECT buyer_snapshot_json AS buyerSnapshot,
      items_snapshot_json AS itemsSnapshot,
      shipping_snapshot_json AS shippingSnapshot,
      invoice_number AS invoiceNumber,
      order_id AS orderNumber,
      created_at AS createdAt,
      subtotal,
      shipping_fee AS shippingFee,
      total,
      payment_method AS paymentMethod,
      payment_status AS paymentStatus
    FROM invoices
    WHERE order_id=? AND buyer_id=?
  `).get(orderId, buyerId) as
    | {
        invoiceNumber: string;
        orderNumber: string;
        createdAt: string;
        buyerSnapshot: string;
        itemsSnapshot: string;
        shippingSnapshot: string;
        subtotal: number;
        shippingFee: number;
        total: number;
        paymentMethod: "COD";
        paymentStatus: "pending_collection";
      }
    | undefined;
  if (existing) {
    const buyer = JSON.parse(existing.buyerSnapshot) as NovaInvoice["buyer"];
    const items = JSON.parse(existing.itemsSnapshot) as NovaInvoice["items"];
    const shipping = JSON.parse(existing.shippingSnapshot) as NovaInvoice["shipping"];
    return {
      invoiceNumber: existing.invoiceNumber,
      orderNumber: existing.orderNumber,
      createdAt: existing.createdAt,
      buyer,
      items,
      shipping,
      subtotal: existing.subtotal,
      total: existing.total,
      payment: {
        method: existing.paymentMethod,
        status: existing.paymentStatus,
      },
    };
  }

  const derived = buildNovaInvoice(database, orderId, buyerId);
  if (!derived) return null;
  const create = database.transaction(() => {
    const race = database.prepare(`
      SELECT invoice_number AS invoiceNumber
      FROM invoices
      WHERE order_id=? AND buyer_id=?
    `).get(orderId, buyerId) as { invoiceNumber: string } | undefined;
    if (race) return race.invoiceNumber;

    database.prepare(`
      INSERT INTO invoices (
        id,invoice_number,order_id,buyer_id,buyer_snapshot_json,
        items_snapshot_json,shipping_snapshot_json,subtotal,shipping_fee,
        total,payment_method,payment_status,created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      `invoice-${orderId}`,
      derived.invoiceNumber,
      orderId,
      buyerId,
      JSON.stringify(derived.buyer),
      JSON.stringify(derived.items),
      JSON.stringify(derived.shipping),
      derived.subtotal,
      derived.shipping.status === "known" ? derived.shipping.fee : 0,
      derived.total,
      "COD",
      "pending_collection",
      derived.createdAt,
    );
    return derived.invoiceNumber;
  });
  create.immediate();
  return derived;
}
