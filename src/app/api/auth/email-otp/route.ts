import { db } from "@/lib/db";
import { NextResponse } from "next/server";
import { createSession, SESSION_COOKIE } from "@/lib/auth";
import {
  issueOtp,
  otpTableAvailable,
  sendOtpEmail,
  verifyOtp,
  type OtpPurpose,
} from "@/lib/email-otp";

export async function POST(request: Request) {
  if (!otpTableAvailable(db)) {
    return Response.json({
      error: "نظام التحقق بالبريد غير مفعّل بعد.",
      status: "MIGRATION_REQUIRED",
    }, { status: 503 });
  }
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ error: "بيانات التحقق غير صالحة." }, { status: 400 });
  }
  const values = body as Record<string, unknown>;
  const action = values.action;
  const email = typeof values.email === "string" ? values.email.trim().toLowerCase() : "";
  const purpose = values.purpose;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return Response.json({ error: "أدخل بريداً إلكترونياً صالحاً." }, { status: 400 });
  }
  if (purpose !== "register" && purpose !== "login" && purpose !== "password_reset") {
    return Response.json({ error: "غرض رمز التحقق غير صالح." }, { status: 400 });
  }

  if (action === "issue" || action === "resend") {
    const user = db.prepare("SELECT id FROM users WHERE email=? COLLATE NOCASE")
      .get(email) as { id: string } | undefined;
    if (purpose !== "register" && !user) {
      return Response.json({
        message: "إذا كان الحساب مؤهلاً فسيتم إرسال رمز التحقق.",
        maskedEmail: email.replace(/^(.{2})(.*)(@.*)$/u, "$1***$3"),
      });
    }
    try {
      const challenge = db.transaction(() => issueOtp(db, {
        userId: user?.id ?? null,
        email,
        purpose: purpose as OtpPurpose,
      })).immediate();
      const delivery = await sendOtpEmail(email, challenge.code, purpose);
      return Response.json({
        message: delivery.delivered
          ? "تم إرسال رمز التحقق إلى بريدك."
          : delivery.reason === "not_configured"
            ? "تم إنشاء رمز التحقق، لكن إعدادات البريد غير مهيأة للإرسال الفعلي."
            : "تعذر إرسال البريد حالياً. لم يتم تأكيد وصول الرسالة.",
        maskedEmail: challenge.maskedEmail,
        deliveryStatus: delivery.delivered ? "sent" : delivery.reason,
        resendAfterSeconds: 60,
      });
    } catch (error) {
      if (error instanceof Error && error.message === "OTP_RESEND_TOO_SOON") {
        return Response.json({ error: "انتظر دقيقة قبل إعادة إرسال الرمز." }, { status: 429 });
      }
      throw error;
    }
  }

  if (action === "verify") {
    if (typeof values.code !== "string" || !/^[0-9]{6}$/.test(values.code)) {
      return Response.json({ error: "أدخل رمزاً من 6 أرقام." }, { status: 400 });
    }
    try {
      const challenge = verifyOtp(db, {
        email,
        purpose: purpose as OtpPurpose,
        code: values.code,
      });
      if ((purpose === "register" || purpose === "login") && challenge.user_id) {
        const session = createSession(challenge.user_id);
        const response = NextResponse.json({
          ok: true,
          userId: challenge.user_id,
          purpose,
          message: "تم التحقق بنجاح.",
        });
        response.cookies.set(SESSION_COOKIE, session.token, {
          httpOnly: true,
          secure: process.env.NODE_ENV === "production",
          sameSite: "lax",
          path: "/",
          expires: new Date(session.expiresAt),
        });
        return response;
      }
      return Response.json({
        ok: true,
        userId: challenge.user_id,
        purpose,
      });
    } catch (error) {
      if (error instanceof Error && [
        "OTP_INVALID",
        "OTP_EXPIRED",
        "OTP_TOO_MANY_ATTEMPTS",
      ].includes(error.message)) {
        const status = error.message === "OTP_TOO_MANY_ATTEMPTS" ? 429 : 400;
        const messages: Record<string, string> = {
          OTP_INVALID: "رمز التحقق غير صحيح.",
          OTP_EXPIRED: "انتهت صلاحية رمز التحقق.",
          OTP_TOO_MANY_ATTEMPTS: "تم تجاوز عدد محاولات إدخال الرمز.",
        };
        return Response.json({ error: messages[error.message] }, { status });
      }
      throw error;
    }
  }
  return Response.json({ error: "إجراء التحقق غير صالح." }, { status: 400 });
}
