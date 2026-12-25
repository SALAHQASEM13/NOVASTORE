import { db, type SellerStatus, type UserRole } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { isCountryCode } from "@/lib/countries";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  const guard = await requireUser(["admin"]);
  if (!guard.user) return guard.response;
  const { id } = await context.params;
  const body: unknown = await request.json().catch(() => null);
  const values = body && typeof body === "object"
    ? body as {
      role?: unknown;
      sellerStatus?: unknown;
      active?: unknown;
      inventoryVerified?: unknown;
      shippingVerified?: unknown;
    }
    : {};
  const current = db.prepare(`
    SELECT id, role, seller_status, is_active, inventory_country_code, inventory_city,
      inventory_address, inventory_verified, shipping_country_codes, shipping_verified
    FROM users WHERE id = ?
  `).get(id) as
    | {
      id: string;
      role: UserRole;
      seller_status: SellerStatus;
      is_active: number;
      inventory_country_code: string | null;
      inventory_city: string;
      inventory_address: string;
      inventory_verified: number;
      shipping_country_codes: string;
      shipping_verified: number;
    }
    | undefined;
  if (!current) return Response.json({ error: "الحساب غير موجود." }, { status: 404 });

  const role = values.role;
  const sellerStatus = values.sellerStatus;
  const active = values.active;
  const inventoryVerified = values.inventoryVerified;
  const shippingVerified = values.shippingVerified;
  if (
    (role !== undefined && role !== "admin" && role !== "seller" && role !== "customer") ||
    (sellerStatus !== undefined && sellerStatus !== "none" && sellerStatus !== "pending" && sellerStatus !== "approved" && sellerStatus !== "rejected") ||
    (active !== undefined && typeof active !== "boolean") ||
    (inventoryVerified !== undefined && typeof inventoryVerified !== "boolean") ||
    (shippingVerified !== undefined && typeof shippingVerified !== "boolean")
  ) {
    return Response.json({ error: "بيانات صلاحيات الحساب غير صالحة." }, { status: 400 });
  }

  const finalRole = (role ?? current.role) as UserRole;
  const roleChanged = role !== undefined && role !== current.role;
  const defaultSellerStatus = finalRole !== "seller"
    ? "none"
    : roleChanged
      ? "pending"
      : current.seller_status;
  const finalSellerStatus = (sellerStatus ?? defaultSellerStatus) as SellerStatus;
  const finalActive = active ?? current.is_active === 1;
  if (finalRole !== "seller" && (inventoryVerified === true || shippingVerified === true)) {
    return Response.json({ error: "توثيق المخزون والشحن متاح لحسابات البائعين فقط." }, { status: 400 });
  }
  if (
    inventoryVerified === true &&
    (!isCountryCode(current.inventory_country_code) || !current.inventory_city.trim() || !current.inventory_address.trim())
  ) {
    return Response.json({ error: "أكمل بلد المخزون والمدينة والعنوان قبل التوثيق." }, { status: 409 });
  }
  const configuredShippingCountries = JSON.parse(current.shipping_country_codes) as unknown;
  if (shippingVerified === true && (!Array.isArray(configuredShippingCountries) || configuredShippingCountries.length === 0)) {
    return Response.json({ error: "حدد بلدان الشحن قبل توثيق نطاق الشحن." }, { status: 409 });
  }
  const finalInventoryVerified = finalRole === "seller"
    ? (inventoryVerified ?? current.inventory_verified === 1)
    : false;
  const finalShippingVerified = finalRole === "seller"
    ? (shippingVerified ?? current.shipping_verified === 1)
    : false;
  if (current.role === "admin" && (finalRole !== "admin" || !finalActive)) {
    const adminCount = (db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND is_active = 1").get() as { count: number }).count;
    if (adminCount <= 1) return Response.json({ error: "لا يمكن تعطيل أو خفض صلاحية آخر مدير." }, { status: 409 });
  }
  const update = db.transaction(() => {
    db.prepare(`
      UPDATE users SET role = ?, seller_status = ?, is_active = ?,
        inventory_verified = ?, shipping_verified = ?
      WHERE id = ?
    `).run(
      finalRole,
      finalSellerStatus,
      finalActive ? 1 : 0,
      finalInventoryVerified ? 1 : 0,
      finalShippingVerified ? 1 : 0,
      id,
    );
    if (current.role === "seller" && finalRole !== "seller") {
      db.prepare(`
        UPDATE products SET stock_location_verified = 0, shipping_verified = 0
        WHERE seller_id = ? AND company_id IS NULL
      `).run(id);
    } else if (finalRole === "seller" && inventoryVerified !== undefined) {
      db.prepare(`
        UPDATE products
        SET stock_country_code = ?, stock_city = ?, stock_location_verified = ?
        WHERE seller_id = ? AND company_id IS NULL
      `).run(
        current.inventory_country_code,
        current.inventory_city,
        finalInventoryVerified ? 1 : 0,
        id,
      );
    }
    if (finalRole === "seller" && shippingVerified !== undefined) {
      db.prepare(`
        UPDATE products SET shipping_country_codes = ?, shipping_verified = ?
        WHERE seller_id = ? AND company_id IS NULL
      `).run(current.shipping_country_codes, finalShippingVerified ? 1 : 0, id);
    }
    if (!finalActive) db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
  });
  update.immediate();
  return Response.json({ ok: true });
}
