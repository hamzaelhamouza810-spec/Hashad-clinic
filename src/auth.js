// Hashad Clinic — auth helpers: phone normalisation, doctor PIN (scrypt),
// random session tokens, simple in-memory rate limiting.
const crypto = require('crypto');

// ---- Phone numbers (any country) ----
// Accepts any number: optional leading +, 7-15 digits.
// Normalisation strips spaces, dashes and parentheses, keeps a leading +,
// and converts a leading 00 to +. Canonical form is the cleaned number
// as entered. One account per number.
function normalizePhone(raw) {
  let s = String(raw || '').trim().replace(/[\s\-()]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  return s;
}
function isValidPhone(canonical) {
  return /^\+?[0-9]{7,15}$/.test(canonical);
}

// ---- Doctor PIN ----
// scrypt with a random 16-byte salt. Stored as: scrypt$<salt hex>$<hash hex>.
// PIN is 4-8 digits. Never stored in plain text; no auto-login anywhere.
function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pin, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function verifyPin(pin, stored) {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const [, saltHex, hashHex] = stored.split('$');
  const hash = crypto.scryptSync(pin, Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}
function isValidPin(pin) {
  return typeof pin === 'string' && /^[0-9]{4,8}$/.test(pin);
}
// Patient PIN: exactly 4 digits, chosen at registration.
function isValidPatientPin(pin) {
  return typeof pin === 'string' && /^[0-9]{4}$/.test(pin);
}

// ---- Session tokens ----
function newToken() {
  return crypto.randomBytes(32).toString('hex');
}

// ---- Rate limiting (in-memory, per IP) ----
// Returns true when the caller should be rejected (429).
const buckets = new Map(); // key -> { count, resetAt }
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now > b.resetAt) {
    b = { count: 0, resetAt: now + windowMs };
    buckets.set(key, b);
  }
  b.count += 1;
  return b.count > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (now > b.resetAt) buckets.delete(k);
}, 60000).unref();

module.exports = { normalizePhone, isValidPhone, hashPin, verifyPin, isValidPin, isValidPatientPin, newToken, rateLimit };
