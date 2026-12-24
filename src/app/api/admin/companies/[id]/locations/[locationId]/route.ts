import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { isCountryCode } from "@/lib/countries";
import { syncCompanyProductLocations, writeAuditLog } from "@/lib/company";

type RouteContext = { params: Promise<{ id: string; locationId: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  const guard = await requireUser(["admin"]);
  if (!guard.user) return guard.response;
  const { id: companyId, locationId } = await context.params;
  const body: unknown = await request.json().catch(() => null);
  const verified = body && typeof body === "object" && !Array.isArray(body)
    ? (body as { verified?: unknown }).verified
    : undefined;
  if (typeof verified !== "boolean") {
    return Response.json({ error: "حدد حالة توثيق الموقع." }, { status: 400 });
  }
  const location = db.prepare(`
    SELECT id, country_code, city FROM company_locations
    WHERE id = ? AND company_id = ? AND location_type = 'warehouse'
  `).get(locationId, companyId) as { id: string; country_code: string; city: string } | undefined;
  if (!location) return Response.json({ error: "المستودع غير موجود." }, { status: 404 });
  if (verified && (!isCountryCode(location.country_code) || !location.city.trim())) {
    return Response.json({ error: "يجب تحديد بلد ومدينة المستودع قبل التوثيق." }, { status: 409 });
  }

  db.transaction(() => {
    db.prepare("UPDATE company_locations SET location_verified = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(verified ? 1 : 0, locationId);
    syncCompanyProductLocations(companyId);
    writeAuditLog({
      companyId,
      actorId: guard.user!.id,
      actorRole: "platform_admin",
      action: verified ? "location.verified" : "location.verification_revoked",
      entityType: "location",
      entityId: locationId,
      changes: { verified, countryCode: location.country_code, city: location.city },
    });
  })();
  return Response.json({ ok: true, locationVerified: verified });
}
