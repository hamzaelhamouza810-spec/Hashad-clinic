# Hashad Clinic standalone — PHASE 1 report (2026-12-03)

## Status: app built and running locally; public URL NOT yet proven

## What is done and verified
- Standalone Node + SQLite app at `~/workspace/clinic-app/standalone/`
  (server `src/server.js`, client `public/`, DB `data/clinic.db`).
- Server is RUNNING on `http://localhost:3000` (pid 8206, started 02:13).
- Verified by curl: `/` returns the entry page, `/api/vapid-public-key`
  returns a VAPID key, and the entry page contains all 5 circles
  (أطفال، أورام، سيدات، ذكوره، اخري).
- Web Push (VAPID keys in `data/vapid.json`) already wired in `src/push.js`.
- Previous attempt's full feature code is present (db.js, auth.js, push.js,
  server.js, public/app.js, sw.js) — Phase 2 must audit it before trusting it.

## The blocker: no free public URL from this VM without a signup
The VM sits behind an allowlist egress proxy (`hatch-egress-proxy:3128`).
Only HTTP(S) passes; raw TCP/SSH is reset by the proxy. Tested 2026-12-03:
- `cloudflared` quick tunnel → fails: `tls: first record does not look
  like a TLS handshake` (api.trycloudflare.com is blocked; curl GET gives
  403, POST times out).
- `localtunnel.me` → connection times out (blocked).
- SSH tunnels (`localhost.run`, `serveo.net`) → SSH is reset by the proxy
  (`Connection reset by 198.19.0.1 port 3128`); socat HTTP-CONNECT to
  `localhost.run:22` returned no SSH banner in 12s.
- Tailscale is installed (`/opt/hatch/bin/tailscale`) but **Not connected**;
  joining needs the user's Tailscale auth.
- Free cloud hosts (Render / Railway / Fly.io / Vercel / ngrok) all need an
  account signup that cannot be completed from here.

## What is needed from Abu Hamza (pick ONE)
1. **Tailscale (easiest, keeps everything private until shared):** join this
   VM to his tailnet (auth key or login), then `tailscale funnel` can expose
   the app at a public `*.ts.net` URL. Docs:
   https://tailscale.com/kb/1223/funnel
2. **Cloudflare named tunnel (free):** a free Cloudflare account, then
   `cloudflared tunnel create` + route to localhost:3000. Docs:
   https://developers.cloudflare.com/cloudflare-one/connections/connect-apps
3. **Free cloud host account:** Render https://render.com, Railway
   https://railway.app, or Fly.io https://fly.io — create the account,
   then the app can be deployed from this repo.
4. **ngrok (free tier):** account + authtoken at https://ngrok.com, then
   `ngrok http 3000` gives a public URL.

## Approval note
Two network-probe approval prompts timed out during this phase (curl probe
and socat probe, ~03:00–03:02 UTC). Per instructions those exact probes were
NOT retried. If the parent wants them retried, fresh approval is needed.

## How to (re)start the app locally
```
cd ~/workspace/clinic-app/standalone && node src/server.js
# serves http://localhost:3000 ; logs to data/server.log
```
