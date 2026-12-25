import { requireUser } from "@/lib/auth";
import { catalogSchemaEnabled, db } from "@/lib/db";
import { refreshCatalogSearchIndex } from "@/lib/catalog-index";
import { normalizeSearchText } from "@/lib/catalog-search";
import { writeAuditLog } from "@/lib/company";

type RouteContext = { params: Promise<{ id: string }> };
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

function catalogType(value: unknown): value is CatalogType {
  return value === "category" || value === "brand" || value === "specification";
}

function productIdsForCategory(categoryId: string) {
  return db.prepare(`
    WITH RECURSIVE descendants(id) AS (
      SELECT id FROM product_categories WHERE id = ?
      UNION ALL
      SELECT child.id FROM product_categories child JOIN descendants parent ON child.parent_id = parent.id
    )
    SELECT product.id FROM products product JOIN descendants category ON category.id = product.category_id
  `).all(categoryId) as Array<{ id: string }>;
}

export async function PATCH(request: Request, context: RouteContext) {
  const guard = await requireUser(["admin"]);
  if (!guard.user) return guard.response;
  if (!catalogSchemaEnabled) return Response.json({ error: "يجب تطبيق مخطط الكتالوج على قاعدة اختبار أولاً." }, { status: 503 });
  const { id } = await context.params;
  const input: unknown = await request.json().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input)) return Response.json({ error: "بيانات التعديل غير صالحة." }, { status: 400 });
  const body = input as Record<string, unknown>;
  if (!catalogType(body.type)) return Response.json({ error: "نوع عنصر الكتالوج غير صالح." }, { status: 400 });

  try {
    if (body.type === "category") {
      const current = db.prepare(`
        SELECT id,parent_id AS parentId,sort_order AS sortOrder,is_active AS active
        FROM product_categories WHERE id = ?
      `).get(id) as { id: string; parentId: string | null; sortOrder: number; active: number } | undefined;
      if (!current) return Response.json({ error: "التصنيف غير موجود." }, { status: 404 });
      const name = trimmed(body.name, 2, 100);
      const description = typeof body.description === "string" && body.description.length <= 500 ? body.description.trim() : null;
      const slug = name ? slugValue(body.slug, name) : null;
      const parentId = body.parentId === null || body.parentId === "" ? null : trimmed(body.parentId, 1, 100);
      const sortOrder = body.sortOrder;
      const active = body.active;
      if (!name || description === null || !slug ||
        (body.parentId !== undefined && body.parentId !== null && body.parentId !== "" && !parentId) ||
        (parentId && !db.prepare("SELECT id FROM product_categories WHERE id = ? AND is_active = 1").get(parentId)) ||
        (sortOrder !== undefined && (!Number.isInteger(sortOrder) || (sortOrder as number) < 0 || (sortOrder as number) > 10000)) ||
        (active !== undefined && typeof active !== "boolean")) {
        return Response.json({ error: "تحقق من الاسم والأب والترتيب وحالة التصنيف." }, { status: 400 });
      }
      const nextParent = body.parentId === undefined ? current.parentId : parentId;
      if (nextParent === id || (nextParent && db.prepare(`
        WITH RECURSIVE descendants(id) AS (
          SELECT id FROM product_categories WHERE parent_id = ?
          UNION ALL SELECT child.id FROM product_categories child JOIN descendants parent ON child.parent_id = parent.id
        ) SELECT 1 FROM descendants WHERE id = ?
      `).get(id, nextParent))) {
        return Response.json({ error: "لا يمكن ربط التصنيف بنفسه أو بأحد فروعه." }, { status: 409 });
      }
      const normalized = normalizeSearchText(name);
      if (!normalized) return Response.json({ error: "اسم التصنيف غير صالح." }, { status: 400 });

      const update = db.transaction(() => {
        db.prepare(`
          UPDATE product_categories SET name=?,name_normalized=?,slug=?,parent_id=?,description=?,
            sort_order=?,is_active=?,updated_at=CURRENT_TIMESTAMP WHERE id=?
        `).run(name, normalized, slug, nextParent, description,
          sortOrder === undefined ? current.sortOrder : sortOrder,
          active === undefined ? current.active : Number(active),
          id);
        db.prepare("UPDATE products SET category = ? WHERE category_id = ?").run(name, id);
        for (const product of productIdsForCategory(id)) refreshCatalogSearchIndex(db, product.id);
      });
      update.immediate();
      writeAuditLog({ actorId: guard.user.id, actorRole: "platform_admin", action: "catalog.category.updated", entityType: "category", entityId: id, changes: { name, slug } });
      return Response.json({ ok: true });
    }

    if (body.type === "brand") {
      const current = db.prepare("SELECT id FROM product_brands WHERE id = ?").get(id);
      if (!current) return Response.json({ error: "العلامة التجارية غير موجودة." }, { status: 404 });
      const name = trimmed(body.name, 2, 100);
      const description = typeof body.description === "string" && body.description.length <= 1000 ? body.description.trim() : null;
      const logoUrl = body.logoUrl === undefined ? null : typeof body.logoUrl === "string" ? body.logoUrl.trim() : "";
      const slug = name ? slugValue(body.slug, name) : null;
      if (!name || description === null || !slug ||
        (logoUrl !== null && logoUrl !== "" && !/^\/(?:uploads\/[a-zA-Z0-9-]+\.(?:png|jpe?g|webp)|brands\/[a-zA-Z0-9._-]+\.(?:png|jpe?g|webp))$/.test(logoUrl)) ||
        (body.active !== undefined && typeof body.active !== "boolean")) {
        return Response.json({ error: "تحقق من بيانات العلامة التجارية." }, { status: 400 });
      }
      const active = body.active === undefined
        ? (db.prepare("SELECT is_active FROM product_brands WHERE id=?").get(id) as { is_active: number }).is_active
        : Number(body.active);
      db.prepare(`
        UPDATE product_brands SET name=?,name_normalized=?,slug=?,description=?,
          logo_url=COALESCE(?,logo_url),is_active=?,updated_at=CURRENT_TIMESTAMP WHERE id=?
      `).run(name, normalizeSearchText(name), slug, description, logoUrl, active, id);
      const products = db.prepare("SELECT id FROM products WHERE brand_id=?").all(id) as Array<{ id: string }>;
      for (const product of products) refreshCatalogSearchIndex(db, product.id);
      writeAuditLog({ actorId: guard.user.id, actorRole: "platform_admin", action: "catalog.brand.updated", entityType: "brand", entityId: id, changes: { name, slug } });
      return Response.json({ ok: true });
    }

    const current = db.prepare("SELECT id,category_id AS categoryId,data_type AS dataType FROM product_spec_definitions WHERE id=?").get(id) as
      | { id: string; categoryId: string; dataType: "text" | "number" | "boolean" }
      | undefined;
    if (!current) return Response.json({ error: "المواصفة غير موجودة." }, { status: 404 });
    const name = trimmed(body.name, 2, 100);
    const key = trimmed(body.key, 2, 60);
    const unit = typeof body.unit === "string" && body.unit.length <= 30 ? body.unit.trim() : null;
    const sortOrder = body.sortOrder;
    if (!name || !key || !/^[\p{L}\p{N}_-]+$/u.test(key) || unit === null ||
      (body.dataType !== undefined && !["text", "number", "boolean"].includes(String(body.dataType))) ||
      (sortOrder !== undefined && (!Number.isInteger(sortOrder) || (sortOrder as number) < 0 || (sortOrder as number) > 10000)) ||
      (body.filterable !== undefined && typeof body.filterable !== "boolean") ||
      (body.required !== undefined && typeof body.required !== "boolean")) {
      return Response.json({ error: "تحقق من بيانات المواصفة." }, { status: 400 });
    }
    const nextType = body.dataType === undefined ? current.dataType : body.dataType as "text" | "number" | "boolean";
    if (nextType !== current.dataType && db.prepare("SELECT 1 FROM product_specifications WHERE definition_id=? LIMIT 1").get(id)) {
      return Response.json({ error: "لا يمكن تغيير نوع مواصفة مستخدمة في منتجات؛ أنشئ مواصفة جديدة." }, { status: 409 });
    }
    const existing = db.prepare("SELECT is_filterable,is_required,sort_order FROM product_spec_definitions WHERE id=?").get(id) as { is_filterable: number; is_required: number; sort_order: number };
    db.prepare(`
      UPDATE product_spec_definitions SET spec_key=?,name=?,data_type=?,unit=?,
        is_filterable=?,is_required=?,sort_order=?,updated_at=CURRENT_TIMESTAMP WHERE id=?
    `).run(key, name, nextType, unit,
      body.filterable === undefined ? existing.is_filterable : Number(body.filterable),
      body.required === undefined ? existing.is_required : Number(body.required),
      sortOrder === undefined ? existing.sort_order : sortOrder, id);
    const products = db.prepare("SELECT product_id AS id FROM product_specifications WHERE definition_id=?").all(id) as Array<{ id: string }>;
    for (const product of products) refreshCatalogSearchIndex(db, product.id);
    writeAuditLog({ actorId: guard.user.id, actorRole: "platform_admin", action: "catalog.specification.updated", entityType: "specification", entityId: id, changes: { name, key } });
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && String(error.code).startsWith("SQLITE_CONSTRAINT")) {
      return Response.json({ error: "يوجد تعارض في الاسم أو الرابط أو المفتاح." }, { status: 409 });
    }
    throw error;
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const guard = await requireUser(["admin"]);
  if (!guard.user) return guard.response;
  if (!catalogSchemaEnabled) return Response.json({ error: "يجب تطبيق مخطط الكتالوج على قاعدة اختبار أولاً." }, { status: 503 });
  const { id } = await context.params;
  const type = new URL(request.url).searchParams.get("type");
  if (!catalogType(type)) return Response.json({ error: "نوع عنصر الكتالوج غير صالح." }, { status: 400 });

  if (type === "category") {
    const category = db.prepare("SELECT id FROM product_categories WHERE id=?").get(id);
    if (!category) return Response.json({ error: "التصنيف غير موجود." }, { status: 404 });
    const references = db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM products WHERE category_id=?) AS products,
        (SELECT COUNT(*) FROM product_categories WHERE parent_id=?) AS children,
        (SELECT COUNT(*) FROM product_spec_definitions WHERE category_id=?) AS specifications
    `).get(id, id, id) as { products: number; children: number; specifications: number };
    if (references.products || references.children || references.specifications) {
      return Response.json({ error: "لا يمكن حذف تصنيف مرتبط بمنتجات أو فروع أو مواصفات؛ عطّله بدلاً من ذلك." }, { status: 409 });
    }
    db.prepare("DELETE FROM product_categories WHERE id=?").run(id);
    writeAuditLog({ actorId: guard.user.id, actorRole: "platform_admin", action: "catalog.category.deleted", entityType: "category", entityId: id });
  } else if (type === "brand") {
    const count = (db.prepare("SELECT COUNT(*) AS count FROM products WHERE brand_id=?").get(id) as { count: number }).count;
    if (count) return Response.json({ error: "لا يمكن حذف علامة مرتبطة بمنتجات؛ عطّلها بدلاً من ذلك." }, { status: 409 });
    if (db.prepare("DELETE FROM product_brands WHERE id=?").run(id).changes === 0) return Response.json({ error: "العلامة غير موجودة." }, { status: 404 });
    writeAuditLog({ actorId: guard.user.id, actorRole: "platform_admin", action: "catalog.brand.deleted", entityType: "brand", entityId: id });
  } else {
    const count = (db.prepare("SELECT COUNT(*) AS count FROM product_specifications WHERE definition_id=?").get(id) as { count: number }).count;
    if (count) return Response.json({ error: "لا يمكن حذف مواصفة مستخدمة في منتجات." }, { status: 409 });
    if (db.prepare("DELETE FROM product_spec_definitions WHERE id=?").run(id).changes === 0) return Response.json({ error: "المواصفة غير موجودة." }, { status: 404 });
    writeAuditLog({ actorId: guard.user.id, actorRole: "platform_admin", action: "catalog.specification.deleted", entityType: "specification", entityId: id });
  }
  return Response.json({ ok: true });
}
