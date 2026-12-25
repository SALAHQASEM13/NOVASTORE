import {
  db,
  catalogSchemaEnabled,
  getProductVariants,
  productVariantsEnabled,
  type ProductRecord,
  variantPriceRequestsEnabled,
} from "@/lib/db";
import { requireCompanyPermission, writeAuditLog } from "@/lib/company";
import { canonicalOptions, parseVariantDefinitions, updateProductVariants, type CompanyVariantAllocation } from "@/lib/product-variants";
import { createVariantPriceRequests } from "@/lib/variant-price-requests";
import { refreshCatalogSearchIndex } from "@/lib/catalog-index";

type RouteContext = { params: Promise<{ id: string }> };

async function getAccess(context: RouteContext) {
  const productsGuard = await requireCompanyPermission("products.write");
  if (!productsGuard.user || !productsGuard.company) return { response: productsGuard.response };
  const inventoryGuard = await requireCompanyPermission("inventory.write");
  if (!inventoryGuard.user || !inventoryGuard.company) return { response: inventoryGuard.response };
  const { id } = await context.params;
  const product = db.prepare("SELECT * FROM products WHERE id = ? AND company_id = ?")
    .get(id, productsGuard.company.id) as ProductRecord | undefined;
  if (!product) return { response: Response.json({ error: "المنتج غير موجود في الشركة." }, { status: 404 }) };
  return { user: productsGuard.user, company: productsGuard.company, product };
}

export async function GET(_request: Request, context: RouteContext) {
  if (!productVariantsEnabled) return Response.json({ error: "يلزم تطبيق ترحيل Product Variants أولاً." }, { status: 503 });
  const access = await getAccess(context);
  if (!access.product || !access.company || !access.user) {
    return access.response ?? Response.json({ error: "لا توجد صلاحية للمخزون." }, { status: 403 });
  }
  const locations = db.prepare(`
    SELECT l.id AS locationId, l.name AS locationName, COALESCE(ci.quantity, 0) AS quantity
    FROM company_locations l
    LEFT JOIN company_inventory ci ON ci.location_id = l.id AND ci.product_id = ? AND ci.company_id = l.company_id
    WHERE l.company_id = ? AND l.location_type = 'warehouse' AND l.is_active = 1
    ORDER BY l.created_at, l.id
  `).all(access.product.id, access.company.id) as Array<{ locationId: string; locationName: string; quantity: number }>;
  const variants = getProductVariants(access.product.id).filter((variant) => variant.active);
  const allocations: Record<string, CompanyVariantAllocation[]> = {};
  for (const variant of variants) {
    allocations[canonicalOptions(variant.options)] = db.prepare(`
      SELECT location_id AS locationId, quantity FROM company_variant_inventory
      WHERE company_id = ? AND product_id = ? AND variant_id = ?
      ORDER BY location_id
    `).all(access.company.id, access.product.id, variant.id) as CompanyVariantAllocation[];
  }
  const priceRequests = variantPriceRequestsEnabled ? db.prepare(`
    SELECT id, variant_id AS variantId, requester_name AS requesterName,
      old_price AS oldPrice, requested_price AS requestedPrice, status,
      created_at AS createdAt, reviewer_name AS reviewerName,
      reviewed_at AS reviewedAt, review_reason AS reviewReason
    FROM variant_price_requests WHERE product_id = ? AND company_id = ?
    ORDER BY created_at DESC, id DESC LIMIT 300
  `).all(access.product.id, access.company.id) : [];
  return Response.json({ product: access.product, locations, variants, allocations, priceRequests });
}

export async function PUT(request: Request, context: RouteContext) {
  if (!productVariantsEnabled) return Response.json({ error: "يلزم تطبيق ترحيل Product Variants أولاً." }, { status: 503 });
  const access = await getAccess(context);
  if (!access.product || !access.company || !access.user) {
    return access.response ?? Response.json({ error: "لا توجد صلاحية للمخزون." }, { status: 403 });
  }
  const body: unknown = await request.json().catch(() => null);
  const values = body && typeof body === "object" && !Array.isArray(body)
    ? body as { variants?: unknown; allocations?: unknown }
    : {};
  const variants = parseVariantDefinitions(values.variants);
  if (!variants) return Response.json({ error: "تركيبات الخيارات أو كمياتها غير صالحة." }, { status: 400 });
  if (!values.allocations || typeof values.allocations !== "object" || Array.isArray(values.allocations)) {
    return Response.json({ error: "وزّع مخزون كل تركيبة على المستودعات النشطة." }, { status: 400 });
  }
  const knownLocations = new Set((db.prepare(`
    SELECT l.id FROM company_locations l
    WHERE l.company_id = ? AND l.location_type = 'warehouse' AND l.is_active = 1
  `).all(access.company.id) as Array<{ id: string }>).map((location) => location.id));
  const allocations = values.allocations as Record<string, unknown>;
  const normalizedAllocations: Record<string, CompanyVariantAllocation[]> = {};
  for (const [optionsKey, rawRows] of Object.entries(allocations)) {
    if (!Array.isArray(rawRows)) return Response.json({ error: "توزيع المستودع غير صالح." }, { status: 400 });
    const rows: CompanyVariantAllocation[] = [];
    for (const raw of rawRows) {
      if (!raw || typeof raw !== "object") return Response.json({ error: "توزيع المستودع غير صالح." }, { status: 400 });
      const row = raw as { locationId?: unknown; quantity?: unknown };
      if (typeof row.locationId !== "string" || !knownLocations.has(row.locationId) ||
        !Number.isInteger(row.quantity) || (row.quantity as number) < 0 || (row.quantity as number) > 1_000_000) {
        return Response.json({ error: "المستودع أو كمية المخزون غير صالحة." }, { status: 400 });
      }
      rows.push({ locationId: row.locationId, quantity: row.quantity as number });
    }
    normalizedAllocations[optionsKey] = rows;
  }
  const currentPrices = new Map(getProductVariants(access.product.id)
    .map((variant) => [canonicalOptions(variant.options), variant.priceOverride]));
  const requestedPriceChanges = variants.filter((variant) => {
    const key = canonicalOptions(variant.options);
    return currentPrices.has(key)
      ? currentPrices.get(key) !== variant.priceOverride
      : variant.priceOverride !== null;
  });
  if (requestedPriceChanges.length > 0 && !variantPriceRequestsEnabled) {
    return Response.json({ error: "يلزم تفعيل سجل موافقات أسعار الخيارات قبل إرسال التغيير." }, { status: 503 });
  }
  if (requestedPriceChanges.length > 0 && db.prepare(`
    SELECT 1 FROM product_change_requests WHERE product_id = ? AND status = 'pending'
  `).get(access.product.id)) {
    return Response.json({ error: "لدى المنتج تغيير حساس قيد المراجعة بالفعل." }, { status: 409 });
  }
  const stockOnlyVariants = variants.map((variant) => ({
    ...variant,
    priceOverride: currentPrices.get(canonicalOptions(variant.options)) ?? null,
  }));
  let priceRequestIds: string[] = [];
  try {
    const update = db.transaction(() => {
      updateProductVariants(db, access.product!.id, access.user!.id, stockOnlyVariants, normalizedAllocations);
      if (catalogSchemaEnabled) refreshCatalogSearchIndex(db, access.product!.id);
      if (requestedPriceChanges.length > 0) {
        const savedVariants = new Map(getProductVariants(access.product!.id)
          .map((variant) => [canonicalOptions(variant.options), variant]));
        priceRequestIds = createVariantPriceRequests(db, {
          actorId: access.user!.id,
          actorName: access.user!.name,
          productId: access.product!.id,
          companyId: access.company!.id,
          changes: requestedPriceChanges.map((variant) => {
            const saved = savedVariants.get(canonicalOptions(variant.options));
            if (!saved) throw new Error("VARIANT_NOT_FOUND");
            return { variantId: saved.id, priceOverride: variant.priceOverride };
          }),
        });
      }
      writeAuditLog({
        companyId: access.company!.id,
        actorId: access.user!.id,
        actorRole: access.company!.memberRole,
        action: priceRequestIds.length > 0 ? "variant.price.requested" : "inventory.company_variants.updated",
        entityType: "product",
        entityId: access.product!.id,
        changes: { variants: variants.length, priceRequestIds: priceRequestIds.join(",") },
      });
    });
    update.immediate();
  } catch (error) {
    if (error instanceof Error && error.message === "INVALID_COMPANY_ALLOCATION") {
      return Response.json({ error: "يجب أن يساوي توزيع كل تركيبة كميتها، مع الحفاظ على إجمالي كل مستودع." }, { status: 409 });
    }
    if (error instanceof Error && error.message === "ACTIVE_STOCK_REQUIRES_ZERO") {
      return Response.json({ error: "صفّر مخزون الخيار قبل إزالته." }, { status: 409 });
    }
    if (error instanceof Error && error.message === "LEGACY_STOCK_MUST_BE_ALLOCATED") {
      return Response.json({ error: "يجب الحفاظ على إجمالي مخزون المنتج القديم عند تحويله لتركيبات." }, { status: 409 });
    }
    if (error instanceof Error && error.message === "PRICE_REQUEST_PENDING") {
      return Response.json({ error: "لدى إحدى التركيبات طلب سعر قيد المراجعة بالفعل." }, { status: 409 });
    }
    if (error instanceof Error && error.message === "VARIANT_NOT_FOUND") {
      return Response.json({ error: "تعذر ربط طلب السعر بتركيبة محفوظة." }, { status: 409 });
    }
    if (error instanceof Error && error.message === "INVALID_PRICE_CHANGES") {
      return Response.json({ error: "قيمة سعر إحدى التركيبات غير صالحة." }, { status: 400 });
    }
    throw error;
  }
  return Response.json({
    ok: true,
    approvalRequestId: priceRequestIds[0] ?? null,
    approvalRequestIds: priceRequestIds,
    approvalRequired: priceRequestIds.length > 0,
  });
}
