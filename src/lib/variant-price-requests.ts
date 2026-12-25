import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

export type VariantPriceRequestInput = {
  variantId: string;
  priceOverride: number | null;
};

type ProductOwner = {
  id: string;
  seller_id: string | null;
  company_id: string | null;
  price: number;
};

export function createVariantPriceRequests(
  database: Database.Database,
  input: {
    actorId: string;
    actorName: string;
    productId: string;
    companyId?: string;
    changes: VariantPriceRequestInput[];
  },
) {
  const product = database.prepare(`
    SELECT id, seller_id, company_id, price FROM products WHERE id = ?
  `).get(input.productId) as ProductOwner | undefined;
  if (!product) throw new Error("PRODUCT_NOT_FOUND");
  if (product.company_id
    ? input.companyId !== product.company_id
    : !!input.companyId || product.seller_id !== input.actorId) {
    throw new Error("PRODUCT_NOT_OWNED");
  }
  if (input.changes.length > 120 || new Set(input.changes.map((change) => change.variantId)).size !== input.changes.length) {
    throw new Error("INVALID_PRICE_CHANGES");
  }

  const findVariant = database.prepare(`
    SELECT id, price_override AS priceOverride FROM product_variants
    WHERE id = ? AND product_id = ? AND active = 1
  `);
  const hasPending = database.prepare(`
    SELECT 1 FROM variant_price_requests WHERE variant_id = ? AND status = 'pending'
  `);
  const insertRequest = database.prepare(`
    INSERT INTO variant_price_requests (
      id, product_id, variant_id, seller_id, company_id, requested_by, requester_name,
      base_price, old_override, requested_override, old_price, requested_price
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insert = database.transaction(() => {
    const requestIds: string[] = [];
    for (const change of input.changes) {
      if (change.priceOverride !== null &&
        (!Number.isFinite(change.priceOverride) || change.priceOverride < 0 || change.priceOverride > 10_000_000)) {
        throw new Error("INVALID_PRICE_CHANGES");
      }
      const variant = findVariant.get(change.variantId, input.productId) as
        | { id: string; priceOverride: number | null }
        | undefined;
      if (!variant) throw new Error("VARIANT_NOT_FOUND");
      if (variant.priceOverride === change.priceOverride) continue;
      if (hasPending.get(variant.id)) throw new Error("PRICE_REQUEST_PENDING");

      const id = `vpr-${randomUUID()}`;
      insertRequest.run(
        id,
        product.id,
        variant.id,
        product.company_id ? null : product.seller_id,
        product.company_id,
        input.actorId,
        input.actorName,
        product.price,
        variant.priceOverride,
        change.priceOverride,
        variant.priceOverride ?? product.price,
        change.priceOverride ?? product.price,
      );
      requestIds.push(id);
    }
    return requestIds;
  });
  return insert.immediate();
}

export function decideVariantPriceRequest(
  database: Database.Database,
  input: {
    requestId: string;
    decision: "approved" | "rejected";
    adminId: string;
    adminName: string;
    reason: string;
  },
) {
  const decide = database.transaction(() => {
    const request = database.prepare(`
      SELECT r.id, r.product_id AS productId, r.variant_id AS variantId,
        r.company_id AS companyId, r.seller_id AS sellerId,
        r.base_price AS basePrice, r.old_override AS oldOverride,
        r.requested_override AS requestedOverride, r.status, p.price AS currentBasePrice,
        v.price_override AS currentOverride
      FROM variant_price_requests r
      JOIN products p ON p.id = r.product_id
      JOIN product_variants v ON v.id = r.variant_id AND v.product_id = r.product_id
      WHERE r.id = ?
    `).get(input.requestId) as {
      id: string;
      productId: string;
      variantId: string;
      companyId: string | null;
      sellerId: string | null;
      basePrice: number;
      oldOverride: number | null;
      requestedOverride: number | null;
      status: string;
      currentBasePrice: number;
      currentOverride: number | null;
    } | undefined;
    if (!request) throw new Error("PRICE_REQUEST_NOT_FOUND");
    if (request.status !== "pending") throw new Error("PRICE_REQUEST_ALREADY_REVIEWED");
    if (input.decision === "approved" &&
      (request.basePrice !== request.currentBasePrice || request.oldOverride !== request.currentOverride)) {
      throw new Error("PRICE_REQUEST_STALE");
    }
    if (input.decision === "approved") {
      const updated = database.prepare(`
        UPDATE product_variants SET price_override = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND product_id = ? AND active = 1
      `).run(request.requestedOverride, request.variantId, request.productId);
      if (updated.changes !== 1) throw new Error("VARIANT_NOT_FOUND");
    }
    const updatedRequest = database.prepare(`
      UPDATE variant_price_requests SET status = ?, review_reason = ?, reviewed_by = ?,
        reviewer_name = ?, reviewed_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'pending'
    `).run(input.decision, input.decision === "rejected" ? input.reason : "",
      input.adminId, input.adminName, input.requestId);
    if (updatedRequest.changes !== 1) throw new Error("PRICE_REQUEST_ALREADY_REVIEWED");
    return {
      requestId: input.requestId,
      productId: request.productId,
      variantId: request.variantId,
      companyId: request.companyId,
      sellerId: request.sellerId,
      decision: input.decision,
      oldPrice: request.oldOverride ?? request.basePrice,
      newPrice: request.requestedOverride ?? request.basePrice,
    };
  });
  return decide.immediate();
}
