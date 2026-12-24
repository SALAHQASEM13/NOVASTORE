import "server-only";

import { randomUUID } from "node:crypto";
import { db, type SafeUser } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { companyRolePermissions, type CompanyPermission } from "@/lib/company-permissions";

export type { CompanyPermission } from "@/lib/company-permissions";

export type CompanyAccess = {
  id: string;
  ownerUserId: string;
  name: string;
  verificationStatus: "pending" | "verified" | "rejected";
  memberRole: string;
  isOwner: boolean;
  permissions: CompanyPermission[];
};

export async function getCompanyAccess(user: SafeUser): Promise<CompanyAccess | null> {
  const owned = db.prepare(`
    SELECT id, owner_user_id, trading_name, verification_status
    FROM companies WHERE owner_user_id = ? AND is_active = 1
  `).get(user.id) as {
    id: string;
    owner_user_id: string;
    trading_name: string;
    verification_status: CompanyAccess["verificationStatus"];
  } | undefined;

  if (owned) {
    return {
      id: owned.id,
      ownerUserId: owned.owner_user_id,
      name: owned.trading_name,
      verificationStatus: owned.verification_status,
      memberRole: "owner",
      isOwner: true,
      permissions: [
        "products.read", "products.write", "inventory.read", "inventory.write",
        "orders.read", "orders.write", "customers.read", "finance.read",
        "reports.read", "support.manage", "team.manage", "locations.manage", "audit.read",
      ],
    };
  }

  const membership = db.prepare(`
    SELECT c.id, c.owner_user_id, c.trading_name, c.verification_status, m.member_role
    FROM company_memberships m
    JOIN companies c ON c.id = m.company_id
    WHERE m.user_id = ? AND m.is_active = 1 AND c.is_active = 1
  `).get(user.id) as {
    id: string;
    owner_user_id: string;
    trading_name: string;
    verification_status: CompanyAccess["verificationStatus"];
    member_role: string;
  } | undefined;

  if (!membership) return null;
  return {
    id: membership.id,
    ownerUserId: membership.owner_user_id,
    name: membership.trading_name,
    verificationStatus: membership.verification_status,
    memberRole: membership.member_role,
    isOwner: false,
    permissions: companyRolePermissions[membership.member_role] ?? [],
  };
}

export async function requireCompanyPermission(
  permission: CompanyPermission,
  options: { allowPending?: boolean } = {},
) {
  const guard = await requireUser();
  if (!guard.user) return { user: null, company: null, response: guard.response } as const;
  const company = await getCompanyAccess(guard.user);
  if (!company || !company.permissions.includes(permission)) {
    return {
      user: null,
      company: null,
      response: Response.json({ error: "ليست لديك صلاحية لهذا الإجراء ضمن الشركة." }, { status: 403 }),
    } as const;
  }
  if (!options.allowPending && company.verificationStatus !== "verified") {
    return {
      user: null,
      company: null,
      response: Response.json({ error: "يجب توثيق الشركة قبل استخدام هذه الصلاحية." }, { status: 403 }),
    } as const;
  }
  return { user: guard.user, company, response: null } as const;
}

export function writeAuditLog(input: {
  companyId?: string | null;
  actorId: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  changes?: Record<string, string | number | boolean | null>;
}) {
  db.prepare(`
    INSERT INTO audit_logs
      (id, company_id, actor_user_id, actor_role, action, entity_type, entity_id, changes_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    randomUUID(),
    input.companyId ?? null,
    input.actorId,
    input.actorRole,
    input.action,
    input.entityType,
    input.entityId,
    JSON.stringify(input.changes ?? {}),
  );
}

export function syncCompanyProductLocations(companyId: string) {
  db.prepare(`
    UPDATE products SET
      stock_country_code = (
        SELECT l.country_code FROM company_inventory ci
        JOIN company_locations l ON l.id = ci.location_id AND l.company_id = ci.company_id
        WHERE ci.company_id = products.company_id AND ci.product_id = products.id
          AND ci.quantity > 0 AND l.location_type = 'warehouse'
          AND l.is_active = 1 AND l.location_verified = 1
        ORDER BY l.created_at ASC LIMIT 1
      ),
      stock_city = COALESCE((
        SELECT l.city FROM company_inventory ci
        JOIN company_locations l ON l.id = ci.location_id AND l.company_id = ci.company_id
        WHERE ci.company_id = products.company_id AND ci.product_id = products.id
          AND ci.quantity > 0 AND l.location_type = 'warehouse'
          AND l.is_active = 1 AND l.location_verified = 1
        ORDER BY l.created_at ASC LIMIT 1
      ), ''),
      stock_location_verified = CASE WHEN EXISTS (
        SELECT 1 FROM company_inventory ci
        JOIN company_locations l ON l.id = ci.location_id AND l.company_id = ci.company_id
        WHERE ci.company_id = products.company_id AND ci.product_id = products.id
          AND ci.quantity > 0 AND l.location_type = 'warehouse'
          AND l.is_active = 1 AND l.location_verified = 1
      ) THEN 1 ELSE 0 END
    WHERE company_id = ?
  `).run(companyId);
}

export function ensureSellerLimits(userId: string) {
  db.prepare("INSERT OR IGNORE INTO seller_limits (user_id) VALUES (?)").run(userId);
  return db.prepare(`
    SELECT tier, max_products AS maxProducts, max_images_per_product AS maxImagesPerProduct,
      max_employees AS maxEmployees, max_locations AS maxLocations
    FROM seller_limits WHERE user_id = ?
  `).get(userId) as {
    tier: string;
    maxProducts: number;
    maxImagesPerProduct: number;
    maxEmployees: number;
    maxLocations: number;
  };
}

export function companyAccessDenied() {
  return Response.json({ error: "لم يتم العثور على شركة نشطة مرتبطة بهذا الحساب." }, { status: 403 });
}
