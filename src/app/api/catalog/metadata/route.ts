import { catalogSchemaEnabled, db } from "@/lib/db";

export async function GET() {
  if (!catalogSchemaEnabled) {
    return Response.json({ enabled: false, categories: [], brands: [], specifications: [] });
  }

  const categories = db.prepare(`
    WITH RECURSIVE visible_categories AS (
      SELECT id, name, slug, parent_id, sort_order, 0 AS depth, name AS path
      FROM product_categories
      WHERE parent_id IS NULL AND is_active = 1
      UNION ALL
      SELECT child.id, child.name, child.slug, child.parent_id, child.sort_order,
        parent.depth + 1, parent.path || ' / ' || child.name
      FROM product_categories child
      JOIN visible_categories parent ON child.parent_id = parent.id
      WHERE child.is_active = 1
    )
    SELECT id, name, slug, parent_id AS parentId, sort_order AS sortOrder, depth, path
    FROM visible_categories
    ORDER BY path COLLATE NOCASE, sort_order, name COLLATE NOCASE
  `).all();
  const brands = db.prepare(`
    SELECT id, name, slug FROM product_brands
    WHERE is_active = 1 ORDER BY name COLLATE NOCASE
  `).all();
  const specifications = db.prepare(`
    WITH RECURSIVE visible_categories(id,parent_id) AS (
      SELECT id,parent_id FROM product_categories WHERE parent_id IS NULL AND is_active=1
      UNION ALL
      SELECT child.id,child.parent_id FROM product_categories child
      JOIN visible_categories parent ON child.parent_id=parent.id WHERE child.is_active=1
    )
    SELECT definition.id, definition.category_id AS categoryId,
      definition.spec_key AS key, definition.name, definition.data_type AS dataType,
      definition.unit, definition.is_filterable AS filterable,
      definition.is_required AS required
    FROM product_spec_definitions definition
    JOIN visible_categories category ON category.id = definition.category_id
    ORDER BY definition.sort_order, definition.name COLLATE NOCASE
  `).all();

  return Response.json({ enabled: true, categories, brands, specifications });
}
