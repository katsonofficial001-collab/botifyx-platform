'use strict';
const { db, getSetting, setSetting, getSecretSetting, setSecretSetting } = require('./db');
const { hashPassword, verifyPassword, adminToken, requireAdmin, setCookie, limiter } = require('./auth');

const last4 = (k) => (k ? '…' + k.slice(-4) : null);

function mount(app) {
  app.post('/api/admin/login', limiter({ max: 6, windowMs: 600000 }), (req, res) => {
    if (!verifyPassword(String((req.body && req.body.password) || ''), getSetting('admin_pass')))
      return res.status(401).json({ error: 'Wrong password.' });
    setCookie(req, res, 'bx_admin', adminToken(), 12 * 3600);
    res.json({ ok: true });
  });
  app.post('/api/admin/logout', (req, res) => { setCookie(req, res, 'bx_admin', '', 0); res.json({ ok: true }); });

  app.get('/api/admin/state', (req, res) => {
    if (!require('./auth').isAdmin(req)) return res.json({ authed: false });
    const g = getSecretSetting('gemini_key');
    res.json({
      authed: true,
      gemini: last4(g),
      agModel: getSetting('ag_model') || 'gemini-3.8-flash',
      agBudget: Number(getSetting('ag_budget')) || 250000,
      agAgent: getSetting('ag_agent') || 'antigravity-preview-09-2026',
      agRevision: getSetting('ag_revision') === null ? '2026-05-20' : getSetting('ag_revision'),
      users: db.prepare(
        'SELECT id,email,disabled,created,(SELECT COUNT(*) FROM conversations c WHERE c.user_id=users.id) AS chats FROM users ORDER BY created DESC LIMIT 500'
      ).all()
    });
  });

  app.post('/api/admin/keys', requireAdmin, (req, res) => {
    const b = req.body || {};
    if (typeof b.gemini === 'string' && b.gemini.trim()) setSecretSetting('gemini_key', b.gemini.trim());
    if (b.clearGemini) setSetting('gemini_key', '');
    res.json({ gemini: last4(getSecretSetting('gemini_key')) });
  });

  app.post('/api/admin/engine', requireAdmin, (req, res) => {
    const b = req.body || {};
    if (typeof b.agModel === 'string' && b.agModel.trim()) setSetting('ag_model', b.agModel.trim().slice(0, 80));
    const n = Math.floor(Number(b.agBudget));
    if (n >= 10000 && n <= 5000000) setSetting('ag_budget', String(n));
    if (typeof b.agAgent === 'string' && b.agAgent.trim()) setSetting('ag_agent', b.agAgent.trim().slice(0, 80));
    if (typeof b.agRevision === 'string') setSetting('ag_revision', b.agRevision.trim().slice(0, 40));
    // Always Antigravity
    setSetting('engine', 'antigravity');
    res.json({
      engine: 'antigravity',
      agModel: getSetting('ag_model') || 'gemini-3.8-flash',
      agBudget: Number(getSetting('ag_budget')) || 250000,
      agAgent: getSetting('ag_agent') || 'antigravity-preview-09-2026',
      agRevision: getSetting('ag_revision') === null ? '2026-05-20' : getSetting('ag_revision')
    });
  });

  app.post('/api/admin/ag-test', requireAdmin, async (req, res) => {
    try { res.json(await require('./antigravity').test()); }
    catch (e) { res.status(400).json({ error: e.message }); }
  });

  app.post('/api/admin/users/:id', requireAdmin, (req, res) => {
    const u = db.prepare('SELECT id FROM users WHERE id=?').get(req.params.id);
    if (!u) return res.status(404).json({ error: 'User not found.' });
    if (typeof req.body.disabled === 'boolean')
      db.prepare('UPDATE users SET disabled=? WHERE id=?').run(req.body.disabled ? 1 : 0, u.id);
    const pw = String(req.body.password || '');
    if (pw) {
      if (pw.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
      db.prepare('UPDATE users SET pass=? WHERE id=?').run(hashPassword(pw), u.id);
    }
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
