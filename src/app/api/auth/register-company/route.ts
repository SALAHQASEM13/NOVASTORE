import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { createSession, SESSION_COOKIE } from "@/lib/auth";
import { db } from "@/lib/db";
import { ensureSellerLimits, writeAuditLog } from "@/lib/company";

const documentTypes = ["commercial_registration", "tax_document", "other"] as const;
type DocumentType = typeof documentTypes[number];

const acceptedFiles = {
  "application/pdf": {
    extension: "pdf",
    matches: (bytes: Buffer) => bytes.subarray(0, 5).toString("ascii") === "%PDF-",
  },
  "image/jpeg": {
    extension: "jpg",
    matches: (bytes: Buffer) => bytes[0] === 0xff && bytes[1] === 0xd8,
  },
  "image/png": {
    extension: "png",
    matches: (bytes: Buffer) => bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  },
} as const;

export async function POST(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "نموذج تسجيل الشركة غير صالح." }, { status: 400 });
  }

  const name = form.get("name");
  const email = form.get("email");
  const password = form.get("password");
  const legalName = form.get("legalName");
  const tradingName = form.get("tradingName");
  const registrationNumber = form.get("registrationNumber");
  const businessActivity = form.get("businessActivity");
  const files = form.getAll("documents");
  const requestedTypes = form.getAll("documentTypes");

  if (
    typeof name !== "string" || name.trim().length < 2 || name.length > 120 ||
    typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    typeof password !== "string" || password.length < 8 || password.length > 128 ||
    typeof legalName !== "string" || legalName.trim().length < 2 || legalName.length > 160 ||
    typeof registrationNumber !== "string" || registrationNumber.trim().length < 2 || registrationNumber.length > 80 ||
    typeof businessActivity !== "string" || businessActivity.trim().length < 3 || businessActivity.length > 240 ||
    (tradingName !== null && typeof tradingName !== "string") ||
    (typeof tradingName === "string" && tradingName.length > 160)
  ) {
    return Response.json({ error: "تحقق من الاسم والبريد وكلمة المرور وبيانات الشركة." }, { status: 400 });
  }
  if (files.length < 1 || files.length > 5 || files.some((file) => !(file instanceof File))) {
    return Response.json({ error: "ارفع من وثيقة واحدة إلى خمس وثائق." }, { status: 400 });
  }
  if (
    requestedTypes.length !== files.length ||
    requestedTypes.some((type) => typeof type !== "string" || !documentTypes.includes(type as DocumentType)) ||
    !requestedTypes.includes("commercial_registration")
  ) {
    return Response.json({ error: "يجب إرفاق السجل التجاري وتحديد نوع كل وثيقة." }, { status: 400 });
  }

  const prepared: Array<{ id: string; storageKey: string; documentType: DocumentType; contentType: keyof typeof acceptedFiles; byteSize: number; bytes: Buffer }> = [];
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index] as File;
    if (file.size < 1 || file.size > 10 * 1024 * 1024) {
      return Response.json({ error: "يجب ألا يتجاوز حجم الوثيقة الواحدة 10 ميغابايت." }, { status: 400 });
    }
    if (!Object.prototype.hasOwnProperty.call(acceptedFiles, file.type)) {
      return Response.json({ error: "صيغ الوثائق المدعومة PDF وJPG وPNG فقط." }, { status: 400 });
    }
    const contentType = file.type as keyof typeof acceptedFiles;
    const bytes = Buffer.from(await file.arrayBuffer());
    if (!acceptedFiles[contentType].matches(bytes)) {
      return Response.json({ error: "محتوى الوثيقة لا يطابق صيغتها." }, { status: 400 });
    }
    const documentType = requestedTypes[index] as DocumentType;
    prepared.push({
      id: randomUUID(),
      storageKey: `${randomUUID()}.${acceptedFiles[contentType].extension}`,
      documentType,
      contentType,
      byteSize: bytes.length,
      bytes,
    });
  }

  const userCount = (db.prepare("SELECT COUNT(*) AS count FROM users").get() as { count: number }).count;
  if (userCount === 0) {
    return Response.json({ error: "أنشئ حساب مدير المنصة الأول قبل تسجيل الشركات." }, { status: 409 });
  }

  const id = randomUUID();
  const companyId = randomUUID();
  const passwordHash = await bcrypt.hash(password, 12);
  const documentsDirectory = path.join(process.cwd(), "data", "private-company-docs");
  const writtenFiles: string[] = [];

  try {
    await mkdir(documentsDirectory, { recursive: true });
    for (const document of prepared) {
      const filePath = path.join(documentsDirectory, document.storageKey);
      await writeFile(filePath, document.bytes, { flag: "wx" });
      writtenFiles.push(filePath);
    }

    const createCompany = db.transaction(() => {
      db.prepare(`
        INSERT INTO users (id, name, email, password_hash, role, seller_status, account_type)
        VALUES (?, ?, ?, ?, 'seller', 'pending', 'company')
      `).run(id, name.trim(), email.trim().toLowerCase(), passwordHash);
      db.prepare(`
        INSERT INTO companies (id, owner_user_id, legal_name, trading_name, registration_number, business_activity)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        companyId,
        id,
        legalName.trim(),
        typeof tradingName === "string" && tradingName.trim() ? tradingName.trim() : legalName.trim(),
        registrationNumber.trim(),
        businessActivity.trim(),
      );
      const insertDocument = db.prepare(`
        INSERT INTO company_documents (id, company_id, uploaded_by, document_type, storage_key, content_type, byte_size)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const document of prepared) {
        insertDocument.run(
          document.id,
          companyId,
          id,
          document.documentType,
          document.storageKey,
          document.contentType,
          document.byteSize,
        );
      }
      ensureSellerLimits(id);
      writeAuditLog({
        companyId,
        actorId: id,
        actorRole: "company_owner",
        action: "company.registered",
        entityType: "company",
        entityId: companyId,
        changes: { verificationStatus: "pending", documentsCount: prepared.length },
      });
    });
    createCompany.immediate();
  } catch (error) {
    await Promise.all(writtenFiles.map((filePath) => unlink(filePath).catch(() => undefined)));
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
      return Response.json({ error: "البريد أو رقم تسجيل الشركة مستخدم مسبقاً." }, { status: 409 });
    }
    throw error;
  }

  const session = createSession(id);
  const response = NextResponse.json({
    user: {
      id,
      name: name.trim(),
      email: email.trim().toLowerCase(),
      role: "seller",
      sellerStatus: "pending",
      accountType: "company",
    },
    company: { id: companyId, verificationStatus: "pending" },
  }, { status: 201 });
  response.cookies.set(SESSION_COOKIE, session.token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: new Date(session.expiresAt),
  });
  return response;
}
