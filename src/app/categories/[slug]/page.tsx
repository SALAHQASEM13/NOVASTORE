import { notFound } from "next/navigation";
import { catalogSchemaEnabled, db } from "@/lib/db";
import { CatalogLanding, getPublicCategoryProducts } from "@/app/catalog-landing";

type RouteContext = { params: Promise<{ slug: string }> };
export const instant = false;

export default async function CategoryPage({ params }: RouteContext) {
  if (!catalogSchemaEnabled) notFound();
  const { slug } = await params;
  const category = db.prepare("SELECT id,name,description FROM product_categories WHERE slug=? AND is_active=1").get(slug) as
    | { id: string; name: string; description: string }
    | undefined;
  if (!category) notFound();
  const ancestors = db.prepare(`
    WITH RECURSIVE path(id,parent_id,is_active) AS (
      SELECT id,parent_id,is_active FROM product_categories WHERE id=?
      UNION ALL SELECT parent.id,parent.parent_id,parent.is_active
      FROM product_categories parent JOIN path child ON child.parent_id=parent.id
    )
    SELECT COUNT(*) AS count,SUM(is_active) AS activeCount FROM path
  `).get(category.id) as { count: number; activeCount: number };
  if (ancestors.count !== ancestors.activeCount) notFound();
  const children = db.prepare(`
    SELECT id,name,slug FROM product_categories WHERE parent_id=? AND is_active=1
    ORDER BY sort_order,name COLLATE NOCASE
  `).all(category.id) as Array<{ id: string; name: string; slug: string }>;
  return <CatalogLanding
    title={category.name}
    description={category.description || `منتجات منشورة ومتاحة ضمن تصنيف ${category.name}.`}
    products={getPublicCategoryProducts(category.id)}
    subcategories={children}
  />;
}
