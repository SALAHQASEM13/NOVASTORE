import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { companyRoleHasPermission, type CompanyPermission } from "./company-permissions.ts";
import { createNotification } from "./notifications.ts";

function getOrderBuyerId(database: Database.Database, orderId: string) {
  const orderColumns = new Set(
    (database.prepare("PRAGMA table_info(orders)").all() as Array<{ name: string }>)
      .map((column) => column.name),
  );
  if (!orderColumns.has("user_id")) return undefined;
  return database.prepare("SELECT user_id FROM orders WHERE id=?")
    .get(orderId) as { user_id: string } | undefined;
}
import { hashToken } from "./session-token.ts";

export type OrderShippingZone = {
  id: string;
  countryCode: string;
  city: string;
  excluded: boolean;
  shippingFee: number;
  freeShippingMin: number | null;
  minimumOrder: number;
  active: boolean;
};

export type ShipmentShippingResult =
  | { status: "known"; fee: number; zone: OrderShippingZone }
  | { status: "pending"; fee: null; zone: null }
  | { status: "rejected"; reason: "destination_excluded" | "minimum_order_not_met" };

export type OrderShipmentItem = {
  orderItemId: string;
  sellerId: string | null;
  companyId: string | null;
  vendorName: string;
  quantity: number;
  unitPrice: number;
};

export type OrderShipmentPlan = {
  vendorKey: string;
  vendorType: "seller" | "company" | "platform";
  sellerId: string | null;
  companyId: string | null;
  vendorName: string;
  itemIds: string[];
  subtotal: number;
  shippingFee: number | null;
  shippingFeeStatus: "known" | "pending";
  shippingZoneId: string | null;
};

export type OrderTrackingStatus =
  | "confirmed"
  | "preparing"
  | "packed"
  | "shipped"
  | "in_transit"
  | "delivered"
  | "cancelled";

export const parcelStatuses = [
  "awaiting_preparation",
  "preparing",
  "packaging",
  "ready_to_ship",
  "handovered_to_carrier",
  "in_transit",
  "at_distribution_area",
  "out_for_delivery",
  "delivered",
  "delivery_failed",
  "cancelled",
  "returned",
] as const;

export type ParcelStatus = (typeof parcelStatuses)[number];
export type ShipmentPermission = Extract<
  CompanyPermission,
  "orders.read" | "orders.write" | "inventory.write"
>;

export const parcelStatusTransitions: Record<ParcelStatus, readonly ParcelStatus[]> = {
  awaiting_preparation: ["preparing", "cancelled"],
  preparing: ["packaging", "cancelled"],
  packaging: ["ready_to_ship", "cancelled"],
  ready_to_ship: ["handovered_to_carrier", "cancelled"],
  handovered_to_carrier: ["in_transit", "delivery_failed"],
  in_transit: ["at_distribution_area", "out_for_delivery", "delivery_failed"],
  at_distribution_area: ["in_transit", "out_for_delivery", "delivery_failed"],
  out_for_delivery: ["at_distribution_area", "delivered", "delivery_failed"],
  delivered: [],
  delivery_failed: ["in_transit", "at_distribution_area", "out_for_delivery", "cancelled"],
  cancelled: [],
  returned: [],
};

const legacyShipmentStatusForParcel: Record<ParcelStatus, OrderTrackingStatus> = {
  awaiting_preparation: "confirmed",
  preparing: "preparing",
  packaging: "packed",
  ready_to_ship: "packed",
  handovered_to_carrier: "shipped",
  in_transit: "in_transit",
  at_distribution_area: "in_transit",
  out_for_delivery: "in_transit",
  delivered: "delivered",
  delivery_failed: "in_transit",
  cancelled: "cancelled",
  returned: "delivered",
};

const legacyParcelStatus: Record<OrderTrackingStatus, ParcelStatus> = {
  confirmed: "awaiting_preparation",
  preparing: "preparing",
  packed: "packaging",
  shipped: "handovered_to_carrier",
  in_transit: "in_transit",
  delivered: "delivered",
  cancelled: "cancelled",
};

export class ShipmentAccessError extends Error {
  readonly status: 401 | 403 | 404;

  constructor(status: 401 | 403 | 404, code: string) {
    super(code);
    this.name = "ShipmentAccessError";
    this.status = status;
  }
}

export class ParcelTransitionError extends Error {
  readonly code: "INVALID_PARCEL_STATUS" | "INVALID_PARCEL_TRANSITION" | "RETURN_WORKFLOW_REQUIRED";

  constructor(code: ParcelTransitionError["code"]) {
    super(code);
    this.name = "ParcelTransitionError";
    this.code = code;
  }
}

export class ShipmentReturnError extends Error {
  readonly code:
    | "RETURN_NOT_FOUND"
    | "RETURN_ALREADY_EXISTS"
    | "INVALID_RETURN_TRANSITION"
    | "RETURN_INSPECTION_REQUIRED"
    | "SHIPMENT_ITEMS_UNAVAILABLE"
    | "COMPANY_STOCK_LOCATION_UNAVAILABLE";

  constructor(code: ShipmentReturnError["code"]) {
    super(code);
    this.name = "ShipmentReturnError";
    this.code = code;
  }
}

export class OrderShippingError extends Error {
  readonly code: "DESTINATION_EXCLUDED" | "MINIMUM_ORDER_NOT_MET";

  constructor(code: "DESTINATION_EXCLUDED" | "MINIMUM_ORDER_NOT_MET") {
    super(code);
    this.name = "OrderShippingError";
    this.code = code;
  }
}

function normalizeCity(city: string) {
  return city.trim().toLocaleLowerCase();
}

const orderStatusToTrackingStatus: Record<string, OrderTrackingStatus> = {
  new: "confirmed",
  processing: "preparing",
  packed: "packed",
  shipped: "shipped",
  in_transit: "in_transit",
  complete: "delivered",
  cancelled: "cancelled",
};

const trackingStatusToOrderStatus: Record<OrderTrackingStatus, string> = {
  confirmed: "new",
  preparing: "processing",
  packed: "processing",
  shipped: "shipped",
  in_transit: "shipped",
  delivered: "complete",
  cancelled: "cancelled",
};

export const parcelStatusNotes: Record<ParcelStatus, string> = {
  awaiting_preparation: "بانتظار التجهيز",
  preparing: "قيد التجهيز",
  packaging: "قيد التغليف",
  ready_to_ship: "جاهزة للشحن",
  handovered_to_carrier: "سُلّمت لشركة الشحن",
  in_transit: "بالطريق",
  at_distribution_area: "وصلت إلى منطقة التوزيع",
  out_for_delivery: "خرجت للتسليم",
  delivered: "تم التسليم",
  delivery_failed: "تعذّر التسليم",
  cancelled: "أُلغيت الشحنة",
  returned: "تم استلام المرتجع وفحصه",
};

export function toOrderTrackingStatus(status: string): OrderTrackingStatus | null {
  return orderStatusToTrackingStatus[status] ?? null;
}

export function toLegacyOrderStatus(status: OrderTrackingStatus) {
  return trackingStatusToOrderStatus[status];
}

export function toParcelStatus(status: string): ParcelStatus | null {
  return legacyParcelStatus[status as OrderTrackingStatus] ?? null;
}

export function toLegacyShipmentStatus(status: ParcelStatus): OrderTrackingStatus {
  return legacyShipmentStatusForParcel[status];
}

export function canTransitionParcelStatus(from: ParcelStatus, to: ParcelStatus) {
  return parcelStatusTransitions[from].includes(to);
}

export function orderTrackingSchemaEnabled(database: Database.Database) {
  const requiredTables = ["order_shipments", "order_shipment_items", "order_status_events"];
  const hasTables = requiredTables.every((table) =>
    database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table),
  );
  const shipmentColumns = database.prepare("PRAGMA table_info(order_shipments)").all() as Array<{ name: string }>;
  return hasTables && shipmentColumns.some((column) => column.name === "shipping_fee_status");
}

export function orderParcelTrackingSchemaEnabled(database: Database.Database) {
  return orderTrackingSchemaEnabled(database) &&
    ["parcel_status", "carrier_tracking_url", "delivery_city"].every((column) =>
      tableHasColumn(database, "order_shipments", column),
    ) &&
    ["parcel_status", "status_domain"].every((column) =>
      tableHasColumn(database, "order_status_events", column),
    );
}

export function orderShipmentVendorKey(vendorType: OrderShipmentPlan["vendorType"], vendorId: string | null) {
  return `${vendorType}:${vendorId ?? "platform"}`;
}

export function calculateShipmentShipping(input: {
  zones: OrderShippingZone[];
  countryCode: string;
  city: string;
  shipmentSubtotal: number;
  orderSubtotal: number;
}): ShipmentShippingResult {
  const countryCode = input.countryCode.trim().toUpperCase();
  const city = normalizeCity(input.city);
  const matchingZones = input.zones
    .filter((zone) =>
      zone.active &&
      zone.countryCode.trim().toUpperCase() === countryCode &&
      (zone.city.trim() === "" || normalizeCity(zone.city) === city)
    )
    .sort((left, right) => {
      const leftSpecificity = normalizeCity(left.city) === city ? 0 : 1;
      const rightSpecificity = normalizeCity(right.city) === city ? 0 : 1;
      return leftSpecificity - rightSpecificity || Number(right.excluded) - Number(left.excluded);
    });
  const zone = matchingZones[0];
  if (!zone) return { status: "pending", fee: null, zone: null };
  if (zone.excluded) return { status: "rejected", reason: "destination_excluded" };
  if (input.shipmentSubtotal < zone.minimumOrder) {
    return { status: "rejected", reason: "minimum_order_not_met" };
  }

  const freeShippingApplies =
    zone.freeShippingMin !== null && input.orderSubtotal >= zone.freeShippingMin;
  return {
    status: "known",
    fee: freeShippingApplies ? 0 : zone.shippingFee,
    zone,
  };
}

export function buildOrderShipmentPlans(input: {
  items: OrderShipmentItem[];
  zonesByVendor: Map<string, OrderShippingZone[]>;
  countryCode: string;
  city: string;
  orderSubtotal: number;
}): OrderShipmentPlan[] {
  const groups = new Map<string, {
    vendorType: OrderShipmentPlan["vendorType"];
    sellerId: string | null;
    companyId: string | null;
    vendorName: string;
    itemIds: string[];
    subtotal: number;
  }>();

  for (const item of input.items) {
    const vendorType = item.companyId ? "company" : item.sellerId ? "seller" : "platform";
    const vendorId = vendorType === "company" ? item.companyId : vendorType === "seller" ? item.sellerId : null;
    const vendorKey = orderShipmentVendorKey(vendorType, vendorId);
    const current = groups.get(vendorKey) ?? {
      vendorType,
      sellerId: vendorType === "seller" ? item.sellerId : null,
      companyId: vendorType === "company" ? item.companyId : null,
      vendorName: item.vendorName,
      itemIds: [],
      subtotal: 0,
    };
    current.itemIds.push(item.orderItemId);
    current.subtotal += item.unitPrice * item.quantity;
    groups.set(vendorKey, current);
  }

  return [...groups.entries()].map(([vendorKey, group]) => {
    const result = calculateShipmentShipping({
      zones: input.zonesByVendor.get(vendorKey) ?? [],
      countryCode: input.countryCode,
      city: input.city,
      shipmentSubtotal: Math.round(group.subtotal * 100) / 100,
      orderSubtotal: input.orderSubtotal,
    });
    if (result.status === "rejected") {
      throw new OrderShippingError(
        result.reason === "destination_excluded" ? "DESTINATION_EXCLUDED" : "MINIMUM_ORDER_NOT_MET",
      );
    }

    return {
      vendorKey,
      vendorType: group.vendorType,
      sellerId: group.sellerId,
      companyId: group.companyId,
      vendorName: group.vendorName,
      itemIds: group.itemIds,
      subtotal: Math.round(group.subtotal * 100) / 100,
      shippingFee: result.fee,
      shippingFeeStatus: result.status,
      shippingZoneId: result.zone?.id ?? null,
    };
  });
}

export function persistOrderShipmentPlans(
  database: Database.Database,
  input: {
    orderId: string;
    actorId: string;
    plans: OrderShipmentPlan[];
  },
) {
  const insertShipment = database.prepare(`
    INSERT INTO order_shipments (
      id, order_id, vendor_type, seller_id, company_id, vendor_name,
      shipping_fee, shipping_fee_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertShipmentItem = database.prepare(`
    INSERT INTO order_shipment_items (shipment_id, order_item_id) VALUES (?, ?)
  `);
  const insertEvent = database.prepare(`
    INSERT INTO order_status_events (id, order_id, shipment_id, status, note, actor_user_id)
    VALUES (?, ?, ?, 'confirmed', 'تم تأكيد الطلب', ?)
  `);
  const shipments: Array<{ id: string; plan: OrderShipmentPlan }> = [];

  for (const plan of input.plans) {
    const shipmentId = randomUUID();
    insertShipment.run(
      shipmentId,
      input.orderId,
      plan.vendorType,
      plan.sellerId,
      plan.companyId,
      plan.vendorName,
      plan.shippingFee ?? 0,
      plan.shippingFeeStatus,
    );
    for (const orderItemId of plan.itemIds) {
      insertShipmentItem.run(shipmentId, orderItemId);
    }
    insertEvent.run(randomUUID(), input.orderId, shipmentId, input.actorId);
    shipments.push({ id: shipmentId, plan });
  }

  database.prepare(`
    INSERT INTO order_status_events (id, order_id, shipment_id, status, note, actor_user_id)
    VALUES (?, ?, NULL, 'confirmed', 'تم تأكيد الطلب', ?)
  `).run(randomUUID(), input.orderId, input.actorId);

  return shipments;
}

export function updateOrderShipmentStatuses(
  database: Database.Database,
  input: {
    sessionToken: string;
    shipmentId: string;
    status: OrderTrackingStatus;
    reason?: string;
    now?: string;
  },
) {
  const nextStatus = toParcelStatus(input.status);
  if (!nextStatus) throw new ParcelTransitionError("INVALID_PARCEL_STATUS");
  return updateShipmentParcelStatus(database, {
    sessionToken: input.sessionToken,
    shipmentId: input.shipmentId,
    nextStatus,
    reason: input.reason,
    now: input.now,
  });
}

export function summarizeOrderShipmentStatus(database: Database.Database, orderId: string) {
  const rows = database.prepare(`
    SELECT status FROM order_shipments WHERE order_id = ?
  `).all(orderId) as Array<{ status: OrderTrackingStatus }>;
  if (rows.length === 0) return null;

  const activeStatuses = rows
    .map((row) => row.status)
    .filter((status) => status !== "cancelled");
  if (activeStatuses.length === 0) return "cancelled";
  if (activeStatuses.every((status) => status === "delivered")) return "complete";
  if (activeStatuses.every((status) => ["shipped", "in_transit", "delivered"].includes(status))) {
    return "shipped";
  }
  if (activeStatuses.some((status) => status !== "confirmed")) return "processing";
  return "new";
}

export type ShipmentAccess = {
  shipmentId: string;
  orderId: string;
  vendorType: "seller" | "company" | "platform";
  sellerId: string | null;
  companyId: string | null;
  parcelStatus: ParcelStatus;
  actorId: string;
  actorRole: string;
  permission: ShipmentPermission;
  canSeeCustomers: boolean;
};

function tableExists(database: Database.Database, table: string) {
  return !!database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

function tableHasColumn(database: Database.Database, table: string, column: string) {
  return (database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
    .some((entry) => entry.name === column);
}

function assertParcelServiceSchema(database: Database.Database) {
  const requiredTables = [
    "sessions", "users", "companies", "company_memberships", "order_shipments",
    "order_status_events", "shipment_returns", "shipment_stock_restorations",
  ];
  if (
    requiredTables.some((table) => !tableExists(database, table)) ||
    !tableHasColumn(database, "order_shipments", "parcel_status") ||
    !tableHasColumn(database, "order_shipments", "carrier_tracking_url") ||
    !tableHasColumn(database, "order_shipments", "delivery_city") ||
    !tableHasColumn(database, "order_shipments", "delivery_issue") ||
    !tableHasColumn(database, "order_shipments", "internal_notes") ||
    !tableHasColumn(database, "order_shipments", "parcel_status_changed_at") ||
    !tableHasColumn(database, "order_status_events", "parcel_status")
  ) {
    throw new Error("NOVA_PARCELS_SCHEMA_NOT_READY");
  }
}

type ShipmentScope = {
  actorId: string;
  actorRole: string;
  isAdmin: boolean;
  sellerId: string | null;
  companyId: string | null;
  canSeeCustomers: boolean;
};

function resolveShipmentScope(
  database: Database.Database,
  input: {
    sessionToken: string;
    permission: ShipmentPermission;
    now?: string;
  },
): ShipmentScope {
  assertParcelServiceSchema(database);
  if (!input.sessionToken.trim()) {
    throw new ShipmentAccessError(401, "SESSION_REQUIRED");
  }
  const actor = database.prepare(`
    SELECT u.id, u.role, u.account_type AS accountType, u.seller_status AS sellerStatus
    FROM sessions s
    JOIN users u ON u.id = s.user_id AND u.is_active = 1
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).get(hashToken(input.sessionToken), input.now ?? new Date().toISOString()) as
    | { id: string; role: string; accountType: string; sellerStatus: string }
    | undefined;
  if (!actor) throw new ShipmentAccessError(401, "SESSION_INVALID");

  if (actor.role === "admin") {
    return {
      actorId: actor.id,
      actorRole: "platform_admin",
      isAdmin: true,
      sellerId: null,
      companyId: null,
      canSeeCustomers: true,
    };
  }

  if (
    actor.role === "seller" &&
    actor.accountType === "independent_seller" &&
    actor.sellerStatus === "approved"
  ) {
    return {
      actorId: actor.id,
      actorRole: "independent_seller",
      isAdmin: false,
      sellerId: actor.id,
      companyId: null,
      canSeeCustomers: true,
    };
  }

  if (actor.accountType === "company") {
    const company = database.prepare(`
      SELECT id, owner_user_id AS ownerUserId
      FROM companies WHERE owner_user_id = ? AND is_active = 1
        AND verification_status = 'verified'
    `).get(actor.id) as
      | { id: string; ownerUserId: string }
      | undefined;
    if (company) {
      return {
        actorId: actor.id,
        actorRole: "company_owner",
        isAdmin: false,
        sellerId: null,
        companyId: company.id,
        canSeeCustomers: true,
      };
    }
  }

  if (actor.accountType === "company_employee") {
    const membership = database.prepare(`
      SELECT c.id AS companyId, m.member_role AS memberRole
      FROM company_memberships m
      JOIN companies c ON c.id = m.company_id AND c.is_active = 1
        AND c.verification_status = 'verified'
      WHERE m.user_id = ? AND m.is_active = 1
    `).get(actor.id) as { companyId: string; memberRole: string } | undefined;
    if (membership && companyRoleHasPermission(membership.memberRole, input.permission)) {
      return {
        actorId: actor.id,
        actorRole: membership.memberRole,
        isAdmin: false,
        sellerId: null,
        companyId: membership.companyId,
        canSeeCustomers: companyRoleHasPermission(membership.memberRole, "customers.read"),
      };
    }
  }

  throw new ShipmentAccessError(403, "SHIPMENT_ACCESS_DENIED");
}

export function authorizeShipmentSession(
  database: Database.Database,
  input: {
    sessionToken: string;
    shipmentId: string;
    permission: ShipmentPermission;
    now?: string;
  },
): ShipmentAccess {
  if (!input.shipmentId.trim()) throw new ShipmentAccessError(404, "SHIPMENT_NOT_FOUND");
  const scope = resolveShipmentScope(database, input);
  const shipment = database.prepare(`
    SELECT id, order_id AS orderId, vendor_type AS vendorType,
      seller_id AS sellerId, company_id AS companyId, parcel_status AS parcelStatus
    FROM order_shipments WHERE id = ?
  `).get(input.shipmentId) as
    | {
      id: string;
      orderId: string;
      vendorType: "seller" | "company" | "platform";
      sellerId: string | null;
      companyId: string | null;
      parcelStatus: ParcelStatus;
    }
    | undefined;
  if (!shipment) throw new ShipmentAccessError(404, "SHIPMENT_NOT_FOUND");

  const allowed =
    scope.isAdmin ||
    (shipment.vendorType === "seller" && shipment.sellerId === scope.sellerId) ||
    (shipment.vendorType === "company" && shipment.companyId === scope.companyId);
  if (!allowed) throw new ShipmentAccessError(403, "SHIPMENT_ACCESS_DENIED");

  return {
    shipmentId: shipment.id,
    orderId: shipment.orderId,
    vendorType: shipment.vendorType,
    sellerId: shipment.sellerId,
    companyId: shipment.companyId,
    parcelStatus: shipment.parcelStatus,
    actorId: scope.actorId,
    actorRole: scope.actorRole,
    permission: input.permission,
    canSeeCustomers: scope.canSeeCustomers,
  };
}

export type ShipmentListFilters = {
  query?: string;
  status?: ParcelStatus;
  city?: string;
  carrier?: string;
  from?: string;
  to?: string;
  sellerId?: string;
  companyId?: string;
  page?: number;
  pageSize?: number;
};

export function listAuthorizedShipments(
  database: Database.Database,
  input: {
    sessionToken: string;
    permission: ShipmentPermission;
    filters?: ShipmentListFilters;
    now?: string;
  },
) {
  const scope = resolveShipmentScope(database, input);
  const filters = input.filters ?? {};
  const page = Number.isInteger(filters.page) && filters.page! > 0 ? filters.page! : 1;
  const pageSize = Number.isInteger(filters.pageSize) && filters.pageSize! > 0
    ? Math.min(filters.pageSize!, 200)
    : 50;
  const where: string[] = [];
  const values: Array<string | number> = [];

  if (scope.sellerId) {
    where.push("s.vendor_type = 'seller' AND s.seller_id = ?");
    values.push(scope.sellerId);
  } else if (scope.companyId) {
    where.push("s.vendor_type = 'company' AND s.company_id = ?");
    values.push(scope.companyId);
  } else {
    if (filters.sellerId) {
      where.push("s.vendor_type = 'seller' AND s.seller_id = ?");
      values.push(filters.sellerId);
    }
    if (filters.companyId) {
      where.push("s.vendor_type = 'company' AND s.company_id = ?");
      values.push(filters.companyId);
    }
  }

  if (filters.status) {
    if (!parcelStatuses.includes(filters.status)) throw new Error("INVALID_PARCEL_STATUS");
    where.push("s.parcel_status = ?");
    values.push(filters.status);
  }
  if (filters.from) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(filters.from)) throw new Error("INVALID_DATE_FILTER");
    where.push("date(s.parcel_status_changed_at) >= date(?)");
    values.push(filters.from);
  }
  if (filters.to) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(filters.to)) throw new Error("INVALID_DATE_FILTER");
    where.push("date(s.parcel_status_changed_at) <= date(?)");
    values.push(filters.to);
  }
  if (filters.city?.trim()) {
    if (filters.city.length > 120) throw new Error("INVALID_CITY_FILTER");
    where.push("COALESCE(NULLIF(s.delivery_city, ''), o.shipping_city) LIKE ?");
    values.push(`%${filters.city.trim()}%`);
  }
  if (filters.carrier?.trim()) {
    if (filters.carrier.length > 120) throw new Error("INVALID_CARRIER_FILTER");
    where.push("s.carrier_name LIKE ?");
    values.push(`%${filters.carrier.trim()}%`);
  }
  if (filters.query?.trim()) {
    if (filters.query.length > 120) throw new Error("INVALID_QUERY_FILTER");
    const search = `%${filters.query.trim()}%`;
    where.push(`(
      o.id LIKE ? OR s.id LIKE ? OR s.tracking_number LIKE ? OR
      s.vendor_name LIKE ? OR s.carrier_name LIKE ?
      ${scope.canSeeCustomers ? "OR u.name LIKE ?" : ""}
    )`);
    values.push(search, search, search, search, search);
    if (scope.canSeeCustomers) values.push(search);
  }

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = (database.prepare(`
    SELECT COUNT(*) AS count
    FROM order_shipments s
    JOIN orders o ON o.id = s.order_id
    JOIN users u ON u.id = o.user_id
    ${whereSql}
  `).get(...values) as { count: number }).count;
  const stats = database.prepare(`
    SELECT s.parcel_status AS status, COUNT(*) AS count
    FROM order_shipments s
    JOIN orders o ON o.id = s.order_id
    JOIN users u ON u.id = o.user_id
    ${whereSql}
    GROUP BY s.parcel_status
  `).all(...values) as Array<{ status: ParcelStatus; count: number }>;
  const performance = database.prepare(`
    SELECT
      SUM(CASE WHEN s.parcel_status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
      SUM(CASE WHEN s.parcel_status = 'delivery_failed' THEN 1 ELSE 0 END) AS deliveryFailed,
      AVG(CASE
        WHEN s.delivered_at IS NOT NULL
          AND julianday(s.delivered_at) >= julianday(s.created_at)
        THEN (julianday(s.delivered_at) - julianday(s.created_at)) * 24
      END) AS averageDeliveryHours
    FROM order_shipments s
    JOIN orders o ON o.id = s.order_id
    JOIN users u ON u.id = o.user_id
    ${whereSql}
  `).get(...values) as {
    delivered: number | null;
    deliveryFailed: number | null;
    averageDeliveryHours: number | null;
  };
  const shipments = database.prepare(`
    SELECT s.id, s.order_id AS orderId, s.vendor_type AS vendorType,
      s.seller_id AS sellerId, s.company_id AS companyId, s.vendor_name AS vendorName,
      s.parcel_status AS parcelStatus, s.carrier_name AS carrierName,
      s.tracking_number AS trackingNumber, s.carrier_tracking_url AS trackingUrl,
      s.delivery_city AS deliveryCity, s.delivery_issue AS deliveryIssue,
      s.parcel_status_changed_at AS statusChangedAt, s.updated_at AS updatedAt,
      o.created_at AS orderCreatedAt,
      ${scope.canSeeCustomers ? "u.name" : "NULL"} AS customerName,
      (SELECT COUNT(*) FROM order_shipment_items si WHERE si.shipment_id = s.id) AS itemCount
    FROM order_shipments s
    JOIN orders o ON o.id = s.order_id
    JOIN users u ON u.id = o.user_id
    ${whereSql}
    ORDER BY s.parcel_status_changed_at DESC, s.created_at DESC, s.id
    LIMIT ? OFFSET ?
  `).all(...values, pageSize, (page - 1) * pageSize);

  return {
    shipments,
    stats,
    performance: {
      delivered: performance.delivered ?? 0,
      deliveryFailed: performance.deliveryFailed ?? 0,
      averageDeliveryHours: performance.averageDeliveryHours,
    },
    pagination: { page, pageSize, total, pages: Math.ceil(total / pageSize) },
  };
}

export function getAuthorizedShipmentDetails(
  database: Database.Database,
  input: {
    sessionToken: string;
    shipmentId: string;
    permission: ShipmentPermission;
    now?: string;
  },
) {
  const access = authorizeShipmentSession(database, input);
  const canWrite = hasShipmentPermission(database, input, "orders.write");
  const canRestock = canWrite && hasShipmentPermission(database, input, "inventory.write");
  const shipment = database.prepare(`
    SELECT s.id, s.order_id AS orderId, s.vendor_type AS vendorType,
      s.vendor_name AS vendorName, s.parcel_status AS parcelStatus,
      s.carrier_name AS carrierName, s.tracking_number AS trackingNumber,
      s.carrier_tracking_url AS trackingUrl, s.delivery_city AS deliveryCity,
      s.delivery_issue AS deliveryIssue, s.internal_notes AS internalNotes,
      s.parcel_status_changed_at AS statusChangedAt,
      s.created_at AS createdAt, s.updated_at AS updatedAt,
      o.created_at AS orderCreatedAt,
      ${access.canSeeCustomers ? "u.name" : "NULL"} AS customerName
    FROM order_shipments s
    JOIN orders o ON o.id = s.order_id
    JOIN users u ON u.id = o.user_id
    WHERE s.id = ?
  `).get(access.shipmentId);
  const items = database.prepare(`
    SELECT oi.id, oi.product_name AS productName, oi.quantity
    FROM order_shipment_items si
    JOIN order_items oi ON oi.id = si.order_item_id
    WHERE si.shipment_id = ?
    ORDER BY oi.id
  `).all(access.shipmentId);
  const events = database.prepare(`
    SELECT e.id, e.parcel_status AS parcelStatus, e.status AS legacyStatus,
      e.status_domain AS statusDomain, e.note, e.reason,
      e.actor_role AS actorRole, u.name AS actorName, e.occurred_at AS occurredAt
    FROM order_status_events e
    LEFT JOIN users u ON u.id = e.actor_user_id
    WHERE e.shipment_id = ?
    ORDER BY e.occurred_at, e.id
  `).all(access.shipmentId);
  const returnRecord = database.prepare(`
    SELECT id, status, reason, requested_at AS requestedAt,
      received_at AS receivedAt, inspected_at AS inspectedAt,
      restocked_at AS restockedAt
    FROM shipment_returns WHERE shipment_id = ?
  `).get(access.shipmentId) ?? null;
  return { shipment, items, events, returnRecord, capabilities: { canWrite, canRestock } };
}

function hasShipmentPermission(
  database: Database.Database,
  input: { sessionToken: string; shipmentId: string; now?: string },
  permission: ShipmentPermission,
) {
  try {
    authorizeShipmentSession(database, { ...input, permission });
    return true;
  } catch (error) {
    if (error instanceof ShipmentAccessError && error.status === 403) return false;
    throw error;
  }
}

function appendParcelEvent(
  database: Database.Database,
  input: {
    access: ShipmentAccess;
    previousStatus: ParcelStatus;
    nextStatus: ParcelStatus;
    note: string;
    statusDomain?: "shipment" | "return";
    reason?: string;
    metadata?: Record<string, string | number | boolean | null>;
  },
) {
  database.prepare(`
    INSERT INTO order_status_events (
      id, order_id, shipment_id, status, note, actor_user_id,
      previous_status, parcel_status, status_domain, actor_role, reason, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    randomUUID(),
    input.access.orderId,
    input.access.shipmentId,
    toLegacyShipmentStatus(input.nextStatus),
    input.note,
    input.access.actorId,
    input.previousStatus,
    input.nextStatus,
    input.statusDomain ?? "shipment",
    input.access.actorRole,
    input.reason ?? "",
    JSON.stringify(input.metadata ?? {}),
  );
}

export function updateShipmentParcelStatus(
  database: Database.Database,
  input: {
    sessionToken: string;
    shipmentId: string;
    nextStatus: ParcelStatus;
    reason?: string;
    note?: string;
    now?: string;
  },
) {
  if (!parcelStatuses.includes(input.nextStatus)) {
    throw new ParcelTransitionError("INVALID_PARCEL_STATUS");
  }
  if (input.nextStatus === "returned") {
    throw new ParcelTransitionError("RETURN_WORKFLOW_REQUIRED");
  }
  const reason = input.reason?.trim() ?? "";
  const note = input.note?.trim() || parcelStatusNotes[input.nextStatus];
  if (reason.length > 1000 || note.length > 2000) {
    throw new Error("PARCEL_EVENT_TEXT_TOO_LONG");
  }

  const update = database.transaction(() => {
    const access = authorizeShipmentSession(database, {
      sessionToken: input.sessionToken,
      shipmentId: input.shipmentId,
      permission: "orders.write",
      now: input.now,
    });
    const previousStatus = access.parcelStatus;
    if (previousStatus === input.nextStatus) return false;
    if (!canTransitionParcelStatus(previousStatus, input.nextStatus)) {
      throw new ParcelTransitionError("INVALID_PARCEL_TRANSITION");
    }

    database.prepare(`
      UPDATE order_shipments
      SET parcel_status = ?, status = ?, updated_at = CURRENT_TIMESTAMP,
        parcel_status_changed_at = ?, parcel_status_changed_by = ?,
        delivered_at = CASE WHEN ? = 'delivered' THEN ? ELSE delivered_at END,
        cancelled_at = CASE WHEN ? = 'cancelled' THEN ? ELSE cancelled_at END
      WHERE id = ?
    `).run(
      input.nextStatus,
      toLegacyShipmentStatus(input.nextStatus),
      input.now ?? new Date().toISOString(),
      access.actorId,
      input.nextStatus,
      input.now ?? new Date().toISOString(),
      input.nextStatus,
      input.now ?? new Date().toISOString(),
      access.shipmentId,
    );
    appendParcelEvent(database, {
      access,
      previousStatus,
      nextStatus: input.nextStatus,
      note,
      reason,
    });
    const order = getOrderBuyerId(database, access.orderId);
    if (order) {
      createNotification(database, {
        userId: order.user_id,
        type: "shipment",
        title: "تحديث حالة الشحنة",
        body: `${parcelStatusNotes[input.nextStatus]} — الطلب #${access.orderId.slice(0, 8)}.`,
        entityType: "shipment",
        entityId: access.shipmentId,
        dedupeKey: `shipment:${access.shipmentId}:${input.nextStatus}`,
      });
    }
    return true;
  });
  return update.immediate();
}

export type ShipmentTrackingFields = {
  carrierName?: string;
  trackingNumber?: string;
  trackingUrl?: string;
  deliveryCity?: string;
  deliveryIssue?: string;
  internalNotes?: string;
};

export function updateShipmentTrackingDetails(
  database: Database.Database,
  input: {
    sessionToken: string;
    shipmentId: string;
    fields: ShipmentTrackingFields;
    now?: string;
  },
) {
  const fieldLimits: Record<keyof ShipmentTrackingFields, number> = {
    carrierName: 120,
    trackingNumber: 160,
    trackingUrl: 2048,
    deliveryCity: 120,
    deliveryIssue: 1000,
    internalNotes: 2000,
  };
  const columns: Record<keyof ShipmentTrackingFields, string> = {
    carrierName: "carrier_name",
    trackingNumber: "tracking_number",
    trackingUrl: "carrier_tracking_url",
    deliveryCity: "delivery_city",
    deliveryIssue: "delivery_issue",
    internalNotes: "internal_notes",
  };
  const entries = Object.entries(input.fields) as Array<[keyof ShipmentTrackingFields, string | undefined]>;
  if (!entries.length || entries.some(([key]) => !(key in columns))) {
    throw new Error("INVALID_TRACKING_FIELDS");
  }
  const normalized = entries.map(([key, value]) => {
    if (typeof value !== "string") throw new Error("INVALID_TRACKING_FIELDS");
    const text = value.trim();
    if (text.length > fieldLimits[key]) throw new Error("TRACKING_FIELD_TOO_LONG");
    if (key === "trackingUrl" && text) {
      let url: URL;
      try {
        url = new URL(text);
      } catch {
        throw new Error("INVALID_TRACKING_URL");
      }
      if (
        (url.protocol !== "http:" && url.protocol !== "https:") ||
        !url.hostname ||
        url.username ||
        url.password
      ) {
        throw new Error("INVALID_TRACKING_URL");
      }
    }
    return { key, column: columns[key], value: text };
  });

  const update = database.transaction(() => {
    const access = authorizeShipmentSession(database, {
      sessionToken: input.sessionToken,
      shipmentId: input.shipmentId,
      permission: "orders.write",
      now: input.now,
    });
    const current = database.prepare(`
      SELECT carrier_name AS carrierName, tracking_number AS trackingNumber,
        carrier_tracking_url AS trackingUrl, delivery_city AS deliveryCity,
        delivery_issue AS deliveryIssue, internal_notes AS internalNotes
      FROM order_shipments WHERE id = ?
    `).get(access.shipmentId) as Record<keyof ShipmentTrackingFields, string>;
    const changed = normalized.filter(({ key, value }) => current[key] !== value);
    if (!changed.length) return false;
    database.prepare(`
      UPDATE order_shipments
      SET ${changed.map(({ column }) => `${column} = ?`).join(", ")},
        updated_at = ?
      WHERE id = ?
    `).run(...changed.map(({ value }) => value), input.now ?? new Date().toISOString(), access.shipmentId);
    appendParcelEvent(database, {
      access,
      previousStatus: access.parcelStatus,
      nextStatus: access.parcelStatus,
      note: "تم تحديث بيانات التتبع يدوياً",
      metadata: { changed_fields: changed.map(({ key }) => key).join(",") },
    });
    return true;
  });
  return update.immediate();
}

function authorizeReturnAction(
  database: Database.Database,
  input: { sessionToken: string; shipmentId: string; now?: string },
) {
  const access = authorizeShipmentSession(database, {
    sessionToken: input.sessionToken,
    shipmentId: input.shipmentId,
    permission: "orders.write",
    now: input.now,
  });
  return access;
}

function appendReturnEvent(
  database: Database.Database,
  input: {
    access: ShipmentAccess;
    returnId: string;
    note: string;
    reason?: string;
    metadata?: Record<string, string | number | boolean | null>;
  },
) {
  appendParcelEvent(database, {
    access: input.access,
    previousStatus: input.access.parcelStatus,
    nextStatus: input.access.parcelStatus,
    note: input.note,
    statusDomain: "return",
    reason: input.reason,
    metadata: { returnId: input.returnId, ...input.metadata },
  });
}

export function requestShipmentReturn(
  database: Database.Database,
  input: { sessionToken: string; shipmentId: string; reason: string; now?: string },
) {
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 1000) throw new Error("INVALID_RETURN_REASON");
  const run = database.transaction(() => {
    const access = authorizeReturnAction(database, input);
    if (access.parcelStatus !== "delivered") {
      throw new ShipmentReturnError("INVALID_RETURN_TRANSITION");
    }
    const returnId = randomUUID();
    try {
      database.prepare(`
        INSERT INTO shipment_returns (
          id, shipment_id, order_id, status, reason, requested_by, requested_at
        ) VALUES (?, ?, ?, 'requested', ?, ?, ?)
      `).run(
        returnId,
        access.shipmentId,
        access.orderId,
        reason,
        access.actorId,
        input.now ?? new Date().toISOString(),
      );
    } catch (error) {
      if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
        throw new ShipmentReturnError("RETURN_ALREADY_EXISTS");
      }
      throw error;
    }
    appendReturnEvent(database, {
      access,
      returnId,
      note: "تم تسجيل طلب إرجاع؛ لم يُعد المخزون.",
      reason,
      metadata: { returnStatus: "requested" },
    });
    const order = getOrderBuyerId(database, access.orderId);
    if (order) createNotification(database, {
      userId: order.user_id,
      type: "return",
      title: "تم تسجيل طلب إرجاع",
      body: `تم تسجيل طلب الإرجاع للطلب #${access.orderId.slice(0, 8)} وبانتظار المعالجة.`,
      entityType: "shipment",
      entityId: access.shipmentId,
      dedupeKey: `return:${returnId}:requested`,
    });
    return returnId;
  });
  return run.immediate();
}

export function receiveShipmentReturn(
  database: Database.Database,
  input: { sessionToken: string; shipmentId: string; now?: string },
) {
  const run = database.transaction(() => {
    const access = authorizeReturnAction(database, input);
    const current = database.prepare(`
      SELECT id, status FROM shipment_returns WHERE shipment_id = ?
    `).get(access.shipmentId) as { id: string; status: string } | undefined;
    if (!current) throw new ShipmentReturnError("RETURN_NOT_FOUND");
    if (current.status !== "requested") throw new ShipmentReturnError("INVALID_RETURN_TRANSITION");
    database.prepare(`
      UPDATE shipment_returns SET status = 'received', received_at = ? WHERE id = ?
    `).run(input.now ?? new Date().toISOString(), current.id);
    appendReturnEvent(database, {
      access,
      returnId: current.id,
      note: "تم استلام المنتج المرتجع؛ بانتظار الفحص.",
      metadata: { returnStatus: "received" },
    });
    return true;
  });
  return run.immediate();
}

export function inspectShipmentReturn(
  database: Database.Database,
  input: {
    sessionToken: string;
    shipmentId: string;
    accepted: boolean;
    note?: string;
    now?: string;
  },
) {
  const note = input.note?.trim() ?? "";
  if (note.length > 2000) throw new Error("RETURN_EVENT_TEXT_TOO_LONG");
  const run = database.transaction(() => {
    const access = authorizeReturnAction(database, input);
    const current = database.prepare(`
      SELECT id, status FROM shipment_returns WHERE shipment_id = ?
    `).get(access.shipmentId) as { id: string; status: string } | undefined;
    if (!current) throw new ShipmentReturnError("RETURN_NOT_FOUND");
    if (current.status !== "received") throw new ShipmentReturnError("INVALID_RETURN_TRANSITION");

    const nextStatus = input.accepted ? "inspected" : "rejected";
    database.prepare(`
      UPDATE shipment_returns
      SET status = ?, inspected_at = ?, inspected_by = ?
      WHERE id = ?
    `).run(nextStatus, input.now ?? new Date().toISOString(), access.actorId, current.id);
    appendReturnEvent(database, {
      access,
      returnId: current.id,
      note: note || (input.accepted ? "تم فحص المرتجع وقبوله." : "تم فحص المرتجع ورفضه."),
      metadata: { returnStatus: nextStatus },
    });
    const order = getOrderBuyerId(database, access.orderId);
    if (order) createNotification(database, {
      userId: order.user_id,
      type: "return",
      title: input.accepted ? "تم قبول الإرجاع" : "تم رفض الإرجاع",
      body: input.accepted
        ? `تم قبول الإرجاع للطلب #${access.orderId.slice(0, 8)} بعد الفحص.`
        : `تم رفض الإرجاع للطلب #${access.orderId.slice(0, 8)} بعد الفحص.`,
      entityType: "shipment",
      entityId: access.shipmentId,
      dedupeKey: `return:${current.id}:${nextStatus}`,
    });
    return nextStatus;
  });
  return run.immediate();
}

function restoreInspectedReturnStock(
  database: Database.Database,
  input: { returnId: string; shipmentId: string; actorId: string },
) {
  const variantColumn = tableHasColumn(database, "order_items", "variant_id")
    ? "oi.variant_id"
    : "NULL";
  const items = database.prepare(`
    SELECT oi.id AS orderItemId, oi.product_id AS productId, ${variantColumn} AS variantId,
      oi.quantity, p.stock AS productStock, p.company_id AS companyId
    FROM order_shipment_items si
    JOIN order_items oi ON oi.id = si.order_item_id
    JOIN products p ON p.id = oi.product_id
    WHERE si.shipment_id = ?
    ORDER BY oi.id
  `).all(input.shipmentId) as Array<{
    orderItemId: string;
    productId: string;
    variantId: string | null;
    quantity: number;
    productStock: number;
    companyId: string | null;
  }>;
  if (items.length === 0) throw new ShipmentReturnError("SHIPMENT_ITEMS_UNAVAILABLE");

  for (const item of items) {
    const productUpdate = database.prepare(`
      UPDATE products SET stock = stock + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(item.quantity, item.productId);
    if (productUpdate.changes !== 1) throw new ShipmentReturnError("SHIPMENT_ITEMS_UNAVAILABLE");
    let stockBefore = item.productStock;
    let movementVariantId: string | null = null;

    if (item.variantId && tableExists(database, "product_variants")) {
      const variant = database.prepare(`
        SELECT stock FROM product_variants WHERE id = ? AND product_id = ?
      `).get(item.variantId, item.productId) as { stock: number } | undefined;
      if (!variant) throw new ShipmentReturnError("SHIPMENT_ITEMS_UNAVAILABLE");
      stockBefore = variant.stock;
      movementVariantId = item.variantId;
      const variantUpdate = database.prepare(`
        UPDATE product_variants
        SET stock = stock + ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND product_id = ?
      `).run(item.quantity, item.variantId, item.productId);
      if (variantUpdate.changes !== 1) throw new ShipmentReturnError("SHIPMENT_ITEMS_UNAVAILABLE");
    }

    if (item.companyId) {
      if (
        item.variantId &&
        tableExists(database, "company_variant_inventory") &&
        tableExists(database, "company_locations")
      ) {
        const allocation = database.prepare(`
          SELECT cvi.location_id AS locationId, cvi.quantity
          FROM company_variant_inventory cvi
          JOIN company_locations l ON l.id = cvi.location_id
            AND l.company_id = cvi.company_id AND l.is_active = 1
            AND l.location_type = 'warehouse'
          WHERE cvi.company_id = ? AND cvi.product_id = ? AND cvi.variant_id = ?
          ORDER BY l.created_at, cvi.location_id LIMIT 1
        `).get(item.companyId, item.productId, item.variantId) as
          | { locationId: string; quantity: number }
          | undefined;
        if (!allocation) throw new ShipmentReturnError("COMPANY_STOCK_LOCATION_UNAVAILABLE");
        const allocationUpdate = database.prepare(`
          UPDATE company_variant_inventory
          SET quantity = quantity + ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
          WHERE company_id = ? AND location_id = ? AND variant_id = ?
        `).run(item.quantity, input.actorId, item.companyId, allocation.locationId, item.variantId);
        if (allocationUpdate.changes !== 1) {
          throw new ShipmentReturnError("COMPANY_STOCK_LOCATION_UNAVAILABLE");
        }
        if (tableExists(database, "company_inventory")) {
          const productAllocationUpdate = database.prepare(`
            UPDATE company_inventory
            SET quantity = quantity + ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
            WHERE company_id = ? AND location_id = ? AND product_id = ?
          `).run(item.quantity, input.actorId, item.companyId, allocation.locationId, item.productId);
          if (productAllocationUpdate.changes !== 1) {
            throw new ShipmentReturnError("COMPANY_STOCK_LOCATION_UNAVAILABLE");
          }
        }
      } else if (tableExists(database, "company_inventory") && tableExists(database, "company_locations")) {
        const allocation = database.prepare(`
          SELECT ci.location_id AS locationId
          FROM company_inventory ci
          JOIN company_locations l ON l.id = ci.location_id
            AND l.company_id = ci.company_id AND l.is_active = 1
            AND l.location_type = 'warehouse'
          WHERE ci.company_id = ? AND ci.product_id = ?
          ORDER BY l.created_at, ci.location_id LIMIT 1
        `).get(item.companyId, item.productId) as { locationId: string } | undefined;
        if (!allocation) throw new ShipmentReturnError("COMPANY_STOCK_LOCATION_UNAVAILABLE");
        const allocationUpdate = database.prepare(`
          UPDATE company_inventory
          SET quantity = quantity + ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
          WHERE company_id = ? AND location_id = ? AND product_id = ?
        `).run(item.quantity, input.actorId, item.companyId, allocation.locationId, item.productId);
        if (allocationUpdate.changes !== 1) {
          throw new ShipmentReturnError("COMPANY_STOCK_LOCATION_UNAVAILABLE");
        }
      } else {
        throw new ShipmentReturnError("COMPANY_STOCK_LOCATION_UNAVAILABLE");
      }
    }

    if (tableExists(database, "inventory_movements")) {
      database.prepare(`
        INSERT INTO inventory_movements (
          id, product_id, variant_id, actor_user_id, movement_type,
          quantity_delta, stock_before, stock_after, reference_id
        ) VALUES (?, ?, ?, ?, 'adjustment', ?, ?, ?, ?)
      `).run(
        randomUUID(),
        item.productId,
        movementVariantId,
        input.actorId,
        item.quantity,
        stockBefore,
        stockBefore + item.quantity,
        `shipment-return:${input.returnId}`,
      );
    }
  }
  return items.reduce((sum, item) => sum + item.quantity, 0);
}

export function restockInspectedShipmentReturn(
  database: Database.Database,
  input: { sessionToken: string; shipmentId: string; now?: string },
) {
  const run = database.transaction(() => {
    authorizeReturnAction(database, input);
    const access = authorizeShipmentSession(database, {
      sessionToken: input.sessionToken,
      shipmentId: input.shipmentId,
      permission: "inventory.write",
      now: input.now,
    });
    const current = database.prepare(`
      SELECT id, status FROM shipment_returns WHERE shipment_id = ?
    `).get(access.shipmentId) as { id: string; status: string } | undefined;
    if (!current) throw new ShipmentReturnError("RETURN_NOT_FOUND");
    if (current.status === "restocked") {
      throw new ShipmentReturnError("INVALID_RETURN_TRANSITION");
    }
    if (current.status !== "inspected") {
      throw new ShipmentReturnError("RETURN_INSPECTION_REQUIRED");
    }

    const restorationId = randomUUID();
    database.prepare(`
      INSERT INTO shipment_stock_restorations (id, return_id, shipment_id, restored_by, restored_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      restorationId,
      current.id,
      access.shipmentId,
      access.actorId,
      input.now ?? new Date().toISOString(),
    );
    const restoredQuantity = restoreInspectedReturnStock(database, {
      returnId: current.id,
      shipmentId: access.shipmentId,
      actorId: access.actorId,
    });
    database.prepare(`
      UPDATE shipment_returns SET status = 'restocked', restocked_at = ?, restocked_by = ?
      WHERE id = ? AND status = 'inspected'
    `).run(input.now ?? new Date().toISOString(), access.actorId, current.id);
    database.prepare(`
      UPDATE order_shipments
      SET parcel_status = 'returned', status = 'delivered',
        parcel_status_changed_at = ?, parcel_status_changed_by = ?,
        returned_at = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND parcel_status = 'delivered'
    `).run(
      input.now ?? new Date().toISOString(),
      access.actorId,
      input.now ?? new Date().toISOString(),
      access.shipmentId,
    );
    appendParcelEvent(database, {
      access,
      previousStatus: "delivered",
      nextStatus: "returned",
      note: "تم استلام المرتجع وفحصه وإعادة المخزون.",
      statusDomain: "return",
      metadata: { returnId: current.id, restoredQuantity },
    });
    const order = getOrderBuyerId(database, access.orderId);
    if (order) createNotification(database, {
      userId: order.user_id,
      type: "return",
      title: "تمت إعادة المخزون بعد الإرجاع",
      body: `تمت معالجة الإرجاع للطلب #${access.orderId.slice(0, 8)} وإعادة ${restoredQuantity} وحدة.`,
      entityType: "shipment",
      entityId: access.shipmentId,
      dedupeKey: `return:${current.id}:restocked`,
    });
    return { restoredQuantity, restorationId };
  });
  return run.immediate();
}
