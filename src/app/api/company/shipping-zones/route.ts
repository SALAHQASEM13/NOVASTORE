import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { requireCompanyPermission, writeAuditLog } from "@/lib/company";
import { normalizeCountryCode } from "@/lib/countries";

export async function GET() {
  const guard = await requireCompanyPermission("locations.manage", { allowPending: true });
  if (!guard.user || !guard.company) return guard.response;
  const profile = db.prepare("SELECT id FROM seller_store_profiles WHERE company_id=?").get(guard.company.id) as { id: string } | undefined;
  if (!profile) return Response.json({ zones: [] });
  return Response.json({ zones: db.prepare(`
    SELECT id,country_code AS countryCode,city,excluded,shipping_fee AS shippingFee,
      free_shipping_min AS freeShippingMin,minimum_order AS minimumOrder,
      estimated_days_min AS estimatedDaysMin,estimated_days_max AS estimatedDaysMax,is_active AS active
    FROM store_shipping_zones WHERE store_profile_id=? ORDER BY country_code,city
  `).all(profile.id) });
}

export async function POST(request: Request) {
  const guard = await requireCompanyPermission("locations.manage", { allowPending: true });
  if (!guard.user || !guard.company) return guard.response;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return Response.json({ error: "بيانات منطقة الشحن غير صالحة." }, { status: 400 });
  const values = body as Record<string, unknown>;
  const countryCode = typeof values.countryCode === "string" ? normalizeCountryCode(values.countryCode) : null;
  const city = typeof values.city === "string" ? values.city.trim().slice(0, 120) : "";
  const fee = typeof values.shippingFee === "number" ? values.shippingFee : 0;
  const minimum = typeof values.minimumOrder === "number" ? values.minimumOrder : 0;
  const free = values.freeShippingMin === null || typeof values.freeShippingMin === "number" ? values.freeShippingMin : null;
  const minDays = values.estimatedDaysMin === undefined ? null : values.estimatedDaysMin;
  const maxDays = values.estimatedDaysMax === undefined ? null : values.estimatedDaysMax;
  if (!countryCode || fee < 0 || minimum < 0 || (free !== null && free < 0) ||
    (minDays !== null && (!Number.isInteger(minDays) || (minDays as number) < 0)) ||
    (maxDays !== null && (!Number.isInteger(maxDays) || (maxDays as number) < 0)) ||
    (minDays !== null && maxDays !== null && (maxDays as number) < (minDays as number))) {
    return Response.json({ error: "تحقق من بلد المنطقة ورسوم الشحن والمدد." }, { status: 400 });
  }
  let profile = db.prepare("SELECT id FROM seller_store_profiles WHERE company_id=?").get(guard.company.id) as { id: string } | undefined;
  if (!profile) {
    const id = randomUUID();
    db.prepare(`
      INSERT INTO seller_store_profiles (id,owner_user_id,company_id,store_name,store_slug,status)
      VALUES (?,?,?,?,?,?)
    `).run(id,guard.company.ownerUserId,guard.company.id,guard.company.name,id,"active");
    profile = { id };
  }
  const id = randomUUID();
  db.prepare(`
    INSERT INTO store_shipping_zones
      (id,store_profile_id,country_code,city,excluded,shipping_fee,free_shipping_min,minimum_order,estimated_days_min,estimated_days_max)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `).run(id,profile.id,countryCode,city,values.excluded === true ? 1 : 0,fee,free,minimum,minDays,maxDays);
  writeAuditLog({
    companyId: guard.company.id,
    actorId: guard.user.id,
    actorRole: guard.company.memberRole,
    action:"shipping.zone.created",
    entityType:"shipping_zone",
    entityId:id,
    changes:{ countryCode,city,fee,minimum },
  });
  return Response.json({ id },{status:201});
}
