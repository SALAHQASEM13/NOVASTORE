export type SelfServiceRole = "customer" | "seller";

export function selfServiceRole(value: unknown): SelfServiceRole | null {
  return value === "customer" || value === "seller" ? value : null;
}

export function normalizeRegistrationEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().normalize("NFKC").toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}
