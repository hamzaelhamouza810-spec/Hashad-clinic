// Hashad Clinic — standalone build
// Database layer: Turso (libsql) via @libsql/client.
// - Remote (production on Render): TURSO_DATABASE_URL is a libsql:// URL and
//   TURSO_AUTH_TOKEN is the database auth token. Data lives in Turso, so it
//   survives Render restarts and redeploys (the old node:sqlite file in
//   data/clinic.db was wiped by the free tier's ephemeral disk).
// - Local dev (no env vars): falls back to a local SQLite file at
//   DB_PATH (default data/clinic.db), so the app still runs with no Turso
//   account. libsql speaks the SQLite dialect, so the schema and SQL text
//   below are unchanged from the node:sqlite version.
//
// The old code used DatabaseSync (synchronous). libsql is async, so db is a
// small wrapper with the same call shapes, but every method returns a
// promise and every call site must await it:
//   db.prepare(sql).run(...args)  -> { lastInsertRowid (Number), changes }
//   db.prepare(sql).get(...args)  -> first row, or undefined
//   db.prepare(sql).all(...args)  -> array of rows
//   db.exec(sql)                  -> executeMultiple (DDL / multi-statement)
//   db.batch([{sql, args}, ...])  -> one atomic write batch (replaces
//                                    BEGIN IMMEDIATE / COMMIT, which cannot
//                                    span connections on a remote client).
// Row values are normalised: libsql returns lastInsertRowid as bigint and
// integer columns as number; the wrapper converts any bigint to Number so
// JSON responses never hit "Do not know how to serialize a BigInt".
const fs = require('fs');
const path = require('path');
const { createClient } = require('@libsql/client');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'clinic.db');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'ad-images'), { recursive: true });

const TURSO_URL = (process.env.TURSO_DATABASE_URL || '').trim();
const TURSO_TOKEN = (process.env.TURSO_AUTH_TOKEN || '').trim();
const isRemote = /^libsql:\/\//.test(TURSO_URL) || /^https:\/\//.test(TURSO_URL) || /^wss:\/\//.test(TURSO_URL);

const client = isRemote
  ? createClient({ url: TURSO_URL, authToken: TURSO_TOKEN || undefined })
  : createClient({ url: 'file:' + DB_PATH });

const DB_LABEL = isRemote ? `turso:${TURSO_URL.replace(/^libsql:\/\//, '').split('/')[0]}` : DB_PATH;

function normValue(v) {
  return typeof v === 'bigint' ? Number(v) : v;
}
function normRow(row) {
  if (!row || typeof row !== 'object') return row;
  for (const k of Object.keys(row)) row[k] = normValue(row[k]);
  return row;
}

const db = {
  prepare(sql) {
    return {
      run: async (...args) => {
        const rs = await client.execute({ sql, args });
        return {
          lastInsertRowid: rs.lastInsertRowid == null ? 0 : Number(rs.lastInsertRowid),
          changes: rs.rowsAffected,
        };
      },
      get: async (...args) => {
        const rs = await client.execute({ sql, args });
        return rs.rows.length ? normRow(rs.rows[0]) : undefined;
      },
      all: async (...args) => {
        const rs = await client.execute({ sql, args });
        return rs.rows.map(normRow);
      },
    };
  },
  // Multi-statement SQL (schema, single DELETEs, PRAGMAs).
  exec: async (sql) => { await client.executeMultiple(sql); },
  // Atomic multi-statement write. Each entry is { sql, args }.
  batch: async (stmts) => {
    await client.batch(stmts.map((s) => (typeof s === 'string' ? { sql: s, args: [] } : s)), 'write');
  },
};

// Schema — identical to the node:sqlite version (same tables, columns,
// defaults and constraints). CREATE TABLE IF NOT EXISTS is idempotent, so
// this is safe to run on every start against a fresh or existing database.
const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS patients(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  pin_hash TEXT,
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  created_at TEXT NOT NULL,
  last_seen TEXT
);
CREATE TABLE IF NOT EXISTS patient_sessions(
  token TEXT PRIMARY KEY,
  patient_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS doctor_settings(
  id INTEGER PRIMARY KEY CHECK(id=1),
  pin_hash TEXT,
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  clinic_name TEXT NOT NULL DEFAULT 'Hashad Clinic',
  clinic_hours TEXT
);
CREATE TABLE IF NOT EXISTS doctor_sessions(
  token TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS push_subscriptions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL,
  section TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_notified_at TEXT,
  UNIQUE(patient_id, section)
);
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL,
  sender TEXT NOT NULL,
  body TEXT NOT NULL,
  urgent INTEGER NOT NULL DEFAULT 0,
  attachment_url TEXT,
  read_by_doctor INTEGER NOT NULL DEFAULT 0,
  read_by_patient INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cases(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  age INTEGER,
  section TEXT NOT NULL,
  diagnosis TEXT,
  notes TEXT,
  followup_date TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS visits(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL,
  visit_date TEXT NOT NULL,
  notes TEXT,
  prescription_url TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS appointments(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL,
  section TEXT NOT NULL,
  datetime TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reminders(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  due_at TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS faqs(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  section TEXT NOT NULL DEFAULT 'all',
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ratings(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id INTEGER NOT NULL,
  stars INTEGER NOT NULL,
  comment TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ads(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  text TEXT,
  image_url TEXT,
  link TEXT,
  placement TEXT NOT NULL DEFAULT 'both',
  is_medicine INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ad_targets(
  ad_id INTEGER NOT NULL,
  patient_id INTEGER NOT NULL,
  PRIMARY KEY(ad_id, patient_id)
);
CREATE TABLE IF NOT EXISTS doctor_passkeys(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  credential_id TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT,
  created_at TEXT NOT NULL
);
-- Uploaded images (chat prescription/lab photos + ad images) live here as
-- BLOBs, NOT on disk: Render's free tier wipes data/uploads/ and
-- data/ad-images/ on redeploy, but Turso rows survive. One row per file;
-- name is the random filename, scope is 'uploads' or 'ad-images'.
-- Rows are read back as ArrayBuffer by libsql — call sites must wrap with
-- Buffer.from(row.data) before sending or base64-encoding.
CREATE TABLE IF NOT EXISTS blobs(
  name TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL
);
`;

// Migrations for databases created before these columns existed.
// The CREATE TABLEs above already include them, so on a fresh database
// these ALTERs fail with "duplicate column" and are ignored. Attempting the
// ALTER (instead of a PRAGMA table_info check) works identically on a local
// file and on remote Turso, where PRAGMA behaviour is not guaranteed.
const COLUMN_MIGRATIONS = [
  ['patients', 'pin_hash', 'ALTER TABLE patients ADD COLUMN pin_hash TEXT'],
  ['patients', 'failed_count', 'ALTER TABLE patients ADD COLUMN failed_count INTEGER NOT NULL DEFAULT 0'],
  ['patients', 'locked_until', 'ALTER TABLE patients ADD COLUMN locked_until TEXT'],
  ['doctor_settings', 'clinic_hours', 'ALTER TABLE doctor_settings ADD COLUMN clinic_hours TEXT'],
];

// Seed the 5 common urology FAQs (section 'all') when the table is empty.
// The doctor can edit/delete them from the dashboard; they are only seeded
// once, on an empty table, so a deliberate delete-all re-seeds on restart.
const FAQ_SEED = [
  ['إيه أعراض حصوات الكلى؟',
   'ألم شديد في الجنب أو الظهر ممكن ينزل لتحت، مع غثيان أو دم في البول أو حرقان أثناء التبول. لو الألم شديد أو معاه حرارة أو قيء، لازم تكشف بسرعة.'],
  ['إيه أعراض التهاب البول؟',
   'حرقان أثناء التبول، تكرار دخول الحمام، إحساس بعدم إفراغ المثانة، وأحيانًا حرارة أو ألم أسفل البطن. اشرب مية كتير وراجع الدكتور عشان يحدد العلاج المناسب.'],
  ['إمتى أفحص البروستاتا؟',
   'الرجال فوق سن الخمسين يفضل يفحصوا البروستاتا دوريًا، وبدري أكتر (من 45 سنة) لو فيه تاريخ عائلي لسرطان البروستاتا أو أعراض بولية مستمرة.'],
  ['لقيت دم في البول — أعمل إيه؟',
   'دم في البول لازم يتفحص بسرعة حتى لو ظهر مرة واحدة واختفى — ممكن يكون من حصوة أو التهاب أو سبب تاني محتاج فحص وتحاليل عشان يتحدد.'],
  ['إمتى أروح الطوارئ فورًا؟',
   'لو حصل احتباس بول كامل (مش قادر تتبول خالص)، أو ألم شديد لا يطاق، أو حرارة عالية مع ألم في الجنب، أو دم كتير في البول — توجه لأقرب مستشفى فورًا.'],
];

function nowIso() { return new Date().toISOString(); }

// MIME types for image files the app accepts (upload endpoint + disk import).
const BLOB_MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };

async function initDb() {
  if (!isRemote) {
    // Local file only. Remote Turso ignores/does not guarantee PRAGMAs, and
    // the app never relied on foreign-key enforcement (deletes remove
    // children explicitly in code).
    await client.execute('PRAGMA journal_mode=WAL');
    await client.execute('PRAGMA foreign_keys=ON');
  }
  await client.executeMultiple(SCHEMA_SQL);
  // Seed the single doctor_settings row (no PIN yet — doctor sets it on first use).
  await client.execute({ sql: 'INSERT OR IGNORE INTO doctor_settings(id, clinic_name) VALUES(1, ?)', args: ['Hashad Clinic'] });
  for (const [, , ddl] of COLUMN_MIGRATIONS) {
    try {
      await client.execute(ddl);
    } catch (e) {
      if (!String((e && e.message) || '').includes('duplicate column')) throw e;
    }
  }
  // One-time rescue: import any image files still sitting on disk
  // (data/uploads/, data/ad-images/) into the blobs table. Render's disk
  // wipe is unreliable — files sometimes survive a restart — and local dev
  // may still have pre-BLOB files. INSERT OR IGNORE keeps the DB version on
  // a name clash. Disk files are left in place (inert: serving reads the
  // DB only) so a failed import can never lose a photo. On a fresh Render
  // deploy the directories are empty and this is a no-op.
  for (const scope of ['uploads', 'ad-images']) {
    const dir = path.join(DATA_DIR, scope);
    let files = [];
    try { files = fs.readdirSync(dir); } catch { files = []; }
    for (const f of files) {
      const ext = path.extname(f).slice(1).toLowerCase();
      if (!BLOB_MIME[ext]) continue;
      try {
        const buf = fs.readFileSync(path.join(dir, f));
        await client.execute({
          sql: 'INSERT OR IGNORE INTO blobs(name, scope, mime, data, created_at) VALUES(?,?,?,?,?)',
          args: [f, scope, BLOB_MIME[ext], buf, nowIso()],
        });
      } catch (e) {
        console.error(`[db] blob import skipped ${scope}/${f}:`, e && e.message);
      }
    }
  }
  const count = await client.execute('SELECT COUNT(*) c FROM faqs');
  if (count.rows[0].c === 0) {
    for (const [q, a] of FAQ_SEED) {
      await client.execute({ sql: 'INSERT INTO faqs(section, question, answer, created_at) VALUES(?,?,?,?)', args: ['all', q, a, nowIso()] });
    }
  }
}

// Starts on require; server.js awaits `ready` before listening, so no
// request is ever served before the schema exists.
const ready = initDb();

module.exports = { db, nowIso, DATA_DIR, DB_PATH, DB_LABEL, isRemote, ready };
