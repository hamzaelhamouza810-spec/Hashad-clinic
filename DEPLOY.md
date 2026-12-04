# Hashad Clinic — standalone deployment guide (Render, free tier)

## What this is
A standalone rebuild of Hashad Clinic (the clinic app: 5 circles, patient
chat, doctor dashboard, appointments, reminders, FAQs, ads, ratings).
It runs as one Node process + one SQLite file. No Muse dependency.

## Deploy (once a Render account exists)
1. Put this folder in a Git repo and push it to GitHub (or GitLab/Bitbucket):
   ```bash
   cd ~/workspace/clinic-app/standalone
   git init && git add -A && git commit -m "Hashad Clinic standalone v1"
   git remote add origin <your-repo-url>
   git push -u origin main
   ```
2. In the Render dashboard: **New → Web Service → Build and deploy from a
   Git repository** → pick the repo. Render reads `render.yaml` and deploys
   the free `hashad-clinic` service automatically (build: `npm ci --omit=dev`,
   start: `node src/server.js`, health check: `/api/health`).
3. Open the service URL (`https://hashad-clinic.onrender.com` or similar).
   First run: open **دخول الدكتور** and set the doctor PIN (4–8 digits).
   Then, in Settings: register a fingerprint (WebAuthn) and tap
   **تفعيل إشعارات الطوارئ** and allow browser notifications.
4. Send the URL to patients (e.g. on WhatsApp). Patients open it in the
   browser and can add it to the Home Screen so it behaves like an app.

## What I need from the user to deploy it for him
- **Option A (dashboard):** he creates the Render account + GitHub repo
  himself and connects them — nothing needed from him beyond that.
- **Option B (I deploy it):** a **Render API key** (Render dashboard →
  Account Settings → API Keys). With it I can create the service and
  deploy from this machine. Do NOT send passwords — only the API key.

## Free-tier limits — read this before going live
1. **Sleep:** free web services spin down after ~15 minutes without
   traffic. The first visit after a sleep takes 30–60 seconds to wake up.
2. **Ephemeral disk (important):** on Render free tier, files written to
   disk — including the SQLite database (`data/clinic.db`) and uploaded
   prescription photos — are **lost when the service restarts or
   redeploys**. Mitigations built in:
   - Doctor → Settings → **تنزيل نسخة احتياطية** downloads a JSON backup
     of all data (patients, chats, cases, appointments, reminders, FAQs,
     ratings, ads, push keys). Download it regularly.
   - After a restart, Settings → **استعادة نسخة…** restores the backup.
   - Uploaded photos are NOT in the JSON backup — they must be
     re-uploaded after a data loss. (Prescription photos sent in chat
     stay visible while the disk lives.)
   - Long-term fix: move the database to a free hosted Postgres
     (e.g. Neon or Supabase free tier). That needs a second free account
     and a code change to the DB layer — not done in this build.
3. **Web Push (emergency notifications):** works over HTTPS on Render.
   The doctor must subscribe from his own phone browser (Settings →
   تفعيل إشعارات الطوارئ). On iPhone, web push works only after the site
   is added to the Home Screen (iOS 16.4+).
4. **Fingerprint login:** passkeys are bound to the site's domain. A
   fingerprint registered while testing on localhost will NOT work on
   the Render URL — the doctor must register it again on the live site
   (Settings → تسجيل بصمة جديدة). The PIN always stays as a fallback.
5. **First load:** the app is one small Node server; no other services
   are needed. No environment variables are required (PORT is set by
   Render automatically).

## Local run (for testing)
```bash
cd ~/workspace/clinic-app/standalone
node src/server.js   # http://localhost:3000
```
The production database starts empty; the doctor sets his PIN on first use.
Test data must be deleted before going live (delete `data/clinic.db*`).

## Files
- `src/server.js` — HTTP server + JSON API; `src/db.js` — SQLite schema;
  `src/auth.js` — phone normalisation + scrypt PIN + rate limiting;
  `src/push.js` — Web Push (VAPID); `src/webauthn.js` — fingerprint login;
  `public/` — the web client (Capacitor-compatible `www/`).
- `render.yaml` — Render Blueprint; `PHASE1.md` / `PHASE2.md` — build reports.
