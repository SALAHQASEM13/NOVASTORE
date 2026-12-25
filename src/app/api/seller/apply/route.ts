import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";

export async function POST() {
  const guard = await requireUser(["customer"]);
  if (!guard.user) return guard.response;
  if (guard.user.accountType !== "customer") {
    return Response.json({ error: "يجب استخدام حساب زبون غير مرتبط بشركة لطلب الانضمام كبائع مستقل." }, { status: 409 });
  }
  db.prepare("UPDATE users SET role = 'seller', seller_status = 'approved', account_type = 'independent_seller' WHERE id = ?")
    .run(guard.user.id);
  return Response.json({
    user: { ...guard.user, role: "seller", sellerStatus: "approved", accountType: "independent_seller" },
  });
}
