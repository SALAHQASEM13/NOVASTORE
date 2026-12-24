import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";

function tableExists() {
  return Boolean(db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='nova_notifications'",
  ).get());
}

export async function GET(request: Request) {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  if (!tableExists()) return Response.json({ notifications: [], unreadCount: 0, available: false });
  const url = new URL(request.url);
  const unreadOnly = url.searchParams.get("unread") === "1";
  const notifications = db.prepare(`
    SELECT id,type,title,body,entity_type AS entityType,entity_id AS entityId,
      is_read AS isRead,created_at AS createdAt
    FROM nova_notifications
    WHERE user_id=?${unreadOnly ? " AND is_read=0" : ""}
    ORDER BY created_at DESC
    LIMIT 100
  `).all(guard.user.id);
  const unread = db.prepare(`
    SELECT COUNT(*) AS count FROM nova_notifications
    WHERE user_id=? AND is_read=0
  `).get(guard.user.id) as { count: number };
  return Response.json({ notifications, unreadCount: unread.count, available: true });
}

export async function PATCH(request: Request) {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  if (!tableExists()) return Response.json({ ok: true, available: false });
  const body: unknown = await request.json().catch(() => null);
  const id = body && typeof body === "object" ? (body as { id?: unknown }).id : null;
  const readAll = body && typeof body === "object" ? (body as { readAll?: unknown }).readAll : false;
  if (readAll === true) {
    db.prepare("UPDATE nova_notifications SET is_read=1 WHERE user_id=?")
      .run(guard.user.id);
    return Response.json({ ok: true });
  }
  if (typeof id !== "string") return Response.json({ error: "معرّف الإشعار غير صالح." }, { status: 400 });
  const result = db.prepare(`
    UPDATE nova_notifications SET is_read=1
    WHERE id=? AND user_id=? AND is_read=0
  `).run(id, guard.user.id);
  if (result.changes !== 1) return Response.json({ error: "الإشعار غير موجود.", status: "NOT_FOUND" }, { status: 404 });
  return Response.json({ ok: true });
}
