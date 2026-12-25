import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import Module from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import Database from "better-sqlite3";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { emailVerificationRequired, otpTableAvailable } = await import("../src/lib/email-otp.ts");
const { normalizeRegistrationEmail, selfServiceRole } = await import("../src/lib/registration-policy.ts");

function createDatabase({ otpAvailable = true } = {}) {
  const database = new Database(":memory:");
  database.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL,
      seller_status TEXT NOT NULL,
      account_type TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      country_code TEXT,
      city TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      prioritize_local INTEGER NOT NULL DEFAULT 1,
      inventory_country_code TEXT,
      inventory_city TEXT NOT NULL DEFAULT '',
      inventory_address TEXT NOT NULL DEFAULT '',
      inventory_verified INTEGER NOT NULL DEFAULT 0,
      shipping_country_codes TEXT NOT NULL DEFAULT '[]',
      shipping_verified INTEGER NOT NULL DEFAULT 0,
      email_verified INTEGER NOT NULL DEFAULT 1
    );
    ${otpAvailable ? "CREATE TABLE otp_challenges (id TEXT PRIMARY KEY);" : ""}
  `);
  return database;
}

function loadRoute(relativePath, mocks) {
  const filename = path.join(root, relativePath);
  const source = readFileSync(filename, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const routeModule = new Module(filename);
  routeModule.filename = filename;
  routeModule.paths = Module._nodeModulePaths(path.dirname(filename));
  const nativeRequire = routeModule.require.bind(routeModule);
  routeModule.require = (specifier) =>
    Object.hasOwn(mocks, specifier) ? mocks[specifier] : nativeRequire(specifier);
  routeModule._compile(compiled, filename);
  return routeModule.exports;
}

function createHarness(database) {
  const sessions = [];
  const deliveries = [];
  const challenges = [];
  const cookies = [];
  const auth = {
    SESSION_COOKIE: "nova_session",
    newId: randomUUID,
    createSession: (userId) => {
      const session = { token: `session-${userId}`, expiresAt: new Date(Date.now() + 60_000).toISOString() };
      sessions.push(userId);
      return session;
    },
    publicUser: (row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
      sellerStatus: row.seller_status,
      accountType: row.account_type,
      countryCode: row.country_code,
      city: row.city,
      address: row.address,
      prioritizeLocal: row.prioritize_local === 1,
      inventoryCountryCode: row.inventory_country_code,
      inventoryCity: row.inventory_city,
      inventoryAddress: row.inventory_address,
      inventoryVerified: row.inventory_verified === 1,
      shippingCountryCodes: JSON.parse(row.shipping_country_codes),
      shippingVerified: row.shipping_verified === 1,
    }),
  };
  const emailOtp = {
    emailVerificationRequired,
    otpTableAvailable,
    issueOtp: (_db, input) => {
      challenges.push(input);
      return { id: randomUUID(), code: "transient-test-code", maskedEmail: "te***@example.test" };
    },
    sendOtpEmail: async (email, _code, purpose) => {
      deliveries.push({ email, purpose });
      return { delivered: true };
    },
  };
  const response = {
    json: (body, init) => {
      const result = Response.json(body, init);
      Object.defineProperty(result, "cookies", {
        value: { set: (...args) => cookies.push(args) },
      });
      return result;
    },
  };
  const mocks = {
    "next/server": { NextResponse: response },
    "@/lib/db": { db: database },
    "@/lib/auth": auth,
    "@/lib/countries": {
      normalizeCountryCode: (value) => /^[A-Za-z]{2}$/.test(value) ? value.toUpperCase() : null,
    },
    "@/lib/email-otp": emailOtp,
    "@/lib/registration-policy": { normalizeRegistrationEmail, selfServiceRole },
  };
  return {
    register: loadRoute("src/app/api/auth/register/route.ts", mocks).POST,
    login: loadRoute("src/app/api/auth/login/route.ts", mocks).POST,
    sessions,
    deliveries,
    challenges,
    cookies,
  };
}

function request(body) {
  return new Request("http://localhost/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function registrationBody(overrides = {}) {
  return {
    name: "Test buyer",
    email: "  Buyer@Example.Test ",
    password: "safe-test-password",
    requestedRole: "customer",
    countryCode: "PS",
    ...overrides,
  };
}

async function responseJson(response) {
  return { status: response.status, body: await response.json() };
}

test("customer signup and login skip SMTP, normalize email, and never grant elevated roles", async (t) => {
  const previous = process.env.NOVA_REQUIRE_EMAIL_VERIFICATION;
  process.env.NOVA_REQUIRE_EMAIL_VERIFICATION = "0";
  const database = createDatabase();
  t.after(() => {
    database.close();
    if (previous === undefined) delete process.env.NOVA_REQUIRE_EMAIL_VERIFICATION;
    else process.env.NOVA_REQUIRE_EMAIL_VERIFICATION = previous;
  });
  const harness = createHarness(database);

  const registration = await responseJson(await harness.register(request(registrationBody())));
  assert.equal(registration.status, 201);
  assert.equal(registration.body.user.role, "customer");
  assert.equal(registration.body.user.sellerStatus, "none");
  assert.equal(registration.body.emailVerified, false);
  assert.equal(harness.sessions.length, 1);
  assert.equal(harness.deliveries.length, 0);
  assert.deepEqual(
    database.prepare("SELECT email,role,seller_status,email_verified FROM users").get(),
    { email: "buyer@example.test", role: "customer", seller_status: "none", email_verified: 0 },
  );

  const login = await responseJson(await harness.login(request({
    email: " BUYER@example.test ",
    password: "safe-test-password",
  })));
  assert.equal(login.status, 200);
  assert.equal(login.body.user.role, "customer");
  assert.equal(harness.sessions.length, 2);
  assert.equal(harness.deliveries.length, 0);

  const duplicate = await responseJson(await harness.register(request(registrationBody({
    email: "BUYER@example.test",
  }))));
  assert.equal(duplicate.status, 409);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM users").get().count, 1);

  const attemptedAdmin = await responseJson(await harness.register(request(registrationBody({
    email: "admin@example.test",
    requestedRole: "admin",
  }))));
  assert.equal(attemptedAdmin.status, 400);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM users").get().count, 1);
});

test("seller signup activates immediately and promotes existing pending sellers on login", async (t) => {
  const previous = process.env.NOVA_REQUIRE_EMAIL_VERIFICATION;
  process.env.NOVA_REQUIRE_EMAIL_VERIFICATION = "0";
  const database = createDatabase();
  t.after(() => {
    database.close();
    if (previous === undefined) delete process.env.NOVA_REQUIRE_EMAIL_VERIFICATION;
    else process.env.NOVA_REQUIRE_EMAIL_VERIFICATION = previous;
  });
  const harness = createHarness(database);

  const registration = await responseJson(await harness.register(request(registrationBody({
    email: "seller@example.test",
    requestedRole: "seller",
  }))));
  assert.equal(registration.status, 201);
  assert.equal(registration.body.user.role, "seller");
  assert.equal(registration.body.user.sellerStatus, "approved");
  assert.equal(registration.body.emailVerified, false);
  assert.equal(harness.sessions.length, 1);
  assert.equal(harness.deliveries.length, 0);
  assert.deepEqual(
    database.prepare("SELECT role,seller_status,email_verified FROM users").get(),
    { role: "seller", seller_status: "approved", email_verified: 0 },
  );

  database.prepare("UPDATE users SET seller_status='pending'").run();
  const login = await responseJson(await harness.login(request({
    email: "seller@example.test",
    password: "safe-test-password",
  })));
  assert.equal(login.status, 200);
  assert.equal(login.body.user.role, "seller");
  assert.equal(login.body.user.sellerStatus, "approved");
  assert.equal(database.prepare("SELECT seller_status FROM users").get().seller_status, "approved");
  assert.equal(harness.sessions.length, 2);
});

test("public customer signup ignores email OTP settings and works without OTP storage", async (t) => {
  const previous = process.env.NOVA_REQUIRE_EMAIL_VERIFICATION;
  process.env.NOVA_REQUIRE_EMAIL_VERIFICATION = "1";
  const database = createDatabase({ otpAvailable: false });
  t.after(() => {
    database.close();
    if (previous === undefined) delete process.env.NOVA_REQUIRE_EMAIL_VERIFICATION;
    else process.env.NOVA_REQUIRE_EMAIL_VERIFICATION = previous;
  });
  const harness = createHarness(database);

  const registration = await responseJson(await harness.register(request(registrationBody())));
  assert.equal(registration.status, 201);
  assert.equal(registration.body.user.role, "customer");
  assert.equal(registration.body.emailVerified, false);
  assert.equal(harness.sessions.length, 1);
  assert.equal(harness.deliveries.length, 0);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM users").get().count, 1);
});

test("registration role and email normalization helpers reject malformed or privileged input", () => {
  const previous = process.env.NOVA_REQUIRE_EMAIL_VERIFICATION;
  process.env.NOVA_REQUIRE_EMAIL_VERIFICATION = "0";
  assert.equal(normalizeRegistrationEmail("  User@Example.Test "), "user@example.test");
  assert.equal(normalizeRegistrationEmail("not-an-email"), null);
  assert.equal(normalizeRegistrationEmail(null), null);
  assert.equal(selfServiceRole("customer"), "customer");
  assert.equal(selfServiceRole("seller"), "seller");
  assert.equal(selfServiceRole("admin"), null);
  assert.equal(emailVerificationRequired("customer"), false);
  process.env.NOVA_REQUIRE_EMAIL_VERIFICATION = "1";
  assert.equal(emailVerificationRequired("customer"), false);
  assert.equal(emailVerificationRequired("seller"), false);
  assert.equal(emailVerificationRequired("admin"), true);
  if (previous === undefined) delete process.env.NOVA_REQUIRE_EMAIL_VERIFICATION;
  else process.env.NOVA_REQUIRE_EMAIL_VERIFICATION = previous;
});
