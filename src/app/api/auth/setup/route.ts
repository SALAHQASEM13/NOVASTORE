import { db } from "@/lib/db";

export async function GET(request: Request) {
  request.headers.get("cookie");
  const count = (db.prepare("SELECT COUNT(*) AS count FROM users").get() as { count: number }).count;
  return Response.json({ firstRun: count === 0 });
}
