import { db } from "@/lib/db";
import { currentUser } from "@/lib/auth";
import { ensureSellerLimits, getCompanyAccess, requireCompanyPermission, writeAuditLog } from "@/lib/company";

export async function GET() {
  const user = await currentUser();
  if (!user) return Response.json({ error: "يلزم تسجيل الدخول أولاً." }, { status: 401 });
  const access = await getCompanyAccess(user);
  if (!access) return Response.json({ error: "لا توجد شركة مرتبطة بهذا الحساب." }, { status: 404 });

  if (!access.isOwner) {
    return Response.json({
      company: { id: access.id, tradingName: access.name, verificationStatus: access.verificationStatus },
      role: access.memberRole,
      permissions: access.permissions,
    });
  }

  const profile = db.prepare(`
    SELECT id, legal_name AS legalName, trading_name AS tradingName,
      registration_number AS registrationNumber, business_activity AS businessActivity,
      verification_status AS verificationStatus, review_reason AS reviewReason,
      is_active AS active, created_at AS createdAt
    FROM companies WHERE id = ?
  `).get(access.id);
  const documents = db.prepare(`
    SELECT id, document_type AS documentType, content_type AS contentType,
      byte_size AS byteSize, created_at AS createdAt
    FROM company_documents WHERE company_id = ? ORDER BY created_at DESC
  `).all(access.id);
  const limits = ensureSellerLimits(access.ownerUserId);
  const usage = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM products WHERE company_id = ?) AS products,
      (SELECT COUNT(*) FROM company_memberships WHERE company_id = ? AND is_active = 1) +
        (SELECT COUNT(*) FROM company_invitations WHERE company_id = ? AND status = 'pending' AND expires_at > ?) AS employees,
      (SELECT COUNT(*) FROM company_locations WHERE company_id = ? AND is_active = 1) AS locations
  `).get(access.id, access.id, access.id, new Date().toISOString(), access.id) as {
    products: number; employees: number; locations: number;
  };
  return Response.json({
    company: profile,
    documents,
    limits: {
      ...limits,
      usedProducts: usage.products,
      usedEmployees: usage.employees,
      usedLocations: usage.locations,
    },
    role: "owner",
    permissions: access.permissions,
  });
}

export async function PATCH(request: Request) {
  const guard = await requireCompanyPermission("team.manage", { allowPending: true });
  if (!guard.user || !guard.company) return guard.response;
  if (!guard.company.isOwner) return Response.json({ error: "تعديل بيانات الشركة متاح للمالك فقط." }, { status: 403 });

  const body: unknown = await request.json().catch(() => null);
  const values = body && typeof body === "object"
    ? body as { legalName?: unknown; tradingName?: unknown; registrationNumber?: unknown; businessActivity?: unknown }
    : {};
  const existing = db.prepare(`
    SELECT legal_name, trading_name, registration_number, business_activity
    FROM companies WHERE id = ?
  `).get(guard.company.id) as {
    legal_name: string; trading_name: string; registration_number: string; business_activity: string;
  };
  const fields = {
    legalName: values.legalName ?? existing.legal_name,
    tradingName: values.tradingName ?? existing.trading_name,
    registrationNumber: values.registrationNumber ?? existing.registration_number,
    businessActivity: values.businessActivity ?? existing.business_activity,
  };
  if (
    typeof fields.legalName !== "string" || fields.legalName.trim().length < 2 || fields.legalName.length > 160 ||
    typeof fields.tradingName !== "string" || fields.tradingName.trim().length < 2 || fields.tradingName.length > 160 ||
    typeof fields.registrationNumber !== "string" || fields.registrationNumber.trim().length < 2 || fields.registrationNumber.length > 80 ||
    typeof fields.businessActivity !== "string" || fields.businessActivity.trim().length < 3 || fields.businessActivity.length > 240
  ) {
    return Response.json({ error: "بيانات الشركة غير صالحة." }, { status: 400 });
  }
  const legalName = fields.legalName.trim();
  const tradingName = fields.tradingName.trim();
  const registrationNumber = fields.registrationNumber.trim();
  const businessActivity = fields.businessActivity.trim();

  try {
    db.transaction(() => {
      db.prepare(`
        UPDATE companies SET legal_name = ?, trading_name = ?, registration_number = ?,
          business_activity = ?, verification_status = 'pending', review_reason = '',
          reviewed_by = NULL, reviewed_at = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        legalName,
        tradingName,
        registrationNumber,
        businessActivity,
        guard.company!.id,
      );
      db.prepare("UPDATE users SET seller_status = 'pending' WHERE id = ?").run(guard.user!.id);
      writeAuditLog({
        companyId: guard.company!.id,
        actorId: guard.user!.id,
        actorRole: "owner",
        action: "company.profile.updated",
        entityType: "company",
        entityId: guard.company!.id,
        changes: { verificationStatus: "pending" },
      });
    })();
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
      return Response.json({ error: "رقم تسجيل الشركة مستخدم مسبقاً." }, { status: 409 });
    }
    throw error;
  }
  return Response.json({ ok: true, verificationStatus: "pending" });
}
