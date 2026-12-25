import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { requireUser } from "@/lib/auth";
import { ensureSellerLimits, requireCompanyPermission } from "@/lib/company";

const types = {
  "image/jpeg": { extension: "jpg", signature: (bytes: Buffer) => bytes[0] === 0xff && bytes[1] === 0xd8 },
  "image/png": { extension: "png", signature: (bytes: Buffer) => bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) },
  "image/webp": { extension: "webp", signature: (bytes: Buffer) => bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP" },
};

export async function POST(request: Request) {
  const guard = await requireUser();
  if (!guard.user) return guard.response;
  let maxImages = 5;
  if (guard.user.accountType === "company" || guard.user.accountType === "company_employee") {
    const companyGuard = await requireCompanyPermission("products.write");
    if (!companyGuard.user || !companyGuard.company) return companyGuard.response;
    maxImages = Math.min(5, ensureSellerLimits(companyGuard.company.ownerUserId).maxImagesPerProduct);
  } else if (guard.user.role !== "admin" && guard.user.role !== "seller") {
    return Response.json({ error: "رفع صور المنتجات مخصص للمدير والبائع وفريق المنتجات." }, { status: 403 });
  } else if (guard.user.role === "seller" && guard.user.sellerStatus !== "approved") {
    return Response.json({ error: "يجب اعتماد حساب البائع قبل رفع الصور." }, { status: 403 });
  }

  const form = await request.formData();
  const files = form.getAll("files");
  if (files.length < 1 || files.length > maxImages || files.some((file) => !(file instanceof File))) {
    return Response.json({ error: `اختر من صورة واحدة إلى ${maxImages} صور.` }, { status: 400 });
  }

  const uploadsDirectory = path.join(process.cwd(), "public", "uploads");
  const validatedFiles: Array<{ bytes: Buffer; extension: string }> = [];

  for (const file of files as File[]) {
    if (file.size === 0 || file.size > 5 * 1024 * 1024) {
      return Response.json({ error: "يجب ألا يتجاوز حجم الصورة الواحدة 5 ميغابايت." }, { status: 400 });
    }
    const imageType = types[file.type as keyof typeof types];
    if (!imageType) return Response.json({ error: "الصيغ المدعومة هي JPG وPNG وWEBP فقط." }, { status: 400 });
    const bytes = Buffer.from(await file.arrayBuffer());
    if (!imageType.signature(bytes)) return Response.json({ error: "محتوى الصورة لا يطابق صيغتها." }, { status: 400 });
    validatedFiles.push({ bytes, extension: imageType.extension });
  }

  await mkdir(uploadsDirectory, { recursive: true });
  const urls: string[] = [];
  for (const { bytes, extension } of validatedFiles) {
    const filename = `${randomUUID()}.${extension}`;
    await writeFile(path.join(uploadsDirectory, filename), bytes, { flag: "wx" });
    urls.push(`/uploads/${filename}`);
  }

  return Response.json({ images: urls }, { status: 201 });
}
