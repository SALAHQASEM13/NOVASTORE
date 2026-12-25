"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

export default function CompanyInvitationPage() {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/company/invitations/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token.trim() }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "تعذر قبول الدعوة.");
      router.push("/company");
      router.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "تعذر قبول الدعوة.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="company-page company-register-page">
      <Link className="company-brand" href="/">NOVA <span>STORE</span></Link>
      <section className="company-card company-register-card">
        <p className="company-kicker">الوصول إلى فريق الشركة</p>
        <h1>قبول دعوة موظف</h1>
        <p className="company-muted">سجّل الدخول أولاً بالبريد الإلكتروني الذي دُعيت إليه، ثم أدخل رمز الدعوة المحلي.</p>
        <form className="company-form" onSubmit={(event) => void accept(event)}>
          <label>رمز الدعوة<input required minLength={32} maxLength={128} value={token} onChange={(event) => setToken(event.target.value)} /></label>
          {error && <p className="company-error" role="alert">{error}</p>}
          <button className="company-primary" disabled={busy}>{busy ? "جارٍ قبول الدعوة…" : "قبول الدعوة"}</button>
        </form>
        <Link className="company-back-link" href="/">العودة إلى المتجر</Link>
      </section>
    </main>
  );
}
