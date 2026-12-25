import { createHash, randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { issueOtp, otpTableAvailable, sendOtpEmail } from "@/lib/email-otp";

export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  const email = body && typeof body === "object" ? (body as { email?: unknown }).email : null;
  if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return Response.json({ error: "أدخل بريداً إلكترونياً صالحاً." }, { status: 400 });
  }

  const user = db.prepare("SELECT id FROM users WHERE email = ? COLLATE NOCASE").get(email.trim()) as
    | { id: string }
    | undefined;
  if (user) {
    if (otpTableAvailable(db)) {
      try {
        const challenge = db.transaction(() => issueOtp(db, {
          userId: user.id,
          email: email.trim().toLowerCase(),
          purpose: "password_reset",
        })).immediate();
        await sendOtpEmail(email.trim().toLowerCase(), challenge.code, "password_reset");
      } catch (error) {
        if (error instanceof Error && error.message === "OTP_RESEND_TOO_SOON") {
          return Response.json({ message: "إذا كان البريد مسجلاً فسيتم إرسال رمز الاستعادة." });
        }
      }
      return Response.json({
        message: "إذا كان البريد مسجلاً فسيتم إرسال رمز الاستعادة.",
        otpRequired: true,
      });
    }
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    db.prepare("INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
      .run(tokenHash, user.id, expiresAt);
    if (process.env.NODE_ENV !== "production") {
      console.info(`[NOVA local password reset] ${new URL(`/reset-password?token=${token}`, request.url)}`);
    }
  }

  return Response.json({
    message: "إذا كان البريد مسجلاً فسيظهر رابط الاستعادة في نافذة تشغيل الخادم المحلية.",
  });
}
