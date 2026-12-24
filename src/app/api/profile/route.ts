import { db } from "@/lib/db";
import { requireUser, publicUser } from "@/lib/auth";
import { normalizeCountryCode } from "@/lib/countries";

type ProfileRow = {
  id: string;
  name: string;
  email: string;
  role: "admin" | "seller" | "customer";
  seller_status: "none" | "pending" | "approved" | "rejected";
  account_type: "platform_admin" | "customer" | "independent_seller" | "company" | "company_employee";
  country_code: string | null;
  city: string;
  address: string;
  prioritize_local: number;
  inventory_country_code: string | null;
  inventory_city: string;
  inventory_address: string;
  inventory_verified: number;
  shipping_country_codes: string;
  shipping_verified: number;
};

const profileQuery = `
  SELECT id, name, email, role, seller_status, account_type,
    country_code, city, address, prioritize_local,
    inventory_country_code, inventory_city, inventory_address, inventory_verified,
    shipping_country_codes, shipping_verified
  FROM users WHERE id = ?
`;

export async function GET() {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  if (guard.user.accountType === "company" || guard.user.accountType === "company_employee") {
    return Response.json({ error: "تدار إعدادات حساب الشركة من لوحة الشركة." }, { status: 403 });
  }
  const profile = db.prepare(profileQuery).get(guard.user.id) as ProfileRow | undefined;
  if (!profile) return Response.json({ error: "الحساب غير موجود." }, { status: 404 });
  return Response.json({ user: publicUser(profile) });
}

export async function PATCH(request: Request) {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  if (guard.user.accountType === "company" || guard.user.accountType === "company_employee") {
    return Response.json({ error: "تدار إعدادات حساب الشركة من لوحة الشركة." }, { status: 403 });
  }

  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ error: "بيانات الملف الشخصي غير صالحة." }, { status: 400 });
  }
  const values = body as Record<string, unknown>;
  const current = db.prepare(profileQuery).get(guard.user.id) as ProfileRow | undefined;
  if (!current) return Response.json({ error: "الحساب غير موجود." }, { status: 404 });

  const countryCode = values.countryCode === undefined
    ? current.country_code
    : values.countryCode === "" || values.countryCode === null
      ? null
      : normalizeCountryCode(values.countryCode);
  const city = values.city === undefined ? current.city : values.city;
  const address = values.address === undefined ? current.address : values.address;
  const prioritizeLocal = values.prioritizeLocal === undefined
    ? current.prioritize_local === 1
    : values.prioritizeLocal;

  if (
    (values.countryCode !== undefined && values.countryCode !== null && values.countryCode !== "" && countryCode === null) ||
    typeof city !== "string" || city.trim().length > 120 ||
    typeof address !== "string" || address.trim().length > 300 ||
    typeof prioritizeLocal !== "boolean"
  ) {
    return Response.json({ error: "تحقق من البلد والمدينة والعنوان وتفضيل المنتجات المحلية." }, { status: 400 });
  }

  let inventoryCountryCode = current.inventory_country_code;
  let inventoryCity = current.inventory_city;
  let inventoryAddress = current.inventory_address;
  let shippingCountryCodes = JSON.parse(current.shipping_country_codes) as string[];
  const sellerFieldsProvided = [
    "inventoryCountryCode",
    "inventoryCity",
    "inventoryAddress",
    "shippingCountryCodes",
  ].some((field) => Object.prototype.hasOwnProperty.call(values, field));
  if (sellerFieldsProvided && guard.user.role !== "seller") {
    return Response.json({ error: "حقول المخزون والشحن مخصصة لحسابات البائعين." }, { status: 403 });
  }

  if (sellerFieldsProvided) {
    const rawInventoryCountry = values.inventoryCountryCode;
    inventoryCountryCode = rawInventoryCountry === undefined
      ? current.inventory_country_code
      : rawInventoryCountry === "" || rawInventoryCountry === null
        ? null
        : normalizeCountryCode(rawInventoryCountry);
    inventoryCity = values.inventoryCity === undefined ? current.inventory_city : values.inventoryCity as string;
    inventoryAddress = values.inventoryAddress === undefined ? current.inventory_address : values.inventoryAddress as string;
    const rawShippingCountries = values.shippingCountryCodes;
    if (rawShippingCountries !== undefined) {
      if (
        !Array.isArray(rawShippingCountries) ||
        rawShippingCountries.length > 50 ||
        rawShippingCountries.some((code) => typeof code !== "string" || normalizeCountryCode(code) !== code.toUpperCase())
      ) {
        return Response.json({ error: "قائمة بلدان الشحن غير صالحة." }, { status: 400 });
      }
      shippingCountryCodes = [...new Set(rawShippingCountries.map((code) => (code as string).toUpperCase()))];
    }

    if (
      (rawInventoryCountry !== undefined && rawInventoryCountry !== null && rawInventoryCountry !== "" && inventoryCountryCode === null) ||
      typeof inventoryCity !== "string" || inventoryCity.trim().length > 120 ||
      typeof inventoryAddress !== "string" || inventoryAddress.trim().length > 300
    ) {
      return Response.json({ error: "تحقق من بلد المخزون والمدينة والعنوان." }, { status: 400 });
    }
  }

  const warehouseChanged =
    inventoryCountryCode !== current.inventory_country_code ||
    inventoryCity.trim() !== current.inventory_city ||
    inventoryAddress.trim() !== current.inventory_address;
  const shippingChanged = JSON.stringify(shippingCountryCodes) !== current.shipping_country_codes;
  const inventoryVerified = warehouseChanged ? 0 : current.inventory_verified;
  const shippingVerified = shippingChanged ? 0 : current.shipping_verified;
  const normalizedCity = city.trim();
  const normalizedAddress = address.trim();
  const normalizedInventoryCity = inventoryCity.trim();
  const normalizedInventoryAddress = inventoryAddress.trim();

  const update = db.transaction(() => {
    db.prepare(`
      UPDATE users SET
        country_code = ?, city = ?, address = ?, prioritize_local = ?,
        inventory_country_code = ?, inventory_city = ?, inventory_address = ?,
        inventory_verified = ?, shipping_country_codes = ?, shipping_verified = ?
      WHERE id = ?
    `).run(
      countryCode,
      normalizedCity,
      normalizedAddress,
      prioritizeLocal ? 1 : 0,
      inventoryCountryCode,
      normalizedInventoryCity,
      normalizedInventoryAddress,
      inventoryVerified,
      JSON.stringify(shippingCountryCodes),
      shippingVerified,
      guard.user!.id,
    );
    if (guard.user!.role === "seller" && warehouseChanged) {
      db.prepare(`
        UPDATE products
        SET stock_country_code = ?, stock_city = ?, stock_location_verified = 0
        WHERE seller_id = ? AND company_id IS NULL
      `).run(inventoryCountryCode, normalizedInventoryCity, guard.user!.id);
    }
    if (guard.user!.role === "seller" && shippingChanged) {
      db.prepare(`
        UPDATE products
        SET shipping_country_codes = ?, shipping_verified = 0
        WHERE seller_id = ? AND company_id IS NULL
      `).run(JSON.stringify(shippingCountryCodes), guard.user!.id);
    }
  });
  update.immediate();

  const updated = db.prepare(profileQuery).get(guard.user.id) as ProfileRow;
  return Response.json({ user: publicUser(updated) });
}
