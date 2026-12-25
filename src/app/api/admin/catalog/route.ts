import { randomUUID } from "node:crypto";
import { requireUser } from "@/lib/auth";
import { catalogSchemaEnabled, db } from "@/lib/db";
import { refreshCatalogSearchIndex } from "@/lib/catalog-index";
import { normalizeSearchText } from "@/lib/catalog-search";
import { writeAuditLog } from "@/lib/company";

type CatalogType = "category" | "brand" | "specification";

function trimmed(value: unknown, min: number, max: number) {
  return typeof value === "string" && value.trim().length >= min && value.trim().length <= max
    ? value.trim()
    : null;
}

function slugValue(value: unknown, name: string) {
  const source = typeof value === "string" && value.trim()
    ? value.trim().toLocaleLowerCase()
    : normalizeSearchText(name).replace(/\s+/g, "-");
  return /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(source) && source.length <= 100
    ? source
    : null;
}

function orderValue(value: unknown) {
  return value === undefined ? 0 : Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 10000
    ? value as number
    : null;
}

export async function GET() {
  const guard = await requireUser(["admin"]);
  if (!guard.user) return guard.response;
  if (!catalogSchemaEnabled) return Response.json({ error: "يجب تطبيق مخطط الكتالوج على قاعدة اختبار أولاً." }, { status: 503 });

  return Response.json({
    categories: db.prepare(`
      SELECT category.id, category.name, category.name_normalized AS normalizedName,
        category.slug, category.parent_id AS parentId, parent.name AS parentName,
        category.description, category.sort_order AS sortOrder,
        category.is_active AS active,
        (SELECT COUNT(*) FROM products WHERE category_id = category.id) AS productCount
      FROM product_categories category
      LEFT JOIN product_categories parent ON parent.id = category.parent_id
      ORDER BY category.parent_id, category.sort_order, category.name COLLATE NOCASE
    `).all(),
    brands: db.prepare(`
      SELECT brand.id, brand.name, brand.slug, brand.description, brand.logo_url AS logoUrl,
        brand.is_active AS active,
        (SELECT COUNT(*) FROM products WHERE brand_id = brand.id) AS productCount
      FROM product_brands brand ORDER BY brand.name COLLATE NOCASE
    `).all(),
    specifications: db.prepare(`
      SELECT definition.id, definition.category_id AS categoryId, category.name AS categoryName,
        definition.spec_key AS key, definition.name, definition.data_type AS dataType,
        definition.unit, definition.is_filterable AS filterable,
        definition.is_required AS required, definition.sort_order AS sortOrder,
        (SELECT COUNT(*) FROM product_specifications value WHERE value.definition_id = definition.id) AS productCount
      FROM product_spec_definitions definition
      JOIN product_categories category ON category.id = definition.category_id
      ORDER BY category.name COLLATE NOCASE, definition.sort_order, definition.name COLLATE NOCASE
    `).all(),
  });
}

export async function POST(request: Request) {
  const guard = await requireUser(["admin"]);
  if (!guard.user) return guard.response;
  if (!catalogSchemaEnabled) return Response.json({ error: "يجب تطبيق مخطط الكتالوج على قاعدة اختبار أولاً." }, { status: 503 });

  const input: unknown = await request.json().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return Response.json({ error: "بيانات الكتالوج غير صالحة." }, { status: 400 });
  }
  const body = input as Record<string, unknown>;
  const type = body.type as CatalogType;
  const id = randomUUID();

  try {
    if (type === "category") {
      const name = trimmed(body.name, 2, 100);
      const description = typeof body.description === "string" && body.description.length <= 500 ? body.description.trim() : null;
      const sortOrder = orderValue(body.sortOrder);
      const parentId = body.parentId === null || body.parentId === undefined || body.parentId === "" ? null : trimmed(body.parentId, 1, 100);
      const slug = name ? slugValue(body.slug, name) : null;
      if (!name || description === null || sortOrder === null || !slug ||
        (body.parentId && !parentId) ||
        (parentId && !db.prepare("SELECT id FROM product_categories WHERE id = ? AND is_active = 1").get(parentId))) {
        return Response.json({ error: "تحقق من اسم التصنيف والأب والترتيب." }, { status: 400 });
      }
      const normalized = normalizeSearchText(name);
      if (!normalized) return Response.json({ error: "اسم التصنيف غير صالح." }, { status: 400 });
      db.prepare(`
        INSERT INTO product_categories (id,name,name_normalized,slug,parent_id,description,sort_order)
        VALUES (?,?,?,?,?,?,?)
      `).run(id, name, normalized, slug, parentId, description, sortOrder);
      writeAuditLog({ actorId: guard.user.id, actorRole: "platform_admin", action: "catalog.category.created", entityType: "category", entityId: id, changes: { name, slug } });
      return Response.json({ id }, { status: 201 });
    }

    if (type === "brand") {
      const name = trimmed(body.name, 2, 100);
      const description = typeof body.description === "string" && body.description.length <= 1000 ? body.description.trim() : null;
      const logoUrl = body.logoUrl === undefined ? "" : typeof body.logoUrl === "string" ? body.logoUrl.trim() : null;
      const slug = name ? slugValue(body.slug, name) : null;
      if (!name || description === null || logoUrl === null || !slug ||
        (logoUrl && !/^\/(?:uploads\/[a-zA-Z0-9-]+\.(?:png|jpe?g|webp)|brands\/[a-zA-Z0-9._-]+\.(?:png|jpe?g|webp))$/.test(logoUrl))) {
        return Response.json({ error: "تحقق من اسم العلامة ورابط شعار محلي صالح." }, { status: 400 });
      }
      const normalized = normalizeSearchText(name);
      if (!normalized) return Response.json({ error: "اسم العلامة غير صالح." }, { status: 400 });
      db.prepare(`
        INSERT INTO product_brands (id,name,name_normalized,slug,description,logo_url)
        VALUES (?,?,?,?,?,?)
      `).run(id, name, normalized, slug, description, logoUrl);
      writeAuditLog({ actorId: guard.user.id, actorRole: "platform_admin", action: "catalog.brand.created", entityType: "brand", entityId: id, changes: { name, slug } });
      return Response.json({ id }, { status: 201 });
    }

    if (type === "specification") {
      const categoryId = trimmed(body.categoryId, 1, 100);
      const name = trimmed(body.name, 2, 100);
      const key = trimmed(body.key, 2, 60);
      const dataType = body.dataType;
      const unit = typeof body.unit === "string" && body.unit.length <= 30 ? body.unit.trim() : null;
      const sortOrder = orderValue(body.sortOrder);
      if (!categoryId || !name || !key || !/^[\p{L}\p{N}_-]+$/u.test(key) ||
        !["text", "number", "boolean"].includes(String(dataType)) || unit === null ||
        sortOrder === null || typeof body.filterable !== "boolean" || typeof body.required !== "boolean" ||
        !db.prepare("SELECT id FROM product_categories WHERE id = ? AND is_active = 1").get(categoryId)) {
        return Response.json({ error: "تحقق من نوع المواصفة والتصنيف والقيم المطلوبة." }, { status: 400 });
      }
      db.prepare(`
        INSERT INTO product_spec_definitions
          (id,category_id,spec_key,name,data_type,unit,is_filterable,is_required,sort_order)
        VALUES (?,?,?,?,?,?,?,?,?)
      `).run(id, categoryId, key, name, dataType, unit, Number(body.filterable), Number(body.required), sortOrder);
      const products = db.prepare("SELECT id FROM products WHERE category_id = ?").all(categoryId) as Array<{ id: string }>;
      for (const product of products) refreshCatalogSearchIndex(db, product.id);
      writeAuditLog({ actorId: guard.user.id, actorRole: "platform_admin", action: "catalog.specification.created", entityType: "specification", entityId: id, changes: { categoryId, key, name } });
      return Response.json({ id }, { status: 201 });
    }

    return Response.json({ error: "نوع عنصر الكتالوج غير مدعوم." }, { status: 400 });
  } catch (error) {
    if (error instanceof Error && "code" in error && String(error.code).startsWith("SQLITE_CONSTRAINT")) {
      return Response.json({ error: "يوجد عنصر آخر بالاسم أو الرابط نفسه، أو أن العنصر مرتبط ببيانات لا يمكن حذفها." }, { status: 409 });
    }
    throw error;
  }
}
