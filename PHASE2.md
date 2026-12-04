# Hashad Clinic standalone — PHASE 2 report (2026-12-03)

## Status: app complete against the spec; Render-ready; NOT deployed yet
(Render account does not exist yet — the user is creating it now.)

## 1. Audit of the Phase 1 code (against clinic-app-spec.md)
The inherited code was already ~90% complete. Baseline test before any
change: **28/28 API checks passed** (register/login, chat, appointments
guards, ratings, cases, FAQs, reminders, ads targeting, uploads privacy).

What was actually missing or broken:
1. **Fingerprint login (WebAuthn) — missing.** Spec (2026-12-03) says the
   fingerprint is the PRIMARY doctor entry method and cancels the
   PIN-every-time decision. Only PIN existed.
2. **Add-visit UI — missing** (endpoint existed, no client call).
3. **Edit-case UI — missing** (PUT endpoint existed, no client call).
4. **Patient reminders UI — missing** (endpoint existed; patients never
   saw their reminders).
5. **Ad images broken for anonymous visitors** — ad images were stored
   under auth-gated `/uploads/`, so anyone not logged in got 403.
6. **No favicon** (`/favicon.ico` 404, referenced by the service worker).
7. **No Render deployment files, no backup** — spec asks for periodic
   backups; Render free tier has an ephemeral disk (data lost on restart).

## 2. What was built/fixed in Phase 2
- **Fingerprint login (real WebAuthn, @simplewebauthn/server v13.3.3):**
  platform authenticator, user verification required, scrypt-hashed PIN
  stays as fallback (first setup + devices without biometrics). Passkeys
  are listed/deleted in Settings; failed fingerprint attempts share the
  PIN lockout (5 fails → 15 min lock). Verified end-to-end with a real
  ES256 keypair: registration verifies, login verifies and returns a
  session, tampered signature is rejected (401).
  - Conflict flagged: my task brief said "PIN required on every entry",
    but the spec (authority, 2026-12-03) says fingerprint is primary and
    cancels that decision. Implemented fingerprint-primary + PIN-fallback,
    which satisfies the spec.
- **Add-visit form** in the patient file (date, notes, prescription
  photo) and **edit-case form** (diagnosis, notes, age, follow-up date).
- **Patient "تذكيراتي" tab** showing the doctor's medication/follow-up
  reminders.
- **Ad images:** doctor uploads with `scope:'ad'` go to public
  `/ad-images/` (no token needed); prescription photos stay in private
  `/uploads/` (403 without a valid session). Patients cannot upload ads.
- **Favicon** (`public/favicon.svg`) + service-worker icon updated.
- **Backup / restore (doctor only):** Settings → download JSON backup of
  all tables + VAPID keys; restore wipes and re-imports in one
  transaction. Also a clinic-name setting.
- **Render prep:** `render.yaml` (free web service, `npm ci --omit=dev`,
  `node src/server.js`, health check `/api/health`), `DEPLOY.md` with
  exact steps + free-tier limits, `.gitignore`, git repo initialised and
  committed (`2770402`). `npm ci` validated locally (deps load OK).

## 3. Verification (localhost, fake data only)
- Baseline regression after all changes: **28/28 passed**.
- New-features test: **25/25 passed** — WebAuthn full ceremony
  (register/login/tamper-reject/delete), ad image public vs private,
  patient reminders, clinic name, backup export + bad-backup reject +
  restore round-trip, favicon/sw, push subscribe.
- Entry page serves all 5 circles; client contains all new UI strings.
- One test-harness bug found and fixed during verification (assertion
  flags had the AT bit set; assertions must use UP|UV only) — server
  code was correct.
- NOT verified: real-phone Web Push delivery (no device here), real
  browser fingerprint ceremony (verified with manual crypto instead),
  Render deployment itself (no account yet).

## 4. Render deployment — still needed
1. Render account (user is creating it) + the code in a GitHub repo
   (repo is committed locally; push with the commands in DEPLOY.md).
2. Render dashboard → New Web Service → connect repo → deploys from
   `render.yaml`. No env vars required; PORT is automatic.
3. Credential I will need to deploy it for him: a **Render API key**
   (dashboard → Account Settings → API Keys). No passwords.
4. After deploy: doctor sets PIN on first use, re-registers his
   fingerprint on the live domain (passkeys are per-origin; localhost
   ones do not transfer), enables push notifications from his phone.

## 5. Free-tier limits the user must know
- Free service sleeps after ~15 min idle; first visit after sleep takes
  30–60 s to wake.
- **Ephemeral disk:** SQLite data + uploaded photos are lost on
  restart/redeploy. Download backups regularly from Settings and restore
  after a restart. Long-term fix: free hosted Postgres (Neon/Supabase)
  — needs a second free account + a DB-layer code change (not done here).
- Web Push needs HTTPS (Render provides it) + the doctor subscribing
  from his phone; on iPhone the site must be added to the Home Screen.

## 6. Production state
Database was reset to empty after testing (0 rows in all tables, no PIN
set). VAPID keys in `data/vapid.json` are kept (server identity).
Server left running on localhost:3000 for local testing.
