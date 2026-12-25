import { db } from "@/lib/db";
import { requireCompanyPermission } from "@/lib/company";

export async function GET(request: Request) {
  const guard = await requireCompanyPermission("audit.read", { allowPending: true });
  if (!guard.user || !guard.company) return guard.response;
  const url = new URL(request.url);
  const rawLimit = Number(url.searchParams.get("limit") ?? "100");
  const limit = Number.isInteger(rawLimit) ? Math.min(Math.max(rawLimit, 1), 200) : 100;
  const actorId = url.searchParams.get("actorId");
  const logs = db.prepare(`
    SELECT a.id, a.actor_user_id AS actorUserId, u.name AS actorName,
      a.actor_role AS actorRole, a.action, a.entity_type AS entityType,
      a.entity_id AS entityId, a.changes_json AS changes, a.created_at AS createdAt
    FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id
    WHERE a.company_id = ? AND (? IS NULL OR a.actor_user_id = ?)
    ORDER BY a.created_at DESC LIMIT ?
  `).all(guard.company.id, actorId, actorId, limit) as Array<{
    id: string;
    actorUserId: string | null;
    actorName: string | null;
    actorRole: string;
    action: string;
    entityType: string;
    entityId: string;
    changes: string;
    createdAt: string;
  }>;
  return Response.json({
    logs: logs.map(({ changes, ...log }) => ({ ...log, changes: JSON.parse(changes) as unknown })),
  });
}
