import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";

type ApprovalRow = {
  id: string;
  companyId: string;
  companyName: string;
  productId: string;
  productName: string;
  requestedBy: string;
  requesterName: string;
  changes: string;
  createdAt: string;
};

export async function GET() {
  const guard = await requireUser(["admin"]);
  if (!guard.user) return guard.response;
  const rows = db.prepare(`
    SELECT r.id, r.company_id AS companyId, c.trading_name AS companyName,
      r.product_id AS productId, p.name AS productName, r.requested_by AS requestedBy,
      u.name AS requesterName, r.change_json AS changes, r.created_at AS createdAt
    FROM product_change_requests r
    JOIN companies c ON c.id = r.company_id
    JOIN products p ON p.id = r.product_id
    JOIN users u ON u.id = r.requested_by
    WHERE r.status = 'pending'
    ORDER BY r.created_at ASC LIMIT 300
  `).all() as ApprovalRow[];
  return Response.json({
    approvals: rows.map(({ changes, ...row }) => ({ ...row, changes: JSON.parse(changes) as unknown })),
  });
}
