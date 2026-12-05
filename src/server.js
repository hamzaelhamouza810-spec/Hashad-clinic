// Hashad Clinic — standalone server (Node built-ins + web-push only).
// Serves the static client (public/) and a JSON API (/api/*) backed by SQLite.
// Single process, single SQLite file: data/clinic.db. Production DB starts empty.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db, nowIso, DATA_DIR, ready, DB_LABEL } = require('./db');
const { normalizePhone, isValidPhone, hashPin, verifyPin, isValidPin, isValidPatientPin, newToken, rateLimit } = require('./auth');
const push = require('./push');
const icons = require('./icons');
const webauthn = require('./webauthn');

const PORT = parseInt(process.env.PORT || '3000', 10);
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const SECTIONS = {
  children: 'أطفال',
  tumors: 'أورام',
  women: 'سيدات',
  andro: 'ذكوره وعقم وبروستاتا',
  other: 'اخري',
};
const SECTION_KEYS = Object.keys(SECTIONS);

// ---------- helpers ----------
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}
function readBody(req, maxBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}
function bearerToken(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}
function clientIp(req) {
  return (req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').toString().split(',')[0].trim();
}
function todayDate() { return new Date().toISOString().slice(0, 10); }
function esc(s) { return String(s ?? ''); }

// ---------- sessions ----------
async function createPatientSession(patientId) {
  const token = newToken();
  const exp = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
  await db.prepare('INSERT INTO patient_sessions(token, patient_id, created_at, expires_at) VALUES(?,?,?,?)')
    .run(token, patientId, nowIso(), exp);
  return token;
}
async function getPatientByToken(token) {
  if (!token) return null;
  const row = await db.prepare(
    `SELECT p.* FROM patient_sessions s JOIN patients p ON p.id = s.patient_id
     WHERE s.token = ? AND s.expires_at > ?`).get(token, nowIso());
  if (!row) return null;
  await db.prepare('UPDATE patients SET last_seen = ? WHERE id = ?').run(nowIso(), row.id);
  return row;
}
async function createDoctorSession() {
  const token = newToken();
  const exp = new Date(Date.now() + 12 * 3600 * 1000).toISOString();
  await db.prepare('INSERT INTO doctor_sessions(token, created_at, expires_at) VALUES(?,?,?)').run(token, nowIso(), exp);
  return token;
}
async function validDoctorToken(token) {
  if (!token) return false;
  const row = await db.prepare('SELECT token FROM doctor_sessions WHERE token = ? AND expires_at > ?').get(token, nowIso());
  return !!row;
}
async function doctorSettings() {
  return await db.prepare('SELECT * FROM doctor_settings WHERE id = 1').get();
}

// ---------- clinic hours / booking slots ----------
// Stored as JSON in doctor_settings.clinic_hours:
// { days: [0..6] (0=Sunday), start: 'HH:MM', end: 'HH:MM', slotMinutes: 15|20|30|45|60 }
// NULL / invalid = not set yet: booking shows "مواعيد العيادة قريباً".
async function clinicHours() {
  const s = await doctorSettings();
  if (!s.clinic_hours) return null;
  try { const h = JSON.parse(s.clinic_hours); return validHours(h) ? h : null; } catch { return null; }
}
function validHours(h) {
  if (!h || typeof h !== 'object') return false;
  if (!Array.isArray(h.days) || !h.days.length) return false;
  if (!h.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return false;
  if (!/^\d{2}:\d{2}$/.test(h.start || '') || !/^\d{2}:\d{2}$/.test(h.end || '')) return false;
  if (![10, 15, 20, 30, 45, 60].includes(h.slotMinutes)) return false;
  return h.start < h.end;
}
function slotsForDate(dateStr, h) {
  // 'YYYY-MM-DD' -> array of slot-start strings 'YYYY-MM-DDTHH:MM'.
  const d = new Date(dateStr + 'T00:00:00');
  if (isNaN(d.getTime())) return [];
  if (!h.days.includes(d.getDay())) return [];
  const toMin = (t) => { const [a, b] = t.split(':').map(Number); return a * 60 + b; };
  const slots = [];
  let t = toMin(h.start);
  const endT = toMin(h.end);
  while (t + h.slotMinutes <= endT) {
    slots.push(`${dateStr}T${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`);
    t += h.slotMinutes;
  }
  return slots;
}
function isOnSlotGrid(dtKey, h) {
  // dtKey 'YYYY-MM-DDTHH:MM' must be a clinic-day slot start inside the hours.
  const [dateStr, time] = dtKey.split('T');
  if (!dateStr || !time) return false;
  return slotsForDate(dateStr, h).includes(dtKey);
}
async function slotTaken(dtKey) {
  // One doctor, one patient at a time: a slot is taken if ANY pending/
  // confirmed appointment exists at that minute, in any section.
  return !!await db.prepare(`SELECT id FROM appointments WHERE substr(datetime,1,16)=? AND status IN ('pending','confirmed')`).get(dtKey);
}

// ---------- conversations / messages ----------
async function getOrCreateConversation(patientId, section) {
  const existing = await db.prepare('SELECT * FROM conversations WHERE patient_id = ? AND section = ?').get(patientId, section);
  if (existing) return existing;
  const r = await db.prepare('INSERT INTO conversations(patient_id, section, created_at) VALUES(?,?,?)').run(patientId, section, nowIso());
  return await db.prepare('SELECT * FROM conversations WHERE id = ?').get(r.lastInsertRowid);
}

// Emergency push: at most one notification per conversation per 10 minutes.
async function maybeNotifyEmergency(conversation, patientName) {
  const last = conversation.last_notified_at ? new Date(conversation.last_notified_at).getTime() : 0;
  if (Date.now() - last < 10 * 60 * 1000) return { skipped: true };
  const result = await push.notifyEmergency(patientName, SECTIONS[conversation.section] || conversation.section);
  await db.prepare('UPDATE conversations SET last_notified_at = ? WHERE id = ?').run(nowIso(), conversation.id);
  console.log(`[push] emergency notify convo=${conversation.id} ->`, JSON.stringify(result));
  return result;
}

// ---------- static files ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function serveStatic(req, res, pathname) {
  let file = pathname === '/' ? 'index.html' : pathname.slice(1);
  file = file.split('?')[0];
  if (file.includes('..')) { res.writeHead(400); return res.end(); }
  const full = path.join(PUBLIC_DIR, file);
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
    // SPA fallback: unknown paths serve index.html (client-side routing).
    if (!path.extname(file)) {
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
      return res.end(fs.readFileSync(path.join(PUBLIC_DIR, 'index.html')));
    }
    res.writeHead(404); return res.end('not found');
  }
  const ext = path.extname(full);
  const contentType = (file === 'manifest.json' || file === 'manifest-doctor.json') ? 'application/manifest+json' : (MIME[ext] || 'application/octet-stream');
  res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': ext === '.html' || ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=3600' });
  fs.createReadStream(full).pipe(res);
}
async function serveUpload(req, res, filename, token) {
  // Prescription photos are private: a valid patient or doctor session token
  // must be supplied as ?token= (used by <img> tags, which cannot send headers).
  const ok = await getPatientByToken(token) || await validDoctorToken(token);
  if (!ok) { res.writeHead(403); return res.end('forbidden'); }
  // Photos live as BLOBs in the DB now (not on disk — Render wipes disk).
  // libsql returns BLOB columns as ArrayBuffer, so wrap with Buffer.from.
  const row = await db.prepare('SELECT mime, data FROM blobs WHERE name=? AND scope=?').get(path.basename(filename), 'uploads');
  if (!row || !row.data) {
    res.writeHead(404); return res.end('not found');
  }
  const ext = path.extname(path.basename(filename));
  res.writeHead(200, { 'Content-Type': row.mime || MIME[ext] || 'application/octet-stream', 'Cache-Control': 'private, max-age=3600' });
  return res.end(Buffer.from(row.data));
}


// ---------- API ----------
async function handleApi(req, res, pathname, method, query) {
  const ip = clientIp(req);

  // ----- public -----
  if (pathname === '/api/health' && method === 'GET') {
    return sendJson(res, 200, { ok: true, time: nowIso(), app: 'Hashad Clinic standalone' });
  }
  if (pathname === '/api/vapid-public-key' && method === 'GET') {
    return sendJson(res, 200, { publicKey: push.publicKey() });
  }
  if (pathname === '/api/clinic-hours' && method === 'GET') {
    const h = await clinicHours();
    if (!h) return sendJson(res, 200, { set: false });
    return sendJson(res, 200, { set: true, days: h.days, start: h.start, end: h.end, slotMinutes: h.slotMinutes });
  }
  if (pathname === '/api/faqs' && method === 'GET') {
    const section = query.section && SECTIONS[query.section] ? query.section : null;
    const rows = section
      ? await db.prepare(`SELECT * FROM faqs WHERE section='all' OR section=? ORDER BY id`).all(section)
      : await db.prepare(`SELECT * FROM faqs ORDER BY id`).all();
    return sendJson(res, 200, { faqs: rows });
  }
  if (pathname === '/api/ads' && method === 'GET') {
    const placement = query.placement || 'home';
    const patient = await getPatientByToken(query.token || bearerToken(req));
    let ads = await db.prepare(`SELECT * FROM ads WHERE active=1 AND (placement='both' OR placement=?) ORDER BY id`).all(placement);
    if (patient) {
      // (libsql) per-ad target checks are async — a sync .filter() callback
      // cannot await, so filter with an explicit loop instead.
      const visible = [];
      for (const a of ads) {
        const t = await db.prepare('SELECT patient_id FROM ad_targets WHERE ad_id=?').all(a.id);
        if (t.length === 0 || t.some((r) => r.patient_id === patient.id)) visible.push(a);
      }
      ads = visible;
    } else {
      const visible = [];
      for (const a of ads) {
        const n = await db.prepare('SELECT COUNT(*) c FROM ad_targets WHERE ad_id=?').get(a.id);
        if (n.c === 0) visible.push(a);
      }
      ads = visible;
    }
    return sendJson(res, 200, { ads: ads.map((a) => ({ id: a.id, title: a.title, text: a.text, image_url: a.image_url, link: a.link, is_medicine: a.is_medicine })) });
  }

  // ----- patient register / login -----
  // Registration picks a 4-digit PIN (stored hashed, never plain text).
  // Login needs phone + PIN. 5 wrong PINs lock the account for 15 minutes
  // (same pattern as the doctor login).
  if (pathname === '/api/patient/register' && method === 'POST') {
    if (rateLimit('reg:' + ip, 20, 60000)) return sendJson(res, 429, { error: 'too_many', message: 'محاولات كتير — جرّب بعد دقيقة' });
    const body = await readBody(req);
    if (body.agree !== true) return sendJson(res, 400, { error: 'no_agreement', message: 'لازم توافق على التنبيه الأول عشان تكمل التسجيل' });
    const name = String(body.name || '').trim();
    const section = String(body.section || '');
    const phone = normalizePhone(body.phone);
    if (name.length < 2) return sendJson(res, 400, { error: 'bad_name', message: 'اكتب اسمك' });
    if (!SECTIONS[section]) return sendJson(res, 400, { error: 'bad_section', message: 'اختار القسم' });
    if (!isValidPhone(phone)) return sendJson(res, 400, { error: 'bad_phone', message: 'اكتب رقم تليفون صحيح' });
    const pin = String(body.pin || '');
    if (!isValidPatientPin(pin)) return sendJson(res, 400, { error: 'bad_pin', message: 'الرمز لازم يكون 4 أرقام بالظبط' });
    if (pin !== String(body.confirmPin || '')) return sendJson(res, 400, { error: 'pin_mismatch', message: 'الرمز وتأكيده مش متطابقين' });
    const existing = await db.prepare('SELECT * FROM patients WHERE phone=?').get(phone);
    if (existing) return sendJson(res, 409, { error: 'already_registered', message: 'الرقم ده مسجل قبل كده — ادخل برقمك والرمز' });
    const r = await db.prepare('INSERT INTO patients(name, phone, pin_hash, created_at, last_seen) VALUES(?,?,?,?,?)').run(name, phone, hashPin(pin), nowIso(), nowIso());
    const patient = await db.prepare('SELECT * FROM patients WHERE id=?').get(r.lastInsertRowid);
    await getOrCreateConversation(patient.id, section);
    const token = await createPatientSession(patient.id);
    return sendJson(res, 200, { token, patient: { id: patient.id, name: patient.name, phone: patient.phone } });
  }
  if (pathname === '/api/patient/login' && method === 'POST') {
    if (rateLimit('plogin:' + ip, 20, 60000)) return sendJson(res, 429, { error: 'too_many', message: 'محاولات كتير — جرّب بعد دقيقة' });
    const body = await readBody(req);
    const phone = normalizePhone(body.phone);
    const pin = String(body.pin || '');
    const patient = await db.prepare('SELECT * FROM patients WHERE phone=?').get(phone);
    if (!patient) return sendJson(res, 404, { error: 'not_found', message: 'الرقم ده مش مسجل — سجّل أول مرة باسمك ورقمك' });
    if (!patient.pin_hash) return sendJson(res, 400, { error: 'no_pin', message: 'الحساب ده من غير رمز — تواصل مع العيادة عشان يظبطولك رمز' });
    if (patient.locked_until && new Date(patient.locked_until).getTime() > Date.now()) {
      return sendJson(res, 423, { error: 'locked', message: 'محاولات غلط كتير — جرّب بعد 15 دقيقة' });
    }
    if (!verifyPin(pin, patient.pin_hash)) {
      const fails = (patient.failed_count || 0) + 1;
      if (fails >= 5) {
        await db.prepare('UPDATE patients SET failed_count=0, locked_until=? WHERE id=?')
          .run(new Date(Date.now() + 15 * 60 * 1000).toISOString(), patient.id);
        return sendJson(res, 423, { error: 'locked', message: 'محاولات غلط كتير — جرّب بعد 15 دقيقة' });
      }
      await db.prepare('UPDATE patients SET failed_count=? WHERE id=?').run(fails, patient.id);
      return sendJson(res, 401, { error: 'bad_pin', message: 'الرمز غلط' });
    }
    await db.prepare('UPDATE patients SET failed_count=0, locked_until=NULL WHERE id=?').run(patient.id);
    const token = await createPatientSession(patient.id);
    return sendJson(res, 200, { token, patient: { id: patient.id, name: patient.name, phone: patient.phone } });
  }

  // ----- upload (patient or doctor) -----
  // scope 'ad' = public ad image (doctor only, served without a token);
  // anything else = private prescription/lab photo (auth-gated /uploads/).
  if (pathname === '/api/upload' && method === 'POST') {
    const patient = await getPatientByToken(bearerToken(req));
    const isDoctor = await validDoctorToken(bearerToken(req));
    if (!patient && !isDoctor) return sendJson(res, 401, { error: 'unauthorized' });
    const body = await readBody(req);
    const scopeAd = body.scope === 'ad';
    if (scopeAd && !isDoctor) return sendJson(res, 403, { error: 'forbidden' });
    const m = String(body.dataUrl || '').match(/^data:image\/(jpeg|jpg|png|webp|gif);base64,(.+)$/);
    if (!m) return sendJson(res, 400, { error: 'bad_file', message: 'ابعت صورة (jpg أو png)' });
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 5 * 1024 * 1024) return sendJson(res, 400, { error: 'too_big', message: 'الصورة أكبر من 5 ميجا' });
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    const fname = crypto.randomBytes(16).toString('hex') + '.' + ext;
    const dir = scopeAd ? 'ad-images' : 'uploads';
    // Stored as a BLOB in the DB (survives Render redeploys); the URL the
    // client gets back is unchanged, so no frontend change is needed.
    const mime = MIME['.' + ext] || 'application/octet-stream';
    await db.prepare('INSERT INTO blobs(name, scope, mime, data, created_at) VALUES(?,?,?,?,?)').run(fname, dir, mime, buf, nowIso());
    return sendJson(res, 200, { url: '/' + dir + '/' + fname });
  }

  // ----- patient (authenticated) -----
  const patient = await getPatientByToken(bearerToken(req));
  if (pathname.startsWith('/api/patient/')) {
    if (!patient) return sendJson(res, 401, { error: 'unauthorized', message: 'سجّل دخولك الأول' });

    if (pathname === '/api/patient/me' && method === 'GET') {
      const convs = await db.prepare('SELECT section FROM conversations WHERE patient_id=?').all(patient.id);
      const appts = (await db.prepare(`SELECT COUNT(*) c FROM appointments WHERE patient_id=? AND status IN ('pending','confirmed') AND datetime > ?`).get(patient.id, nowIso())).c;
      const rems = (await db.prepare(`SELECT COUNT(*) c FROM reminders WHERE patient_id=? AND done=0`).get(patient.id)).c;
      return sendJson(res, 200, { patient: { id: patient.id, name: patient.name, phone: patient.phone }, sections: convs.map((c) => c.section), upcomingAppointments: appts, reminders: rems });
    }
    if (pathname === '/api/patient/conversations' && method === 'GET') {
      const rows = await db.prepare(`
        SELECT c.*, (SELECT body FROM messages m WHERE m.conversation_id=c.id ORDER BY m.id DESC LIMIT 1) AS last_body,
        (SELECT created_at FROM messages m WHERE m.conversation_id=c.id ORDER BY m.id DESC LIMIT 1) AS last_at,
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id=c.id AND m.sender='doctor' AND m.read_by_patient=0) AS unread
        FROM conversations c WHERE c.patient_id=? ORDER BY last_at DESC`).all(patient.id);
      return sendJson(res, 200, { conversations: rows });
    }
    if (pathname === '/api/patient/conversation' && method === 'GET') {
      const section = query.section;
      if (!SECTIONS[section]) return sendJson(res, 400, { error: 'bad_section' });
      const conv = await getOrCreateConversation(patient.id, section);
      await db.prepare(`UPDATE messages SET read_by_patient=1 WHERE conversation_id=? AND sender='doctor'`).run(conv.id);
      const msgs = await db.prepare('SELECT * FROM messages WHERE conversation_id=? ORDER BY id').all(conv.id);
      return sendJson(res, 200, { conversation: conv, messages: msgs });
    }
    if (pathname === '/api/patient/message' && method === 'POST') {
      const body = await readBody(req);
      const section = String(body.section || '');
      const text = String(body.body || '').trim();
      const urgent = body.urgent ? 1 : 0;
      const attachmentUrl = String(body.attachmentUrl || '');
      if (!SECTIONS[section]) return sendJson(res, 400, { error: 'bad_section' });
      if (!text && !attachmentUrl) return sendJson(res, 400, { error: 'empty', message: 'اكتب رسالتك' });
      if (text.length > 4000) return sendJson(res, 400, { error: 'too_long' });
      const conv = await getOrCreateConversation(patient.id, section);
      const r = await db.prepare(`INSERT INTO messages(conversation_id, sender, body, urgent, attachment_url, read_by_doctor, read_by_patient, created_at)
        VALUES(?,?,?,?,?,0,1,?)`).run(conv.id, 'patient', text, urgent, attachmentUrl || null, nowIso());
      const msg = await db.prepare('SELECT * FROM messages WHERE id=?').get(r.lastInsertRowid);
      if (urgent) {
        const fresh = await db.prepare('SELECT * FROM conversations WHERE id=?').get(conv.id);
        maybeNotifyEmergency(fresh, patient.name).catch(() => {});
      }
      return sendJson(res, 200, { message: msg });
    }
    if (pathname === '/api/patient/appointments' && method === 'GET') {
      const rows = await db.prepare('SELECT * FROM appointments WHERE patient_id=? ORDER BY datetime DESC').all(patient.id);
      return sendJson(res, 200, { appointments: rows });
    }
    if (pathname === '/api/patient/slots' && method === 'GET') {
      // Available slots for one day: ?date=YYYY-MM-DD. Past slots and
      // already-taken slots are excluded; a non-clinic day returns [].
      const h = await clinicHours();
      if (!h) return sendJson(res, 200, { set: false, slots: [] });
      const dateStr = String(query.date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return sendJson(res, 400, { error: 'bad_date' });
      const slots = [];
      for (const s of slotsForDate(dateStr, h)) {
        if (new Date(s + ':00').getTime() <= Date.now()) continue;
        if (await slotTaken(s)) continue;
        slots.push(s);
      }
      return sendJson(res, 200, { set: true, slots: slots.map((s) => ({ datetime: s })) });
    }
    if (pathname === '/api/patient/appointments' && method === 'POST') {
      const body = await readBody(req);
      const section = String(body.section || '');
      const dtRaw = String(body.datetime || '');
      if (!SECTIONS[section]) return sendJson(res, 400, { error: 'bad_section' });
      const h = await clinicHours();
      if (!h) return sendJson(res, 400, { error: 'hours_not_set', message: 'مواعيد العيادة قريباً' });
      const dt = new Date(dtRaw);
      if (isNaN(dt.getTime())) return sendJson(res, 400, { error: 'bad_date', message: 'اختار معاد صحيح' });
      if (dt.getTime() <= Date.now()) return sendJson(res, 400, { error: 'past', message: 'المعاد ده عدى — اختار معاد جاي' });
      const dtKey = dtRaw.slice(0, 16);
      if (!isOnSlotGrid(dtKey, h)) return sendJson(res, 400, { error: 'bad_slot', message: 'المعاد ده مش من المواعيد المتاحة — اختار من المواعيد المعروضة' });
      const mine = await db.prepare(`SELECT id FROM appointments WHERE patient_id=? AND substr(datetime,1,16)=? AND status IN ('pending','confirmed')`).get(patient.id, dtKey);
      if (mine) return sendJson(res, 400, { error: 'duplicate', message: 'عندك حجز في نفس المعاد ده' });
      if (await slotTaken(dtKey)) return sendJson(res, 400, { error: 'slot_taken', message: 'المعاد ده محجوز — اختار معاد تاني' });
      const r = await db.prepare(`INSERT INTO appointments(patient_id, section, datetime, status, created_at) VALUES(?,?,?,?,?)`)
        .run(patient.id, section, dtKey, 'pending', nowIso());
      return sendJson(res, 200, { appointment: await db.prepare('SELECT * FROM appointments WHERE id=?').get(r.lastInsertRowid) });
    }
    const cancelMatch = pathname.match(/^\/api\/patient\/appointments\/(\d+)\/cancel$/);
    if (cancelMatch && method === 'POST') {
      const appt = await db.prepare('SELECT * FROM appointments WHERE id=? AND patient_id=?').get(cancelMatch[1], patient.id);
      if (!appt) return sendJson(res, 404, { error: 'not_found' });
      if (appt.status === 'cancelled') return sendJson(res, 400, { error: 'already_cancelled', message: 'المعاد ده ملغي أصلًا' });
      await db.prepare(`UPDATE appointments SET status='cancelled' WHERE id=?`).run(appt.id);
      return sendJson(res, 200, { ok: true });
    }
    if (pathname === '/api/patient/reminders' && method === 'GET') {
      const rows = await db.prepare(`SELECT * FROM reminders WHERE patient_id=? AND done=0 ORDER BY due_at`).all(patient.id);
      return sendJson(res, 200, { reminders: rows });
    }
    if (pathname === '/api/patient/rating' && method === 'POST') {
      const body = await readBody(req);
      const stars = parseInt(body.stars, 10);
      if (!(stars >= 1 && stars <= 5)) return sendJson(res, 400, { error: 'bad_stars', message: 'اختار من نجمة لـ 5 نجوم' });
      const r = await db.prepare(`INSERT INTO ratings(patient_id, stars, comment, created_at) VALUES(?,?,?,?)`)
        .run(patient.id, stars, String(body.comment || '').slice(0, 500), nowIso());
      return sendJson(res, 200, { rating: await db.prepare('SELECT * FROM ratings WHERE id=?').get(r.lastInsertRowid) });
    }
    return sendJson(res, 404, { error: 'not_found' });
  }

  return null; // not handled here — doctor routes or 404
}

// ---------- doctor routes ----------
async function handleDoctor(req, res, pathname, method, query) {
  const ip = clientIp(req);

  if (pathname === '/api/doctor/status' && method === 'GET') {
    const s = await doctorSettings();
    return sendJson(res, 200, { hasPin: !!s.pin_hash, clinicName: s.clinic_name });
  }
  if (pathname === '/api/doctor/setup' && method === 'POST') {
    if (rateLimit('dsetup:' + ip, 10, 60000)) return sendJson(res, 429, { error: 'too_many' });
    const s = await doctorSettings();
    if (s.pin_hash) return sendJson(res, 400, { error: 'already_set', message: 'الرمز متظبط أصلًا — ادخل بيه' });
    const body = await readBody(req);
    if (!isValidPin(body.pin)) return sendJson(res, 400, { error: 'bad_pin', message: 'الرمز لازم يكون 4 لـ 8 أرقام' });
    await db.prepare('UPDATE doctor_settings SET pin_hash=?, failed_count=0 WHERE id=1').run(hashPin(body.pin));
    const token = await createDoctorSession();
    return sendJson(res, 200, { token });
  }
  if (pathname === '/api/doctor/login' && method === 'POST') {
    if (rateLimit('dlogin:' + ip, 10, 60000)) return sendJson(res, 429, { error: 'too_many', message: 'محاولات كتير — جرّب بعد دقيقة' });
    const s = await doctorSettings();
    if (!s.pin_hash) return sendJson(res, 400, { error: 'no_pin', message: 'لسه متظبطش رمز — ظبطه من إعداد أول مرة' });
    if (s.locked_until && new Date(s.locked_until).getTime() > Date.now()) {
      return sendJson(res, 423, { error: 'locked', message: 'محاولات غلط كتير — جرّب بعد 15 دقيقة' });
    }
    const body = await readBody(req);
    if (!verifyPin(String(body.pin || ''), s.pin_hash)) {
      const fails = (s.failed_count || 0) + 1;
      if (fails >= 5) {
        await db.prepare('UPDATE doctor_settings SET failed_count=0, locked_until=? WHERE id=1')
          .run(new Date(Date.now() + 15 * 60 * 1000).toISOString());
        return sendJson(res, 423, { error: 'locked', message: 'محاولات غلط كتير — جرّب بعد 15 دقيقة' });
      }
      await db.prepare('UPDATE doctor_settings SET failed_count=? WHERE id=1').run(fails);
      return sendJson(res, 401, { error: 'bad_pin', message: 'الرمز غلط' });
    }
    await db.prepare('UPDATE doctor_settings SET failed_count=0, locked_until=NULL WHERE id=1').run();
    const token = await createDoctorSession();
    return sendJson(res, 200, { token });
  }

  // ----- fingerprint login (WebAuthn) — public; primary doctor entry -----
  if (pathname === '/api/doctor/webauthn/login-options' && method === 'POST') {
    if (rateLimit('wa-opt:' + ip, 20, 60000)) return sendJson(res, 429, { error: 'too_many' });
    try {
      const out = await webauthn.authenticationOptions(req);
      if (!out) return sendJson(res, 404, { error: 'no_passkey', message: 'مفيش بصمة مسجلة — ادخل بالرمز الأول وسجّل بصمة من الإعدادات' });
      return sendJson(res, 200, out);
    } catch (e) { return sendJson(res, 500, { error: 'server_error' }); }
  }
  if (pathname === '/api/doctor/webauthn/login-verify' && method === 'POST') {
    if (rateLimit('wa-login:' + ip, 10, 60000)) return sendJson(res, 429, { error: 'too_many' });
    const s = await doctorSettings();
    if (s.locked_until && new Date(s.locked_until).getTime() > Date.now()) {
      return sendJson(res, 423, { error: 'locked', message: 'محاولات غلط كتير — جرّب بعد 15 دقيقة' });
    }
    const body = await readBody(req);
    try {
      await webauthn.verifyAuthentication(req, body.challengeId, body.assertion);
    } catch (e) {
      console.error('[webauthn] login verify failed:', e && e.message);
      const fails = (s.failed_count || 0) + 1;
      if (fails >= 5) {
        await db.prepare('UPDATE doctor_settings SET failed_count=0, locked_until=? WHERE id=1')
          .run(new Date(Date.now() + 15 * 60 * 1000).toISOString());
        return sendJson(res, 423, { error: 'locked', message: 'محاولات غلط كتير — جرّب بعد 15 دقيقة' });
      }
      await db.prepare('UPDATE doctor_settings SET failed_count=? WHERE id=1').run(fails);
      return sendJson(res, 401, { error: 'bad_fingerprint', message: 'البصمة مش مطابقة — جرّب تاني أو ادخل بالرمز' });
    }
    await db.prepare('UPDATE doctor_settings SET failed_count=0, locked_until=NULL WHERE id=1').run();
    const token = await createDoctorSession();
    return sendJson(res, 200, { token });
  }

  // Everything below needs a valid doctor session (PIN every entry; the
  // token lives in sessionStorage, so closing the tab logs the doctor out).
  if (!await validDoctorToken(bearerToken(req))) {
    return sendJson(res, 401, { error: 'unauthorized', message: 'ادخل برمز الدكتور' });
  }

  if (pathname === '/api/doctor/logout' && method === 'POST') {
    await db.prepare('DELETE FROM doctor_sessions WHERE token=?').run(bearerToken(req));
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/doctor/change-pin' && method === 'POST') {
    const body = await readBody(req);
    const s = await doctorSettings();
    if (!verifyPin(String(body.oldPin || ''), s.pin_hash)) return sendJson(res, 401, { error: 'bad_pin', message: 'الرمز القديم غلط' });
    if (!isValidPin(body.newPin)) return sendJson(res, 400, { error: 'bad_pin', message: 'الرمز الجديد لازم يكون 4 لـ 8 أرقام' });
    await db.prepare('UPDATE doctor_settings SET pin_hash=? WHERE id=1').run(hashPin(body.newPin));
    await db.prepare('DELETE FROM doctor_sessions').run();
    return sendJson(res, 200, { ok: true, message: 'اتغيّر الرمز — ادخل بيه من جديد' });
  }
  if (pathname === '/api/doctor/settings' && method === 'POST') {
    const body = await readBody(req);
    const name = String(body.clinicName || '').trim().slice(0, 100);
    if (name) await db.prepare('UPDATE doctor_settings SET clinic_name=? WHERE id=1').run(name);
    let hours = await clinicHours();
    if (body.clinicHours !== undefined) {
      const h = body.clinicHours;
      if (h === null) {
        await db.prepare('UPDATE doctor_settings SET clinic_hours=NULL WHERE id=1').run();
        hours = null;
      } else if (validHours(h)) {
        await db.prepare('UPDATE doctor_settings SET clinic_hours=? WHERE id=1').run(JSON.stringify(h));
        hours = h;
      } else {
        return sendJson(res, 400, { error: 'bad_hours', message: 'مواعيد العيادة مش صحيحة — اختار يوم واحد على الأقل ووقت بداية قبل النهاية' });
      }
    }
    return sendJson(res, 200, { ok: true, clinicName: (await doctorSettings()).clinic_name, clinicHours: hours });
  }
  const resetPinMatch = pathname.match(/^\/api\/doctor\/patient\/(\d+)\/reset-pin$/);
  if (resetPinMatch && method === 'POST') {
    // Doctor-side patient PIN reset (approved by the user 2026-12-04):
    // a patient who forgot their PIN cannot log in or re-register, so the
    // doctor sets a new 4-digit PIN for them from the patient file.
    const p = await db.prepare('SELECT * FROM patients WHERE id=?').get(resetPinMatch[1]);
    if (!p) return sendJson(res, 404, { error: 'not_found' });
    const body = await readBody(req);
    const pin = String(body.pin || '');
    if (!isValidPatientPin(pin)) return sendJson(res, 400, { error: 'bad_pin', message: 'الرمز الجديد لازم يكون 4 أرقام بالظبط' });
    await db.prepare('UPDATE patients SET pin_hash=?, failed_count=0, locked_until=NULL WHERE id=?').run(hashPin(pin), p.id);
    await db.prepare('DELETE FROM patient_sessions WHERE patient_id=?').run(p.id);
    return sendJson(res, 200, { ok: true });
  }
  // ----- backup / restore (doctor only) -----
  // Render's free tier has an ephemeral filesystem: data written to disk is
  // lost when the service restarts or redeploys. The doctor downloads this
  // backup regularly and can restore it after a restart. Keep the file
  // private — it contains all patient data and the push (VAPID) keys.
  if (pathname === '/api/doctor/backup' && method === 'GET') {
    const tables = ['patients', 'conversations', 'messages', 'cases', 'visits', 'appointments', 'reminders', 'faqs', 'ratings', 'ads', 'ad_targets', 'push_subscriptions', 'doctor_passkeys'];
    const dump = { app: 'hashad-clinic-backup', version: 2, exportedAt: nowIso(), tables: {} };
    for (const t of tables) dump.tables[t] = await db.prepare(`SELECT * FROM ${t}`).all();
    dump.tables.doctor_settings = await db.prepare('SELECT * FROM doctor_settings').all();
    // Blobs are exported separately: libsql returns BLOBs as ArrayBuffer,
    // which JSON would mangle, so they go out as base64 strings. A backup
    // with many photos is bigger (~33% overhead); restore accepts backups
    // with or without a blobs section (version 1 backups still restore).
    const blobRows = await db.prepare('SELECT name, scope, mime, created_at, data FROM blobs').all();
    dump.tables.blobs = blobRows.map((b) => ({
      name: b.name, scope: b.scope, mime: b.mime, created_at: b.created_at,
      data: b.data ? Buffer.from(b.data).toString('base64') : null,
    }));
    try { dump.vapid = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'vapid.json'), 'utf8')); }
    catch { dump.vapid = null; }
    return sendJson(res, 200, dump);
  }
  if (pathname === '/api/doctor/restore' && method === 'POST') {
    const body = await readBody(req, 64 * 1024 * 1024);
    const backup = body.backup;
    if (!backup || backup.app !== 'hashad-clinic-backup' || !backup.tables) {
      return sendJson(res, 400, { error: 'bad_backup', message: 'ملف النسخة ده مش صحيح' });
    }
    try {
      // (libsql) BEGIN/COMMIT cannot span connections on a remote client,
      // so the restore runs as atomic batch() calls instead of a manual
      // transaction. Statements are chunked (500/batch); a small backup
      // restores in a single atomic batch.
      const stmts = [];
      const tables = ['ad_targets', 'messages', 'visits', 'appointments', 'reminders', 'ratings', 'ads', 'faqs', 'conversations', 'cases', 'patients', 'push_subscriptions', 'doctor_passkeys', 'blobs'];
      for (const t of tables) stmts.push({ sql: `DELETE FROM ${t}`, args: [] });
      const restoreTable = (t, cols) => {
        const rows = backup.tables[t] || [];
        for (const r of rows) {
          const vals = cols.map((c) => (r[c] === undefined ? null : r[c]));
          stmts.push({ sql: `INSERT OR REPLACE INTO ${t}(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`, args: vals });
        }
      };
      restoreTable('patients', ['id', 'name', 'phone', 'pin_hash', 'failed_count', 'locked_until', 'created_at', 'last_seen']);
      restoreTable('conversations', ['id', 'patient_id', 'section', 'created_at', 'last_notified_at']);
      restoreTable('messages', ['id', 'conversation_id', 'sender', 'body', 'urgent', 'attachment_url', 'read_by_doctor', 'read_by_patient', 'created_at']);
      restoreTable('cases', ['id', 'patient_id', 'name', 'phone', 'age', 'section', 'diagnosis', 'notes', 'followup_date', 'created_at', 'updated_at']);
      restoreTable('visits', ['id', 'case_id', 'visit_date', 'notes', 'prescription_url', 'created_at']);
      restoreTable('appointments', ['id', 'patient_id', 'section', 'datetime', 'status', 'created_at']);
      restoreTable('reminders', ['id', 'patient_id', 'kind', 'text', 'due_at', 'done', 'created_at']);
      restoreTable('faqs', ['id', 'section', 'question', 'answer', 'created_at']);
      restoreTable('ratings', ['id', 'patient_id', 'stars', 'comment', 'created_at']);
      restoreTable('ads', ['id', 'title', 'text', 'image_url', 'link', 'placement', 'is_medicine', 'active', 'created_at']);
      restoreTable('ad_targets', ['ad_id', 'patient_id']);
      restoreTable('push_subscriptions', ['id', 'endpoint', 'p256dh', 'auth', 'created_at']);
      restoreTable('doctor_passkeys', ['id', 'credential_id', 'public_key', 'counter', 'transports', 'created_at']);
      // Blobs need special handling: backup stores them as base64 strings,
      // the column needs raw bytes. Absent section = version-1 backup, fine.
      for (const b of backup.tables.blobs || []) {
        if (!b || !b.name || typeof b.data !== 'string') continue;
        stmts.push({ sql: 'INSERT OR REPLACE INTO blobs(name, scope, mime, data, created_at) VALUES(?,?,?,?,?)', args: [b.name, b.scope || 'uploads', b.mime || 'image/jpeg', Buffer.from(b.data, 'base64'), b.created_at || nowIso()] });
      }
      const ds = (backup.tables.doctor_settings || [])[0];
      if (ds && ds.clinic_name) stmts.push({ sql: 'UPDATE doctor_settings SET clinic_name=? WHERE id=1', args: [ds.clinic_name] });
      if (ds && ds.clinic_hours) stmts.push({ sql: 'UPDATE doctor_settings SET clinic_hours=? WHERE id=1', args: [ds.clinic_hours] });
      if (backup.vapid && backup.vapid.publicKey && backup.vapid.privateKey) {
        fs.writeFileSync(path.join(DATA_DIR, 'vapid.json'), JSON.stringify(backup.vapid), { mode: 0o600 });
      }
      for (let i = 0; i < stmts.length; i += 500) await db.batch(stmts.slice(i, i + 500));
      return sendJson(res, 200, { ok: true, message: 'اترجّعت النسخة الاحتياطية' });
    } catch (e) {
      return sendJson(res, 400, { error: 'restore_failed', message: 'مقدرتش أرجّع النسخة — تأكد إن الملف صحيح' });
    }
  }
  if (pathname === '/api/doctor/push-subscribe' && method === 'POST') {
    const body = await readBody(req);
    try {
      await push.saveSubscription(body.subscription);
      return sendJson(res, 200, { ok: true });
    } catch {
      return sendJson(res, 400, { error: 'bad_subscription' });
    }
  }
  if (pathname === '/api/doctor/push-unsubscribe' && method === 'POST') {
    const body = await readBody(req);
    const removed = await push.removeSubscription(body && body.endpoint);
    return sendJson(res, 200, { ok: true, removed });
  }
  if (pathname === '/api/doctor/push-status' && method === 'GET') {
    const n = (await db.prepare('SELECT COUNT(*) c FROM push_subscriptions').get()).c;
    return sendJson(res, 200, { subscriptions: n });
  }
  // ----- fingerprint registration / management (doctor session required) -----
  if (pathname === '/api/doctor/webauthn/register-options' && method === 'POST') {
    try { return sendJson(res, 200, await webauthn.registrationOptions(req)); }
    catch (e) { return sendJson(res, 500, { error: 'server_error' }); }
  }
  if (pathname === '/api/doctor/webauthn/register-verify' && method === 'POST') {
    const body = await readBody(req);
    try {
      await webauthn.verifyRegistration(req, body.challengeId, body.attestation);
      return sendJson(res, 200, { ok: true, passkeys: (await webauthn.listPasskeys()).length });
    } catch (e) { return sendJson(res, 400, { error: 'bad_attestation', message: 'مقدرتش أسجّل البصمة — جرّب تاني' }); }
  }
  if (pathname === '/api/doctor/webauthn/passkeys' && method === 'GET') {
    return sendJson(res, 200, { passkeys: await webauthn.listPasskeys() });
  }
  const pkDel = pathname.match(/^\/api\/doctor\/webauthn\/passkeys\/(\d+)$/);
  if (pkDel && method === 'DELETE') {
    await db.prepare('DELETE FROM doctor_passkeys WHERE id=?').run(pkDel[1]);
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/doctor/stats' && method === 'GET') {
    const today = todayDate();
    const perSection = await db.prepare(`SELECT section, COUNT(*) c FROM conversations GROUP BY section`).all();
    const perSectionCases = await db.prepare(`SELECT section, COUNT(*) c FROM cases GROUP BY section`).all();
    const followups = await db.prepare(`SELECT * FROM cases WHERE followup_date IS NOT NULL AND followup_date >= ? AND followup_date <= ? ORDER BY followup_date LIMIT 20`)
      .all(today, new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
    const avg = await db.prepare(`SELECT AVG(stars) avg, COUNT(*) c FROM ratings`).get();
    return sendJson(res, 200, {
      patientsToday: (await db.prepare(`SELECT COUNT(*) c FROM patients WHERE substr(created_at,1,10)=?`).get(today)).c,
      waitingMessages: (await db.prepare(`SELECT COUNT(*) c FROM messages WHERE sender='patient' AND read_by_doctor=0`).get()).c,
      urgentWaiting: (await db.prepare(`SELECT COUNT(*) c FROM messages WHERE sender='patient' AND urgent=1 AND read_by_doctor=0`).get()).c,
      pendingAppointments: (await db.prepare(`SELECT COUNT(*) c FROM appointments WHERE status='pending'`).get()).c,
      upcomingFollowups: followups,
      conversationsPerSection: perSection,
      casesPerSection: perSectionCases,
      ratingsAvg: avg.avg ? Math.round(avg.avg * 10) / 10 : null,
      ratingsCount: avg.c,
    });
  }
  if (pathname === '/api/doctor/inbox' && method === 'GET') {
    const rows = await db.prepare(`
      SELECT c.*, p.name, p.phone,
        (SELECT body FROM messages m WHERE m.conversation_id=c.id ORDER BY m.id DESC LIMIT 1) AS last_body,
        (SELECT created_at FROM messages m WHERE m.conversation_id=c.id ORDER BY m.id DESC LIMIT 1) AS last_at,
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id=c.id AND m.sender='patient' AND m.read_by_doctor=0) AS unread,
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id=c.id AND m.sender='patient' AND m.urgent=1 AND m.read_by_doctor=0) AS urgent_unread
      FROM conversations c JOIN patients p ON p.id=c.patient_id`).all();
    rows.sort((a, b) => {
      if ((b.urgent_unread > 0) - (a.urgent_unread > 0)) return (b.urgent_unread > 0) - (a.urgent_unread > 0);
      if ((b.unread > 0) - (a.unread > 0)) return (b.unread > 0) - (a.unread > 0);
      return String(b.last_at || '').localeCompare(String(a.last_at || ''));
    });
    return sendJson(res, 200, { inbox: rows });
  }
  const convMatch = pathname.match(/^\/api\/doctor\/conversation\/(\d+)$/);
  if (convMatch && method === 'GET') {
    const conv = await db.prepare(`SELECT c.*, p.name, p.phone FROM conversations c JOIN patients p ON p.id=c.patient_id WHERE c.id=?`).get(convMatch[1]);
    if (!conv) return sendJson(res, 404, { error: 'not_found' });
    const msgs = await db.prepare('SELECT * FROM messages WHERE conversation_id=? ORDER BY id').all(conv.id);
    return sendJson(res, 200, { conversation: conv, messages: msgs });
  }
  const readMatch = pathname.match(/^\/api\/doctor\/conversation\/(\d+)\/read$/);
  if (readMatch && method === 'POST') {
    await db.prepare(`UPDATE messages SET read_by_doctor=1 WHERE conversation_id=? AND sender='patient'`).run(readMatch[1]);
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/doctor/message' && method === 'POST') {
    const body = await readBody(req);
    const conv = await db.prepare('SELECT * FROM conversations WHERE id=?').get(body.conversationId);
    if (!conv) return sendJson(res, 404, { error: 'not_found' });
    const text = String(body.body || '').trim();
    if (!text) return sendJson(res, 400, { error: 'empty' });
    await db.prepare(`UPDATE messages SET read_by_doctor=1 WHERE conversation_id=? AND sender='patient'`).run(conv.id);
    const r = await db.prepare(`INSERT INTO messages(conversation_id, sender, body, urgent, attachment_url, read_by_doctor, read_by_patient, created_at)
      VALUES(?,?,?,?,NULL,1,0,?)`).run(conv.id, 'doctor', text.slice(0, 4000), 0, nowIso());
    return sendJson(res, 200, { message: await db.prepare('SELECT * FROM messages WHERE id=?').get(r.lastInsertRowid) });
  }
  if (pathname === '/api/doctor/patients' && method === 'GET') {
    const q = String(query.q || '').trim();
    const rows = q
      ? await db.prepare(`SELECT * FROM patients WHERE name LIKE ? OR phone LIKE ? ORDER BY id DESC LIMIT 50`).all('%' + q + '%', '%' + q + '%')
      : await db.prepare(`SELECT * FROM patients ORDER BY id DESC LIMIT 50`).all();
    return sendJson(res, 200, { patients: rows });
  }
  const patMatch = pathname.match(/^\/api\/doctor\/patient\/(\d+)$/);
  if (patMatch && method === 'GET') {
    const p = await db.prepare('SELECT * FROM patients WHERE id=?').get(patMatch[1]);
    if (!p) return sendJson(res, 404, { error: 'not_found' });
    // Medical file — doctor only. The patient API never returns this.
    const cases = await db.prepare('SELECT * FROM cases WHERE patient_id=? ORDER BY id DESC').all(p.id);
    for (const c of cases) c.visits = await db.prepare('SELECT * FROM visits WHERE case_id=? ORDER BY visit_date DESC').all(c.id);
    const appointments = await db.prepare('SELECT * FROM appointments WHERE patient_id=? ORDER BY datetime DESC').all(p.id);
    const reminders = await db.prepare('SELECT * FROM reminders WHERE patient_id=? ORDER BY due_at').all(p.id);
    const ratings = await db.prepare('SELECT * FROM ratings WHERE patient_id=? ORDER BY id DESC').all(p.id);
    const convs = await db.prepare('SELECT * FROM conversations WHERE patient_id=?').all(p.id);
    let messages = [];
    for (const c of convs) messages = messages.concat(await db.prepare('SELECT * FROM messages WHERE conversation_id=? ORDER BY id').all(c.id));
    messages.sort((a, b) => a.id - b.id);
    return sendJson(res, 200, { patient: p, cases, appointments, reminders, ratings, conversations: convs, messages });
  }
  if (patMatch && method === 'DELETE') {
    // Delete one patient and everything linked to them (chats, cases +
    // visits, appointments, reminders, ratings, ad targets, sessions).
    // Doctor-only (this whole section is behind the doctor token check).
    // Added after a test patient created 2026-12-04 could only be removed
    // by a full redeploy, which wipes ALL patients on the free tier.
    const p = await db.prepare('SELECT * FROM patients WHERE id=?').get(patMatch[1]);
    if (!p) return sendJson(res, 404, { error: 'not_found' });
    try {
      // (libsql) one atomic batch() instead of BEGIN/COMMIT.
      const convIds = (await db.prepare('SELECT id FROM conversations WHERE patient_id=?').all(p.id)).map((c) => c.id);
      const caseIds = (await db.prepare('SELECT id FROM cases WHERE patient_id=? OR phone=?').all(p.id, p.phone)).map((c) => c.id);
      const stmts = [];
      for (const cid of convIds) stmts.push({ sql: 'DELETE FROM messages WHERE conversation_id=?', args: [cid] });
      stmts.push({ sql: 'DELETE FROM conversations WHERE patient_id=?', args: [p.id] });
      stmts.push({ sql: 'DELETE FROM appointments WHERE patient_id=?', args: [p.id] });
      stmts.push({ sql: 'DELETE FROM reminders WHERE patient_id=?', args: [p.id] });
      stmts.push({ sql: 'DELETE FROM ratings WHERE patient_id=?', args: [p.id] });
      stmts.push({ sql: 'DELETE FROM ad_targets WHERE patient_id=?', args: [p.id] });
      stmts.push({ sql: 'DELETE FROM patient_sessions WHERE patient_id=?', args: [p.id] });
      for (const cid of caseIds) stmts.push({ sql: 'DELETE FROM visits WHERE case_id=?', args: [cid] });
      stmts.push({ sql: 'DELETE FROM cases WHERE patient_id=? OR phone=?', args: [p.id, p.phone] });
      stmts.push({ sql: 'DELETE FROM patients WHERE id=?', args: [p.id] });
      await db.batch(stmts);
    } catch (e) {
      return sendJson(res, 500, { error: 'delete_failed' });
    }
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/doctor/cases' && method === 'POST') {
    const body = await readBody(req);
    const name = String(body.name || '').trim();
    const phone = normalizePhone(body.phone);
    const section = String(body.section || '');
    if (name.length < 2) return sendJson(res, 400, { error: 'bad_name' });
    if (!isValidPhone(phone)) return sendJson(res, 400, { error: 'bad_phone' });
    if (!SECTIONS[section]) return sendJson(res, 400, { error: 'bad_section' });
    const linked = await db.prepare('SELECT id FROM patients WHERE phone=?').get(phone);
    const r = await db.prepare(`INSERT INTO cases(patient_id, name, phone, age, section, diagnosis, notes, followup_date, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(linked ? linked.id : null, name, phone, parseInt(body.age, 10) || null, section,
      String(body.diagnosis || '').slice(0, 2000), String(body.notes || '').slice(0, 4000),
      String(body.followupDate || '') || null, nowIso(), nowIso());
    return sendJson(res, 200, { case: await db.prepare('SELECT * FROM cases WHERE id=?').get(r.lastInsertRowid) });
  }
  const casePut = pathname.match(/^\/api\/doctor\/cases\/(\d+)$/);
  if (casePut && method === 'PUT') {
    const body = await readBody(req);
    const c = await db.prepare('SELECT * FROM cases WHERE id=?').get(casePut[1]);
    if (!c) return sendJson(res, 404, { error: 'not_found' });
    const phone = body.phone ? normalizePhone(body.phone) : c.phone;
    if (body.phone && !isValidPhone(phone)) return sendJson(res, 400, { error: 'bad_phone' });
    await db.prepare(`UPDATE cases SET name=?, phone=?, age=?, section=?, diagnosis=?, notes=?, followup_date=?, updated_at=? WHERE id=?`).run(
      String(body.name || c.name).trim(), phone, body.age === undefined ? c.age : (parseInt(body.age, 10) || null),
      SECTIONS[body.section] ? body.section : c.section,
      body.diagnosis === undefined ? c.diagnosis : String(body.diagnosis).slice(0, 2000),
      body.notes === undefined ? c.notes : String(body.notes).slice(0, 4000),
      body.followupDate === undefined ? c.followup_date : (String(body.followupDate) || null),
      nowIso(), c.id);
    return sendJson(res, 200, { case: await db.prepare('SELECT * FROM cases WHERE id=?').get(c.id) });
  }
  if (casePut && method === 'GET') {
    const c = await db.prepare('SELECT * FROM cases WHERE id=?').get(casePut[1]);
    if (!c) return sendJson(res, 404, { error: 'not_found' });
    c.visits = await db.prepare('SELECT * FROM visits WHERE case_id=? ORDER BY visit_date DESC').all(c.id);
    return sendJson(res, 200, { case: c });
  }
  if (casePut && method === 'DELETE') {
    const c = await db.prepare('SELECT * FROM cases WHERE id=?').get(casePut[1]);
    if (!c) return sendJson(res, 404, { error: 'not_found' });
    await db.prepare('DELETE FROM visits WHERE case_id=?').run(c.id);
    await db.prepare('DELETE FROM cases WHERE id=?').run(c.id);
    return sendJson(res, 200, { ok: true });
  }
  const visitMatch = pathname.match(/^\/api\/doctor\/cases\/(\d+)\/visits$/);
  if (visitMatch && method === 'POST') {
    const body = await readBody(req);
    const c = await db.prepare('SELECT * FROM cases WHERE id=?').get(visitMatch[1]);
    if (!c) return sendJson(res, 404, { error: 'not_found' });
    const r = await db.prepare(`INSERT INTO visits(case_id, visit_date, notes, prescription_url, created_at) VALUES(?,?,?,?,?)`)
      .run(c.id, String(body.visitDate || todayDate()), String(body.notes || '').slice(0, 4000), String(body.prescriptionUrl || '') || null, nowIso());
    return sendJson(res, 200, { visit: await db.prepare('SELECT * FROM visits WHERE id=?').get(r.lastInsertRowid) });
  }
  if (pathname === '/api/doctor/appointments' && method === 'GET') {
    const status = query.status;
    const rows = status
      ? await db.prepare(`SELECT a.*, p.name FROM appointments a JOIN patients p ON p.id=a.patient_id WHERE a.status=? ORDER BY a.datetime`).all(status)
      : await db.prepare(`SELECT a.*, p.name FROM appointments a JOIN patients p ON p.id=a.patient_id ORDER BY a.datetime DESC LIMIT 100`).all();
    return sendJson(res, 200, { appointments: rows });
  }
  const apptAct = pathname.match(/^\/api\/doctor\/appointments\/(\d+)\/(confirm|cancel)$/);
  if (apptAct && method === 'POST') {
    const a = await db.prepare('SELECT * FROM appointments WHERE id=?').get(apptAct[1]);
    if (!a) return sendJson(res, 404, { error: 'not_found' });
    await db.prepare(`UPDATE appointments SET status=? WHERE id=?`).run(apptAct[2] === 'confirm' ? 'confirmed' : 'cancelled', a.id);
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/doctor/reminders' && method === 'GET') {
    const rows = await db.prepare(`SELECT r.*, p.name FROM reminders r JOIN patients p ON p.id=r.patient_id ORDER BY r.due_at`).all();
    return sendJson(res, 200, { reminders: rows });
  }
  if (pathname === '/api/doctor/reminders' && method === 'POST') {
    const body = await readBody(req);
    const patient = await db.prepare('SELECT id FROM patients WHERE id=?').get(body.patientId);
    if (!patient) return sendJson(res, 400, { error: 'bad_patient' });
    const r = await db.prepare(`INSERT INTO reminders(patient_id, kind, text, due_at, created_at) VALUES(?,?,?,?,?)`)
      .run(patient.id, String(body.kind || 'med'), String(body.text || '').slice(0, 500), String(body.dueAt || ''), nowIso());
    return sendJson(res, 200, { reminder: await db.prepare('SELECT * FROM reminders WHERE id=?').get(r.lastInsertRowid) });
  }
  const remMatch = pathname.match(/^\/api\/doctor\/reminders\/(\d+)$/);
  if (remMatch && method === 'PUT') {
    const body = await readBody(req);
    await db.prepare(`UPDATE reminders SET kind=?, text=?, due_at=?, done=? WHERE id=?`).run(
      String(body.kind || 'med'), String(body.text || '').slice(0, 500), String(body.dueAt || ''),
      body.done ? 1 : 0, remMatch[1]);
    return sendJson(res, 200, { ok: true });
  }
  if (remMatch && method === 'DELETE') {
    await db.prepare('DELETE FROM reminders WHERE id=?').run(remMatch[1]);
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/doctor/faqs' && method === 'GET') {
    return sendJson(res, 200, { faqs: await db.prepare('SELECT * FROM faqs ORDER BY id').all() });
  }
  if (pathname === '/api/doctor/faqs' && method === 'POST') {
    const body = await readBody(req);
    const section = String(body.section || 'all');
    if (section !== 'all' && !SECTIONS[section]) return sendJson(res, 400, { error: 'bad_section' });
    const r = await db.prepare(`INSERT INTO faqs(section, question, answer, created_at) VALUES(?,?,?,?)`)
      .run(section, String(body.question || '').slice(0, 500), String(body.answer || '').slice(0, 4000), nowIso());
    return sendJson(res, 200, { faq: await db.prepare('SELECT * FROM faqs WHERE id=?').get(r.lastInsertRowid) });
  }
  const faqMatch = pathname.match(/^\/api\/doctor\/faqs\/(\d+)$/);
  if (faqMatch && method === 'PUT') {
    const body = await readBody(req);
    await db.prepare(`UPDATE faqs SET section=?, question=?, answer=? WHERE id=?`).run(
      String(body.section || 'all'), String(body.question || '').slice(0, 500), String(body.answer || '').slice(0, 4000), faqMatch[1]);
    return sendJson(res, 200, { ok: true });
  }
  if (faqMatch && method === 'DELETE') {
    await db.prepare('DELETE FROM faqs WHERE id=?').run(faqMatch[1]);
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/doctor/ads' && method === 'GET') {
    const ads = await db.prepare('SELECT * FROM ads ORDER BY id DESC').all();
    for (const a of ads) a.targets = (await db.prepare('SELECT patient_id FROM ad_targets WHERE ad_id=?').all(a.id)).map((r) => r.patient_id);
    return sendJson(res, 200, { ads });
  }
  if (pathname === '/api/doctor/ads' && method === 'POST') {
    const body = await readBody(req);
    const placement = ['home', 'chat', 'both'].includes(body.placement) ? body.placement : 'both';
    const r = await db.prepare(`INSERT INTO ads(title, text, image_url, link, placement, is_medicine, active, created_at) VALUES(?,?,?,?,?,?,?,?)`)
      .run(String(body.title || '').slice(0, 200), String(body.text || '').slice(0, 1000), String(body.imageUrl || '') || null,
        String(body.link || '') || null, placement, body.isMedicine ? 1 : 0, body.active === false ? 0 : 1, nowIso());
    const targets = Array.isArray(body.targets) ? body.targets : [];
    for (const pid of targets) await db.prepare('INSERT OR IGNORE INTO ad_targets(ad_id, patient_id) VALUES(?,?)').run(r.lastInsertRowid, parseInt(pid, 10));
    return sendJson(res, 200, { ad: await db.prepare('SELECT * FROM ads WHERE id=?').get(r.lastInsertRowid) });
  }
  const adMatch = pathname.match(/^\/api\/doctor\/ads\/(\d+)$/);
  if (adMatch && method === 'PUT') {
    const body = await readBody(req);
    const a = await db.prepare('SELECT * FROM ads WHERE id=?').get(adMatch[1]);
    if (!a) return sendJson(res, 404, { error: 'not_found' });
    await db.prepare(`UPDATE ads SET title=?, text=?, image_url=?, link=?, placement=?, is_medicine=?, active=? WHERE id=?`).run(
      body.title === undefined ? a.title : String(body.title).slice(0, 200),
      body.text === undefined ? a.text : String(body.text).slice(0, 1000),
      body.imageUrl === undefined ? a.image_url : (String(body.imageUrl) || null),
      body.link === undefined ? a.link : (String(body.link) || null),
      body.placement === undefined ? a.placement : (['home', 'chat', 'both'].includes(body.placement) ? body.placement : a.placement),
      body.isMedicine === undefined ? a.is_medicine : (body.isMedicine ? 1 : 0),
      body.active === undefined ? a.active : (body.active ? 1 : 0),
      a.id);
    if (Array.isArray(body.targets)) {
      await db.prepare('DELETE FROM ad_targets WHERE ad_id=?').run(a.id);
      for (const pid of body.targets) await db.prepare('INSERT OR IGNORE INTO ad_targets(ad_id, patient_id) VALUES(?,?)').run(a.id, parseInt(pid, 10));
    }
    return sendJson(res, 200, { ok: true });
  }
  if (adMatch && method === 'DELETE') {
    await db.prepare('DELETE FROM ad_targets WHERE ad_id=?').run(adMatch[1]);
    await db.prepare('DELETE FROM ads WHERE id=?').run(adMatch[1]);
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/doctor/ratings' && method === 'GET') {
    const rows = await db.prepare(`SELECT r.*, p.name FROM ratings r JOIN patients p ON p.id=r.patient_id ORDER BY r.id DESC`).all();
    const avg = await db.prepare(`SELECT AVG(stars) avg, COUNT(*) c FROM ratings`).get();
    return sendJson(res, 200, { ratings: rows, avg: avg.avg ? Math.round(avg.avg * 10) / 10 : null, count: avg.c });
  }
  return sendJson(res, 404, { error: 'not_found' });
}

// ---------- HTTP server ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    const query = Object.fromEntries(url.searchParams.entries());
    if (pathname.startsWith('/api/')) {
      const handled = await handleApi(req, res, pathname, req.method, query);
      if (handled === null) {
        if (pathname.startsWith('/api/doctor/')) await handleDoctor(req, res, pathname, req.method, query);
        else sendJson(res, 404, { error: 'not_found' });
      }
      return;
    }
    if (pathname.startsWith('/uploads/')) {
      return await serveUpload(req, res, pathname.slice('/uploads/'.length), query.token || '');
    }
    if (pathname.startsWith('/ad-images/')) {
      // Ad images are public by design (they are ads); patient data is
      // never served from here. Served from the blobs table (not disk).
      const row = await db.prepare('SELECT mime, data FROM blobs WHERE name=? AND scope=?').get(path.basename(pathname.slice('/ad-images/'.length)), 'ad-images');
      if (!row || !row.data) {
        res.writeHead(404); return res.end('not found');
      }
      const ext = path.extname(path.basename(pathname.slice('/ad-images/'.length)));
      res.writeHead(200, { 'Content-Type': row.mime || MIME[ext] || 'application/octet-stream', 'Cache-Control': 'public, max-age=3600' });
      return res.end(Buffer.from(row.data));
    }
    if (pathname === '/icon-192.png' || pathname === '/icon-512.png' || pathname === '/apple-touch-icon.png') {
      // App icons: PNGs embedded as base64 in src/icons.js (GitHub push is text-only,
      // so binary PNG files cannot live in the repo). White HC on teal #0e7a6b.
      const key = pathname === '/icon-512.png' ? '512' : pathname === '/icon-192.png' ? '192' : '180';
      const buf = Buffer.from(icons[key], 'base64');
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' });
      return res.end(buf);
    }
    if (pathname === '/icon-192-doctor.png' || pathname === '/icon-512-doctor.png' || pathname === '/apple-touch-icon-doctor.png') {
      // Doctor-variant icons: white HC on light blue #5B9BD5 (لبني), so the
      // doctor's installed app looks different from the patient's teal one.
      const key = pathname === '/icon-512-doctor.png' ? '512-doctor' : pathname === '/icon-192-doctor.png' ? '192-doctor' : '180-doctor';
      const buf = Buffer.from(icons[key], 'base64');
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' });
      return res.end(buf);
    }
    return serveStatic(req, res, pathname);
  } catch (e) {
    console.error('[error]', e && e.message);
    if (!res.headersSent) sendJson(res, 500, { error: 'server_error' });
  }
});

// Wait for the Turso/local DB schema before serving any request.
ready.then(() => {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Hashad Clinic standalone running at http://localhost:${PORT}`);
    console.log(`DB: ${DB_LABEL}`);
  });
}).catch((e) => {
  console.error('DB init failed:', e && e.message);
  process.exit(1);
});
