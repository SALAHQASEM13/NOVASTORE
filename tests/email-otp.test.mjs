import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { migrateEmailOtp } from "../scripts/migrate-email-otp.mjs";
import {
  hashOtp,
  emailVerificationRequired,
  issueOtp,
  verifyOtp,
  maskEmail,
  otpTableAvailable,
  sendOtpEmail,
} from "../src/lib/email-otp.ts";

function createDatabase() {
  const database = new Database(":memory:");
  database.pragma("foreign_keys = ON");
  database.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL
    );
    INSERT INTO users VALUES (
      'user-1','مستخدم تجريبي','buyer@example.test','hash'
    );
  `);
  return database;
}

test("email verification policy is disabled by default and can be re-enabled", () => {
  assert.equal(emailVerificationRequired("customer", undefined), false);
  assert.equal(emailVerificationRequired("customer", "0"), false);
  assert.equal(emailVerificationRequired("customer", "1"), true);
  assert.equal(emailVerificationRequired("seller", undefined), true);
  assert.equal(emailVerificationRequired("admin", undefined), true);
});

test("email OTP migration is repeatable and preserves existing users", () => {
  const database = createDatabase();
  try {
    assert.equal(migrateEmailOtp(database), true);
    assert.equal(migrateEmailOtp(database), false);
    assert.equal(database.prepare("SELECT email_verified FROM users WHERE id='user-1'")
      .get().email_verified, 1);
    assert.equal(otpTableAvailable(database), true);
    assert.equal(database.pragma("quick_check", { simple: true }), "ok");
    assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    database.close();
  }
});

test("OTP stores only a hash and rejects wrong, expired, and reused codes", () => {
  const database = createDatabase();
  try {
    migrateEmailOtp(database);
    const issued = issueOtp(database, {
      userId: "user-1",
      email: "buyer@example.test",
      purpose: "register",
    });
    assert.equal(issued.maskedEmail, maskEmail("buyer@example.test"));
    const stored = database.prepare(
      "SELECT code_hash,attempts,used_at FROM otp_challenges WHERE id=?",
    ).get(issued.id);
    assert.equal(stored.code_hash, hashOtp(issued.code));
    assert.notEqual(stored.code_hash, issued.code);
    assert.equal(stored.attempts, 0);
    assert.equal(stored.used_at, null);

    assert.throws(
      () => verifyOtp(database, {
        email: "buyer@example.test",
        purpose: "register",
        code: "000000",
      }),
      /OTP_INVALID/,
    );
    assert.doesNotThrow(() => {
      verifyOtp(database, {
        email: "buyer@example.test",
        purpose: "register",
        code: issued.code,
      });
    });
    assert.throws(
      () => verifyOtp(database, {
        email: "buyer@example.test",
        purpose: "register",
        code: issued.code,
      }),
      /OTP_INVALID/,
    );
  } finally {
    database.close();
  }
});

test("OTP enforces resend cooldown and five failed attempts", () => {
  const database = createDatabase();
  try {
    migrateEmailOtp(database);
    const issued = issueOtp(database, {
      userId: "user-1",
      email: "buyer@example.test",
      purpose: "login",
    });
    assert.throws(
      () => issueOtp(database, {
        userId: "user-1",
        email: "buyer@example.test",
        purpose: "login",
      }),
      /OTP_RESEND_TOO_SOON/,
    );
    for (let attempt = 0; attempt < 5; attempt++) {
      assert.throws(
        () => verifyOtp(database, {
          email: "buyer@example.test",
          purpose: "login",
          code: "999999",
        }),
        /OTP_INVALID/,
      );
    }
    assert.throws(
      () => verifyOtp(database, {
        email: "buyer@example.test",
        purpose: "login",
        code: issued.code,
      }),
      /OTP_TOO_MANY_ATTEMPTS/,
    );
  } finally {
    database.close();
  }
});

test("SMTP unavailable returns a failed delivery result instead of hanging", async () => {
  const previous = {
    SMTP_HOST: process.env.SMTP_HOST,
    SMTP_PORT: process.env.SMTP_PORT,
    SMTP_SECURE: process.env.SMTP_SECURE,
    SMTP_USER: process.env.SMTP_USER,
    SMTP_PASS: process.env.SMTP_PASS,
  };
  process.env.SMTP_HOST = "127.0.0.1";
  process.env.SMTP_PORT = "1";
  process.env.SMTP_SECURE = "0";
  process.env.SMTP_USER = "test@example.test";
  process.env.SMTP_PASS = "not-a-real-secret";
  try {
    const started = Date.now();
    const result = await sendOtpEmail(
      "buyer@example.test",
      "123456",
      "register",
    );
    assert.deepEqual(result, { delivered: false, reason: "delivery_failed" });
    assert.ok(Date.now() - started < 20_000);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
