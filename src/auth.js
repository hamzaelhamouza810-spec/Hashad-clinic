// Hashad Clinic — auth helpers: phone normalisation, doctor PIN (scrypt),
// random session tokens, simple in-memory rate limiting.
const crypto = require('crypto');

// ---- Phone numbers (Egypt) ----
// Accepts 01XXXXXXXXX, +20 1XXXXXXXXX, 0020 1XXXXXXXXX, with spaces/dashes.
// Canonical form is always 01XXXXXXXXX (11 digits). One account per number.
function normalizePhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.startsWith('0020')) d = '0' + d.slice(4);
  else if (d.startsWith('20') && d.length === 12) d = '0' + d.slice(2);
  return d;
}
function isValidEgyptPhone(canonical) {
  return /^01[0-9]{9}$/.test(canonical);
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

module.exports = { normalizePhone, isValidEgyptPhone, hashPin, verifyPin, isValidPin, newToken, rateLimit };
