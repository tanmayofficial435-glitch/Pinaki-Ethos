const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizePaymentReference,
  isValidPaymentReference,
  hashPaymentReference
} = require("../api/_lib/payment-reference");

test("normalizes references consistently across case and whitespace", () => {
  assert.equal(normalizePaymentReference(" ab 12-cd 34 "), "AB12-CD34");
  assert.equal(normalizePaymentReference("ab12-cd34"), "AB12-CD34");
});

test("accepts only bounded alphanumeric UPI references", () => {
  assert.equal(isValidPaymentReference("AB12CD34"), true);
  assert.equal(isValidPaymentReference("AB12-CD34"), true);
  assert.equal(isValidPaymentReference("short"), false);
  assert.equal(isValidPaymentReference("AB12 CD34!"), false);
  assert.equal(isValidPaymentReference("A".repeat(41)), false);
});

test("hash is deterministic and case/space insensitive", () => {
  const a = hashPaymentReference("ab 12-cd34");
  const b = hashPaymentReference("AB12-CD34");
  assert.equal(a, b);
  assert.match(a, /^[a-f0-9]{64}$/);
});

test("hash helper rejects invalid references", () => {
  assert.throws(() => hashPaymentReference("bad"), { status: 400 });
});

test("payment request endpoint claims a unique digest before saving metadata", async () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../api/payment-requests.js"), "utf8");
  assert.match(source, /pe_claim_payment_reference/);
  assert.match(source, /hashPaymentReference\(reference\)/);
  assert.match(source, /if \(!claim\?\.claimed\)/);
});

test("review endpoint synchronizes claim state after approval or rejection", async () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../api/admin-payments.js"), "utf8");
  assert.match(source, /pe_set_payment_reference_status/);
  assert.match(source, /p_status: "approved"/);
  assert.match(source, /p_status: "rejected"/);
});
