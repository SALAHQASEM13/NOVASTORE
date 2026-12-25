import { randomUUID } from "node:crypto";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { normalizeCountryCode } from "@/lib/countries";

function tableExists() {
  return Boolean(db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='saved_addresses'",
  ).get());
}

function cleanText(value: unknown, field: string, max: number, required = true) {
  if (typeof value !== "string") throw new Error(field);
  const cleaned = value.trim();
  if ((required && cleaned.length === 0) || cleaned.length > max) throw new Error(field);
  return cleaned;
}

export async function GET() {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  if (!tableExists()) {
    return Response.json({ addresses: [], available: false });
  }
  const addresses = db.prepare(`
    SELECT id,label,country_code AS countryCode,city,region,street,details,phone,
      is_default AS isDefault,created_at AS createdAt,updated_at AS updatedAt
    FROM saved_addresses
    WHERE user_id=?
    ORDER BY is_default DESC, updated_at DESC, created_at DESC
  `).all(guard.user.id);
  return Response.json({ addresses, available: true });
}

export async function POST(request: Request) {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  if (!tableExists()) return Response.json({ error: "ميزة العناوين المحفوظة غير مفعلة بعد.", status: "MIGRATION_REQUIRED" }, { status: 503 });
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ error: "بيانات العنوان غير صالحة." }, { status: 400 });
  }
  const values = body as Record<string, unknown>;
  try {
    if (typeof values.countryCode !== "string") throw new Error("countryCode");
    const countryCode = normalizeCountryCode(values.countryCode);
    if (!countryCode) throw new Error("countryCode");
    const city = cleanText(values.city, "city", 120);
    const region = cleanText(values.region, "region", 120, false);
    const street = cleanText(values.street, "street", 300);
    const details = cleanText(values.details, "details", 300, false);
    const phone = cleanText(values.phone, "phone", 30);
    if (!/^[+0-9\s()-]+$/.test(phone)) throw new Error("phone");
    const label = cleanText(values.label, "label", 60, false);
    const isDefault = values.isDefault === true;

    const id = randomUUID();
    db.transaction(() => {
      if (isDefault) {
        db.prepare("UPDATE saved_addresses SET is_default=0,updated_at=CURRENT_TIMESTAMP WHERE user_id=?")
          .run(guard.user!.id);
      }
      db.prepare(`
        INSERT INTO saved_addresses (
          id,user_id,label,country_code,city,region,street,details,phone,is_default
        ) VALUES (?,?,?,?,?,?,?,?,?,?)
      `).run(id, guard.user!.id, label, countryCode, city, region, street, details, phone, isDefault ? 1 : 0);
    }).immediate();
    return Response.json({ id, ok: true }, { status: 201 });
  } catch (error) {
    if (error instanceof Error && ["countryCode", "city", "region", "street", "details", "phone", "label"].includes(error.message)) {
      return Response.json({ error: "تحقق من حقول البلد والمدينة والمنطقة والشارع ورقم الهاتف." }, { status: 400 });
    }
    throw error;
  }
}

export async function PATCH(request: Request) {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  if (!tableExists()) return Response.json({ error: "ميزة العناوين المحفوظة غير مفعلة بعد." }, { status: 503 });
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ error: "بيانات العنوان غير صالحة." }, { status: 400 });
  }
  const values = body as Record<string, unknown>;
  if (typeof values.id !== "string") return Response.json({ error: "معرّف العنوان غير صالح." }, { status: 400 });
  const existing = db.prepare(`
    SELECT id,label,country_code AS countryCode,city,region,street,details,phone,is_default AS isDefault
    FROM saved_addresses WHERE id=? AND user_id=?
  `).get(values.id, guard.user.id) as
    | { id: string; label: string; countryCode: string; city: string; region: string; street: string; details: string; phone: string; isDefault: number }
    | undefined;
  if (!existing) return Response.json({ error: "العنوان غير موجود." }, { status: 404 });
  try {
    const countryCode = values.countryCode === undefined
      ? existing.countryCode
      : normalizeCountryCode(values.countryCode);
    if (!countryCode) throw new Error("countryCode");
    const label = values.label === undefined ? existing.label : cleanText(values.label, "label", 60, false);
    const city = values.city === undefined ? existing.city : cleanText(values.city, "city", 120);
    const region = values.region === undefined ? existing.region : cleanText(values.region, "region", 120, false);
    const street = values.street === undefined ? existing.street : cleanText(values.street, "street", 300);
    const details = values.details === undefined ? existing.details : cleanText(values.details, "details", 300, false);
    const phone = values.phone === undefined ? existing.phone : cleanText(values.phone, "phone", 30);
    if (!/^[+0-9\s()-]+$/.test(phone)) throw new Error("phone");
    const isDefault = values.isDefault === undefined ? existing.isDefault === 1 : values.isDefault === true;
    db.transaction(() => {
      if (isDefault) {
        db.prepare("UPDATE saved_addresses SET is_default=0,updated_at=CURRENT_TIMESTAMP WHERE user_id=?")
          .run(guard.user!.id);
      }
      db.prepare(`
        UPDATE saved_addresses
        SET label=?,country_code=?,city=?,region=?,street=?,details=?,phone=?,is_default=?,
          updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND user_id=?
      `).run(label, countryCode, city, region, street, details, phone, isDefault ? 1 : 0, existing.id, guard.user!.id);
    }).immediate();
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof Error) return Response.json({ error: "تحقق من حقول العنوان ورقم الهاتف." }, { status: 400 });
    throw error;
  }
}

export async function DELETE(request: Request) {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  if (!tableExists()) return Response.json({ error: "ميزة العناوين المحفوظة غير مفعلة بعد." }, { status: 503 });
  const body: unknown = await request.json().catch(() => null);
  const id = body && typeof body === "object" ? (body as { id?: unknown }).id : null;
  if (typeof id !== "string") return Response.json({ error: "معرّف العنوان غير صالح." }, { status: 400 });
  const result = db.prepare("DELETE FROM saved_addresses WHERE id=? AND user_id=?").run(id, guard.user.id);
  if (result.changes !== 1) return Response.json({ error: "العنوان غير موجود." }, { status: 404 });
  return Response.json({ ok: true });
}
