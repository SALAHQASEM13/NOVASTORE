import { createHash, randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { currentUser } from "@/lib/auth";
import { ensureSellerLimits, writeAuditLog } from "@/lib/company";

export async function POST(request: Request) {
  const user = await currentUser();
  if (!user) return Response.json({ error: "أنشئ حساب زبون أو سجّل الدخول لقبول الدعوة." }, { status: 401 });
  if (user.role !== "customer" || user.accountType !== "customer") {
    return Response.json({ error: "يجب قبول الدعوة من حساب زبون غير مرتبط بدور مؤسسي آخر." }, { status: 409 });
  }

  const body: unknown = await request.json().catch(() => null);
  const token = body && typeof body === "object" && "token" in body ? body.token : null;
  if (typeof token !== "string" || token.length < 32 || token.length > 128) {
    return Response.json({ error: "رابط الدعوة غير صالح." }, { status: 400 });
  }
  const invitation = db.prepare(`
    SELECT i.id, i.company_id, i.email, i.member_role, i.status, i.expires_at,
      c.trading_name, c.is_active, c.verification_status
    FROM company_invitations i JOIN companies c ON c.id = i.company_id
    WHERE i.token_hash = ?
  `).get(createHash("sha256").update(token).digest("hex")) as {
    id: string;
    company_id: string;
    email: string;
    member_role: string;
    status: string;
    expires_at: string;
    trading_name: string;
    is_active: number;
    verification_status: string;
  } | undefined;
  if (!invitation || invitation.status !== "pending" || invitation.expires_at <= new Date().toISOString() || invitation.is_active !== 1) {
    return Response.json({ error: "انتهت صلاحية الدعوة أو أُلغيت." }, { status: 404 });
  }
  if (invitation.email.toLowerCase() !== user.email.toLowerCase()) {
    return Response.json({ error: "سجّل الدخول بالبريد الذي استلم الدعوة." }, { status: 403 });
  }
  if (db.prepare("SELECT 1 FROM company_memberships WHERE user_id = ? AND is_active = 1").get(user.id)) {
    return Response.json({ error: "هذا الحساب عضو نشط في شركة أخرى." }, { status: 409 });
  }
  if (db.prepare("SELECT 1 FROM companies WHERE owner_user_id = ?").get(user.id)) {
    return Response.json({ error: "مالك الشركة لا يمكنه قبول دعوة موظف." }, { status: 409 });
  }

  const membershipId = randomUUID();
  const companyOwner = db.prepare("SELECT owner_user_id FROM companies WHERE id = ?")
    .get(invitation.company_id) as { owner_user_id: string } | undefined;
  if (!companyOwner) return Response.json({ error: "الشركة غير متاحة." }, { status: 404 });
  const limits = ensureSellerLimits(companyOwner.owner_user_id);
  try {
    db.transaction(() => {
      const activeMembers = (db.prepare(`
        SELECT COUNT(*) AS count FROM company_memberships
        WHERE company_id = ? AND is_active = 1
      `).get(invitation.company_id) as { count: number }).count;
      if (activeMembers >= limits.maxEmployees) throw new Error("EMPLOYEE_LIMIT_REACHED");
      db.prepare(`
        INSERT INTO company_memberships (id, company_id, user_id, member_role, invited_by)
        SELECT ?, ?, ?, ?, invited_by FROM company_invitations WHERE id = ?
      `).run(membershipId, invitation.company_id, user.id, invitation.member_role, invitation.id);
      db.prepare("UPDATE users SET account_type = 'company_employee' WHERE id = ?").run(user.id);
      db.prepare("UPDATE company_invitations SET status = 'accepted', accepted_by = ? WHERE id = ?")
        .run(user.id, invitation.id);
      writeAuditLog({
        companyId: invitation.company_id,
        actorId: user.id,
        actorRole: invitation.member_role,
        action: "employee.invitation.accepted",
        entityType: "membership",
        entityId: membershipId,
        changes: { role: invitation.member_role },
      });
    }).immediate();
  } catch (error) {
    if (error instanceof Error && error.message === "EMPLOYEE_LIMIT_REACHED") {
      return Response.json({ error: "تم بلوغ حد الموظفين الحالي لهذه الشركة." }, { status: 409 });
    }
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
      return Response.json({ error: "الحساب مرتبط بعضوية نشطة أخرى." }, { status: 409 });
    }
    throw error;
  }
  return Response.json({
    membership: {
      id: membershipId,
      companyName: invitation.trading_name,
      role: invitation.member_role,
      companyVerified: invitation.verification_status === "verified",
    },
  }, { status: 201 });
}
