import {
  db,
  catalogSchemaEnabled,
  getProductVariants,
  productVariantsEnabled,
  toProduct,
  type ProductRecord,
  variantPriceRequestsEnabled,
} from "@/lib/db";
import { requireUser } from "@/lib/auth";
import {
  canManageIndependentInventory,
  canonicalOptions,
  parseVariantDefinitions,
  updateProductVariants,
} from "@/lib/product-variants";
import { writeAuditLog } from "@/lib/company";
import { createVariantPriceRequests } from "@/lib/variant-price-requests";
import { refreshCatalogSearchIndex } from "@/lib/catalog-index";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  if (!productVariantsEnabled) {
    return Response.json({ error: "يلزم تطبيق ترحيل Product Variants على قاعدة منفصلة أولاً." }, { status: 503 });
  }
  const guard = await requireUser(["admin", "seller"]);
  if (!guard.user) return guard.response;
  const { id } = await context.params;
  const product = db.prepare("SELECT * FROM products WHERE id = ?").get(id) as ProductRecord | undefined;
  if (!product) return Response.json({ error: "المنتج غير موجود." }, { status: 404 });
  if (!canManageIndependentInventory(guard.user, product)) {
    return Response.json({ error: "لا يمكنك إدارة مخزون منتج بائع آخر." }, { status: 403 });
  }
  const movements = db.prepare(`
    SELECT id, variant_id AS variantId, movement_type AS type, quantity_delta AS quantityDelta,
      stock_before AS stockBefore, stock_after AS stockAfter, reference_id AS referenceId, created_at AS createdAt
    FROM inventory_movements WHERE product_id = ? ORDER BY created_at DESC, id DESC LIMIT 100
  `).all(id);
  const priceRequests = variantPriceRequestsEnabled ? db.prepare(`
    SELECT id, variant_id AS variantId, requester_name AS requesterName,
      old_price AS oldPrice, requested_price AS requestedPrice, status,
      created_at AS createdAt, reviewer_name AS reviewerName,
      reviewed_at AS reviewedAt, review_reason AS reviewReason
    FROM variant_price_requests WHERE product_id = ?
    ORDER BY created_at DESC, id DESC LIMIT 300
  `).all(id) : [];
  return Response.json({ product: toProduct(product, getProductVariants(id)), movements, priceRequests });
}

export async function PUT(request: Request, context: RouteContext) {
  if (!productVariantsEnabled) {
    return Response.json({ error: "يلزم تطبيق ترحيل Product Variants على قاعدة منفصلة أولاً." }, { status: 503 });
  }
  const guard = await requireUser(["admin", "seller"]);
  if (!guard.user) return guard.response;
  if (guard.user.accountType === "company" || guard.user.accountType === "company_employee") {
    return Response.json({ error: "تدار مخزونات منتجات الشركة من لوحة الشركة." }, { status: 403 });
  }
  if (guard.user.role === "seller" && guard.user.sellerStatus !== "approved") {
    return Response.json({ error: "يجب اعتماد حساب البائع أولاً." }, { status: 403 });
  }

  const { id } = await context.params;
  const product = db.prepare("SELECT * FROM products WHERE id = ?").get(id) as ProductRecord | undefined;
  if (!product) return Response.json({ error: "المنتج غير موجود." }, { status: 404 });
  if (!canManageIndependentInventory(guard.user, product)) {
    return Response.json({ error: "لا يمكنك تعديل مخزون منتج بائع آخر." }, { status: 403 });
  }

  const body: unknown = await request.json().catch(() => null);
  const input = body && typeof body === "object" && !Array.isArray(body)
    ? (body as { variants?: unknown }).variants
    : null;
  const variants = parseVariantDefinitions(input);
  if (!variants) return Response.json({ error: "تحقق من تركيبات الخيارات والأسعار والكميات." }, { status: 400 });
  const currentVariants = getProductVariants(id);
  const currentPrices = new Map(currentVariants.map((variant) => [
    canonicalOptions(variant.options),
    variant.priceOverride,
  ]));
  const priceChanges = variants.filter((variant) => {
    const key = canonicalOptions(variant.options);
    return currentPrices.has(key)
      ? currentPrices.get(key) !== variant.priceOverride
      : variant.priceOverride !== null;
  });
  if (guard.user.role === "seller" && priceChanges.length > 0 && !variantPriceRequestsEnabled) {
    return Response.json({ error: "يلزم تفعيل سجل موافقات أسعار الخيارات قبل إرسال التغيير." }, { status: 503 });
  }
  const stockOnlyVariants = guard.user.role === "seller"
    ? variants.map((variant) => ({
      ...variant,
      priceOverride: currentPrices.get(canonicalOptions(variant.options)) ?? null,
    }))
    : variants;
  let priceRequestIds: string[] = [];
  try {
    const update = db.transaction(() => {
      updateProductVariants(db, id, guard.user!.id, stockOnlyVariants);
      if (catalogSchemaEnabled) refreshCatalogSearchIndex(db, id);
      if (guard.user!.role === "seller" && priceChanges.length > 0) {
        const savedVariants = new Map(getProductVariants(id)
          .map((variant) => [canonicalOptions(variant.options), variant]));
        priceRequestIds = createVariantPriceRequests(db, {
          actorId: guard.user!.id,
          actorName: guard.user!.name,
          productId: id,
          changes: priceChanges.map((variant) => {
            const saved = savedVariants.get(canonicalOptions(variant.options));
            if (!saved) throw new Error("VARIANT_NOT_FOUND");
            return { variantId: saved.id, priceOverride: variant.priceOverride };
          }),
        });
      }
      writeAuditLog({
        actorId: guard.user!.id,
        actorRole: guard.user!.role === "admin" ? "platform_admin" : "independent_seller",
        action: priceRequestIds.length > 0 ? "variant.price.requested" : "inventory.variants.updated",
        entityType: "product",
        entityId: id,
        changes: { variants: variants.length, priceRequestIds: priceRequestIds.join(",") },
      });
    });
    update.immediate();
  } catch (error) {
    if (error instanceof Error && error.message === "ACTIVE_STOCK_REQUIRES_ZERO") {
      return Response.json({ error: "صفّر مخزون الخيار قبل إزالته من المنتج." }, { status: 409 });
    }
    if (error instanceof Error && error.message === "LEGACY_STOCK_MUST_BE_ALLOCATED") {
      return Response.json({ error: "يجب أن يساوي مجموع مخزون التركيبات رصيد المنتج الحالي عند التحويل." }, { status: 409 });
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
  const updated = db.prepare("SELECT * FROM products WHERE id = ?").get(id) as ProductRecord;
  return Response.json({
    product: toProduct(updated, getProductVariants(id)),
    approvalRequired: priceRequestIds.length > 0,
    priceRequestIds,
  });
}
