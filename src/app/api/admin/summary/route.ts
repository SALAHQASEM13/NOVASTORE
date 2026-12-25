import { db, getProductSpecifications, toProduct, type ProductRecord, type UserRole, type SellerStatus } from "@/lib/db";
import { requireUser } from "@/lib/auth";

export async function GET() {
  const guard = await requireUser(["admin"]);
  if (!guard.user) return guard.response;

  const users = db.prepare(`
    SELECT id, name, email, role, seller_status AS sellerStatus, is_active AS active,
      inventory_country_code AS inventoryCountryCode, inventory_city AS inventoryCity,
      inventory_address AS inventoryAddress, inventory_verified AS inventoryVerified,
      shipping_country_codes AS shippingCountryCodes, shipping_verified AS shippingVerified,
      created_at AS createdAt
    FROM users ORDER BY created_at DESC
  `).all() as Array<{
    id: string;
    name: string;
    email: string;
    role: UserRole;
    sellerStatus: SellerStatus;
    active: number;
    inventoryCountryCode: string | null;
    inventoryCity: string;
    inventoryAddress: string;
    inventoryVerified: number;
    shippingCountryCodes: string;
    shippingVerified: number;
    createdAt: string;
  }>;
  const products = db.prepare("SELECT * FROM products ORDER BY created_at DESC").all() as ProductRecord[];
  const totals = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM products) AS products,
      (SELECT COUNT(*) FROM orders) AS orders,
      (SELECT COALESCE(SUM(total), 0) FROM orders) AS revenue
  `).get();
  return Response.json({ users, products: products.map((product) =>
    toProduct(product, undefined, getProductSpecifications(product.id))), totals });
}
