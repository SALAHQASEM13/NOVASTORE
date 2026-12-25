import { db } from "@/lib/db";
import { requireCompanyPermission } from "@/lib/company";

export async function GET() {
  const guard=await requireCompanyPermission("inventory.read");
  if(!guard.user||!guard.company)return guard.response;
  const profile=db.prepare("SELECT id FROM seller_store_profiles WHERE company_id=?").get(guard.company.id) as {id:string}|undefined;
  if(!profile)return Response.json({ alerts:[],unacknowledged:0,lowStock:[],outOfStock:[] });
  const lowAndOut=db.prepare(`
    SELECT v.id AS variantId,v.sku,p.id AS productId,p.name AS productName,v.options_json AS optionsJson,
      v.stock AS stock,COALESCE(s.low_stock_threshold,5) AS threshold
    FROM product_variants v JOIN products p ON p.id=v.product_id
    LEFT JOIN inventory_alert_settings s ON s.variant_id=v.id AND s.store_profile_id=?
    WHERE p.company_id=? AND v.active=1
      AND v.stock<=COALESCE(s.low_stock_threshold,5)
    ORDER BY v.stock ASC,p.name,v.sku
  `).all(profile.id,guard.company.id) as Array<{variantId:string;sku:string;stock:number;threshold:number}>;
  const alerts=db.prepare(`
    SELECT id,variant_id AS variantId,alert_type AS alertType,stock_after AS stockAfter,
      acknowledged_at AS acknowledgedAt,created_at AS createdAt
    FROM inventory_alert_events WHERE store_profile_id=? AND acknowledged_at IS NULL
    ORDER BY created_at DESC
  `).all(profile.id);
  return Response.json({
    alerts,
    unacknowledged:alerts.length,
    lowStock:lowAndOut.filter((row)=>row.stock>0),
    outOfStock:lowAndOut.filter((row)=>row.stock===0),
  });
}
