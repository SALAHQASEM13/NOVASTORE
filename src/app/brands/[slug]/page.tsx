import { notFound } from "next/navigation";
import { catalogSchemaEnabled, db } from "@/lib/db";
import { CatalogLanding, getPublicBrandProducts } from "@/app/catalog-landing";

type RouteContext = { params: Promise<{ slug: string }> };
export const instant = false;

export default async function BrandPage({ params }: RouteContext) {
  if (!catalogSchemaEnabled) notFound();
  const { slug } = await params;
  const brand = db.prepare(`
    SELECT id,name,description,logo_url AS logoUrl
    FROM product_brands WHERE slug=? AND is_active=1
  `).get(slug) as { id: string; name: string; description: string; logoUrl: string } | undefined;
  if (!brand) notFound();
  return <CatalogLanding
    title={brand.name}
    description={brand.description || `منتجات منشورة مرتبطة بعلامة ${brand.name}.`}
    products={getPublicBrandProducts(brand.id)}
    logoUrl={brand.logoUrl || undefined}
  />;
}
