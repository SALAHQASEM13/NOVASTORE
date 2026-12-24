export type CompanyPermission =
  | "products.read"
  | "products.write"
  | "inventory.read"
  | "inventory.write"
  | "orders.read"
  | "orders.write"
  | "customers.read"
  | "finance.read"
  | "reports.read"
  | "support.manage"
  | "team.manage"
  | "locations.manage"
  | "audit.read";

export const companyRolePermissions: Record<string, CompanyPermission[]> = {
  company_admin: [
    "products.read", "products.write", "inventory.read", "inventory.write",
    "orders.read", "orders.write", "customers.read", "finance.read",
    "reports.read", "support.manage", "team.manage", "locations.manage",
  ],
  product_manager: ["products.read", "products.write"],
  inventory_manager: ["products.read", "inventory.read", "inventory.write"],
  sales_manager: ["orders.read", "orders.write", "customers.read"],
  customer_support: ["orders.read", "customers.read", "support.manage"],
  accountant: ["orders.read", "inventory.read", "finance.read", "reports.read"],
};

export function companyRoleHasPermission(role: string, permission: CompanyPermission) {
  return companyRolePermissions[role]?.includes(permission) ?? false;
}
