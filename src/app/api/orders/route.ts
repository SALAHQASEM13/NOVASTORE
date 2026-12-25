import { randomUUID } from "node:crypto";
import { db, productVariantsEnabled, type ProductRecord } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { syncCompanyProductLocations, writeAuditLog } from "@/lib/company";
import {
  buildOrderShipmentPlans,
  orderTrackingSchemaEnabled,
  OrderShippingError,
  orderShipmentVendorKey,
  persistOrderShipmentPlans,
  type OrderShippingZone,
} from "@/lib/order-shipping";
import { reserveVariantStock, restoreVariantSaleIdempotent } from "@/lib/product-variants";
import {
  cancelCustomerOrder,
  CustomerCancellationError,
} from "@/lib/order-cancellation";
import { createNotification } from "@/lib/notifications";

type OrderItem = {
  id: string;
  product_id: string | null;
  seller_id: string | null;
  product_name: string;
  quantity: number;
  unit_price: number;
  size: string;
  variant_id: string | null;
  variant_sku: string;
  options_json: string;
};
type CheckoutProduct = ProductRecord & { company_id?: string | null };

function getShipmentShippingConfiguration(entries: Array<{
  product: CheckoutProduct;
}>) {
  const zonesByVendor = new Map<string, OrderShippingZone[]>();
  const vendorNames = new Map<string, string>();
  const storeTablesExist = Boolean(db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='seller_store_profiles'",
  ).get()) && Boolean(db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='store_shipping_zones'",
  ).get());

  for (const { product } of entries) {
    const vendorType = product.company_id ? "company" : product.seller_id ? "seller" : "platform";
    const vendorId = vendorType === "company" ? product.company_id! : vendorType === "seller" ? product.seller_id! : null;
    const vendorKey = orderShipmentVendorKey(vendorType, vendorId);
    if (zonesByVendor.has(vendorKey)) continue;

    let profile: { id: string; storeName: string } | undefined;
    if (storeTablesExist && vendorType === "company") {
      profile = db.prepare(`
        SELECT id, store_name AS storeName FROM seller_store_profiles WHERE company_id=?
      `).get(vendorId) as { id: string; storeName: string } | undefined;
    } else if (storeTablesExist && vendorType === "seller") {
      profile = db.prepare(`
        SELECT id, store_name AS storeName
        FROM seller_store_profiles WHERE owner_user_id=? AND company_id IS NULL
      `).get(vendorId) as { id: string; storeName: string } | undefined;
    }

    vendorNames.set(vendorKey, profile?.storeName.trim() || product.seller_name || "NOVA STORE");
    const zones = profile
      ? db.prepare(`
        SELECT id, country_code AS countryCode, city, excluded,
          shipping_fee AS shippingFee, free_shipping_min AS freeShippingMin,
          minimum_order AS minimumOrder, is_active AS active
        FROM store_shipping_zones WHERE store_profile_id=? AND is_active=1
      `).all(profile.id) as Array<{
        id: string;
        countryCode: string;
        city: string;
        excluded: number;
        shippingFee: number;
        freeShippingMin: number | null;
        minimumOrder: number;
        active: number;
      }>
      : [];
    zonesByVendor.set(vendorKey, zones.map((zone) => ({
      ...zone,
      excluded: zone.excluded === 1,
      active: zone.active === 1,
    })));
  }

  return { zonesByVendor, vendorNames };
}

function getOrders(userId: string, role: string) {
  const orders = role === "admin"
    ? db.prepare(`
        SELECT o.id, o.user_id, u.name AS customer_name, o.customer_phone, o.shipping_address,
          o.shipping_country_code, o.shipping_city, o.total, o.status, o.created_at
        FROM orders o JOIN users u ON u.id = o.user_id ORDER BY o.created_at DESC
      `).all()
    : role === "seller"
      ? db.prepare(`
          SELECT o.id, o.user_id, u.name AS customer_name, SUM(i.unit_price * i.quantity) AS total, o.status, o.created_at
          FROM orders o JOIN users u ON u.id = o.user_id
          JOIN order_items i ON i.order_id = o.id
          WHERE i.seller_id = ? GROUP BY o.id ORDER BY o.created_at DESC
        `).all(userId)
      : db.prepare(`
          SELECT o.id, o.user_id, u.name AS customer_name, o.total, o.status, o.created_at
          FROM orders o JOIN users u ON u.id = o.user_id
          WHERE o.user_id = ? ORDER BY o.created_at DESC
        `).all(userId);
  const itemsStatement = db.prepare("SELECT * FROM order_items WHERE order_id = ?");

  return orders.map((order) => {
    const record = order as {
      id: string;
      user_id: string;
      customer_name: string;
      customer_phone?: string;
      shipping_address?: string;
      shipping_country_code?: string;
      shipping_city?: string;
      total: number;
      status: string;
      created_at: string;
    };
    const orderItems = (itemsStatement.all(record.id) as OrderItem[])
      .filter((item) => role !== "seller" || item.seller_id === userId)
      .map((item) => ({
        id: item.id,
        productId: item.product_id,
        productName: item.product_name,
        quantity: item.quantity,
        unitPrice: item.unit_price,
        size: item.size || "",
        variantId: item.variant_id ?? null,
        sku: item.variant_sku ?? "",
        options: JSON.parse(item.options_json || "{}") as Record<string, string>,
      }));
    return {
      id: record.id,
      userId: record.user_id,
      customerName: record.customer_name,
      ...(role === "admin" ? {
        customerPhone: record.customer_phone,
        shippingAddress: record.shipping_address,
        shippingCountryCode: record.shipping_country_code,
        shippingCity: record.shipping_city,
      } : {}),
      total: record.total,
      status: record.status,
      createdAt: record.created_at,
      items: orderItems,
    };
  });
}

export async function GET() {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  if (guard.user.accountType === "company") {
    return Response.json({ error: "استخدم لوحة الشركة لعرض طلبات شركتك." }, { status: 403 });
  }
  return Response.json({ orders: getOrders(guard.user.id, guard.user.role) });
}

export async function POST(request: Request) {
  const guard = await requireUser(["customer"]);
  if (!guard.user) return guard.response;
  const body: unknown = await request.json().catch(() => null);
  const checkout = body && typeof body === "object"
    ? body as { items?: unknown; phone?: unknown; address?: unknown; city?: unknown; addressId?: unknown }
    : {};
  const items = checkout.items;
  let phone = typeof checkout.phone === "string" ? checkout.phone.trim() : "";
  let address = typeof checkout.address === "string" ? checkout.address.trim() : "";
  let city = typeof checkout.city === "string" ? checkout.city.trim() : guard.user.city;
  let addressSnapshot: Record<string, string> | null = null;
  if (typeof checkout.addressId === "string") {
    const savedTable = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='saved_addresses'",
    ).get();
    if (savedTable) {
      const saved = db.prepare(`
        SELECT country_code AS countryCode,city,region,street,details,phone
        FROM saved_addresses WHERE id=? AND user_id=?
      `).get(checkout.addressId, guard.user.id) as
        | { countryCode: string; city: string; region: string; street: string; details: string; phone: string }
        | undefined;
      if (!saved) return Response.json({ error: "العنوان المحفوظ غير موجود." }, { status: 404 });
      city = saved.city;
      address = [saved.region, saved.street, saved.details].filter(Boolean).join("، ");
      phone = saved.phone;
      addressSnapshot = {
        countryCode: saved.countryCode,
        city: saved.city,
        region: saved.region,
        street: saved.street,
        details: saved.details,
        phone: saved.phone,
      };
    }
  }
  if (
    phone.length < 6 ||
    phone.length > 30 ||
    address.length < 5 ||
    address.length > 300 ||
    city.length > 120 ||
    !Array.isArray(items) ||
    items.length === 0 ||
    items.length > 50 ||
    items.some((item) =>
      !item ||
      typeof item !== "object" ||
      typeof (item as { productId?: unknown }).productId !== "string" ||
      !Number.isInteger((item as { quantity?: unknown }).quantity) ||
      (item as { quantity: number }).quantity < 1 ||
      (item as { quantity: number }).quantity > 99 ||
      ((item as { size?: unknown }).size !== undefined && typeof (item as { size?: unknown }).size !== "string") ||
      (typeof (item as { size?: unknown }).size === "string" && (item as { size: string }).size.length > 40) ||
      ((item as { variantId?: unknown }).variantId !== undefined &&
        (typeof (item as { variantId?: unknown }).variantId !== "string" || (item as { variantId: string }).variantId.length > 100)) ||
      ((item as { options?: unknown }).options !== undefined && (
        !item.options || typeof item.options !== "object" || Array.isArray(item.options) ||
        Object.entries(item.options as Record<string, unknown>).length > 10 ||
        Object.entries(item.options as Record<string, unknown>).some(([key, value]) =>
          !key.trim() || key.length > 40 || typeof value !== "string" || value.length > 80)
      ))
    )
  ) {
    return Response.json({ error: "السلة فارغة أو تحتوي على بيانات غير صالحة." }, { status: 400 });
  }

  const orderId = randomUUID();
  try {
    const createOrder = db.transaction(() => {
      let total = 0;
      const entries: Array<{
        product: ProductRecord;
        quantity: number;
        unitPrice: number;
        size: string;
        variantId: string;
        sku: string;
        optionsJson: string;
        orderItemId: string;
      }> = [];
      for (const item of items as Array<{
        productId: string; quantity: number; size?: string; variantId?: string; options?: Record<string, string>;
      }>) {
        const product = db.prepare(`
          SELECT * FROM products
          WHERE id = ? AND id NOT LIKE 'seed-%' AND status = 'published'
            AND (
              seller_id IS NULL OR seller_id IN (
                SELECT id FROM users
                WHERE is_active = 1 AND (role != 'seller' OR seller_status = 'approved')
              )
            )
            AND (company_id IS NULL OR company_id IN (
              SELECT id FROM companies WHERE verification_status = 'verified' AND is_active = 1
            ))
        `).get(item.productId) as CheckoutProduct | undefined;
        if (!product) throw new Error("PRODUCT_UNAVAILABLE");
        const activeVariants = productVariantsEnabled ? db.prepare(`
          SELECT id, sku, options_json, price_override, stock
          FROM product_variants WHERE product_id = ? AND active = 1
        `).all(product.id) as Array<{
          id: string; sku: string; options_json: string; price_override: number | null; stock: number;
        }> : [{
          id: `legacy:${product.id}`, sku: `LEGACY-${product.id}`, options_json: "{}",
          price_override: null, stock: product.stock,
        }];
        const requestedOptions = item.options ?? (item.size ? { size: item.size } : {});
        if (item.size !== undefined && requestedOptions.size !== item.size) throw new Error("INVALID_VARIANT");
        const variant = item.variantId
          ? activeVariants.find((entry) => entry.id === item.variantId)
          : activeVariants.length === 1 ? activeVariants[0] : undefined;
        if (!variant) throw new Error("INVALID_VARIANT");
        const variantOptions = JSON.parse(variant.options_json) as Record<string, string>;
        const canonical = (options: Record<string, string>) => JSON.stringify(
          Object.fromEntries(Object.entries(options).sort(([left], [right]) => left.localeCompare(right))),
        );
        const legacyOptions = Object.keys(variantOptions).length === 0;
        if (!legacyOptions && canonical(variantOptions) !== canonical(requestedOptions)) {
          throw new Error("INVALID_VARIANT");
        }
        const selectedSize = requestedOptions.size ?? "";
        const availableSizes = JSON.parse(product.sizes) as string[];
        const availableColors = JSON.parse(product.colors) as string[];
        const requiresLegacySize = legacyOptions && ["ملابس", "أحذية"].includes(product.category) && availableSizes.length > 0;
        if (legacyOptions) {
          if (requiresLegacySize && !selectedSize) {
            throw new Error("INVALID_VARIANT");
          }
          if ((requiresLegacySize && !availableSizes.includes(selectedSize)) ||
            (selectedSize !== "" && !requiresLegacySize) ||
            (!!requestedOptions.color && !availableColors.includes(requestedOptions.color)) ||
            Object.keys(requestedOptions).some((key) => !["size", "color"].includes(key))) {
            throw new Error("INVALID_VARIANT");
          }
        }
        const basePrice = variant.price_override ?? product.price;
        const unitPrice = Math.round(basePrice * (1 - product.discount / 100) * 100) / 100;
        entries.push({
          product,
          quantity: item.quantity,
          unitPrice,
          size: selectedSize,
          variantId: variant.id,
          sku: variant.sku,
          optionsJson: canonical(legacyOptions ? requestedOptions : variantOptions),
          orderItemId: randomUUID(),
        });
        total += unitPrice * item.quantity;
      }

      const trackingEnabled = orderTrackingSchemaEnabled(db);
      const shipmentPlans = trackingEnabled
        ? (() => {
          const { zonesByVendor, vendorNames } = getShipmentShippingConfiguration(entries);
          return buildOrderShipmentPlans({
            items: entries.map((entry) => {
              const vendorType = entry.product.company_id ? "company" : entry.product.seller_id ? "seller" : "platform";
              const vendorId = vendorType === "company"
                ? entry.product.company_id!
                : vendorType === "seller" ? entry.product.seller_id! : null;
              const vendorKey = orderShipmentVendorKey(vendorType, vendorId);
              return {
                orderItemId: entry.orderItemId,
                sellerId: entry.product.seller_id,
                companyId: entry.product.company_id ?? null,
                vendorName: vendorNames.get(vendorKey) ?? entry.product.seller_name,
                quantity: entry.quantity,
                unitPrice: entry.unitPrice,
              };
            }),
            zonesByVendor,
            countryCode: guard.user.countryCode ?? "",
            city,
            orderSubtotal: Math.round(total * 100) / 100,
          });
        })()
        : [];

      const orderColumns = new Set(
        (db.prepare("PRAGMA table_info(orders)").all() as Array<{ name: string }>)
          .map((column) => column.name),
      );
      const orderInsertColumns = [
        "id", "user_id", "customer_phone", "shipping_address",
        "shipping_country_code", "shipping_city", "total",
      ];
      const orderInsertValues: Array<string | number | null> = [
        orderId,
        guard.user.id,
        phone,
        address,
        addressSnapshot?.countryCode ?? guard.user.countryCode ?? "",
        city,
        Math.round(total * 100) / 100,
      ];
      if (orderColumns.has("shipping_address_snapshot_json")) {
        orderInsertColumns.push("shipping_address_snapshot_json");
        orderInsertValues.push(addressSnapshot ? JSON.stringify(addressSnapshot) : null);
      }
      if (orderColumns.has("payment_method")) {
        orderInsertColumns.push("payment_method");
        orderInsertValues.push("COD");
      }
      db.prepare(`
        INSERT INTO orders (${orderInsertColumns.join(",")})
        VALUES (${orderInsertColumns.map(() => "?").join(",")})
      `).run(...orderInsertValues);
      const companyOrders = new Map<string, number>();
      for (const entry of entries) {
        if (productVariantsEnabled) {
          reserveVariantStock(db, {
            productId: entry.product.id,
            variantId: entry.variantId,
            quantity: entry.quantity,
            actorId: guard.user.id,
            referenceId: orderId,
          });
        } else {
          const result = db.prepare("UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?")
            .run(entry.quantity, entry.product.id, entry.quantity);
          if (result.changes !== 1) throw new Error("INSUFFICIENT_STOCK");
        }
        if (entry.product.company_id) {
          const allocation = productVariantsEnabled
            ? db.prepare(`
              SELECT cvi.location_id, cvi.quantity FROM company_variant_inventory cvi
              JOIN company_locations l ON l.id = cvi.location_id AND l.company_id = cvi.company_id
              WHERE cvi.company_id = ? AND cvi.product_id = ? AND cvi.variant_id = ?
                AND cvi.quantity > 0 AND l.is_active = 1 AND l.location_type = 'warehouse'
              ORDER BY cvi.location_id
            `).all(entry.product.company_id, entry.product.id, entry.variantId) as Array<{ location_id: string; quantity: number }>
            : db.prepare(`
              SELECT location_id, quantity FROM company_inventory
              WHERE company_id = ? AND product_id = ? AND quantity > 0
              ORDER BY location_id
            `).all(entry.product.company_id, entry.product.id) as Array<{ location_id: string; quantity: number }>;
          if (allocation.length === 0 && productVariantsEnabled) {
            throw new Error("INSUFFICIENT_STOCK");
          }
          if (allocation.length > 0) {
            let remaining = entry.quantity;
            for (const row of allocation) {
              const quantity = Math.min(row.quantity, remaining);
              const variantAllocation = productVariantsEnabled
                ? db.prepare(`
                  UPDATE company_variant_inventory SET quantity = quantity - ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
                  WHERE company_id = ? AND product_id = ? AND variant_id = ? AND location_id = ? AND quantity >= ?
                `).run(quantity, guard.user.id, entry.product.company_id, entry.product.id, entry.variantId, row.location_id, quantity)
                : { changes: 1 };
              if (!productVariantsEnabled) {
                const productAllocation = db.prepare(`
                  UPDATE company_inventory SET quantity = quantity - ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
                  WHERE company_id = ? AND product_id = ? AND location_id = ? AND quantity >= ?
                `).run(quantity, guard.user.id, entry.product.company_id, entry.product.id, row.location_id, quantity);
                if (productAllocation.changes !== 1) {
                  throw new Error("INSUFFICIENT_STOCK");
                }
              }
              if (variantAllocation.changes !== 1) {
                throw new Error("INSUFFICIENT_STOCK");
              }
              writeAuditLog({
                companyId: entry.product.company_id,
                actorId: guard.user!.id,
                actorRole: "customer",
                action: "inventory.sale.decremented",
                entityType: "inventory",
                entityId: `${row.location_id}:${entry.product.id}`,
                changes: { from: row.quantity, to: row.quantity - quantity, orderId },
              });
              remaining -= quantity;
              if (remaining === 0) break;
            }
            if (remaining > 0) throw new Error("INSUFFICIENT_STOCK");
          }
          companyOrders.set(entry.product.company_id, (companyOrders.get(entry.product.company_id) ?? 0) + 1);
        }
        if (productVariantsEnabled) {
          db.prepare(`
          INSERT INTO order_items (
            id, order_id, product_id, seller_id, product_name, quantity, unit_price, size,
            variant_id, variant_sku, options_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            entry.orderItemId, orderId, entry.product.id, entry.product.seller_id, entry.product.name,
            entry.quantity, entry.unitPrice, entry.size, entry.variantId, entry.sku, entry.optionsJson,
          );
        } else {
          db.prepare(`
            INSERT INTO order_items (id, order_id, product_id, seller_id, product_name, quantity, unit_price, size)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            entry.orderItemId, orderId, entry.product.id, entry.product.seller_id, entry.product.name,
            entry.quantity, entry.unitPrice, entry.size,
          );
        }
      }
      if (trackingEnabled) {
        persistOrderShipmentPlans(db, {
          orderId,
          actorId: guard.user.id,
          plans: shipmentPlans,
        });
      }
      for (const companyId of companyOrders.keys()) {
        syncCompanyProductLocations(companyId);
        db.prepare("INSERT INTO company_orders (company_id, order_id) VALUES (?, ?)")
          .run(companyId, orderId);
        writeAuditLog({
          companyId,
          actorId: guard.user.id,
          actorRole: "customer",
          action: "order.created",
          entityType: "order",
          entityId: orderId,
        });
      }
      createNotification(db, {
        userId: guard.user!.id,
        type: "order",
        title: "تم تأكيد طلبك",
        body: `رقم الطلب #${orderId.slice(0, 8)} محفوظ، وسيتم تجهيز مكوناته.`,
        entityType: "order",
        entityId: orderId,
        dedupeKey: `order:${orderId}:created`,
      });
    });
    createOrder.immediate();
  } catch (error) {
    if (error instanceof Error && error.message === "INSUFFICIENT_STOCK") {
      return Response.json({ error: "الكمية المطلوبة غير متوفرة حالياً." }, { status: 409 });
    }
    if (error instanceof Error && error.message === "PRODUCT_UNAVAILABLE") {
      return Response.json({ error: "أحد المنتجات لم يعد متاحاً." }, { status: 409 });
    }
    if (error instanceof Error && error.message === "INVALID_SIZE") {
      return Response.json({ error: "اختر مقاساً متاحاً لهذا المنتج." }, { status: 400 });
    }
    if (error instanceof Error && error.message === "INVALID_VARIANT") {
      return Response.json({ error: "تركيبة خيارات المنتج غير متاحة." }, { status: 400 });
    }
    if (error instanceof OrderShippingError && error.code === "DESTINATION_EXCLUDED") {
      return Response.json({ error: "أحد البائعين لا يشحن إلى منطقة التوصيل المحددة." }, { status: 409 });
    }
    if (error instanceof OrderShippingError && error.code === "MINIMUM_ORDER_NOT_MET") {
      return Response.json({ error: "قيمة منتجات أحد البائعين أقل من الحد الأدنى للشحن." }, { status: 409 });
    }
    throw error;
  }
  return Response.json({ orderId }, { status: 201 });
}

export async function PATCH(request: Request) {
  const guard = await requireUser(["admin", "seller", "customer"]);
  if (!guard.user) return guard.response;
  if (guard.user.accountType === "company" || guard.user.accountType === "company_employee") {
    return Response.json({ error: "تدار حالات طلبات الشركة من لوحة الشركة." }, { status: 403 });
  }
  const body: unknown = await request.json().catch(() => null);
  const { orderId, status } = body && typeof body === "object"
    ? body as { orderId?: unknown; status?: unknown }
    : {};
  const allowed = guard.user.role === "admin"
    ? ["new", "processing", "shipped", "complete", "cancelled"]
    : guard.user.role === "customer"
      ? ["cancelled"]
      : ["new", "processing", "shipped", "complete"];
  if (typeof orderId !== "string" || typeof status !== "string" || !allowed.includes(status)) {
    return Response.json({ error: "حالة الطلب غير صالحة." }, { status: 400 });
  }

  const order = db.prepare(`
    SELECT id, user_id, status
    FROM orders
    WHERE id = ?
  `).get(orderId) as { id: string; user_id: string; status: string } | undefined;
  if (!order) return Response.json({ error: "الطلب غير موجود." }, { status: 404 });
  if (guard.user.role === "customer") {
    if (order.user_id !== guard.user.id) {
      return Response.json({ error: "لا يمكنك تعديل طلب مستخدم آخر." }, { status: 403 });
    }
    if (!["new", "processing"].includes(order.status)) {
      return Response.json({ error: "لا يمكن إلغاء هذا الطلب في حالته الحالية." }, { status: 409 });
    }
  }
  if (guard.user.role === "seller") {
    const ownItem = db.prepare("SELECT 1 FROM order_items WHERE order_id = ? AND seller_id = ?")
      .get(orderId, guard.user.id);
    if (!ownItem) return Response.json({ error: "هذا الطلب لا يتضمن منتجاتك." }, { status: 403 });
  }
  if (guard.user.role === "customer") {
    try {
      cancelCustomerOrder(db, {
        orderId,
        buyerId: guard.user.id,
        actorId: guard.user.id,
      });
    } catch (error) {
      if (error instanceof CustomerCancellationError) {
        const status = error.code === "ORDER_NOT_OWNER" ? 403
          : error.code === "ORDER_CANNOT_CANCEL" ? 409 : 404;
        const messages: Record<string, string> = {
          ORDER_NOT_FOUND: "الطلب غير موجود.",
          ORDER_NOT_OWNER: "لا يمكنك تعديل طلب مستخدم آخر.",
          ORDER_CANNOT_CANCEL: "لا يمكن إلغاء هذا الطلب في حالته الحالية.",
        };
        return Response.json({ error: messages[error.code] }, { status });
      }
      throw error;
    }
  } else {
    db.transaction(() => {
      db.prepare("UPDATE orders SET status = ? WHERE id = ?").run(status, orderId);
      if (status === "cancelled") {
        restoreVariantSaleIdempotent(db, { orderId, actorId: guard.user!.id });
      }
    }).immediate();
  }
  return Response.json({ ok: true });
}
