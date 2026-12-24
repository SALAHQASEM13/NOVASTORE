import { db } from "@/lib/db";
import { requireCompanyPermission, writeAuditLog } from "@/lib/company";

type RouteContext = { params: Promise<{ id: string }> };

export async function DELETE(_request: Request, context: RouteContext) {
  const guard = await requireCompanyPermission("team.manage", { allowPending: true });
  if (!guard.user || !guard.company) return guard.response;
  const { id } = await context.params;
  const invitation = db.prepare(`
    SELECT id, status FROM company_invitations
    WHERE id = ? AND company_id = ?
  `).get(id, guard.company.id) as { id: string; status: string } | undefined;
  if (!invitation) return Response.json({ error: "الدعوة غير موجودة في شركتك." }, { status: 404 });
  if (invitation.status !== "pending") {
    return Response.json({ error: "يمكن إلغاء الدعوات المعلقة فقط." }, { status: 409 });
  }
  db.prepare("UPDATE company_invitations SET status = 'revoked' WHERE id = ? AND company_id = ?")
    .run(id, guard.company.id);
  writeAuditLog({
    companyId: guard.company.id,
    actorId: guard.user.id,
    actorRole: guard.company.memberRole,
    action: "employee.invitation.revoked",
    entityType: "invitation",
    entityId: id,
    changes: { status: "revoked" },
  });
  return Response.json({ ok: true });
}
