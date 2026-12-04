// Hashad Clinic — standalone build
// Database layer: SQLite via Node's built-in node:sqlite (DatabaseSync).
// Data lives in data/clinic.db (created on first run). Production DB starts EMPTY.
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'clinic.db');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'ad-images'), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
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
`);

// Seed the single doctor_settings row (no PIN yet — doctor sets it on first use).
db.prepare(`INSERT OR IGNORE INTO doctor_settings(id, clinic_name) VALUES(1, 'Hashad Clinic')`).run();

// Migrations for databases created before these columns existed.
for (const [table, col, ddl] of [
  ['patients', 'pin_hash', 'ALTER TABLE patients ADD COLUMN pin_hash TEXT'],
  ['patients', 'failed_count', 'ALTER TABLE patients ADD COLUMN failed_count INTEGER NOT NULL DEFAULT 0'],
  ['patients', 'locked_until', 'ALTER TABLE patients ADD COLUMN locked_until TEXT'],
  ['doctor_settings', 'clinic_hours', 'ALTER TABLE doctor_settings ADD COLUMN clinic_hours TEXT'],
]) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(col)) db.exec(ddl);
}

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
if (db.prepare('SELECT COUNT(*) c FROM faqs').get().c === 0) {
  for (const [q, a] of FAQ_SEED) {
    db.prepare('INSERT INTO faqs(section, question, answer, created_at) VALUES(?,?,?,?)').run('all', q, a, nowIso());
  }
}

function nowIso() { return new Date().toISOString(); }

module.exports = { db, nowIso, DATA_DIR, DB_PATH };
