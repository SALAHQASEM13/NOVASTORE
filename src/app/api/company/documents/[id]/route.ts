import { readFile } from "node:fs/promises";
import path from "node:path";
import { currentUser } from "@/lib/auth";
import { db } from "@/lib/db";

type RouteContext = { params: Promise<{ id: string }> };

const allowedTypes = new Set(["application/pdf", "image/jpeg", "image/png"]);

export async function GET(_request: Request, context: RouteContext) {
  const user = await currentUser();
  if (!user) return Response.json({ error: "يلزم تسجيل الدخول أولاً." }, { status: 401 });
  const { id } = await context.params;
  const document = db.prepare(`
    SELECT d.storage_key, d.content_type, c.owner_user_id
    FROM company_documents d
    JOIN companies c ON c.id = d.company_id
    WHERE d.id = ?
  `).get(id) as { storage_key: string; content_type: string; owner_user_id: string } | undefined;
  if (!document) return new Response(null, { status: 404 });
  if (user.role !== "admin" && document.owner_user_id !== user.id) {
    return Response.json({ error: "ليست لديك صلاحية عرض هذه الوثيقة." }, { status: 403 });
  }
  const match = /^([a-f0-9-]{36})\.(pdf|jpg|png)$/.exec(document.storage_key);
  if (!match || !allowedTypes.has(document.content_type)) return new Response(null, { status: 404 });

  let bytes: Buffer;
  try {
    bytes = await readFile(path.join(process.cwd(), "data", "private-company-docs", document.storage_key));
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return new Response(null, { status: 404 });
    }
    throw error;
  }

  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": document.content_type,
      "Content-Disposition": 'attachment; filename="company-document"',
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
    },
  });
}
