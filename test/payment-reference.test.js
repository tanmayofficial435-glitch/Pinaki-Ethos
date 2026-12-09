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

test("Pinaki Payments bridge is server-side and test-key-only", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../api/payment-intents.js"), "utf8");
  assert.match(source, /tokenEngine\.authenticateRequest/);
  assert.match(source, /PINAKI_PAYMENTS_API_KEY/);
  assert.match(source, /apiKey\.startsWith\("pp_test_"/);
  assert.match(source, /testMode: true/);
  assert.match(source, /Number\(payment\.amount_minor\) !== pack\.amountMinor/);
  assert.match(source, /payment\.currency !== "INR"/);
  assert.match(source, /payment\.external_reference/);
  assert.match(source, /previewOnly: true/);
  assert.match(source, /No money was collected and no tokens were credited/);
  assert.doesNotMatch(source, /pe_credit_purchase|pe_admin_adjust_tokens/);
  assert.match(source, /amountMinor: pack\.amountMinor/);
  assert.match(source, /Idempotency-Key/);
});

test("payment reference migration enforces a unique digest and service-role-only RPCs", () => {
  const sql = require("node:fs").readFileSync(require("node:path").join(__dirname, "../supabase/migrations/202612090001_payment_reference_claims.sql"), "utf8");
  assert.match(sql, /reference_hash text primary key/);
  assert.match(sql, /pe_claim_payment_reference/);
  assert.match(sql, /on conflict do nothing/);
  assert.match(sql, /revoke all on public\.pe_payment_reference_claims from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.pe_claim_payment_reference/);
});
