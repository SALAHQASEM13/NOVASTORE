import { randomUUID } from "node:crypto";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { writeAuditLog } from "@/lib/company";

export async function GET() {
  const guard = await requireUser(["customer"]);
  if (!guard.user) return guard.response;
  const cases = db.prepare(`
    SELECT c.id, c.case_type AS type, c.status, c.message, c.resolution,
      c.created_at AS createdAt, c.updated_at AS updatedAt, c.order_id AS orderId,
      co.trading_name AS companyName
    FROM company_support_cases c
    JOIN companies co ON co.id = c.company_id
    WHERE c.customer_user_id = ?
    ORDER BY c.created_at DESC LIMIT 100
  `).all(guard.user.id);
  return Response.json({ cases });
}

export async function POST(request: Request) {
  const guard = await requireUser(["customer"]);
  if (!guard.user) return guard.response;
  const body: unknown = await request.json().catch(() => null);
  const values = body && typeof body === "object"
    ? body as { orderId?: unknown; orderItemId?: unknown; type?: unknown; message?: unknown }
    : {};
  if (
    typeof values.orderId !== "string" ||
    typeof values.orderItemId !== "string" ||
    (values.type !== "return" && values.type !== "complaint") ||
    typeof values.message !== "string" || values.message.trim().length < 5 || values.message.length > 2000
  ) {
    return Response.json({ error: "بيانات طلب المرتجع أو الشكوى غير صالحة." }, { status: 400 });
  }
  const caseType = values.type;
  const message = values.message.trim();
  const line = db.prepare(`
    SELECT p.company_id AS companyId
    FROM orders o
    JOIN order_items oi ON oi.order_id = o.id
    JOIN products p ON p.id = oi.product_id
    JOIN companies c ON c.id = p.company_id AND c.is_active = 1 AND c.verification_status = 'verified'
    WHERE o.id = ? AND o.user_id = ? AND oi.id = ?
  `).get(values.orderId, guard.user.id, values.orderItemId) as { companyId: string } | undefined;
  if (!line) return Response.json({ error: "هذا الطلب أو المنتج غير مؤهل لفتح حالة شركة من حسابك." }, { status: 404 });

  const caseId = randomUUID();
  db.transaction(() => {
    db.prepare(`
      INSERT INTO company_support_cases (id, company_id, order_id, customer_user_id, case_type, message)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(caseId, line.companyId, values.orderId, guard.user!.id, caseType, message);
    writeAuditLog({
      companyId: line.companyId,
      actorId: guard.user!.id,
      actorRole: "customer",
      action: "support_case.created",
      entityType: "support_case",
      entityId: caseId,
      changes: { type: caseType },
    });
  })();
  return Response.json({ caseId, status: "open" }, { status: 201 });
}
