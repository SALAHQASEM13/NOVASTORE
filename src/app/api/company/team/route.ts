import { createHash, randomBytes, randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { ensureSellerLimits, requireCompanyPermission, writeAuditLog } from "@/lib/company";

const memberRoles = [
  "company_admin", "product_manager", "inventory_manager",
  "sales_manager", "customer_support", "accountant",
] as const;
type MemberRole = typeof memberRoles[number];

export async function GET() {
  const guard = await requireCompanyPermission("team.manage", { allowPending: true });
  if (!guard.user || !guard.company) return guard.response;

  const members = db.prepare(`
    SELECT m.id, m.user_id AS userId, u.name, u.email, m.member_role AS role,
      m.is_active AS active, m.created_at AS createdAt
    FROM company_memberships m JOIN users u ON u.id = m.user_id
    WHERE m.company_id = ? ORDER BY m.created_at DESC
  `).all(guard.company.id);
  const invitations = db.prepare(`
    SELECT id, email, member_role AS role, status, expires_at AS expiresAt, created_at AS createdAt
    FROM company_invitations WHERE company_id = ? ORDER BY created_at DESC
  `).all(guard.company.id);
  return Response.json({ members, invitations });
}

export async function POST(request: Request) {
  const guard = await requireCompanyPermission("team.manage", { allowPending: true });
  if (!guard.user || !guard.company) return guard.response;
  const body: unknown = await request.json().catch(() => null);
  const values = body && typeof body === "object"
    ? body as { email?: unknown; role?: unknown }
    : {};
  if (
    typeof values.email !== "string" ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email) ||
    typeof values.role !== "string" ||
    !memberRoles.includes(values.role as MemberRole)
  ) {
    return Response.json({ error: "أدخل بريداً صحيحاً واختر دوراً معتمداً." }, { status: 400 });
  }
  const email = values.email.trim().toLowerCase();
  const company = db.prepare("SELECT owner_user_id FROM companies WHERE id = ?").get(guard.company.id) as
    | { owner_user_id: string }
    | undefined;
  if (!company) return Response.json({ error: "الشركة غير موجودة." }, { status: 404 });

  const limits = ensureSellerLimits(company.owner_user_id);
  const currentCount = (db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM company_memberships WHERE company_id = ? AND is_active = 1) +
      (SELECT COUNT(*) FROM company_invitations WHERE company_id = ? AND status = 'pending' AND expires_at > ?) AS count
  `).get(guard.company.id, guard.company.id, new Date().toISOString()) as { count: number }).count;
  if (currentCount >= limits.maxEmployees) {
    return Response.json({ error: "تم بلوغ حد الموظفين/الدعوات المسموح به في باقة الشركة." }, { status: 409 });
  }
  const existingUser = db.prepare("SELECT id FROM users WHERE email = ? COLLATE NOCASE").get(email);
  const existingInvite = db.prepare(`
    SELECT id FROM company_invitations
    WHERE company_id = ? AND email = ? COLLATE NOCASE AND status = 'pending' AND expires_at > ?
  `).get(guard.company.id, email, new Date().toISOString());
  if (existingUser && db.prepare(`
    SELECT 1 FROM company_memberships WHERE user_id = ? AND is_active = 1
  `).get((existingUser as { id: string }).id)) {
    return Response.json({ error: "هذا الحساب عضو نشط في شركة أخرى." }, { status: 409 });
  }
  if (existingInvite) return Response.json({ error: "توجد دعوة سارية لهذا البريد." }, { status: 409 });

  const id = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare(`
    INSERT INTO company_invitations
      (id, company_id, email, member_role, token_hash, expires_at, invited_by)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    guard.company.id,
    email,
    values.role,
    createHash("sha256").update(token).digest("hex"),
    expiresAt,
    guard.user.id,
  );
  writeAuditLog({
    companyId: guard.company.id,
    actorId: guard.user.id,
    actorRole: guard.company.memberRole,
    action: "employee.invited",
    entityType: "invitation",
    entityId: id,
    changes: { role: values.role, expiresAt },
  });
  return Response.json({ invitation: { id, email, role: values.role, expiresAt }, token }, { status: 201 });
}
