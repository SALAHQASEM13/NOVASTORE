"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState, type FormEvent } from "react";
import styles from "../tracking/[orderId]/tracking.module.css";

function VerifyEmailForm() {
  const router = useRouter();
  const params = useSearchParams();
  const purpose = params.get("purpose") === "login"
    ? "login"
    : params.get("purpose") === "password_reset"
      ? "password_reset"
      : "register";
  const email = params.get("email") ?? "";
  const [code, setCode] = useState("");
  const [message, setMessage] = useState(email ? "" : "الرابط أو البريد غير صالح.");
  const [busy, setBusy] = useState(false);


  async function verify(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/auth/email-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "verify", purpose, email, code }),
      });
      const data = await response.json() as { message?: string; error?: string };
      if (!response.ok) throw new Error(data.error || "تعذر التحقق من الرمز.");
      if (purpose === "password_reset") {
        router.push(`/reset-password?email=${encodeURIComponent(email)}`);
        return;
      }
      setMessage(data.message || "تم التحقق بنجاح.");
      window.setTimeout(() => router.push("/"), 700);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "تعذر التحقق من الرمز.");
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/auth/email-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "resend", purpose, email }),
      });
      const data = await response.json() as { message?: string; error?: string };
      if (!response.ok) throw new Error(data.error || "تعذر إعادة إرسال الرمز.");
      setMessage(data.message || "تم إعادة إرسال الرمز.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "تعذر إعادة الإرسال.");
    } finally {
      setBusy(false);
    }
  }

  const masked = email.replace(/^(.{2})(.*)(@.*)$/u, "$1***$3");

  return (
    <main className={styles.page} dir="rtl">
      <div className={styles.shell}>
        <header className={styles.header}>
          <Link className={styles.brand} href="/" aria-label="NOVA STORE الرئيسية">
            <span className={styles.brandMark}>✦</span>
            <span><b>NOVA</b><small>STORE</small></span>
          </Link>
        </header>
        <section className={styles.shipmentsSection}>
          <div className={styles.sectionHeading}>
            <div>
              <span className={styles.sectionKicker}>تحقق آمن</span>
              <h1>{purpose === "password_reset" ? "رمز استعادة كلمة المرور" : "التحقق من البريد الإلكتروني"}</h1>
            </div>
          </div>
          <p className={styles.muted}>
            أُرسل رمز من 6 أرقام إلى <b dir="ltr">{masked || "***"}</b>. صلاحية الرمز 5 دقائق.
          </p>
          <form className="form-stack" onSubmit={verify}>
            <label>رمز التحقق
              <input
                required
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
              />
            </label>
            <button className="button button-gold" type="submit" disabled={busy || code.length !== 6}>
              {busy ? "جارٍ التحقق…" : "تأكيد الرمز"}
            </button>
            <button className="button button-outline" type="button" disabled={busy || !email} onClick={() => void resend()}>
              إعادة إرسال الرمز
            </button>
          </form>
          {message && <p role="status">{message}</p>}
          <Link className={styles.storeButton} href="/">العودة إلى المتجر</Link>
        </section>
      </div>
    </main>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={<main dir="rtl" className="store-shell"><p>جارٍ تحميل التحقق…</p></main>}>
      <VerifyEmailForm />
    </Suspense>
  );
}
