import "server-only";

import { cookies } from "next/headers";
import { randomBytes, randomUUID } from "node:crypto";
import { db, type AccountType, type SafeUser, type SellerStatus, type UserRole } from "@/lib/db";
import { hashToken } from "./session-token";

export { hashToken } from "./session-token";

export const SESSION_COOKIE = "nova_session";
const SESSION_DAYS = 14;

export function createSession(userId: string) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .run(hashToken(token), userId, expiresAt);
  return { token, expiresAt };
}

export async function currentUser(): Promise<SafeUser | null> {
  const token = await currentSessionToken();
  if (!token) return null;

  const user = db.prepare(`
    SELECT u.id, u.name, u.email, u.role, u.seller_status, u.account_type,
      u.country_code, u.city, u.address, u.prioritize_local,
      u.inventory_country_code, u.inventory_city, u.inventory_address, u.inventory_verified,
      u.shipping_country_codes, u.shipping_verified
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.is_active = 1
  `).get(hashToken(token), new Date().toISOString()) as
    | {
      id: string;
      name: string;
      email: string;
      role: UserRole;
      seller_status: SellerStatus;
      account_type: AccountType;
      country_code: string | null;
      city: string;
      address: string;
      prioritize_local: number;
      inventory_country_code: string | null;
      inventory_city: string;
      inventory_address: string;
      inventory_verified: number;
      shipping_country_codes: string;
      shipping_verified: number;
    }
    | undefined;
  return user ? publicUser(user) : null;
}

export async function currentSessionToken() {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? "";
}

export async function requireUser(roles?: UserRole[]) {
  const user = await currentUser();
  if (!user) {
    return {
      user: null,
      response: Response.json({ error: "يلزم تسجيل الدخول أولاً." }, { status: 401 }),
    } as const;
  }
  if (roles && !roles.includes(user.role)) {
    return {
      user: null,
      response: Response.json({ error: "ليست لديك صلاحية تنفيذ هذا الإجراء." }, { status: 403 }),
    } as const;
  }
  return { user, response: null } as const;
}

export function publicUser(row: {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  seller_status: SellerStatus;
  account_type: AccountType;
  country_code: string | null;
  city: string;
  address: string;
  prioritize_local: number;
  inventory_country_code: string | null;
  inventory_city: string;
  inventory_address: string;
  inventory_verified: number;
  shipping_country_codes: string;
  shipping_verified: number;
}): SafeUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    sellerStatus: row.seller_status,
    accountType: row.account_type,
    countryCode: row.country_code,
    city: row.city,
    address: row.address,
    prioritizeLocal: row.prioritize_local === 1,
    inventoryCountryCode: row.inventory_country_code,
    inventoryCity: row.inventory_city,
    inventoryAddress: row.inventory_address,
    inventoryVerified: row.inventory_verified === 1,
    shippingCountryCodes: JSON.parse(row.shipping_country_codes) as string[],
    shippingVerified: row.shipping_verified === 1,
  };
}

export function newId() {
  return randomUUID();
}
