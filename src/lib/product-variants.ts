import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { createNotification } from "./notifications.ts";

export type VariantDefinition = {
  options: Record<string, string>;
  priceOverride: number | null;
  stock: number;
};

export type CompanyVariantAllocation = {
  locationId: string;
  quantity: number;
};

type VariantRow = {
  id: string;
  sku: string;
  options_json: string;
  price_override: number | null;
  stock: number;
  active: number;
};

type InventoryProduct = {
  id: string;
  seller_id: string | null;
  company_id?: string | null;
};

type InventoryActor = {
  id: string;
  role: string;
  sellerStatus?: string;
};

export function canonicalOptions(options: Record<string, string>) {
  return JSON.stringify(Object.fromEntries(
    Object.entries(options).sort(([left], [right]) => left.localeCompare(right)),
  ));
}

export function parseVariantDefinitions(value: unknown): VariantDefinition[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 120) return null;
  const seen = new Set<string>();
  const result: VariantDefinition[] = [];
  let expectedOptionKeys: string | null = null;
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const input = raw as Record<string, unknown>;
    if (!input.options || typeof input.options !== "object" || Array.isArray(input.options)) return null;
    const entries = Object.entries(input.options as Record<string, unknown>);
    if (entries.length > 10 || entries.some(([key, item]) =>
      !key.trim() || key.trim().length > 40 || typeof item !== "string" || !item.trim() || item.trim().length > 80)) return null;
    const options = Object.fromEntries(entries.map(([key, item]) => [key.trim(), (item as string).trim()]));
    const optionKeys = Object.keys(options).sort().join("\u0000");
    if (expectedOptionKeys !== null && expectedOptionKeys !== optionKeys) return null;
    expectedOptionKeys = optionKeys;
    const key = canonicalOptions(options);
    if (seen.has(key)) return null;
    seen.add(key);
    const priceOverride = input.priceOverride === null ? null : input.priceOverride;
    if (priceOverride !== null && (typeof priceOverride !== "number" || !Number.isFinite(priceOverride) || priceOverride < 0 || priceOverride > 10_000_000)) return null;
    if (!Number.isInteger(input.stock) || (input.stock as number) < 0 || (input.stock as number) > 1_000_000) return null;
    result.push({ options, priceOverride, stock: input.stock as number });
  }
  if (result.some((variant) => Object.keys(variant.options).length === 0) && result.length > 1) return null;
  return result;
}

export function canManageIndependentInventory(actor: InventoryActor, product: InventoryProduct) {
  if (product.company_id) return false;
  if (actor.role === "admin") return true;
  return actor.role === "seller" && actor.sellerStatus === "approved" &&
    product.seller_id === actor.id;
}

export function updateProductVariants(
  database: Database.Database,
  productId: string,
  actorId: string,
  definitions: VariantDefinition[],
  companyAllocations?: Record<string, CompanyVariantAllocation[]>,
) {
  const update = database.transaction(() => {
    const existing = database.prepare(`
      SELECT id, sku, options_json, price_override, stock, active
      FROM product_variants WHERE product_id = ?
    `).all(productId) as VariantRow[];
    const existingByOptions = new Map(existing.map((variant) => [variant.options_json, variant]));
    const submittedKeys = new Set(definitions.map((variant) => canonicalOptions(variant.options)));
    const legacy = existing.find((variant) => variant.active === 1 &&
      Object.keys(JSON.parse(variant.options_json) as Record<string, string>).length === 0);
    const convertingLegacy = !!legacy && definitions.every((variant) => Object.keys(variant.options).length > 0);
    if (convertingLegacy && definitions.reduce((sum, variant) => sum + variant.stock, 0) !== legacy.stock) {
      throw new Error("LEGACY_STOCK_MUST_BE_ALLOCATED");
    }
    for (const variant of existing) {
      if (convertingLegacy && variant.id === legacy.id) continue;
      if (variant.active === 1 && variant.stock > 0 && !submittedKeys.has(canonicalOptions(JSON.parse(variant.options_json) as Record<string, string>))) {
        throw new Error("ACTIVE_STOCK_REQUIRES_ZERO");
      }
    }

    const insertMovement = database.prepare(`
      INSERT INTO inventory_movements (
        id, product_id, variant_id, actor_user_id, movement_type,
        quantity_delta, stock_before, stock_after, reference_id
      ) VALUES (?, ?, ?, ?, 'adjustment', ?, ?, ?, ?)
    `);
    if (convertingLegacy && legacy.stock > 0) {
      database.prepare(`
        UPDATE product_variants SET stock = 0, active = 0, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND product_id = ?
      `).run(legacy.id, productId);
      insertMovement.run(randomUUID(), productId, legacy.id, actorId,
        -legacy.stock, legacy.stock, 0, "legacy-stock-allocation");
    }
    for (const definition of definitions) {
      const optionsJson = canonicalOptions(definition.options);
      const current = existingByOptions.get(optionsJson);
      if (current) {
        database.prepare(`
          UPDATE product_variants SET price_override = ?, stock = ?, active = 1,
            updated_at = CURRENT_TIMESTAMP WHERE id = ? AND product_id = ?
        `).run(definition.priceOverride, definition.stock, current.id, productId);
        if (definition.stock !== current.stock) {
          insertMovement.run(randomUUID(), productId, current.id, actorId,
            definition.stock - current.stock, current.stock, definition.stock, "seller-adjustment");
        }
      } else {
        const id = randomUUID();
        const sku = `NV-${randomUUID().replaceAll("-", "").slice(0, 20).toUpperCase()}`;
        database.prepare(`
          INSERT INTO product_variants (id, product_id, sku, options_json, price_override, stock, active)
          VALUES (?, ?, ?, ?, ?, ?, 1)
        `).run(id, productId, sku, optionsJson, definition.priceOverride, definition.stock);
        if (definition.stock > 0) {
          insertMovement.run(randomUUID(), productId, id, actorId,
            definition.stock, 0, definition.stock, "seller-adjustment");
        }
      }
    }
    for (const variant of existing) {
      const key = canonicalOptions(JSON.parse(variant.options_json) as Record<string, string>);
      if (!submittedKeys.has(key)) {
        database.prepare(`
          UPDATE product_variants SET active = 0, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND product_id = ? AND stock = 0
        `).run(variant.id, productId);
      }
    }

    const active = database.prepare(`
      SELECT id, options_json, stock FROM product_variants WHERE product_id = ? AND active = 1
    `).all(productId) as Array<{ id: string; options_json: string; stock: number }>;
    const watchTable = database.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='back_in_stock_watch'",
    ).get();
    if (watchTable) {
      for (const variant of active) {
        const previous = existing.find((row) => row.id === variant.id);
        if (previous && previous.stock === 0 && variant.stock > 0) {
          const watchers = database.prepare(`
            SELECT user_id AS userId
            FROM back_in_stock_watch
            WHERE product_id=? AND variant_id=? AND is_active=1 AND notified_at IS NULL
          `).all(productId, variant.id) as Array<{ userId: string }>;
          const product = database.prepare("SELECT name FROM products WHERE id=?")
            .get(productId) as { name: string } | undefined;
          for (const watcher of watchers) {
            createNotification(database, {
              userId: watcher.userId,
              type: "back_in_stock",
              title: "عاد المنتج للمخزون",
              body: `${product?.name ?? "منتج NOVA"} عاد متوفراً الآن.`,
              entityType: "product",
              entityId: productId,
              dedupeKey: `stock:${productId}:${variant.id}:restocked`,
            });
            database.prepare(`
              UPDATE back_in_stock_watch
              SET notified_at=CURRENT_TIMESTAMP,is_active=0
              WHERE product_id=? AND variant_id=? AND user_id=?
            `).run(productId, variant.id, watcher.userId);
          }
        }
      }
    }
    const currentProduct = database.prepare("SELECT colors, sizes, company_id FROM products WHERE id = ?")
      .get(productId) as { colors: string; sizes: string; company_id: string | null };
    const colors = new Set<string>();
    const sizes = new Set<string>();
    let hasConfiguredOptions = false;
    for (const variant of active) {
      const options = JSON.parse(variant.options_json) as Record<string, string>;
      hasConfiguredOptions ||= Object.keys(options).length > 0;
      for (const [name, value] of Object.entries(options)) {
        if (["color", "colour", "اللون"].includes(name.toLocaleLowerCase())) colors.add(value);
        if (["size", "المقاس"].includes(name.toLocaleLowerCase())) sizes.add(value);
      }
    }
    if (currentProduct.company_id && companyAllocations) {
      const locationTotals = new Map((database.prepare(`
        SELECT ci.location_id, ci.quantity FROM company_inventory ci
        JOIN company_locations l ON l.id = ci.location_id AND l.company_id = ci.company_id
        WHERE ci.company_id = ? AND ci.product_id = ? AND l.location_type = 'warehouse' AND l.is_active = 1
      `).all(currentProduct.company_id, productId) as Array<{ location_id: string; quantity: number }>)
        .map((row) => [row.location_id, row.quantity]));
      const nextLocationTotals = new Map<string, number>();
      const activeByOptions = new Map(active.map((variant) => [variant.options_json, variant]));
      for (const definition of definitions) {
        const key = canonicalOptions(definition.options);
        const variant = activeByOptions.get(key);
        const allocations = companyAllocations[key];
        if (!variant || !Array.isArray(allocations)) throw new Error("INVALID_COMPANY_ALLOCATION");
        const seenLocations = new Set<string>();
        let variantTotal = 0;
        for (const allocation of allocations) {
          if (!locationTotals.has(allocation.locationId) || seenLocations.has(allocation.locationId) ||
            !Number.isInteger(allocation.quantity) || allocation.quantity < 0) {
            throw new Error("INVALID_COMPANY_ALLOCATION");
          }
          seenLocations.add(allocation.locationId);
          variantTotal += allocation.quantity;
          nextLocationTotals.set(allocation.locationId,
            (nextLocationTotals.get(allocation.locationId) ?? 0) + allocation.quantity);
        }
        if (variantTotal !== variant.stock) throw new Error("INVALID_COMPANY_ALLOCATION");
      }
      const currentCompanyTotal = [...locationTotals.values()].reduce((sum, quantity) => sum + quantity, 0);
      const nextCompanyTotal = [...nextLocationTotals.values()].reduce((sum, quantity) => sum + quantity, 0);
      if (nextCompanyTotal !== currentCompanyTotal) throw new Error("INVALID_COMPANY_ALLOCATION");
      database.prepare(`
        UPDATE company_variant_inventory SET quantity = 0, updated_by = ?, updated_at = CURRENT_TIMESTAMP
        WHERE company_id = ? AND product_id = ?
      `).run(actorId, currentProduct.company_id, productId);
      for (const [optionsKey, allocations] of Object.entries(companyAllocations)) {
        const variant = activeByOptions.get(optionsKey);
        if (!variant) throw new Error("INVALID_COMPANY_ALLOCATION");
        for (const allocation of allocations) {
          database.prepare(`
            INSERT INTO company_variant_inventory (
              company_id, location_id, product_id, variant_id, quantity, updated_by, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(location_id, variant_id) DO UPDATE SET
              quantity = excluded.quantity, updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP
          `).run(currentProduct.company_id, allocation.locationId, productId, variant.id,
            allocation.quantity, actorId);
        }
      }
    }
    database.prepare(`
      UPDATE products SET stock = ?, colors = ?, sizes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(
      active.reduce((sum, variant) => sum + variant.stock, 0),
      hasConfiguredOptions ? JSON.stringify([...colors]) : currentProduct.colors,
      hasConfiguredOptions ? JSON.stringify([...sizes]) : currentProduct.sizes,
      productId,
    );
  });
  update.immediate();
}

export function reserveVariantStock(
  database: Database.Database,
  input: { productId: string; variantId: string; quantity: number; actorId: string; referenceId: string },
) {
  const current = database.prepare(`
    SELECT stock FROM product_variants WHERE id = ? AND product_id = ? AND active = 1
  `).get(input.variantId, input.productId) as { stock: number } | undefined;
  if (!current || current.stock < input.quantity) throw new Error("INSUFFICIENT_STOCK");
  const variantResult = database.prepare(`
    UPDATE product_variants SET stock = stock - ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND product_id = ? AND active = 1 AND stock >= ?
  `).run(input.quantity, input.variantId, input.productId, input.quantity);
  if (variantResult.changes !== 1) throw new Error("INSUFFICIENT_STOCK");
  const productResult = database.prepare("UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?")
    .run(input.quantity, input.productId, input.quantity);
  if (productResult.changes !== 1) throw new Error("INSUFFICIENT_STOCK");
  database.prepare(`
    INSERT INTO inventory_movements (
      id, product_id, variant_id, actor_user_id, movement_type,
      quantity_delta, stock_before, stock_after, reference_id
    ) VALUES (?, ?, ?, ?, 'sale', ?, ?, ?, ?)
  `).run(randomUUID(), input.productId, input.variantId, input.actorId,
    -input.quantity, current.stock, current.stock - input.quantity, input.referenceId);
}

export function restoreVariantSaleIdempotent(
  database: Database.Database,
  input: { orderId: string; actorId: string },
) {
  const items = database.prepare(`
    SELECT oi.product_id, oi.variant_id, oi.quantity, p.company_id
    FROM order_items oi
    LEFT JOIN products p ON p.id=oi.product_id
    WHERE oi.order_id=?
  `).all(input.orderId) as Array<{
    product_id: string|null;
    variant_id: string|null;
    quantity: number;
    company_id: string|null;
  }>;

  let restored = 0;
  for (const item of items) {
    if (!item.product_id) continue;
    if (item.variant_id) {
      const existing = database.prepare(`
        SELECT 1 FROM inventory_movements
        WHERE reference_id=? AND variant_id=? AND movement_type='adjustment' AND quantity_delta>0
      `).get(input.orderId,item.variant_id);
      if (existing) continue;

      const variant = database.prepare(`
        SELECT stock FROM product_variants WHERE id=? AND product_id=? AND active=1
      `).get(item.variant_id,item.product_id) as {stock:number}|undefined;
      if (!variant) continue;

      database.prepare(`
        UPDATE product_variants SET stock=stock+?,updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND product_id=? AND active=1
      `).run(item.quantity,item.variant_id,item.product_id);
      database.prepare(`
        UPDATE products SET stock=stock+?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND stock>=0
      `).run(item.quantity,item.product_id);

      if (item.company_id) {
        const location = database.prepare(`
          SELECT cvi.location_id,cvi.quantity
          FROM company_variant_inventory cvi
          JOIN company_locations l ON l.id=cvi.location_id AND l.company_id=cvi.company_id
          WHERE cvi.company_id=? AND cvi.variant_id=? AND l.is_active=1 AND l.location_type='warehouse'
          ORDER BY cvi.location_id LIMIT 1
        `).get(item.company_id,item.variant_id) as {location_id:string;quantity:number}|undefined;
        if (location) {
          database.prepare(`
            UPDATE company_variant_inventory SET quantity=quantity+?,updated_by=?,updated_at=CURRENT_TIMESTAMP
            WHERE company_id=? AND location_id=? AND variant_id=?
          `).run(item.quantity,input.actorId,item.company_id,location.location_id,item.variant_id);
        }
      }

      database.prepare(`
        INSERT INTO inventory_movements
          (id,product_id,variant_id,actor_user_id,movement_type,quantity_delta,stock_before,stock_after,reference_id)
        VALUES (?, ?, ?, ?, 'adjustment', ?, ?, ?, ?)
      `).run(randomUUID(),item.product_id,item.variant_id,input.actorId,item.quantity,variant.stock,variant.stock+item.quantity,input.orderId);
      restored += item.quantity;
    } else {
      const existing = database.prepare(`
        SELECT 1 FROM inventory_movements
        WHERE reference_id=? AND product_id=? AND variant_id IS NULL AND movement_type='adjustment' AND quantity_delta>0
      `).get(input.orderId,item.product_id);
      if (existing) continue;
      const product = database.prepare("SELECT stock FROM products WHERE id=?").get(item.product_id) as {stock:number}|undefined;
      if (!product) continue;
      database.prepare("UPDATE products SET stock=stock+?,updated_at=CURRENT_TIMESTAMP WHERE id=?")
        .run(item.quantity,item.product_id);
      database.prepare(`
        INSERT INTO inventory_movements
          (id,product_id,variant_id,actor_user_id,movement_type,quantity_delta,stock_before,stock_after,reference_id)
        VALUES (?, ?, NULL, ?, 'adjustment', ?, ?, ?, ?)
      `).run(randomUUID(),item.product_id,input.actorId,item.quantity,product.stock,product.stock+item.quantity,input.orderId);
      restored += item.quantity;
    }
  }
  return restored;
}

export function reserveVariantStockIdempotent(
  database: Database.Database,
  input: { storeProfileId: string; locationId: string; productId: string; variantId: string; quantity: number; actorId: string; referenceId: string },
) {
  if (!Number.isInteger(input.quantity) || input.quantity <= 0) throw new Error("INVALID_RESERVATION");
  const reservation = database.prepare(`
    SELECT id,status,quantity FROM inventory_reservations
    WHERE reference_id=? AND variant_id=? AND store_profile_id=?
  `).get(input.referenceId,input.variantId,input.storeProfileId) as
    | {id:string;status:string;quantity:number}|undefined;
  if (reservation) {
    if (reservation.status === "reserved") return reservation.id;
    throw new Error("RESERVATION_ALREADY_FINALIZED");
  }
  const row = database.prepare(`
    SELECT quantity FROM company_variant_inventory
    WHERE company_id=(SELECT company_id FROM seller_store_profiles WHERE id=?)
      AND location_id=? AND variant_id=? AND product_id=?
  `).get(input.storeProfileId,input.locationId,input.variantId,input.productId) as {quantity:number}|undefined;
  if (!row || row.quantity < input.quantity) throw new Error("INSUFFICIENT_STOCK");
  const update = database.prepare(`
    UPDATE company_variant_inventory SET quantity=quantity-?,updated_by=?,updated_at=CURRENT_TIMESTAMP
    WHERE company_id=(SELECT company_id FROM seller_store_profiles WHERE id=?)
      AND location_id=? AND variant_id=? AND product_id=? AND quantity>=?
  `).run(input.quantity,input.actorId,input.storeProfileId,input.locationId,input.variantId,input.productId,input.quantity);
  if (update.changes !== 1) throw new Error("INSUFFICIENT_STOCK");
  const id=randomUUID();
  database.prepare(`
    INSERT INTO inventory_reservations
      (id,store_profile_id,location_id,product_id,variant_id,quantity,reference_id,status)
    VALUES (?,?,?,?,?,?,?, 'reserved')
  `).run(id,input.storeProfileId,input.locationId,input.productId,input.variantId,input.quantity,input.referenceId);
  return id;
}

export function releaseVariantReservation(
  database: Database.Database,
  input: { storeProfileId: string; reservationId: string; actorId: string; reason?: string },
) {
  const reservation = database.prepare(`
    SELECT id,location_id,variant_id,product_id,quantity,status
    FROM inventory_reservations WHERE id=? AND store_profile_id=?
  `).get(input.reservationId,input.storeProfileId) as
    | {id:string;location_id:string;variant_id:string;product_id:string;quantity:number;status:string}|undefined;
  if (!reservation) throw new Error("RESERVATION_NOT_FOUND");
  if (reservation.status !== "reserved") return false;
  const update=database.prepare(`
    UPDATE inventory_reservations SET status='cancelled',released_by=?,released_at=CURRENT_TIMESTAMP
    WHERE id=? AND status='reserved'
  `).run(input.actorId,reservation.id);
  if(update.changes!==1)return false;
  database.prepare(`
    UPDATE company_variant_inventory SET quantity=quantity+?,updated_by=?,updated_at=CURRENT_TIMESTAMP
    WHERE company_id=(SELECT company_id FROM seller_store_profiles WHERE id=?)
      AND location_id=? AND variant_id=? AND product_id=?
  `).run(reservation.quantity,input.actorId,input.storeProfileId,reservation.location_id,reservation.variant_id,reservation.product_id);
  database.prepare(`
    INSERT INTO inventory_movements
      (id,product_id,variant_id,actor_user_id,movement_type,quantity_delta,stock_before,stock_after,reference_id)
    SELECT ?,?,?,?, 'return', ?,0,?,?
  `).run(randomUUID(),reservation.product_id,reservation.variant_id,input.actorId,reservation.quantity,reservation.quantity,reservation.id);
  return true;
}
