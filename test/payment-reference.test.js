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
  assert.match(source, /p_status: status/);
  assert.ok(source.includes("claimTerminalStatus(requestId, userId, targetStatus)"));
  assert.ok(source.includes("result?.conflict"));
  assert.ok(source.includes("result?.notFound"));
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
  assert.match(source, /createHash\("sha256"\)/);
  assert.match(source, /redirect: "error"/);
  assert.match(source, /\^pay_test_\[A-Za-z0-9_-\]\{8,100\}\$/);
});

test("payment reference migration enforces a unique digest and service-role-only RPCs", () => {
  const sql = require("node:fs").readFileSync(require("node:path").join(__dirname, "../supabase/migrations/202612090001_payment_reference_claims.sql"), "utf8");
  assert.match(sql, /reference_hash text primary key/);
  assert.match(sql, /pe_claim_payment_reference/);
  assert.match(sql, /on conflict do nothing/);
  assert.match(sql, /revoke all on public\.pe_payment_reference_claims from public, anon, authenticated/);
  assert.match(sql, /grant execute on function public\.pe_claim_payment_reference/);
});

test("payment reference migration contains two complete, separately terminated functions", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const sql = fs.readFileSync(path.join(__dirname, "../supabase/migrations/202612090001_payment_reference_claims.sql"), "utf8");
  assert.equal((sql.match(/create or replace function/g) || []).length, 2);
  assert.equal((sql.match(/\n\$\$;/g) || []).length, 2);
  assert.match(sql, /coalesce\(p_reference_hash, ''\) !~ '\^\[a-f0-9\]\{64\}\$'/);
  assert.match(sql, /where request_id = p_request_id[\s\S]*?and user_id = p_user_id[\s\S]*?and status = 'pending'/);
  assert.match(sql, /set search_path = pg_catalog, public/);
  assert.doesNotMatch(sql, /end \$\$;[\s\S]*?or p_user_id !~/);
});

test("rollback refuses to drop a non-empty payment reference registry", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const sql = fs.readFileSync(path.join(__dirname, "../supabase/rollback/202612090001_payment_reference_claims.rollback.sql"), "utf8");
  assert.match(sql, /lock table public\.pe_payment_reference_claims in access exclusive mode/i);
  assert.match(sql, /if v_claim_count <> 0 then/i);
  assert.match(sql, /Rollback refused/);
  assert.match(sql, /drop table public\.pe_payment_reference_claims/i);
});

test("isolated SQL verification script covers duplicate claims and terminal transitions", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const sql = fs.readFileSync(path.join(__dirname, "../supabase/tests/payment_reference_registry.sql"), "utf8");
  assert.match(sql, /begin;[\s\S]*rollback;/i);
  assert.match(sql, /Duplicate reference claim was accepted/);
  assert.match(sql, /Repeated approval was not idempotent/);
  assert.match(sql, /Conflicting terminal status was not rejected/);
  assert.match(sql, /Invalid reference hash unexpectedly passed validation/);
});

test("staging runbooks prohibit production restore and real credentials in source control", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const backup = fs.readFileSync(path.join(__dirname, "../OPERATIONS/SUPABASE-BACKUP-RESTORE-REHEARSAL.md"), "utf8");
  const merchant = fs.readFileSync(path.join(__dirname, "../OPERATIONS/TEST-MERCHANT-PROVISIONING.md"), "utf8");
  const integration = fs.readFileSync(path.join(__dirname, "../OPERATIONS/ETHOS-ISOLATED-INTEGRATION-TEST-PLAN.md"), "utf8");
  assert.match(backup, /isolated staging project/i);
  assert.match(backup, /Never attempt an unplanned production restore/i);
  assert.match(merchant, /Never put it in browser code, GitHub/i);
  assert.match(merchant, /Revoke the key after the rehearsal/i);
  assert.match(integration, /No real-money checkout/i);
  assert.match(integration, /No test response changes token balance/i);
});


test("payment-reference claim RPC resolves hash and request conflicts deterministically", () => {
  const sql = require("node:fs").readFileSync(require("node:path").join(__dirname, "../supabase/migrations/202612090001_payment_reference_claims.sql"), "utf8");
  assert.ok(sql.includes("where reference_hash = p_reference_hash"));
  assert.ok(sql.includes("where request_id = p_request_id"));
  assert.ok(!/where reference_hash = p_reference_hash\s+or request_id = p_request_id/i.test(sql));
  assert.ok(sql.includes("coalesce(p_status, '') not in ('approved', 'rejected')"));
});

test("admin payment decision claims the database state before credit and supports same-decision retries", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../api/admin-payments.js"), "utf8");
  const approval = source.indexOf("await claimTerminalStatus(requestId, userId, targetStatus);");
  const credit = source.indexOf('tokenEngine.supabaseRpc("pe_credit_purchase"');
  assert.ok(approval >= 0 && credit > approval, "approval state must be locked before token credit");
  assert.ok(source.includes('if (item.status !== "pending" && item.status !== targetStatus)'));
  assert.ok(source.includes("alreadyProcessed"));
  assert.ok(source.includes("result?.conflict"));
  assert.ok(source.includes("result?.notFound"));
  assert.ok(!source.includes("let referenceRegistrySynced = false"));
});

test("approval duplicate scan normalizes whitespace and case before locking the decision", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../api/admin-payments.js"), "utf8");
  const duplicate = source.indexOf("const duplicate = users.some");
  const lock = source.indexOf("await claimTerminalStatus(requestId, userId, targetStatus);");
  assert.ok(duplicate >= 0 && lock > duplicate);
  assert.ok(source.includes('replace(/\\s+/g, "").toUpperCase()'));
});

test("approval blocks a reference already present in any other request state", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../api/admin-payments.js"), "utf8");
  const duplicateBlock = source.slice(source.indexOf("const duplicate = users.some"), source.indexOf("if (duplicate)"));
  assert.ok(duplicateBlock.includes("payment.id !== requestId"));
  assert.ok(duplicateBlock.includes('String(payment.reference || "").replace(/\\s+/g, "").toUpperCase() === reference'));
  assert.ok(!duplicateBlock.includes('payment.status === "approved"'));
});
