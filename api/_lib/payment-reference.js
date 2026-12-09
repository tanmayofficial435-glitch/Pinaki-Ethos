const crypto = require("crypto");

function normalizePaymentReference(value) {
  return String(value || "").trim().replace(/\s+/g, "").toUpperCase();
}

function isValidPaymentReference(value) {
  return /^[A-Z0-9-]{6,40}$/.test(normalizePaymentReference(value));
}

function hashPaymentReference(value) {
  const normalized = normalizePaymentReference(value);
  if (!isValidPaymentReference(normalized)) {
    const error = new Error("Invalid payment reference.");
    error.status = 400;
    throw error;
  }
  return crypto.createHash("sha256").update(normalized, "utf8").digest("hex");
}

module.exports = { normalizePaymentReference, isValidPaymentReference, hashPaymentReference };
