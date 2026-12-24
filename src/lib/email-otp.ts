import { createHash, randomInt, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

export type OtpPurpose = "register" | "login" | "password_reset";

export type MailDeliveryResult =
  | { delivered: true }
  | { delivered: false; reason: "not_configured" | "delivery_failed" };

export function emailVerificationRequired(
  role: "admin" | "seller" | "customer",
  customerVerification = process.env.NOVA_REQUIRE_EMAIL_VERIFICATION,
) {
  return role !== "customer" || customerVerification === "1";
}

export function otpTableAvailable(database: Database.Database) {
  return Boolean(database.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='otp_challenges'",
  ).get());
}

export function hashOtp(code: string) {
  return createHash("sha256").update(code).digest("hex");
}

export function maskEmail(email: string) {
  const [name, domain] = email.toLowerCase().split("@");
  if (!name || !domain) return "***";
  return `${name.slice(0, 2)}***@${domain}`;
}

export async function sendOtpEmail(email: string, code: string, purpose: OtpPurpose): Promise<MailDeliveryResult> {
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS;
  if (!host || !user || !pass) return { delivered: false, reason: "not_configured" };

  const port = Number(process.env.SMTP_PORT || "587");
  const from = process.env.SMTP_FROM?.trim() || "NOVA STORE <no-reply@example.com>";
  const subject = purpose === "password_reset"
    ? "رمز استعادة كلمة مرور NOVA STORE"
    : purpose === "login"
      ? "رمز تسجيل الدخول إلى NOVA STORE"
      : "رمز التحقق من بريد NOVA STORE";
  const text = `رمز NOVA STORE: ${code}\nصالح لمدة 5 دقائق. استخدمه مرة واحدة فقط.`;

  try {
    await Promise.race([
      sendSmtpMail({ host, port, user, pass, from, to: email, subject, text }),
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("SMTP_TIMEOUT")), 12_000);
      }),
    ]);
    return { delivered: true };
  } catch {
    return { delivered: false, reason: "delivery_failed" };
  }
}

type SmtpInput = {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  to: string;
  subject: string;
  text: string;
};

async function sendSmtpMail(input: SmtpInput) {
  const secure = process.env.SMTP_SECURE === "1";
  const net = await import("node:net");
  const tls = await import("node:tls");
  let socket: import("node:net").Socket | import("node:tls").TLSSocket;
  if (secure) {
    socket = tls.connect({ host: input.host, port: input.port, servername: input.host });
  } else {
    socket = net.connect({ host: input.host, port: input.port });
  }

  socket.setTimeout(15_000);
  socket.setEncoding("utf8");
  let buffer = "";
  const waiters: Array<(line: string) => void> = [];
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    while (buffer.includes("\n")) {
      const index = buffer.indexOf("\n");
      const line = buffer.slice(0, index).replace(/\r$/, "");
      buffer = buffer.slice(index + 1);
      const waiter = waiters.shift();
      if (waiter) waiter(line);
    }
  });
  const nextLine = () => new Promise<string>((resolve) => {
    if (buffer.includes("\n")) {
      const index = buffer.indexOf("\n");
      const line = buffer.slice(0, index).replace(/\r$/, "");
      buffer = buffer.slice(index + 1);
      resolve(line);
      return;
    }
    waiters.push(resolve);
  });
  const readResponse = async () => {
    let last = "";
    while (true) {
      last = await nextLine();
      if (/^\d{3} /.test(last)) break;
    }
    return last;
  };
  const command = async (value: string) => {
    socket.write(`${value}\r\n`);
    const line = await readResponse();
    if (!/^[23]/.test(line)) throw new Error("SMTP_COMMAND_FAILED");
  };

  await new Promise<void>((resolve, reject) => {
    if (secure) socket.once("secureConnect", () => resolve());
    else socket.once("connect", () => resolve());
    socket.once("error", reject);
  });
  await readResponse();

  await command(`EHLO ${input.host}`);
  if (!secure && input.port !== 465) {
    socket.write("STARTTLS\r\n");
    const tlsStart = await readResponse();
    if (!/^220/.test(tlsStart)) throw new Error("SMTP_STARTTLS_UNAVAILABLE");
    const upgraded = tls.connect({ socket: socket as import("node:net").Socket, servername: input.host });
    upgraded.setTimeout(15_000);
    upgraded.setEncoding("utf8");
    await new Promise<void>((resolve, reject) => {
      upgraded.once("secureConnect", () => resolve());
      upgraded.once("error", reject);
    });
    socket = upgraded;
    buffer = "";
    waiters.length = 0;
    socket.removeAllListeners("data");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      while (buffer.includes("\n")) {
        const index = buffer.indexOf("\n");
        const line = buffer.slice(0, index).replace(/\r$/, "");
        buffer = buffer.slice(index + 1);
        const waiter = waiters.shift();
        if (waiter) waiter(line);
      }
    });
    await command(`EHLO ${input.host}`);
  }
  await command(`AUTH PLAIN ${Buffer.from(`\0${input.user}\0${input.pass}`).toString("base64")}`);
  const addressMatch = input.from.match(/<([^>]+)>/) ?? [input.from, input.from];
  const recipientMatch = input.to.match(/([^<>\s]+@[^<>\s]+)/)?.[1] ?? input.to;
  await command(`MAIL FROM:<${addressMatch[addressMatch.length - 1]}>`);
  await command(`RCPT TO:<${recipientMatch}>`);
  await command("DATA");
  const encodedText = Buffer.from(input.text, "utf8").toString("base64");
  socket.write(
    `From: ${input.from}\r\nTo: ${input.to}\r\nSubject: ${input.subject}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${encodedText}\r\n.\r\n`,
  );
  const finalLine = await nextLine();
  if (!/^2/.test(finalLine)) throw new Error("SMTP_DATA_FAILED");
  socket.end("QUIT\r\n");
  socket.destroy();
}

export function issueOtp(
  database: Database.Database,
  input: { userId: string | null; email: string; purpose: OtpPurpose },
) {
  const normalizedEmail = input.email.trim().toLowerCase();
  const now = Date.now();
  const existing = database.prepare(`
    SELECT id,resend_at FROM otp_challenges
    WHERE email=? AND purpose=? AND used_at IS NULL
    ORDER BY created_at DESC LIMIT 1
  `).get(normalizedEmail, input.purpose) as
    | { id: string; resend_at: string }
    | undefined;
  if (existing && new Date(existing.resend_at).getTime() > now) {
    throw new Error("OTP_RESEND_TOO_SOON");
  }
  if (existing) {
    database.prepare("UPDATE otp_challenges SET used_at=CURRENT_TIMESTAMP WHERE id=?")
      .run(existing.id);
  }

  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const id = randomUUID();
  database.prepare(`
    INSERT INTO otp_challenges (
      id,user_id,email,purpose,code_hash,expires_at,resend_at,attempts
    ) VALUES (?,?,?,?,?,?,?,0)
  `).run(
    id,
    input.userId,
    normalizedEmail,
    input.purpose,
    hashOtp(code),
    new Date(now + 5 * 60 * 1000).toISOString(),
    new Date(now + 60 * 1000).toISOString(),
  );
  return { id, code, maskedEmail: maskEmail(normalizedEmail) };
}

export function verifyOtp(
  database: Database.Database,
  input: { email: string; purpose: OtpPurpose; code: string },
) {
  const normalizedEmail = input.email.trim().toLowerCase();
  const challenge = database.prepare(`
    SELECT id,user_id,code_hash,expires_at,attempts
    FROM otp_challenges
    WHERE email=? AND purpose=? AND used_at IS NULL
    ORDER BY created_at DESC LIMIT 1
  `).get(normalizedEmail, input.purpose) as
    | { id: string; user_id: string | null; code_hash: string; expires_at: string; attempts: number }
    | undefined;
  if (!challenge) throw new Error("OTP_INVALID");
  if (new Date(challenge.expires_at).getTime() <= Date.now()) {
    database.prepare("UPDATE otp_challenges SET used_at=CURRENT_TIMESTAMP WHERE id=?")
      .run(challenge.id);
    throw new Error("OTP_EXPIRED");
  }
  if (challenge.attempts >= 5) {
    throw new Error("OTP_TOO_MANY_ATTEMPTS");
  }
  if (hashOtp(input.code) !== challenge.code_hash) {
    database.prepare("UPDATE otp_challenges SET attempts=attempts+1 WHERE id=?")
      .run(challenge.id);
    throw new Error("OTP_INVALID");
  }
  database.prepare("UPDATE otp_challenges SET used_at=CURRENT_TIMESTAMP WHERE id=?")
    .run(challenge.id);
  if (challenge.user_id) {
    if (input.purpose === "register" || input.purpose === "login") {
      database.prepare("UPDATE users SET email_verified=1 WHERE id=?")
        .run(challenge.user_id);
    }
  }
  return challenge;
}
