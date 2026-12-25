'use strict';
const crypto = require('crypto');
const { db, uid, now, SECRET, getSetting, setSetting } = require('./db');

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(pw), salt, 64);
  return 's1$' + salt.toString('base64') + '$' + h.toString('base64');
}
function verifyPassword(pw, stored) {
  try {
    const [v, s, h] = String(stored).split('$');
    if (v !== 's1') return false;
    const want = Buffer.from(h, 'base64');
    const got = crypto.scryptSync(String(pw), Buffer.from(s, 'base64'), 64);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  } catch (_) { return false; }
}
if (!getSetting('admin_pass')) setSetting('admin_pass', hashPassword('katson'));

const sign = (v) => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch (_) {} }
  }
  return out;
}
function setCookie(req, res, name, value, maxAgeSec) {
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.append('Set-Cookie', `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`);
}

const SESSION_DAYS = 30;
function sessionToken(userId) {
  const exp = String(now() + SESSION_DAYS * 86400000);
  return `${userId}.${exp}.${sign(userId + '.' + exp)}`;
}
function userFromReq(req) {
  const t = cookies(req).bx_session;
  if (!t) return null;
  const p = t.split('.');
  if (p.length !== 3 || !safeEq(sign(p[0] + '.' + p[1]), p[2]) || Number(p[1]) < now()) return null;
  const u = db.prepare('SELECT id,email,role,disabled,yolo,created FROM users WHERE id=?').get(p[0]);
  return u && !u.disabled ? u : null;
}
function attachUser(req, res, next) { req.user = userFromReq(req); next(); }
function requireUser(req, res, next) {
  if (req.user) return next();
  if (req.originalUrl.startsWith('/api/')) return res.status(401).json({ error: 'Please log in.' });
  res.redirect('/login');
}

function adminToken() { const exp = String(now() + 12 * 3600000); return `${exp}.${sign('admin.' + exp)}`; }
function isAdmin(req) {
  const t = cookies(req).bx_admin;
  if (!t) return false;
  const [exp, sig] = t.split('.');
  return !!sig && safeEq(sign('admin.' + exp), sig) && Number(exp) > now();
}
function requireAdmin(req, res, next) { return isAdmin(req) ? next() : res.status(401).json({ error: 'Admin login required.' }); }

function limiter({ max, windowMs, key }) {
  const hits = new Map();
  setInterval(() => { const t = now(); for (const [k, a] of hits) if (!a.some((x) => t - x < windowMs)) hits.delete(k); }, 600000).unref();
  return (req, res, next) => {
    const k = key ? key(req) : req.ip;
    const t = now();
    const a = (hits.get(k) || []).filter((x) => t - x < windowMs);
    if (a.length >= max) return res.status(429).json({ error: 'Too many attempts. Please wait a few minutes.' });
    a.push(t); hits.set(k, a); next();
  };
}

function mount(app) {
  app.post('/api/signup', limiter({ max: 10, windowMs: 3600000 }), (req, res) => {
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    const pw = String((req.body && req.body.password) || '');
    if (!/^[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{2,}$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
    if (pw.length < 8 || pw.length > 200) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) return res.status(409).json({ error: 'That email is already registered.' });
    const id = uid();
    db.prepare('INSERT INTO users(id,email,pass,created) VALUES(?,?,?,?)').run(id, email, hashPassword(pw), now());
    setCookie(req, res, 'bx_session', sessionToken(id), SESSION_DAYS * 86400);
    res.json({ ok: true });
  });

  app.post('/api/login', limiter({ max: 10, windowMs: 600000 }), (req, res) => {
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    const pw = String((req.body && req.body.password) || '');
    const u = db.prepare('SELECT id,pass,disabled FROM users WHERE email=?').get(email);
    const ok = verifyPassword(pw, u ? u.pass : 's1$AAAA$AAAA');
    if (!u || !ok) return res.status(401).json({ error: 'Wrong email or password.' });
    if (u.disabled) return res.status(403).json({ error: 'This account is disabled.' });
    setCookie(req, res, 'bx_session', sessionToken(u.id), SESSION_DAYS * 86400);
    res.json({ ok: true });
  });

  const logout = (req, res) => { setCookie(req, res, 'bx_session', '', 0); };
  app.post('/api/logout', (req, res) => { logout(req, res); res.json({ ok: true }); });
  app.get('/logout', (req, res) => { logout(req, res); res.redirect('/'); });

  app.get('/api/me', requireUser, (req, res) => {
    const u = db.prepare('SELECT email,theme FROM users WHERE id=?').get(req.user.id);
    res.json({ email: u.email, theme: u.theme || 'light', engine: 'antigravity' });
  });
  app.patch('/api/me/settings', requireUser, (req, res) => {
    if (req.body && ['dark', 'light'].includes(req.body.theme)) db.prepare('UPDATE users SET theme=? WHERE id=?').run(req.body.theme, req.user.id);
    const u = db.prepare('SELECT theme FROM users WHERE id=?').get(req.user.id);
    res.json({ theme: u.theme });
  });
}

module.exports = { mount, attachUser, requireUser, requireAdmin, isAdmin, userFromReq, hashPassword, verifyPassword, adminToken, setCookie, limiter, cookies };
