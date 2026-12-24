import { db } from "@/lib/db";
import { requireCompanyPermission, writeAuditLog } from "@/lib/company";

type RouteContext = { params: Promise<{ id: string }> };
const memberRoles = [
  "company_admin", "product_manager", "inventory_manager",
  "sales_manager", "customer_support", "accountant",
];

export async function PATCH(request: Request, context: RouteContext) {
  const guard = await requireCompanyPermission("team.manage", { allowPending: true });
  if (!guard.user || !guard.company) return guard.response;
  const { id } = await context.params;
  const body: unknown = await request.json().catch(() => null);
  const values = body && typeof body === "object"
    ? body as { role?: unknown; active?: unknown }
    : {};
  if (
    (values.role !== undefined && (typeof values.role !== "string" || !memberRoles.includes(values.role))) ||
    (values.active !== undefined && typeof values.active !== "boolean") ||
    (values.role === undefined && values.active === undefined)
  ) {
    return Response.json({ error: "تعديلات صلاحيات الموظف غير صالحة." }, { status: 400 });
  }

  const member = db.prepare(`
    SELECT m.id, m.user_id, m.member_role, m.is_active
    FROM company_memberships m
    WHERE m.id = ? AND m.company_id = ?
  `).get(id, guard.company.id) as {
    id: string; user_id: string; member_role: string; is_active: number;
  } | undefined;
  if (!member) return Response.json({ error: "الموظف غير موجود في شركتك." }, { status: 404 });
  if (member.user_id === guard.user.id) {
    return Response.json({ error: "لا يمكنك تعديل صلاحيات حسابك من إدارة الموظفين." }, { status: 409 });
  }
  if (values.active === true && member.is_active !== 1 && db.prepare(`
    SELECT 1 FROM company_memberships
    WHERE user_id = ? AND is_active = 1 AND company_id <> ?
  `).get(member.user_id, guard.company.id)) {
    return Response.json({ error: "الموظف مرتبط حالياً بعضوية نشطة في شركة أخرى." }, { status: 409 });
  }

  const nextRole = values.role ?? member.member_role;
  const nextActive = values.active ?? (member.is_active === 1);
  db.transaction(() => {
    db.prepare(`
      UPDATE company_memberships SET member_role = ?, is_active = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND company_id = ?
    `).run(nextRole, nextActive ? 1 : 0, id, guard.company.id);
    if (nextActive) {
      db.prepare("UPDATE users SET account_type = 'company_employee' WHERE id = ?").run(member.user_id);
    } else {
      db.prepare(`
        UPDATE users SET account_type = 'customer'
        WHERE id = ? AND account_type = 'company_employee'
          AND NOT EXISTS (SELECT 1 FROM company_memberships WHERE user_id = ? AND is_active = 1 AND id <> ?)
      `).run(member.user_id, member.user_id, id);
    }
    writeAuditLog({
      companyId: guard.company.id,
      actorId: guard.user.id,
      actorRole: guard.company.memberRole,
      action: nextActive ? "employee.updated" : "employee.deactivated",
      entityType: "membership",
      entityId: id,
      changes: { role: nextRole, active: nextActive },
    });
  })();
  return Response.json({ ok: true, role: nextRole, active: nextActive });
}

export async function DELETE(_request: Request, context: RouteContext) {
  const guard = await requireCompanyPermission("team.manage", { allowPending: true });
  if (!guard.user || !guard.company) return guard.response;
  const { id } = await context.params;
  const member = db.prepare(`
    SELECT user_id FROM company_memberships
    WHERE id = ? AND company_id = ?
  `).get(id, guard.company.id) as { user_id: string } | undefined;
  if (!member) return Response.json({ error: "الموظف غير موجود في شركتك." }, { status: 404 });
  if (member.user_id === guard.user.id) {
    return Response.json({ error: "لا يمكنك إلغاء عضويتك من خلال هذا المسار." }, { status: 409 });
  }
  db.transaction(() => {
    db.prepare("UPDATE company_memberships SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(id);
    db.prepare(`
      UPDATE users SET account_type = 'customer'
      WHERE id = ? AND account_type = 'company_employee'
        AND NOT EXISTS (SELECT 1 FROM company_memberships WHERE user_id = ? AND is_active = 1)
    `).run(member.user_id, member.user_id);
    writeAuditLog({
      companyId: guard.company.id,
      actorId: guard.user.id,
      actorRole: guard.company.memberRole,
      action: "employee.access.revoked",
      entityType: "membership",
      entityId: id,
      changes: { active: false },
    });
  })();
  return Response.json({ ok: true });
}
