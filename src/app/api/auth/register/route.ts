import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { db, type AccountType, type SafeUser, type SellerStatus, type UserRole } from "@/lib/db";
import { createSession, newId, SESSION_COOKIE } from "@/lib/auth";
import { normalizeCountryCode } from "@/lib/countries";
import { emailVerificationRequired, issueOtp, otpTableAvailable, sendOtpEmail } from "@/lib/email-otp";
import { normalizeRegistrationEmail, selfServiceRole } from "@/lib/registration-policy";

export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "بيانات التسجيل غير صالحة." }, { status: 400 });
  }

  const { name, email, password, requestedRole, countryCode, city, address } = body as Record<string, unknown>;
  const role = selfServiceRole(requestedRole);
  const normalizedEmail = normalizeRegistrationEmail(email);
  const normalizedCountryCode = typeof countryCode === "string" && countryCode.trim()
    ? normalizeCountryCode(countryCode)
    : null;
  const profileCity = typeof city === "string" ? city.trim() : "";
  const profileAddress = typeof address === "string" ? address.trim() : "";
  if (
    typeof name !== "string" ||
    name.trim().length < 2 ||
    normalizedEmail === null ||
    typeof password !== "string" ||
    password.length < 8 ||
    role === null ||
    normalizedCountryCode === null ||
    (city !== undefined && (typeof city !== "string" || city.trim().length > 120)) ||
    (address !== undefined && (typeof address !== "string" || address.trim().length > 300))
  ) {
    return Response.json({ error: "أدخل اسماً وبريداً صحيحاً وكلمة مرور من 8 أحرف على الأقل." }, { status: 400 });
  }

  const requireEmailVerification = role !== null && emailVerificationRequired(role);
  const otpTableExists = otpTableAvailable(db);
  const hasEmailVerifiedColumn = (
    db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>
  ).some((column) => column.name === "email_verified");
  if (requireEmailVerification && (!otpTableExists || !hasEmailVerifiedColumn)) {
    return Response.json({
      error: "التحقق بالبريد مطلوب لكنه غير مهيأ في قاعدة البيانات.",
    }, { status: 503 });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const id = newId();
  let createdUser: { role: UserRole; sellerStatus: SellerStatus; accountType: AccountType };

  try {
    const createUser = db.transaction(() => {
      const sellerStatus: SellerStatus = role === "seller" ? "approved" : "none";
      const accountType: AccountType = role === "seller" ? "independent_seller" : "customer";
      db.prepare(`
        INSERT INTO users (
          id, name, email, password_hash, role, seller_status, account_type,
          country_code, city, address${hasEmailVerifiedColumn ? ", email_verified" : ""}
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?${hasEmailVerifiedColumn ? ", ?" : ""})
      `).run(
        id,
        name.trim(),
        normalizedEmail,
        passwordHash,
        role,
        sellerStatus,
        accountType,
        normalizedCountryCode,
        profileCity,
        profileAddress,
        ...(hasEmailVerifiedColumn ? [0] : []),
      );
      return { role, sellerStatus, accountType };
    });
    createdUser = createUser.immediate();
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed")) {
      return Response.json({ error: "هذا البريد مسجّل مسبقاً." }, { status: 409 });
    }
    throw error;
  }

  const { sellerStatus, accountType } = createdUser;
  if (requireEmailVerification) {
    try {
      const challenge = db.transaction(() => issueOtp(db, {
        userId: id,
        email: normalizedEmail,
        purpose: "register",
      })).immediate();
      const delivery = await sendOtpEmail(normalizedEmail, challenge.code, "register");
      if (!delivery.delivered) {
        return Response.json({
          error: "تعذر إرسال رمز التحقق. لم يتم تفعيل الحساب؛ أعد المحاولة لاحقاً.",
        }, { status: 503 });
      }
      return Response.json({
        verificationRequired: true,
        message: "تم إنشاء الحساب. أدخل رمز التحقق المرسل إلى بريدك.",
        maskedEmail: challenge.maskedEmail,
        resendAfterSeconds: 60,
      }, { status: 201 });
    } catch (error) {
      if (error instanceof Error && error.message === "OTP_RESEND_TOO_SOON") {
        return Response.json({ error: "انتظر دقيقة قبل إعادة إرسال الرمز." }, { status: 429 });
      }
      throw error;
    }
  }

  const session = createSession(id);
  const user: SafeUser = {
    id,
    name: name.trim(),
    email: normalizedEmail,
    role,
    sellerStatus,
    accountType,
    countryCode: normalizedCountryCode,
    city: profileCity,
    address: profileAddress,
    prioritizeLocal: true,
    inventoryCountryCode: null,
    inventoryCity: "",
    inventoryAddress: "",
    inventoryVerified: false,
    shippingCountryCodes: [],
    shippingVerified: false,
  };
  const response = NextResponse.json({
    user,
    emailVerified: hasEmailVerifiedColumn ? false : null,
  }, { status: 201 });
  response.cookies.set(SESSION_COOKIE, session.token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: new Date(session.expiresAt),
  });
  return response;
}
