'use strict';
const { db, getSetting, setSetting, getSecretSetting, setSecretSetting } = require('./db');
const { hashPassword, verifyPassword, adminToken, isAdmin, requireAdmin, setCookie, limiter } = require('./auth');

async function listGemini(key) {
  const out = []; let tok = '';
  for (let i = 0; i < 5; i++) {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000' + (tok ? '&pageToken=' + encodeURIComponent(tok) : ''), { headers: { 'x-goog-api-key': key } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((j.error && j.error.message) || 'Gemini rejected the key (' + r.status + ')');
    for (const m of j.models || []) if ((m.supportedGenerationMethods || []).includes('generateContent')) out.push({ id: String(m.name).replace(/^models\//, ''), label: m.displayName || m.name });
    tok = j.nextPageToken; if (!tok) break;
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}
async function listGroq(key) {
  const r = await fetch('https://api.groq.com/openai/v1/models', { headers: { authorization: 'Bearer ' + key } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j.error && j.error.message) || 'Groq rejected the key (' + r.status + ')');
  return (j.data || []).map((m) => m.id).filter((id) => !/whisper|tts|playai|orpheus|guard/i.test(id)).sort().map((id) => ({ id, label: id }));
}
const last4 = (k) => (k ? '…' + k.slice(-4) : null);

function mount(app) {
  app.post('/api/admin/login', limiter({ max: 6, windowMs: 600000 }), (req, res) => {
    if (!verifyPassword(String((req.body && req.body.password) || ''), getSetting('admin_pass'))) return res.status(401).json({ error: 'Wrong password.' });
    setCookie(req, res, 'bx_admin', adminToken(), 12 * 3600);
    res.json({ ok: true });
  });
  app.post('/api/admin/logout', (req, res) => { setCookie(req, res, 'bx_admin', '', 0); res.json({ ok: true }); });
  app.get('/api/admin/state', (req, res) => {
    if (!isAdmin(req)) return res.json({ authed: false });
    const g = getSecretSetting('gemini_key'), q = getSecretSetting('groq_key');
    res.json({
      authed: true, gemini: last4(g), groq: last4(q), main: getSetting('main_model'), sub: getSetting('sub_model'),
      users: db.prepare('SELECT id,email,disabled,yolo,created,(SELECT COUNT(*) FROM conversations c WHERE c.user_id=users.id) AS chats FROM users ORDER BY created DESC LIMIT 500').all()
    });
  });
  app.post('/api/admin/keys', requireAdmin, (req, res) => {
    const g = String((req.body && req.body.gemini) || '').trim(), q = String((req.body && req.body.groq) || '').trim();
    if (g) setSecretSetting('gemini_key', g);
    if (q) setSecretSetting('groq_key', q);
    res.json({ gemini: last4(getSecretSetting('gemini_key')), groq: last4(getSecretSetting('groq_key')) });
  });
  app.post('/api/admin/models', requireAdmin, async (req, res) => {
    try {
      const p = req.body && req.body.provider;
      const key = getSecretSetting(p === 'groq' ? 'groq_key' : 'gemini_key');
      if (!key) return res.status(400).json({ error: 'Save a ' + (p === 'groq' ? 'Groq' : 'Gemini') + ' key first.' });
      res.json({ models: p === 'groq' ? await listGroq(key) : await listGemini(key) });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });
  app.post('/api/admin/select', requireAdmin, (req, res) => {
    const m = String((req.body && req.body.main) || '').trim(), s = String((req.body && req.body.sub) || '').trim();
    if (m) setSetting('main_model', m);
    if (s) setSetting('sub_model', s);
    res.json({ main: getSetting('main_model'), sub: getSetting('sub_model') });
  });
  app.post('/api/admin/users/:id', requireAdmin, (req, res) => {
    const u = db.prepare('SELECT id FROM users WHERE id=?').get(req.params.id);
    if (!u) return res.status(404).json({ error: 'User not found.' });
    if (typeof req.body.disabled === 'boolean') db.prepare('UPDATE users SET disabled=? WHERE id=?').run(req.body.disabled ? 1 : 0, u.id);
    const pw = String(req.body.password || '');
    if (pw) { if (pw.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' }); db.prepare('UPDATE users SET pass=? WHERE id=?').run(hashPassword(pw), u.id); }
    res.json({ ok: true });
  });
  app.post('/api/admin/password', requireAdmin, (req, res) => {
    const cur = String(req.body.current || ''), nw = String(req.body.next || '');
    if (!verifyPassword(cur, getSetting('admin_pass'))) return res.status(401).json({ error: 'Current password is wrong.' });
    if (nw.length < 6) return res.status(400).json({ error: 'Use at least 6 characters.' });
    setSetting('admin_pass', hashPassword(nw));
    res.json({ ok: true });
  });
}
module.exports = { mount };
