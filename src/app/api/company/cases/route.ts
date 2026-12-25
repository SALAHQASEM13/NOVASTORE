import { db } from "@/lib/db";
import { requireCompanyPermission, writeAuditLog } from "@/lib/company";

export async function GET() {
  const guard = await requireCompanyPermission("support.manage");
  if (!guard.user || !guard.company) return guard.response;
  const cases = db.prepare(`
    SELECT c.id, c.order_id AS orderId, c.case_type AS type, c.status, c.message,
      c.resolution, c.created_at AS createdAt, c.updated_at AS updatedAt,
      u.name AS customerName, c.handled_by AS handledBy
    FROM company_support_cases c
    JOIN users u ON u.id = c.customer_user_id
    WHERE c.company_id = ? ORDER BY c.created_at DESC LIMIT 200
  `).all(guard.company.id);
  return Response.json({ cases });
}

export async function PATCH(request: Request) {
  const guard = await requireCompanyPermission("support.manage");
  if (!guard.user || !guard.company) return guard.response;
  const body: unknown = await request.json().catch(() => null);
  const values = body && typeof body === "object"
    ? body as { caseId?: unknown; status?: unknown; resolution?: unknown }
    : {};
  if (
    typeof values.caseId !== "string" ||
    !["in_review", "resolved", "rejected"].includes(String(values.status)) ||
    (values.resolution !== undefined && (typeof values.resolution !== "string" || values.resolution.length > 2000))
  ) {
    return Response.json({ error: "تحديث الشكوى غير صالح." }, { status: 400 });
  }
  const existing = db.prepare(`
    SELECT status FROM company_support_cases WHERE id = ? AND company_id = ?
  `).get(values.caseId, guard.company.id) as { status: string } | undefined;
  if (!existing) return Response.json({ error: "الشكوى غير موجودة ضمن شركتك." }, { status: 404 });
  db.transaction(() => {
    db.prepare(`
      UPDATE company_support_cases SET status = ?, resolution = ?, handled_by = ?,
        updated_at = CURRENT_TIMESTAMP WHERE id = ? AND company_id = ?
    `).run(values.status, typeof values.resolution === "string" ? values.resolution.trim() : "", guard.user!.id, values.caseId, guard.company!.id);
    writeAuditLog({
      companyId: guard.company!.id,
      actorId: guard.user!.id,
      actorRole: guard.company!.memberRole,
      action: "support_case.updated",
      entityType: "support_case",
      entityId: values.caseId as string,
      changes: { from: existing.status, to: values.status as string },
    });
  })();
  return Response.json({ ok: true });
}

