import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { db } from "@/lib/db";
import { requireCompanyPermission, writeAuditLog } from "@/lib/company";

const documentTypes = ["commercial_registration", "tax_document", "other"] as const;
const acceptedFiles = {
  "application/pdf": {
    extension: "pdf",
    matches: (bytes: Buffer) => bytes.subarray(0, 5).toString("ascii") === "%PDF-",
  },
  "image/jpeg": { extension: "jpg", matches: (bytes: Buffer) => bytes[0] === 0xff && bytes[1] === 0xd8 },
  "image/png": {
    extension: "png",
    matches: (bytes: Buffer) => bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  },
} as const;

export async function POST(request: Request) {
  const guard = await requireCompanyPermission("team.manage", { allowPending: true });
  if (!guard.user || !guard.company) return guard.response;
  if (!guard.company.isOwner) return Response.json({ error: "رفع وثائق التوثيق متاح للمالك فقط." }, { status: 403 });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "نموذج الوثائق غير صالح." }, { status: 400 });
  }
  const files = form.getAll("documents");
  const types = form.getAll("documentTypes");
  if (
    files.length < 1 || files.length > 5 || files.some((file) => !(file instanceof File)) ||
    files.length !== types.length ||
    types.some((type) => typeof type !== "string" || !documentTypes.includes(type as typeof documentTypes[number]))
  ) {
    return Response.json({ error: "اختر وثائق صالحة وحدد نوع كل وثيقة." }, { status: 400 });
  }

  const prepared: Array<{
    id: string;
    key: string;
    type: typeof documentTypes[number];
    mime: keyof typeof acceptedFiles;
    bytes: Buffer;
  }> = [];
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index] as File;
    if (file.size < 1 || file.size > 10 * 1024 * 1024 || !Object.prototype.hasOwnProperty.call(acceptedFiles, file.type)) {
      return Response.json({ error: "الصيغ المدعومة PDF وJPG وPNG وبحد أقصى 10 ميغابايت." }, { status: 400 });
    }
    const mime = file.type as keyof typeof acceptedFiles;
    const bytes = Buffer.from(await file.arrayBuffer());
    if (!acceptedFiles[mime].matches(bytes)) {
      return Response.json({ error: "محتوى الوثيقة لا يطابق صيغتها." }, { status: 400 });
    }
    prepared.push({
      id: randomUUID(),
      key: `${randomUUID()}.${acceptedFiles[mime].extension}`,
      type: types[index] as typeof documentTypes[number],
      mime,
      bytes,
    });
  }

  const existingRegistration = db.prepare(`
    SELECT 1 FROM company_documents WHERE company_id = ? AND document_type = 'commercial_registration'
  `).get(guard.company.id);
  if (!existingRegistration && !prepared.some((document) => document.type === "commercial_registration")) {
    return Response.json({ error: "أرفق نسخة من السجل التجاري لإكمال التوثيق." }, { status: 400 });
  }

  const directory = path.join(process.cwd(), "data", "private-company-docs");
  const written: string[] = [];
  try {
    await mkdir(directory, { recursive: true });
    for (const document of prepared) {
      const filePath = path.join(directory, document.key);
      await writeFile(filePath, document.bytes, { flag: "wx" });
      written.push(filePath);
    }
    db.transaction(() => {
      const insert = db.prepare(`
        INSERT INTO company_documents (id, company_id, uploaded_by, document_type, storage_key, content_type, byte_size)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const document of prepared) {
        insert.run(document.id, guard.company!.id, guard.user!.id, document.type, document.key, document.mime, document.bytes.length);
      }
      db.prepare(`
        UPDATE companies SET verification_status = 'pending', review_reason = '',
          reviewed_by = NULL, reviewed_at = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(guard.company!.id);
      db.prepare("UPDATE users SET seller_status = 'pending' WHERE id = ?").run(guard.user!.id);
      writeAuditLog({
        companyId: guard.company!.id,
        actorId: guard.user!.id,
        actorRole: "owner",
        action: "company.documents.uploaded",
        entityType: "company",
        entityId: guard.company!.id,
        changes: { documentsCount: prepared.length, verificationStatus: "pending" },
      });
    })();
  } catch (error) {
    await Promise.all(written.map((filePath) => unlink(filePath).catch(() => undefined)));
    throw error;
  }
  return Response.json({ ok: true, verificationStatus: "pending" }, { status: 201 });
}
