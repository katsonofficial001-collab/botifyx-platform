'use strict';
const { db, now, uid } = require('./db');
const { requireUser } = require('./auth');
const { runs, userRuns, startRun } = require('./agent');

function mount(app) {
  app.get('/api/conversations', requireUser, (req, res) => {
    const run = userRuns.get(req.user.id);
    res.json({
      activeConvId: run ? run.convId : null,
      conversations: db.prepare(
        'SELECT id,title,updated FROM conversations WHERE user_id=? ORDER BY updated DESC LIMIT 100'
      ).all(req.user.id)
    });
  });

  app.get('/api/conversations/:id', requireUser, (req, res) => {
    const c = db.prepare('SELECT id,title FROM conversations WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
    if (!c) return res.status(404).json({ error: 'Chat not found.' });
    const messages = db.prepare(
      'SELECT role,text,blocks,created FROM messages WHERE conv_id=? ORDER BY created ASC, rowid ASC'
    ).all(c.id).map((m) => {
      let blocks = [];
      try { blocks = JSON.parse(m.blocks || '[]'); } catch (_) {}
      return { role: m.role, text: m.text || '', blocks, created: m.created };
    });
    const run = userRuns.get(req.user.id);
    res.json({ id: c.id, title: c.title, messages, activeRunId: run && run.convId === c.id ? run.id : null });
  });

  app.delete('/api/conversations/:id', requireUser, (req, res) => {
    const c = db.prepare('SELECT id FROM conversations WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
    if (!c) return res.status(404).json({ error: 'Chat not found.' });
    const run = userRuns.get(req.user.id);
    if (run && run.convId === c.id) run.stop();
    db.prepare('DELETE FROM messages WHERE conv_id=?').run(c.id);
    db.prepare('DELETE FROM conversations WHERE id=?').run(c.id);
    try { db.prepare('DELETE FROM ag_conv WHERE conv_id=?').run(c.id); } catch (_) {}
    res.json({ ok: true });
  });

  app.post('/api/chat', requireUser, (req, res) => {
    if (userRuns.get(req.user.id)) return res.status(409).json({ error: 'Agent is already working. Stop it first or wait.' });
    const message = String(req.body.message || '').trim();
    const attachments = Array.isArray(req.body.attachments) ? req.body.attachments.slice(0, 20) : [];
    if (!message && !attachments.length) return res.status(400).json({ error: 'Send a message or a file.' });

    let convId = req.body.conversationId || null;
    let title = 'New chat';
    if (convId) {
      const c = db.prepare('SELECT id,title FROM conversations WHERE id=? AND user_id=?').get(convId, req.user.id);
      if (!c) return res.status(404).json({ error: 'Chat not found.' });
      title = c.title;
    } else {
      convId = uid();
      title = (message || (attachments[0] && attachments[0].name) || 'New chat').replace(/\s+/g, ' ').slice(0, 60);
      db.prepare(
        'INSERT INTO conversations(id,user_id,title,created,updated) VALUES(?,?,?,?,?)'
      ).run(convId, req.user.id, title, now(), now());
    }

    db.prepare('INSERT INTO messages(conv_id,role,text,blocks,created) VALUES(?,?,?,?,?)')
      .run(convId, 'user', message, JSON.stringify(attachments), now());
    db.prepare('UPDATE conversations SET updated=? WHERE id=?').run(now(), convId);

    const run = startRun(req.user, convId, message, attachments);
    res.json({ runId: run.id, conversationId: convId, title });
  });

  const getRun = (req, res) => {
    const run = runs.get(req.params.id);
    if (!run || run.userId !== req.user.id) {
      res.status(404).json({ error: 'Run not found.' });
      return null;
    }
    return run;
  };

  app.get('/api/runs/:id/events', requireUser, (req, res) => {
    const run = getRun(req, res);
    if (!run) return;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    const last = Number(req.headers['last-event-id'] || req.query.after || -1);
    for (const ev of run.events) if (ev.i > last) res.write(`id: ${ev.i}\ndata: ${JSON.stringify(ev)}\n\n`);
    if (run.done) return res.end();
    run.subs.add(res);
    const ka = setInterval(() => { try { res.write(': ka\n\n'); } catch (_) {} }, 15000);
    req.on('close', () => { clearInterval(ka); run.subs.delete(res); });
  });

  app.post('/api/runs/:id/stop', requireUser, (req, res) => {
    const run = getRun(req, res);
    if (!run) return;
    run.stop();
    res.json({ ok: true });
  });
}

module.exports = { mount };
