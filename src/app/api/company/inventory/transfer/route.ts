import { db } from "@/lib/db";
import { randomUUID } from "node:crypto";
import { requireCompanyPermission, writeAuditLog } from "@/lib/company";

export async function POST(request: Request) {
  const guard = await requireCompanyPermission("inventory.write");
  if (!guard.user || !guard.company) return guard.response;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return Response.json({ error:"بيانات النقل غير صالحة." },{status:400});
  const values = body as { fromLocationId?: unknown; toLocationId?: unknown; variantId?: unknown; quantity?: unknown };
  if (typeof values.fromLocationId !== "string" || typeof values.toLocationId !== "string" ||
    typeof values.variantId !== "string" || !Number.isInteger(values.quantity) ||
    (values.quantity as number) <= 0 || (values.quantity as number)>1000000 ||
    values.fromLocationId === values.toLocationId) {
    return Response.json({error:"تحقق من المستودعين والتركيبة والكمية."},{status:400});
  }
  const quantity = values.quantity as number;
  try {
    const transfer = db.transaction(() => {
      const locations = db.prepare(`
        SELECT id,location_type,is_active FROM company_locations
        WHERE company_id=? AND id IN (?,?)
      `).all(guard.company!.id,values.fromLocationId,values.toLocationId) as Array<{id:string;location_type:string;is_active:number}>;
      if (locations.length !== 2 || locations.some((location)=>location.location_type!=="warehouse"||location.is_active!==1)) throw new Error("LOCATION_INVALID");
      const variant = db.prepare(`
        SELECT id,product_id,stock FROM product_variants WHERE id=? AND product_id IN
          (SELECT id FROM products WHERE company_id=?)
      `).get(values.variantId,guard.company!.id) as {id:string;product_id:string;stock:number}|undefined;
      if (!variant) throw new Error("VARIANT_INVALID");
      const fromRow = db.prepare(`
        SELECT quantity FROM company_variant_inventory
        WHERE company_id=? AND location_id=? AND variant_id=?
      `).get(guard.company!.id,values.fromLocationId,variant.id) as {quantity:number}|undefined;
      if (!fromRow || fromRow.quantity < quantity) throw new Error("INSUFFICIENT_LOCATION_STOCK");
      const transferId=randomUUID();
      const decrease=db.prepare(`
        UPDATE company_variant_inventory SET quantity=quantity-?,updated_by=?,updated_at=CURRENT_TIMESTAMP
        WHERE company_id=? AND location_id=? AND variant_id=? AND quantity>=?
      `).run(quantity,guard.user!.id,guard.company!.id,values.fromLocationId,variant.id,quantity);
      if(decrease.changes!==1) throw new Error("INSUFFICIENT_LOCATION_STOCK");
      db.prepare(`
        INSERT INTO company_variant_inventory (company_id,location_id,product_id,variant_id,quantity,updated_by)
        VALUES (?,?,?,?,?,?)
        ON CONFLICT(location_id,variant_id) DO UPDATE SET quantity=quantity+excluded.quantity,
          updated_by=excluded.updated_by,updated_at=CURRENT_TIMESTAMP
      `).run(guard.company!.id,values.toLocationId,variant.product_id,variant.id,quantity,guard.user!.id);
      const toRow=db.prepare(`
        SELECT quantity FROM company_variant_inventory
        WHERE company_id=? AND location_id=? AND variant_id=?
      `).get(guard.company!.id,values.toLocationId,variant.id) as {quantity:number};
      db.prepare(`
        INSERT INTO inventory_movements (id,product_id,variant_id,actor_user_id,movement_type,quantity_delta,stock_before,stock_after,reference_id)
        VALUES (?,?,?,?, 'adjustment', ?, ?, ?, ?)
      `).run(randomUUID(),variant.product_id,variant.id,guard.user!.id,-quantity,fromRow.quantity,fromRow.quantity-quantity,transferId);
      db.prepare(`
        INSERT INTO inventory_movements (id,product_id,variant_id,actor_user_id,movement_type,quantity_delta,stock_before,stock_after,reference_id)
        VALUES (?,?,?,?, 'adjustment', ?, ?, ?, ?)
      `).run(randomUUID(),variant.product_id,variant.id,guard.user!.id,quantity,toRow.quantity-quantity,toRow.quantity,transferId);
      writeAuditLog({
        companyId:guard.company!.id,actorId:guard.user!.id,actorRole:guard.company!.memberRole,
        action:"inventory.transfer",entityType:"inventory_transfer",entityId:transferId,
        changes:{
          fromLocationId:String(values.fromLocationId),
          toLocationId:String(values.toLocationId),
          variantId:variant.id,
          quantity,
        },
      });
      return transferId;
    }).immediate();
    return Response.json({ ok:true,transferId:transfer });
  } catch(error) {
    if(error instanceof Error && ["LOCATION_INVALID","VARIANT_INVALID"].includes(error.message)) {
      return Response.json({error:"المستودع أو التركيبة غير صالحة ضمن شركتك."},{status:404});
    }
    if(error instanceof Error && error.message==="INSUFFICIENT_LOCATION_STOCK") {
      return Response.json({error:"المخزون في المستودع المصدر أقل من الكمية المطلوبة."},{status:409});
    }
    throw error;
  }
}
