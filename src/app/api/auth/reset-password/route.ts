import bcrypt from "bcryptjs";
import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { otpTableAvailable, verifyOtp } from "@/lib/email-otp";

export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "رابط الاستعادة أو كلمة المرور غير صالح." }, { status: 400 });
  }

  const { token, password, email, otp } = body as Record<string, unknown>;
  if (typeof token !== "string" || typeof password !== "string" || password.length < 8) {
    if (typeof email === "string" && typeof otp === "string" && otp.length === 6 &&
        typeof password === "string" && password.length >= 8 && otpTableAvailable(db)) {
      let challenge;
      try {
        challenge = verifyOtp(db, { email, purpose: "password_reset", code: otp });
      } catch (error) {
        if (error instanceof Error && [
          "OTP_INVALID",
          "OTP_EXPIRED",
          "OTP_TOO_MANY_ATTEMPTS",
        ].includes(error.message)) {
          return Response.json({ error: "رمز الاستعادة غير صالح أو انتهت صلاحيته." }, { status: 400 });
        }
        throw error;
      }
      if (!challenge.user_id) return Response.json({ error: "تعذر ربط رمز الاستعادة بحساب." }, { status: 400 });
      const update = db.transaction(() => {
        db.prepare("UPDATE users SET password_hash=? WHERE id=?")
          .run(bcrypt.hashSync(password, 12), challenge.user_id);
        db.prepare("DELETE FROM password_resets WHERE user_id=?").run(challenge.user_id);
        db.prepare("DELETE FROM sessions WHERE user_id=?").run(challenge.user_id);
      });
      update();
      return Response.json({ message: "تم تحديث كلمة المرور. سجّل الدخول من جديد." });
    }
    return Response.json({ error: "كلمة المرور يجب ألا تقل عن 8 أحرف." }, { status: 400 });
  }

  const tokenHash = createHash("sha256").update(token).digest("hex");
  const reset = db.prepare(`
    SELECT user_id FROM password_resets WHERE token_hash = ? AND expires_at > ?
  `).get(tokenHash, new Date().toISOString()) as { user_id: string } | undefined;
  if (!reset) {
    return Response.json({ error: "رابط الاستعادة غير صالح أو انتهت صلاحيته." }, { status: 400 });
  }

  const updatePassword = db.transaction(() => {
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?")
      .run(bcrypt.hashSync(password, 12), reset.user_id);
    db.prepare("DELETE FROM password_resets WHERE user_id = ?").run(reset.user_id);
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(reset.user_id);
  });
  updatePassword();
  return Response.json({ message: "تم تحديث كلمة المرور. سجّل الدخول من جديد." });
}
