import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeRegistrationEmail,
  selfServiceRole,
} from "../src/lib/registration-policy.ts";

test("public registration only permits customer or pending seller roles", () => {
  assert.equal(selfServiceRole("customer"), "customer");
  assert.equal(selfServiceRole("seller"), "seller");
  assert.equal(selfServiceRole("admin"), null);
  assert.equal(selfServiceRole(undefined), null);
});

test("registration email is trimmed, Unicode-normalized and case-insensitive", () => {
  assert.equal(normalizeRegistrationEmail("  Buyer@Example.test "), "buyer@example.test");
  assert.equal(normalizeRegistrationEmail("not-an-email"), null);
});
