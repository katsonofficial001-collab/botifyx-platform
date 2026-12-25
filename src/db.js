'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

function pickDataDir() {
  const cands = [process.env.DATA_DIR, '/data', path.join(os.tmpdir(), 'botifyx')].filter(Boolean);
  for (const d of cands) {
    try { fs.mkdirSync(d, { recursive: true }); fs.accessSync(d, fs.constants.W_OK); return d; } catch (_) {}
  }
  throw new Error('No writable data directory');
}
const DATA_DIR = pickDataDir();

function loadSecret() {
  if (process.env.APP_SECRET) return process.env.APP_SECRET;
  const f = path.join(DATA_DIR, '.secret');
  try { const s = fs.readFileSync(f, 'utf8').trim(); if (s) return s; } catch (_) {}
  const s = crypto.randomBytes(32).toString('hex');
  try { fs.writeFileSync(f, s, { mode: 0o600 }); } catch (_) {}
  return s;
}
const SECRET = loadSecret();

const db = new Database(path.join(DATA_DIR, 'botifyx.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, pass TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user', disabled INTEGER NOT NULL DEFAULT 0,
  yolo INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL,
  created INTEGER NOT NULL, updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS conv_user ON conversations(user_id, updated);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, conv_id TEXT NOT NULL, role TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '', blocks TEXT NOT NULL DEFAULT '[]', created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS msg_conv ON messages(conv_id, id);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

try { db.exec("ALTER TABLE users ADD COLUMN theme TEXT NOT NULL DEFAULT 'light'"); } catch (_) {}
try { db.exec("ALTER TABLE conversations ADD COLUMN plan_state TEXT NOT NULL DEFAULT 'none'"); } catch (_) {}

try { db.exec("ALTER TABLE conversations ADD COLUMN engine TEXT NOT NULL DEFAULT 'botifyx'"); } catch (_) {}

const now = () => Date.now();
const uid = () => crypto.randomBytes(12).toString('hex');
const encKey = crypto.createHash('sha256').update(SECRET + '|enc').digest();

function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey, iv);
  const d = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), d.toString('base64')].join(':');
}
function decrypt(blob) {
  try {
    const [v, iv, tag, d] = String(blob).split(':');
    if (v !== 'v1') return null;
    const x = crypto.createDecipheriv('aes-256-gcm', encKey, Buffer.from(iv, 'base64'));
    x.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([x.update(Buffer.from(d, 'base64')), x.final()]).toString('utf8');
  } catch (_) { return null; }
}
const getSetting = (k) => { const r = db.prepare('SELECT value FROM settings WHERE key=?').get(k); return r ? r.value : null; };
const setSetting = (k, v) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v);
const getSecretSetting = (k) => { const v = getSetting(k); return v ? decrypt(v) : null; };
const setSecretSetting = (k, v) => setSetting(k, encrypt(v));

// Force Antigravity as the only engine
try {
  const cur = getSetting('engine');
  if (cur !== 'antigravity') setSetting('engine', 'antigravity');
} catch (_) {}

module.exports = { db, DATA_DIR, SECRET, now, uid, getSetting, setSetting, getSecretSetting, setSecretSetting };
