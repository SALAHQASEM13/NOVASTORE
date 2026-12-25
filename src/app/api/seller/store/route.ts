import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { writeAuditLog } from "@/lib/company";

function slugify(value: string) {
  const latin = value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("en")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
  return latin || `nova-store-${randomUUID().slice(0, 8)}`;
}

function createUniqueStoreSlug(value: string) {
  const base = slugify(value);
  let slug = base;
  let suffix = 2;
  while (db.prepare("SELECT 1 FROM seller_store_profiles WHERE store_slug=?").get(slug)) {
    slug = `${base.slice(0, 70)}-${suffix}`;
    suffix += 1;
  }
  return slug;
}

export async function GET() {
  const guard = await requireUser(["seller"]);
  if (!guard.user) return guard.response;
  if (guard.user.sellerStatus !== "approved") return Response.json({ error: "يجب اعتماد حساب البائع أولاً." }, { status: 403 });
  const company = db.prepare(`
    SELECT c.id,c.owner_user_id AS ownerUserId,c.trading_name AS tradingName
    FROM companies c
    LEFT JOIN company_memberships m ON m.company_id=c.id AND m.is_active=1
    WHERE c.owner_user_id=? OR m.user_id=?
    LIMIT 1
  `).get(guard.user.id,guard.user.id) as { id:string; ownerUserId:string; tradingName:string }|undefined;
  if (company) {
    let profile = db.prepare(`
      SELECT id,store_name AS storeName,store_slug AS storeSlug,logo_url AS logoUrl,banner_url AS bannerUrl,
        description,business_type AS businessType,contact_email AS contactEmail,contact_phone AS contactPhone,
        address,country_code AS countryCode,city,shipping_policy AS shippingPolicy,
        return_policy AS returnPolicy,exchange_policy AS exchangePolicy,warranty_policy AS warrantyPolicy,
        status,review_reason AS reviewReason,reviewed_at AS reviewedAt
      FROM seller_store_profiles WHERE company_id=?
    `).get(company.id) as Record<string, unknown>|undefined;
    if (!profile) {
      const id=randomUUID();
      const slug=createUniqueStoreSlug(company.tradingName);
      db.prepare(`
        INSERT INTO seller_store_profiles
          (id,owner_user_id,company_id,store_name,store_slug,status)
        VALUES (?, ?, ?, ?, ?, 'active')
      `).run(id,company.ownerUserId,company.id,company.tradingName,slug);
      profile=db.prepare(`
        SELECT id,store_name AS storeName,store_slug AS storeSlug,logo_url AS logoUrl,banner_url AS bannerUrl,
          description,business_type AS businessType,contact_email AS contactEmail,contact_phone AS contactPhone,
          address,country_code AS countryCode,city,shipping_policy AS shippingPolicy,
          return_policy AS returnPolicy,exchange_policy AS exchangePolicy,warranty_policy AS warrantyPolicy,
          status,review_reason AS reviewReason,reviewed_at AS reviewedAt
        FROM seller_store_profiles WHERE id=?
      `).get(id) as Record<string, unknown>;
    }
    return Response.json({profile});
  }
  let profile = db.prepare(`
    SELECT id,store_name AS storeName,store_slug AS storeSlug,logo_url AS logoUrl,banner_url AS bannerUrl,
      description,business_type AS businessType,contact_email AS contactEmail,contact_phone AS contactPhone,
      address,country_code AS countryCode,city,shipping_policy AS shippingPolicy,
      return_policy AS returnPolicy,exchange_policy AS exchangePolicy,warranty_policy AS warrantyPolicy,
      status,review_reason AS reviewReason,reviewed_at AS reviewedAt
    FROM seller_store_profiles WHERE owner_user_id=? AND company_id IS NULL
  `).get(guard.user.id) as Record<string, unknown> | undefined;
  if (!profile) {
    const id = randomUUID();
    const slug = createUniqueStoreSlug(`${guard.user.name}-nova`);
    db.prepare(`
      INSERT INTO seller_store_profiles
        (id,owner_user_id,store_name,store_slug,status)
      VALUES (?, ?, ?, ?, 'active')
    `).run(id, guard.user.id, guard.user.name, slug);
    profile = db.prepare(`
      SELECT id,store_name AS storeName,store_slug AS storeSlug,logo_url AS logoUrl,banner_url AS bannerUrl,
        description,business_type AS businessType,contact_email AS contactEmail,contact_phone AS contactPhone,
        address,country_code AS countryCode,city,shipping_policy AS shippingPolicy,
        return_policy AS returnPolicy,exchange_policy AS exchangePolicy,warranty_policy AS warrantyPolicy,
        status,review_reason AS reviewReason,reviewed_at AS reviewedAt
      FROM seller_store_profiles WHERE id=?
    `).get(id) as Record<string, unknown>;
  }
  return Response.json({ profile });
}

export async function PATCH(request: Request) {
  const guard = await requireUser(["seller"]);
  if (!guard.user) return guard.response;
  if (guard.user.sellerStatus !== "approved") return Response.json({ error: "يجب اعتماد حساب البائع أولاً." }, { status: 403 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return Response.json({ error: "بيانات المتجر غير صالحة." }, { status: 400 });
  const values = body as Record<string, unknown>;
  const company = db.prepare(`
    SELECT c.id,c.owner_user_id AS ownerUserId
    FROM companies c
    LEFT JOIN company_memberships m ON m.company_id=c.id AND m.is_active=1
    WHERE c.owner_user_id=? OR m.user_id=?
    LIMIT 1
  `).get(guard.user.id,guard.user.id) as { id:string; ownerUserId:string }|undefined;
  const profile = company
    ? db.prepare("SELECT id,status FROM seller_store_profiles WHERE company_id=?").get(company.id) as { id: string; status: string }|undefined
    : db.prepare("SELECT id,status FROM seller_store_profiles WHERE owner_user_id=? AND company_id IS NULL")
      .get(guard.user.id) as { id: string; status: string }|undefined;
  if (!profile) return Response.json({ error: "أنشئ ملف المتجر أولاً." }, { status: 404 });

  const textFields = {
    storeName: "store_name", logoUrl: "logo_url", bannerUrl: "banner_url", description: "description",
    businessType: "business_type", contactEmail: "contact_email", contactPhone: "contact_phone",
    address: "address", countryCode: "country_code", city: "city",
    shippingPolicy: "shipping_policy", returnPolicy: "return_policy",
    exchangePolicy: "exchange_policy", warrantyPolicy: "warranty_policy",
  } as const;
  const allowed = new Set(["storeName","logoUrl","bannerUrl","description","businessType","contactEmail","contactPhone","address","countryCode","city","shippingPolicy","returnPolicy","exchangePolicy","warrantyPolicy"]);
  if (Object.keys(values).some((key) => !allowed.has(key))) return Response.json({ error: "تحتوي البيانات على حقول غير مسموحة." }, { status: 400 });
  if (typeof values.storeName === "string" && (values.storeName.trim().length < 2 || values.storeName.length > 160)) {
    return Response.json({ error: "اسم المتجر غير صالح." }, { status: 400 });
  }
  if (typeof values.contactEmail === "string" && values.contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.contactEmail)) {
    return Response.json({ error: "البريد الإلكتروني للمتجر غير صالح." }, { status: 400 });
  }
  const assignments = Object.entries(textFields).filter(([key]) => values[key] !== undefined);
  if (assignments.length === 0) return Response.json({ error: "لا توجد بيانات للتحديث." }, { status: 400 });
  db.prepare(`
    UPDATE seller_store_profiles SET ${assignments.map(([, column]) => `${column}=?`).join(",")},
      updated_at=CURRENT_TIMESTAMP WHERE id=?
  `).run(...assignments.map(([key]) => typeof values[key] === "string" ? (values[key] as string).trim() : ""), profile.id);
  if (company && typeof values.storeName === "string") {
    db.prepare(`
      UPDATE companies SET trading_name=?,updated_at=CURRENT_TIMESTAMP WHERE id=?
    `).run(values.storeName.trim(),company.id);
  }
  writeAuditLog({
    actorId: guard.user.id,
    actorRole: "independent_seller",
    action: "store.profile.updated",
    entityType: "store_profile",
    entityId: profile.id,
    changes: Object.fromEntries(assignments.map(([key]) => [key, typeof values[key] === "string" ? (values[key] as string).trim() : null])),
  });
  return Response.json({ ok: true });
}
