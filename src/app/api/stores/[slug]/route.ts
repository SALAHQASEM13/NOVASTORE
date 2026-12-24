import { db } from "@/lib/db";

type RouteContext = { params: Promise<{ slug: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const store = db.prepare(`
    SELECT id,owner_user_id AS ownerUserId,company_id AS companyId,store_name AS storeName,
      store_slug AS storeSlug,logo_url AS logoUrl,banner_url AS bannerUrl,description,
      business_type AS businessType,contact_email AS contactEmail,contact_phone AS contactPhone,
      address,country_code AS countryCode,city,shipping_policy AS shippingPolicy,
      return_policy AS returnPolicy,exchange_policy AS exchangePolicy,warranty_policy AS warrantyPolicy,
      status
    FROM seller_store_profiles WHERE store_slug=? COLLATE NOCASE
  `).get(slug) as Record<string, unknown> | undefined;
  if (!store || store.status !== "active") return Response.json({ error: "المتجر غير موجود أو غير متاح حالياً." }, { status: 404 });
  const products = db.prepare(`
    SELECT p.id,p.name,p.description,p.price,p.discount,p.images,p.status,p.category,p.category_id AS categoryId
    FROM products p
    WHERE p.status='published'
      AND (
        (p.seller_id=? AND p.company_id IS NULL)
        OR (p.company_id=?)
      )
      AND p.stock>0
    ORDER BY p.created_at DESC LIMIT 48
  `).all(store.ownerUserId, store.companyId) as unknown[];
  return Response.json({ store, products });
}
