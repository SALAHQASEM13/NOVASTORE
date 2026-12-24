import { db } from "@/lib/db";
import { requireCompanyPermission, syncCompanyProductLocations, writeAuditLog } from "@/lib/company";
import { normalizeCountryCode } from "@/lib/countries";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  const guard = await requireCompanyPermission("locations.manage");
  if (!guard.user || !guard.company) return guard.response;
  const { id } = await context.params;
  const body: unknown = await request.json().catch(() => null);
  const values = body && typeof body === "object"
    ? body as { name?: unknown; address?: unknown; city?: unknown; countryCode?: unknown; active?: unknown }
    : {};
  const countryCode = values.countryCode === undefined || values.countryCode === null || values.countryCode === ""
    ? ""
    : normalizeCountryCode(values.countryCode);
  if (
    (values.name !== undefined && (typeof values.name !== "string" || values.name.trim().length < 2 || values.name.length > 120)) ||
    (values.address !== undefined && (typeof values.address !== "string" || values.address.length > 300)) ||
    (values.city !== undefined && (typeof values.city !== "string" || values.city.trim().length > 120)) ||
    (values.countryCode !== undefined && values.countryCode !== null && values.countryCode !== "" && !countryCode) ||
    (values.active !== undefined && typeof values.active !== "boolean") ||
    Object.keys(values).length === 0
  ) {
    return Response.json({ error: "التعديل غير صالح." }, { status: 400 });
  }
  const existing = db.prepare(`
    SELECT id, country_code, city, address FROM company_locations WHERE id = ? AND company_id = ?
  `).get(id, guard.company.id) as { id: string; country_code: string; city: string; address: string } | undefined;
  if (!existing) return Response.json({ error: "الموقع غير موجود في شركتك." }, { status: 404 });
  if (values.active === false) {
    const remaining = db.prepare(`
      SELECT COALESCE(SUM(quantity), 0) AS quantity
      FROM company_inventory WHERE company_id = ? AND location_id = ?
    `).get(guard.company.id, id) as { quantity: number };
    if (remaining.quantity > 0) {
      return Response.json({ error: "انقل المخزون إلى مستودع آخر قبل إيقاف هذا المستودع." }, { status: 409 });
    }
  }
  const locationChanged =
    (values.countryCode !== undefined && (countryCode ?? "") !== existing.country_code) ||
    (typeof values.city === "string" && values.city.trim() !== existing.city) ||
    (typeof values.address === "string" && values.address.trim() !== existing.address);
  db.prepare(`
    UPDATE company_locations SET
      name = COALESCE(?, name), address = COALESCE(?, address),
      country_code = COALESCE(?, country_code), city = COALESCE(?, city),
      location_verified = CASE WHEN ? = 1 THEN 0 ELSE location_verified END,
      is_active = COALESCE(?, is_active), updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND company_id = ?
  `).run(
    typeof values.name === "string" ? values.name.trim() : null,
    typeof values.address === "string" ? values.address.trim() : null,
    values.countryCode === undefined ? null : countryCode ?? "",
    typeof values.city === "string" ? values.city.trim() : null,
    locationChanged ? 1 : 0,
    typeof values.active === "boolean" ? (values.active ? 1 : 0) : null,
    id,
    guard.company.id,
  );
  syncCompanyProductLocations(guard.company.id);
  writeAuditLog({
    companyId: guard.company.id,
    actorId: guard.user.id,
    actorRole: guard.company.memberRole,
    action: "location.updated",
    entityType: "location",
    entityId: id,
    changes: {
      active: values.active ?? true,
      locationChanged,
      ...(values.countryCode !== undefined ? { countryCode: countryCode ?? "" } : {}),
    },
  });
  return Response.json({ ok: true });
}

export async function DELETE(_request: Request, context: RouteContext) {
  const guard = await requireCompanyPermission("locations.manage");
  if (!guard.user || !guard.company) return guard.response;
  const { id } = await context.params;
  const location = db.prepare(`
    SELECT id, location_type FROM company_locations WHERE id = ? AND company_id = ?
  `).get(id, guard.company.id) as { id: string; location_type: string } | undefined;
  if (!location) return Response.json({ error: "الموقع غير موجود في شركتك." }, { status: 404 });
  if (location.location_type === "warehouse") {
    const remaining = db.prepare(`
      SELECT COALESCE(SUM(quantity), 0) AS quantity
      FROM company_inventory WHERE company_id = ? AND location_id = ?
    `).get(guard.company.id, id) as { quantity: number };
    if (remaining.quantity > 0) {
      return Response.json({ error: "انقل المخزون إلى مستودع آخر قبل إيقاف هذا المستودع." }, { status: 409 });
    }
  }
  db.transaction(() => {
    db.prepare("UPDATE company_locations SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(id);
    syncCompanyProductLocations(guard.company!.id);
    writeAuditLog({
      companyId: guard.company!.id,
      actorId: guard.user!.id,
      actorRole: guard.company!.memberRole,
      action: "location.deactivated",
      entityType: "location",
      entityId: id,
      changes: { type: location.location_type, active: false },
    });
  })();
  return Response.json({ ok: true });
}
