// Hashad Clinic — emergency notifications via Web Push (VAPID).
//
// How it works: the doctor opens the dashboard on his phone browser, taps
// "تفعيل إشعارات الطوارئ" and allows notifications. The browser gives the
// server a push subscription; when a patient sends an URGENT message the
// server pushes a notification to the doctor's browser through the browser
// vendor's push service (Google FCM / Apple APNs via the browser). No
// third-party account, no phone number and no WhatsApp are involved.
//
// Limits, stated honestly:
//  - The doctor must subscribe first (button in the dashboard). If he never
//    subscribes, there is no out-of-app channel — the in-app urgent badge
//    and inbox ordering remain as the fallback.
//  - Android/Chrome: works when the site is opened in the browser.
//  - iPhone/Safari: web push works only for a site added to the Home Screen
//    (iOS 16.4+).
//  - Delivery to a real phone was NOT verified end-to-end from this machine
//    (no real device here). What is verified: subscription storage, the send
//    path, and graceful handling of dead subscriptions (410/404 → deleted).
const fs = require('fs');
const path = require('path');
const webpush = require('web-push');
const { db, nowIso, DATA_DIR } = require('./db');

const VAPID_PATH = path.join(DATA_DIR, 'vapid.json');

function getVapidKeys() {
  try {
    const raw = fs.readFileSync(VAPID_PATH, 'utf8');
    const keys = JSON.parse(raw);
    if (keys.publicKey && keys.privateKey) return keys;
  } catch { /* generate below */ }
  const keys = webpush.generateVAPIDKeys();
  fs.writeFileSync(VAPID_PATH, JSON.stringify(keys), { mode: 0o600 });
  return keys;
}

const vapid = getVapidKeys();
webpush.setVapidDetails('mailto:hashad.clinic@example.invalid', vapid.publicKey, vapid.privateKey);

function publicKey() { return vapid.publicKey; }

async function saveSubscription(sub) {
  if (!sub || !sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) {
    throw new Error('bad subscription');
  }
  await db.prepare(
    `INSERT INTO push_subscriptions(endpoint, p256dh, auth, created_at)
     VALUES(?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth`
  ).run(sub.endpoint, sub.keys.p256dh, sub.keys.auth, nowIso());
}

async function listSubscriptions() {
  return await db.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions').all();
}

// Delete one stored subscription by endpoint (used when the browser drops a
// stale subscription made with an older VAPID key). Returns rows removed.
async function removeSubscription(endpoint) {
  if (!endpoint) return 0;
  return (await db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint)).changes;
}

// Send an emergency push to every subscribed doctor browser.
// Returns { sent, failed, removed } — never throws.
async function notifyEmergency(patientName, sectionLabel) {
  const subs = await listSubscriptions();
  const payload = JSON.stringify({
    title: 'حالة طارئة — Hashad Clinic',
    body: `رسالة طارئة من ${patientName} (${sectionLabel}) — افتح التطبيق للرد فورًا`,
    tag: 'hashad-emergency',
  });
  let sent = 0, failed = 0, removed = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        payload,
        { TTL: 3600, urgency: 'high' }
      );
      sent += 1;
    } catch (e) {
      failed += 1;
      if (e && (e.statusCode === 404 || e.statusCode === 410)) {
        await db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(s.endpoint);
        removed += 1;
      }
    }
  }
  return { sent, failed, removed, total: subs.length };
}

module.exports = { publicKey, saveSubscription, removeSubscription, notifyEmergency };
