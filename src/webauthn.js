// Hashad Clinic — doctor fingerprint login via WebAuthn (passkeys).
// Per spec (2026-12-03) fingerprint is the PRIMARY doctor entry method;
// the PIN stays as a fallback (first setup + devices without biometrics).
// Uses @simplewebauthn/server for the crypto verification — never roll your own.
const crypto = require('crypto');
const {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} = require('@simplewebauthn/server');
const { db, nowIso } = require('./db');

const RP_NAME = 'Hashad Clinic';
const DOCTOR_USER_ID = Buffer.from('hashad-doctor-1');

function rpContext(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
  const hostname = host.split(':')[0];
  const isLocal = hostname === 'localhost' || hostname === '127.0.0.1';
  const proto = isLocal ? 'http' : String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  return { rpID: hostname, origin: `${proto}://${host}` };
}

// In-memory challenges (single process; 5-minute expiry).
const challenges = new Map();
function newChallenge(kind, challenge) {
  const id = crypto.randomBytes(16).toString('hex');
  challenges.set(id, { challenge, kind, expiresAt: Date.now() + 5 * 60 * 1000 });
  return id;
}
function takeChallenge(id, kind) {
  const c = challenges.get(id);
  if (!c || c.kind !== kind || Date.now() > c.expiresAt) return null;
  challenges.delete(id);
  return c.challenge;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of challenges) if (now > v.expiresAt) challenges.delete(k);
}, 60000).unref();

async function listPasskeys() {
  return await db.prepare('SELECT id, credential_id, counter, transports, created_at FROM doctor_passkeys ORDER BY id').all();
}
async function getPasskey(credentialId) {
  const row = await db.prepare('SELECT * FROM doctor_passkeys WHERE credential_id=?').get(credentialId);
  if (!row) return null;
  return {
    id: row.credential_id,
    publicKey: Buffer.from(row.public_key, 'base64url'),
    counter: row.counter,
    transports: row.transports ? JSON.parse(row.transports) : undefined,
  };
}

async function registrationOptions(req) {
  const { rpID } = rpContext(req);
  const existing = await listPasskeys();
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID,
    userName: 'doctor',
    userID: DOCTOR_USER_ID,
    userDisplayName: 'دكتور — Hashad Clinic',
    attestationType: 'none',
    // Platform authenticator = the device's own fingerprint/face/PIN.
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required', authenticatorAttachment: 'platform' },
    excludeCredentials: existing.map((p) => ({
      id: p.credential_id,
      transports: p.transports ? JSON.parse(p.transports) : undefined,
    })),
  });
  const challengeId = newChallenge('register', options.challenge);
  return { options, challengeId };
}

async function verifyRegistration(req, challengeId, attestation) {
  const challenge = takeChallenge(challengeId, 'register');
  if (!challenge) throw new Error('challenge_expired');
  const { rpID, origin } = rpContext(req);
  const { verified, registrationInfo } = await verifyRegistrationResponse({
    response: attestation,
    expectedChallenge: challenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    requireUserVerification: true,
  });
  if (!verified || !registrationInfo) throw new Error('not_verified');
  const cred = registrationInfo.credential;
  await db.prepare(`INSERT OR REPLACE INTO doctor_passkeys(credential_id, public_key, counter, transports, created_at)
    VALUES(?,?,?,?,?)`).run(
    cred.id,
    Buffer.from(cred.publicKey).toString('base64url'),
    cred.counter,
    JSON.stringify(cred.transports || []),
    nowIso(),
  );
  return { ok: true };
}

async function authenticationOptions(req) {
  const { rpID } = rpContext(req);
  const existing = await listPasskeys();
  if (!existing.length) return null;
  const options = await generateAuthenticationOptions({
    rpID,
    allowCredentials: existing.map((p) => ({
      id: p.credential_id,
      transports: p.transports ? JSON.parse(p.transports) : undefined,
    })),
    userVerification: 'required',
  });
  const challengeId = newChallenge('login', options.challenge);
  return { options, challengeId };
}

async function verifyAuthentication(req, challengeId, assertion) {
  const challenge = takeChallenge(challengeId, 'login');
  if (!challenge) throw new Error('challenge_expired');
  const { rpID, origin } = rpContext(req);
  const credential = await getPasskey(assertion.id);
  if (!credential) throw new Error('unknown_credential');
  const { verified, authenticationInfo } = await verifyAuthenticationResponse({
    response: assertion,
    expectedChallenge: challenge,
    expectedOrigin: origin,
    expectedRPID: rpID,
    credential,
    requireUserVerification: true,
  });
  if (!verified) throw new Error('not_verified');
  await db.prepare('UPDATE doctor_passkeys SET counter=? WHERE credential_id=?')
    .run(authenticationInfo.newCounter, authenticationInfo.credentialID);
  return { ok: true };
}

module.exports = {
  listPasskeys,
  registrationOptions,
  verifyRegistration,
  authenticationOptions,
  verifyAuthentication,
};
