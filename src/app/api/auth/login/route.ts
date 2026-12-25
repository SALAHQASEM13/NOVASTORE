import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { db, type AccountType, type SellerStatus, type UserRole } from "@/lib/db";
import { createSession, publicUser, SESSION_COOKIE } from "@/lib/auth";
import { emailVerificationRequired, issueOtp, otpTableAvailable, sendOtpEmail } from "@/lib/email-otp";
import { normalizeRegistrationEmail } from "@/lib/registration-policy";

export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "بيانات الدخول غير صالحة." }, { status: 400 });
  }

  const { email, password } = body as Record<string, unknown>;
  const normalizedEmail = normalizeRegistrationEmail(email);
  if (normalizedEmail === null || typeof password !== "string") {
    return Response.json({ error: "أدخل البريد وكلمة المرور." }, { status: 400 });
  }

  const row = db.prepare(`
    SELECT id, name, email, password_hash, role, seller_status, account_type, is_active,
      country_code, city, address, prioritize_local,
      inventory_country_code, inventory_city, inventory_address, inventory_verified,
      shipping_country_codes, shipping_verified
    FROM users WHERE email = ? COLLATE NOCASE
  `).get(normalizedEmail) as
    | {
      id: string;
      name: string;
      email: string;
      password_hash: string;
      role: UserRole;
      seller_status: SellerStatus;
      account_type: AccountType;
      is_active: number;
      country_code: string | null;
      city: string;
      address: string;
      prioritize_local: number;
      inventory_country_code: string | null;
      inventory_city: string;
      inventory_address: string;
      inventory_verified: number;
      shipping_country_codes: string;
      shipping_verified: number;
    }
    | undefined;

  if (!row || row.is_active !== 1 || !(await bcrypt.compare(password, row.password_hash))) {
    return Response.json({ error: "البريد أو كلمة المرور غير صحيحة." }, { status: 401 });
  }
  if (
    row.role === "seller" &&
    row.account_type === "independent_seller" &&
    row.seller_status === "pending"
  ) {
    db.prepare("UPDATE users SET seller_status='approved' WHERE id=? AND seller_status='pending'")
      .run(row.id);
    row.seller_status = "approved";
  }
  const otpEnabled = otpTableAvailable(db);
  const userColumns = (
    db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>
  ).map((column) => column.name);
  const hasEmailVerifiedColumn = userColumns.includes("email_verified");
  const requireEmailVerification = emailVerificationRequired(row.role);
  const requireLoginOtp = process.env.NOVA_REQUIRE_LOGIN_OTP === "1";
  if ((requireEmailVerification || requireLoginOtp) && (!otpEnabled || !hasEmailVerifiedColumn)) {
    return Response.json({ error: "التحقق بالبريد مطلوب لكنه غير مهيأ في قاعدة البيانات." }, { status: 503 });
  }
  if (otpEnabled && hasEmailVerifiedColumn) {
    if (requireEmailVerification) {
      const verification = db.prepare("SELECT email_verified FROM users WHERE id=?")
        .get(row.id) as { email_verified: number } | undefined;
      if (verification?.email_verified !== 1) {
        try {
          const challenge = db.transaction(() => issueOtp(db, {
            userId: row.id,
            email: row.email,
            purpose: "register",
          })).immediate();
          await sendOtpEmail(row.email, challenge.code, "register");
        } catch {
          // Verification remains required even if delivery is unavailable.
        }
        return Response.json({
          verificationRequired: true,
          message: "يجب التحقق من البريد قبل تسجيل الدخول.",
        }, { status: 403 });
      }
    }
    if (requireLoginOtp) {
      try {
        const challenge = db.transaction(() => issueOtp(db, {
          userId: row.id,
          email: row.email,
          purpose: "login",
        })).immediate();
        await sendOtpEmail(row.email, challenge.code, "login");
      } catch (error) {
        if (error instanceof Error && error.message === "OTP_RESEND_TOO_SOON") {
          return Response.json({ error: "انتظر دقيقة قبل إعادة إرسال رمز تسجيل الدخول." }, { status: 429 });
        }
      }
      return Response.json({
        verificationRequired: true,
        purpose: "login",
        message: "تم إرسال رمز التحقق لتسجيل الدخول.",
      });
    }
  }

  const session = createSession(row.id);
  const user = publicUser(row);
  const response = NextResponse.json({ user });
  response.cookies.set(SESSION_COOKIE, session.token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: new Date(session.expiresAt),
  });
  return response;
}
