import { randomUUID } from "node:crypto";
import { db, productVariantsEnabled } from "@/lib/db";
import { ensureSellerLimits, requireCompanyPermission, syncCompanyProductLocations, writeAuditLog } from "@/lib/company";
import { normalizeCountryCode } from "@/lib/countries";

export async function GET() {
  const guard = await requireCompanyPermission("inventory.read");
  if (!guard.user || !guard.company) return guard.response;
  const locations = db.prepare(`
    SELECT id, location_type AS type, name, address, country_code AS countryCode, city,
      location_verified AS locationVerified, is_active AS active, created_at AS createdAt
    FROM company_locations WHERE company_id = ? ORDER BY created_at ASC
  `).all(guard.company.id);
  return Response.json({ locations });
}

export async function POST(request: Request) {
  const guard = await requireCompanyPermission("locations.manage");
  if (!guard.user || !guard.company) return guard.response;
  const body: unknown = await request.json().catch(() => null);
  const values = body && typeof body === "object"
    ? body as { type?: unknown; name?: unknown; address?: unknown; countryCode?: unknown; city?: unknown }
    : {};
  const countryCode = values.countryCode === undefined || values.countryCode === null || values.countryCode === ""
    ? ""
    : normalizeCountryCode(values.countryCode);
  if (
    (values.type !== "branch" && values.type !== "warehouse") ||
    typeof values.name !== "string" || values.name.trim().length < 2 || values.name.length > 120 ||
    (values.address !== undefined && (typeof values.address !== "string" || values.address.length > 300)) ||
    (values.city !== undefined && (typeof values.city !== "string" || values.city.trim().length > 120)) ||
    (values.countryCode !== undefined && values.countryCode !== null && values.countryCode !== "" && !countryCode)
  ) {
    return Response.json({ error: "بيانات الفرع أو المستودع غير صالحة." }, { status: 400 });
  }
  const locationType = values.type;
  const name = values.name.trim();
  const address = typeof values.address === "string" ? values.address.trim() : "";
  const city = typeof values.city === "string" ? values.city.trim() : "";
  const limits = ensureSellerLimits(guard.company.ownerUserId);
  const count = (db.prepare("SELECT COUNT(*) AS count FROM company_locations WHERE company_id = ? AND is_active = 1")
    .get(guard.company.id) as { count: number }).count;
  if (count >= limits.maxLocations) {
    return Response.json({ error: "تم بلوغ حد الفروع والمستودعات المسموح به في باقة الشركة." }, { status: 409 });
  }

  const id = randomUUID();
  db.transaction(() => {
    const firstWarehouse = locationType === "warehouse" &&
      !(db.prepare("SELECT 1 FROM company_locations WHERE company_id = ? AND location_type = 'warehouse' AND is_active = 1")
        .get(guard.company!.id));
    db.prepare(`
      INSERT INTO company_locations (id, company_id, location_type, name, address, country_code, city)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, guard.company!.id, locationType, name, address, countryCode ?? "", city);
    if (locationType === "warehouse") {
      const products = db.prepare("SELECT id, stock FROM products WHERE company_id = ?").all(guard.company!.id) as Array<{ id: string; stock: number }>;
      const insert = db.prepare(`
        INSERT INTO company_inventory (company_id, location_id, product_id, quantity)
        VALUES (?, ?, ?, ?)
      `);
      for (const product of products) {
        insert.run(guard.company!.id, id, product.id, firstWarehouse ? product.stock : 0);
        if (productVariantsEnabled) {
          db.prepare(`
            INSERT INTO company_variant_inventory (
              company_id, location_id, product_id, variant_id, quantity
            )
            SELECT ?, ?, v.product_id, v.id, CASE WHEN ? THEN v.stock ELSE 0 END FROM product_variants v
            WHERE v.product_id = ? AND v.active = 1
          `).run(guard.company!.id, id, firstWarehouse ? 1 : 0, product.id);
        }
      }
    }
    writeAuditLog({
      companyId: guard.company!.id,
      actorId: guard.user!.id,
      actorRole: guard.company!.memberRole,
      action: "location.created",
      entityType: "location",
      entityId: id,
      changes: { type: locationType, countryCode: countryCode ?? "", city },
    });
    syncCompanyProductLocations(guard.company!.id);
  })();
  return Response.json({ location: { id, type: locationType, name, countryCode: countryCode ?? "", city, locationVerified: false } }, { status: 201 });
}
