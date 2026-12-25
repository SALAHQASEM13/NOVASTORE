import { db } from "@/lib/db";
import { randomUUID } from "node:crypto";
import { requireCompanyPermission, writeAuditLog } from "@/lib/company";

export async function GET() {
  const guard = await requireCompanyPermission("finance.read");
  if (!guard.user || !guard.company) return guard.response;
  const profile = db.prepare("SELECT id FROM seller_store_profiles WHERE company_id=?").get(guard.company.id) as { id:string }|undefined;
  if (!profile) return Response.json({ rules: [], ledger: [], summary: { gross:0,commission:0,net:0 } });
  const rules = db.prepare(`
    SELECT id,store_profile_id AS storeProfileId,category_id AS categoryId,commission_percent AS commissionPercent,
      is_active AS active,created_at AS createdAt
    FROM store_commission_rules
    WHERE store_profile_id=? OR store_profile_id IS NULL
    ORDER BY created_at DESC
  `).all(profile.id);
  const ledger = db.prepare(`
    SELECT id,order_id AS orderId,order_item_id AS orderItemId,gross_amount AS grossAmount,
      commission_percent AS commissionPercent,commission_amount AS commissionAmount,
      net_amount AS netAmount,status,note,settled_at AS settledAt,created_at AS createdAt
    FROM commission_ledger WHERE store_profile_id=? ORDER BY created_at DESC
  `).all(profile.id);
  const summary = db.prepare(`
    SELECT COALESCE(SUM(gross_amount),0) AS gross,COALESCE(SUM(commission_amount),0) AS commission,
      COALESCE(SUM(net_amount),0) AS net
    FROM commission_ledger WHERE store_profile_id=? AND status IN ('settleable','settled')
  `).get(profile.id) as {gross:number;commission:number;net:number};
  return Response.json({ rules, ledger, summary });
}

export async function POST(request: Request) {
  const guard = await requireCompanyPermission("finance.read");
  if (!guard.user || !guard.company) return guard.response;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return Response.json({ error:"بيانات المالية غير صالحة." },{status:400});
  const values = body as { commissionPercent?:unknown; categoryId?:unknown; ledgerId?:unknown; settle?:unknown };
  let profile=db.prepare("SELECT id FROM seller_store_profiles WHERE company_id=?").get(guard.company.id) as {id:string}|undefined;
  if (!profile) {
    const id=randomUUID();
    db.prepare(`
      INSERT INTO seller_store_profiles (id,owner_user_id,company_id,store_name,store_slug,status)
      VALUES (?,?,?,?,?,?)
    `).run(id,guard.company.ownerUserId,guard.company.id,guard.company.name,id,"active");
    profile={id};
  }
  if (values.ledgerId !== undefined) {
    if(!guard.company.isOwner) return Response.json({error:"اعتماد التسوية متاح للمالك أو مدير مخول."},{status:403});
    if(typeof values.ledgerId !== "string") return Response.json({error:"معرف مستحق غير صالح."},{status:400});
    const row=db.prepare("SELECT id,status FROM commission_ledger WHERE id=? AND store_profile_id=?")
      .get(values.ledgerId,profile.id) as {id:string;status:string}|undefined;
    if(!row) return Response.json({error:"سجل المستحقات غير موجود."},{status:404});
    if(row.status==="settled") return Response.json({error:"تم تسوية هذا السجل مسبقاً."},{status:409});
    if(row.status==="pending"||row.status==="returned"||row.status==="cancelled") return Response.json({error:"لا يعتبر هذا المبلغ مستحقاً بعد."},{status:409});
    db.transaction(()=>{
      db.prepare("UPDATE commission_ledger SET status='settled',settled_by=?,settled_at=CURRENT_TIMESTAMP WHERE id=?")
        .run(guard.user!.id,row.id);
      writeAuditLog({companyId:guard.company!.id,actorId:guard.user!.id,actorRole:guard.company!.memberRole,
        action:"commission.settled",entityType:"commission_ledger",entityId:row.id,changes:{status:"settled"}});
    })();
    return Response.json({ok:true});
  }
  if(!guard.company.isOwner) return Response.json({error:"تعديل نسب العمولة متاح للمالك فقط."},{status:403});
  if(typeof values.commissionPercent !== "number" || !Number.isFinite(values.commissionPercent) ||
    values.commissionPercent<0||values.commissionPercent>100) return Response.json({error:"نسبة العمولة غير صالحة."},{status:400});
  const categoryId=typeof values.categoryId==="string"&&values.categoryId ? values.categoryId:null;
  if(categoryId&& !db.prepare("SELECT id FROM product_categories WHERE id=?").get(categoryId)) {
    return Response.json({error:"التصنيف غير موجود."},{status:404});
  }
  const id=randomUUID();
  db.prepare(`
    INSERT INTO store_commission_rules
      (id,store_profile_id,category_id,commission_percent,is_active,created_by)
    VALUES (?,?,?,?,1,?)
  `).run(id,profile.id,categoryId,values.commissionPercent,guard.user.id);
  writeAuditLog({companyId:guard.company.id,actorId:guard.user.id,actorRole:"owner",
    action:"commission.rule.created",entityType:"commission_rule",entityId:id,
    changes:{commissionPercent:values.commissionPercent,categoryId}});
  return Response.json({id},{status:201});
}
