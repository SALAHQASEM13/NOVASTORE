"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

export default function CompanyRegistrationPage() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [files, setFiles] = useState<FileList | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const formElement = event.currentTarget;
    if (!files || files.length < 1 || files.length > 5) {
      setError("ارفع السجل التجاري، ويمكنك إضافة حتى أربع وثائق أخرى.");
      return;
    }
    const form = new FormData(formElement);
    for (let index = 0; index < files.length; index += 1) {
      form.append("documents", files[index]);
      form.append("documentTypes", index === 0 ? "commercial_registration" : "other");
    }
    setBusy(true);
    try {
      const response = await fetch("/api/auth/register-company", { method: "POST", body: form });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "تعذر تسجيل الشركة.");
      router.push("/company");
      router.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر تسجيل الشركة.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="company-page company-register-page">
      <Link className="company-brand" href="/">NOVA <span>STORE</span></Link>
      <section className="company-card company-register-card">
        <p className="company-kicker">حساب أعمال NOVA</p>
        <h1>تسجيل شركة أو مؤسسة</h1>
        <p className="company-muted">تُراجع الوثائق قبل تفعيل البيع. الملفات تحفظ محلياً خارج مجلد الملفات العامة.</p>
        <form className="company-form" onSubmit={(event) => void submit(event)}>
          <div className="company-form-grid">
            <label>اسم المسؤول<input name="name" required minLength={2} maxLength={120} /></label>
            <label>البريد الإلكتروني<input name="email" type="email" required /></label>
            <label>كلمة المرور<input name="password" type="password" minLength={8} maxLength={128} required /></label>
            <label>الاسم القانوني<input name="legalName" required minLength={2} maxLength={160} /></label>
            <label>الاسم التجاري<input name="tradingName" maxLength={160} /></label>
            <label>رقم السجل التجاري<input name="registrationNumber" required minLength={2} maxLength={80} /></label>
            <label className="company-wide">النشاط التجاري<input name="businessActivity" required minLength={3} maxLength={240} /></label>
          </div>
          <label className="company-file-label">
            وثائق الشركة (PDF أو JPG أو PNG، بحد أقصى 10 ميغابايت للملف)
            <input
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
              multiple
              required
              onChange={(event) => setFiles(event.target.files)}
            />
            <small>الملف الأول يجب أن يكون السجل التجاري؛ تصنف الملفات الإضافية كوثائق أخرى.</small>
          </label>
          {error && <p className="company-error" role="alert">{error}</p>}
          <button className="company-primary" disabled={busy}>{busy ? "جارٍ إرسال الطلب…" : "إنشاء حساب الشركة وإرسال الوثائق"}</button>
        </form>
        <Link className="company-back-link" href="/">العودة إلى NOVA STORE</Link>
      </section>
    </main>
  );
}
