'use strict';
const { db, uid, now } = require('./db');
const { userPaths, resolveInside } = require('./files');
const { runs, userRuns, startRun } = require('./agent');
const fs = require('fs');

function mount(app, requireUser) {
  const own = (req, id) => db.prepare('SELECT id,title FROM conversations WHERE id=? AND user_id=?').get(id, req.user.id);

  app.get('/api/conversations', requireUser, (req, res) => {
    const run = userRuns.get(req.user.id);
    res.json({ activeConvId: run ? run.convId : null, conversations: db.prepare('SELECT id,title,updated FROM conversations WHERE user_id=? ORDER BY updated DESC LIMIT 100').all(req.user.id) });
  });

  app.get('/api/conversations/:id', requireUser, (req, res) => {
    const c = own(req, req.params.id);
    if (!c) return res.status(404).json({ error: 'Conversation not found.' });
    const messages = db.prepare('SELECT id,role,text,blocks,created FROM messages WHERE conv_id=? ORDER BY id').all(c.id)
      .map((m) => ({ id: m.id, role: m.role, text: m.text, blocks: JSON.parse(m.blocks || '[]') }));
    const run = userRuns.get(req.user.id);
    res.json({ id: c.id, title: c.title, messages, activeRunId: run && run.convId === c.id ? run.id : null });
  });

  app.delete('/api/conversations/:id', requireUser, (req, res) => {
    const c = own(req, req.params.id);
    if (!c) return res.status(404).json({ error: 'Conversation not found.' });
    const run = userRuns.get(req.user.id);
    if (run && run.convId === c.id) run.stop();
    db.prepare('DELETE FROM messages WHERE conv_id=?').run(c.id);
    db.prepare('DELETE FROM conversations WHERE id=?').run(c.id);
    res.json({ ok: true });
  });

  app.post('/api/chat', requireUser, (req, res) => {
    const message = String((req.body && req.body.message) || '').trim().slice(0, 20000);
    const rawAtt = Array.isArray(req.body && req.body.attachments) ? req.body.attachments.slice(0, 10) : [];
    const paths = userPaths(req.user.id);
    const attachments = [];
    for (const a of rawAtt) {
      try {
        const full = resolveInside(paths.files, String(a));
        const st = fs.statSync(full);
        if (st.isFile()) attachments.push({ type: 'attachment', name: require('path').basename(full), path: require('path').relative(paths.files, full), size: st.size });
      } catch (_) {}
    }
    if (!message && !attachments.length) return res.status(400).json({ error: 'Type a message first.' });

    const busy = userRuns.get(req.user.id);
    if (busy) return res.status(409).json({ error: 'Agent 1 is still working on your last request.', runId: busy.id, conversationId: busy.convId });

    let convId = req.body.conversationId, title = null;
    if (convId) { if (!own(req, convId)) return res.status(404).json({ error: 'Conversation not found.' }); }
    else {
      convId = uid(); title = (message || attachments[0].name).replace(/\s+/g, ' ').slice(0, 60);
      db.prepare('INSERT INTO conversations(id,user_id,title,created,updated) VALUES(?,?,?,?,?)').run(convId, req.user.id, title, now(), now());
    }
    db.prepare('INSERT INTO messages(conv_id,role,text,blocks,created) VALUES(?,?,?,?,?)').run(convId, 'user', message, JSON.stringify(attachments), now());
    db.prepare('UPDATE conversations SET updated=? WHERE id=?').run(now(), convId);
    const run = startRun(req.user, convId, message, attachments);
    res.json({ runId: run.id, conversationId: convId, title });
  });

  const getRun = (req, res) => {
    const run = runs.get(req.params.id);
    if (!run || run.userId !== req.user.id) { res.status(404).json({ error: 'Run not found.' }); return null; }
    return run;
  };

  app.get('/api/runs/:id/events', requireUser, (req, res) => {
    const run = getRun(req, res); if (!run) return;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const last = Number(req.headers['last-event-id'] || req.query.after || -1);
    for (const ev of run.events) if (ev.i > last) res.write(`id: ${ev.i}\ndata: ${JSON.stringify(ev)}\n\n`);
    if (run.done) return res.end();
    run.subs.add(res);
    const ka = setInterval(() => { try { res.write(': ka\n\n'); } catch (_) {} }, 15000);
    req.on('close', () => { clearInterval(ka); run.subs.delete(res); });
  });

  app.post('/api/runs/:id/stop', requireUser, (req, res) => { const run = getRun(req, res); if (!run) return; run.stop(); res.json({ ok: true }); });
  app.post('/api/runs/:id/approve', requireUser, (req, res) => {
    const run = getRun(req, res); if (!run) return;
    res.json({ ok: run.decide(String(req.body.toolId || ''), !!req.body.allow) });
  });
}

module.exports = { mount };
