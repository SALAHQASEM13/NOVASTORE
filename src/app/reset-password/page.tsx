"use client";

import { Suspense, useState, type FormEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<main className="store-shell reset-page"><section className="dialog-card reset-card">جارٍ التحميل…</section></main>}>
      <ResetPasswordForm />
    </Suspense>
  );
}

function ResetPasswordForm() {
  const searchParams = useSearchParams();
  const token = searchParams.get("token") ?? "";
  const otpEmail = searchParams.get("email") ?? "";
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(otpEmail ? { email: otpEmail, otp, password } : { token, password }),
      });
      const data = await response.json() as { message?: string; error?: string };
      if (!response.ok) throw new Error(data.error || "تعذر تحديث كلمة المرور.");
      setMessage(data.message || "تم تحديث كلمة المرور.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "تعذر تحديث كلمة المرور.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="store-shell reset-page" dir="rtl">
      <section className="dialog-card reset-card">
        <Link href="/" className="reset-brand"><span className="brand-nova">NOVA</span><span className="brand-store"><i />STORE<i /></span></Link>
        <span className="section-kicker">استعادة الحساب</span>
        <h1>تعيين كلمة مرور جديدة</h1>
        <p className="dialog-description">رابط الاستعادة صالح لمدة 30 دقيقة ويظهر في نافذة تشغيل الخادم المحلية.</p>
        <form className="form-stack" onSubmit={(event) => void submit(event)}>
          {otpEmail && <label>رمز التحقق المرسل للبريد<input inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required value={otp} onChange={(event) => setOtp(event.target.value.replace(/\D/g, "").slice(0, 6))} /></label>}
          <label>كلمة المرور الجديدة<input type="password" minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" /></label>
          <button className="button button-gold submit-button" disabled={busy || (!token && !otpEmail)}>{busy ? "جارٍ التحديث…" : "حفظ كلمة المرور"}</button>
        </form>
        {message && <p className="reset-message" role="status">{message}</p>}
        <Link href="/" className="back-link">العودة إلى المتجر ←</Link>
      </section>
    </main>
  );
}
