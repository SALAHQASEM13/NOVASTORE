import { db } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { writeAuditLog } from "@/lib/company";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  const guard = await requireUser(["admin"]);
  if (!guard.user) return guard.response;
  const { id } = await context.params;
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "بيانات التعديل غير صالحة." }, { status: 400 });
  }
  const values = body as {
    verificationStatus?: unknown;
    reason?: unknown;
    limits?: unknown;
    active?: unknown;
  };
  const actionCount = [values.active, values.verificationStatus, values.limits].filter((value) => value !== undefined).length;
  if (actionCount !== 1) {
    return Response.json({ error: "أرسل إجراءً واحداً في كل طلب تعديل." }, { status: 400 });
  }
  const company = db.prepare("SELECT id, owner_user_id FROM companies WHERE id = ?").get(id) as
    | { id: string; owner_user_id: string }
    | undefined;
  if (!company) return Response.json({ error: "الشركة غير موجودة." }, { status: 404 });

  if (values.active !== undefined) {
    if (typeof values.active !== "boolean") {
      return Response.json({ error: "حالة الشركة غير صالحة." }, { status: 400 });
    }
    db.prepare("UPDATE companies SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(values.active ? 1 : 0, id);
    writeAuditLog({
      companyId: id,
      actorId: guard.user.id,
      actorRole: "platform_admin",
      action: values.active ? "company.activated" : "company.suspended",
      entityType: "company",
      entityId: id,
      changes: { active: values.active },
    });
  }

  if (values.verificationStatus !== undefined) {
    if (
      values.verificationStatus !== "verified" &&
      values.verificationStatus !== "rejected" &&
      values.verificationStatus !== "pending"
    ) {
      return Response.json({ error: "حالة التوثيق غير صالحة." }, { status: 400 });
    }
    const reason = typeof values.reason === "string" ? values.reason.trim() : "";
    if (values.verificationStatus === "rejected" && (reason.length < 3 || reason.length > 500)) {
      return Response.json({ error: "أدخل سبباً واضحاً للرفض (3 إلى 500 حرف)." }, { status: 400 });
    }
    const status = values.verificationStatus;
    db.transaction(() => {
      db.prepare(`
        UPDATE companies SET verification_status = ?, review_reason = ?, reviewed_by = ?,
          reviewed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(status, status === "rejected" ? reason : "", guard.user.id, id);
      db.prepare("UPDATE users SET seller_status = ? WHERE id = ?")
        .run(status === "verified" ? "approved" : status === "rejected" ? "rejected" : "pending", company.owner_user_id);
      writeAuditLog({
        companyId: id,
        actorId: guard.user.id,
        actorRole: "platform_admin",
        action: "company.verification.changed",
        entityType: "company",
        entityId: id,
        changes: { verificationStatus: status },
      });
    })();
  }

  if (values.limits !== undefined) {
    if (!values.limits || typeof values.limits !== "object" || Array.isArray(values.limits)) {
      return Response.json({ error: "قيم الحدود غير صالحة." }, { status: 400 });
    }
    const limits = values.limits as Record<string, unknown>;
    const permitted = ["tier", "maxProducts", "maxImagesPerProduct", "maxEmployees", "maxLocations"] as const;
    if (Object.keys(limits).some((key) => !permitted.includes(key as typeof permitted[number]))) {
      return Response.json({ error: "تحتوي الحدود على حقول غير مسموحة." }, { status: 400 });
    }
    if (limits.tier !== undefined && (typeof limits.tier !== "string" || limits.tier.trim().length < 2 || limits.tier.length > 40)) {
      return Response.json({ error: "اسم الباقة غير صالح." }, { status: 400 });
    }
    for (const key of permitted) {
      const maximum = key === "maxImagesPerProduct" ? 20 : key === "maxProducts" ? 100000 : 500;
      if (key !== "tier" && limits[key] !== undefined && (!Number.isInteger(limits[key]) || (limits[key] as number) < 0 || (limits[key] as number) > maximum)) {
        return Response.json({ error: "يجب أن تكون الحدود أعداداً صحيحة غير سالبة." }, { status: 400 });
      }
    }
    const counts = db.prepare(`
      SELECT
        (SELECT COUNT(*) FROM products WHERE company_id = ?) AS products,
        (SELECT COUNT(*) FROM company_memberships WHERE company_id = ? AND is_active = 1) AS employees,
        (SELECT COUNT(*) FROM company_locations WHERE company_id = ? AND is_active = 1) AS locations
    `).get(id, id, id) as { products: number; employees: number; locations: number };
    if (
      (typeof limits.maxProducts === "number" && limits.maxProducts < counts.products) ||
      (typeof limits.maxEmployees === "number" && limits.maxEmployees < counts.employees) ||
      (typeof limits.maxLocations === "number" && limits.maxLocations < counts.locations)
    ) {
      return Response.json({ error: "لا يمكن خفض حد أدنى من الاستخدام الحالي." }, { status: 409 });
    }

    db.prepare("INSERT OR IGNORE INTO seller_limits (user_id) VALUES (?)").run(company.owner_user_id);
    const assignments = permitted.filter((key) => limits[key] !== undefined);
    if (assignments.length > 0) {
      const columns: Record<typeof permitted[number], string> = {
        tier: "tier",
        maxProducts: "max_products",
        maxImagesPerProduct: "max_images_per_product",
        maxEmployees: "max_employees",
        maxLocations: "max_locations",
      };
      db.prepare(`
        UPDATE seller_limits SET ${assignments.map((key) => `${columns[key]} = ?`).join(", ")},
          updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?
      `).run(...assignments.map((key) => key === "tier" ? (limits.tier as string).trim() : limits[key]), guard.user.id, company.owner_user_id);
    }
    writeAuditLog({
      companyId: id,
      actorId: guard.user.id,
      actorRole: "platform_admin",
      action: "company.limits.changed",
      entityType: "company",
      entityId: id,
      changes: Object.fromEntries(permitted.filter((key) => limits[key] !== undefined).map((key) => [key, limits[key] as string | number])),
    });
  }

  return Response.json({ ok: true });
}
