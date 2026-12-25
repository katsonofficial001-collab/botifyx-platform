'use strict';
// Run lifecycle + routing. The only agent is Google Antigravity (managed sandbox).
const { db, now } = require('./db');
const antigravity = require('./antigravity');

const runs = new Map();
const userRuns = new Map();
let runSeq = 0;

class Run {
  constructor(id, userId, convId) {
    Object.assign(this, {
      id, userId, convId,
      events: [], subs: new Set(), done: false, stopped: false,
      blocks: [], approvals: new Map(), tasks: new Map(), pending: new Map(),
      timer: null, seq: 0
    });
    this.ac = new AbortController();
  }
  emit(ev) {
    ev.i = this.events.length;
    this.events.push(ev);
    const data = `id: ${ev.i}\ndata: ${JSON.stringify(ev)}\n\n`;
    for (const r of this.subs) { try { r.write(data); } catch (_) {} }
  }
  text(delta) {
    const l = this.blocks[this.blocks.length - 1];
    if (l && l.type === 'text') l.text += delta;
    else this.blocks.push({ type: 'text', text: delta });
    this.emit({ type: 'text', delta });
  }
  patch(id, patch) {
    const b = this.find(id);
    if (b) Object.assign(b, patch);
    this.emit({ type: 'block_patch', id, patch });
  }
  status(text) { this.emit({ type: 'status', text }); }
  addBlock(b) { this.blocks.push(b); this.emit({ type: 'block', block: { ...b } }); }
  find(id) { return this.blocks.find((b) => b.id === id); }
  output(id, chunk) {
    const b = this.find(id);
    if (!b) return;
    if (b.output.length < 30000) b.output += chunk;
    this.pending.set(id, (this.pending.get(id) || '') + chunk);
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 120);
  }
  flush() {
    this.timer = null;
    for (const [id, chunk] of this.pending) {
      const b = this.find(id);
      if (b && b._sent < 60000) {
        b._sent += chunk.length;
        this.emit({ type: 'output', id, chunk });
      }
    }
    this.pending.clear();
  }
  end(id, patch) {
    this.flush();
    const b = this.find(id);
    if (b) Object.assign(b, patch);
    this.emit({ type: 'block_end', id, patch });
  }
  nextId() { this.seq += 1; return 't' + this.seq; }
  // Kept for API compatibility; Antigravity does not ask for per-command approval.
  askApproval(id, command) {
    return new Promise((resolve) => {
      const t = setTimeout(() => this.decide(id, false), 15 * 60000);
      this.approvals.set(id, (ok) => { clearTimeout(t); resolve(ok); });
      this.emit({ type: 'approval', id, command });
    });
  }
  decide(id, ok) {
    const f = this.approvals.get(id);
    if (!f) return false;
    this.approvals.delete(id);
    f(!!ok);
    this.emit({ type: 'approval_done', id, allow: !!ok });
    return true;
  }
  stop() {
    this.ac.abort();
    for (const id of [...this.approvals.keys()]) this.decide(id, false);
  }
  finish() {
    this.flush();
    this.done = true;
    this.emit({ type: 'done' });
    for (const r of this.subs) { try { r.end(); } catch (_) {} }
    this.subs.clear();
    if (userRuns.get(this.userId) === this) userRuns.delete(this.userId);
    setTimeout(() => runs.delete(this.id), 10 * 60000).unref();
  }
}

function startRun(user, convId, message, attachments) {
  const run = new Run('r' + (++runSeq).toString(36) + Math.random().toString(36).slice(2, 8), user.id, convId);
  runs.set(run.id, run);
  userRuns.set(user.id, run);
  Promise.resolve(antigravity.execute(run, user, message, attachments || []))
    .catch((e) => {
      console.error('run crashed', e);
      try { finalizeRun(run); } catch (_) {}
    });
  return run;
}

function finalizeRun(run) {
  try {
    if (!run.done) {
      const text = run.blocks
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('');
      // keep text in place between the steps so reloads match the live view
      const blocks = run.blocks.map((b) => (b.status === 'running' ? { ...b, status: 'stopped' } : b));
      db.prepare('INSERT INTO messages(conv_id,role,text,blocks,created) VALUES(?,?,?,?,?)')
        .run(run.convId, 'assistant', text, JSON.stringify(blocks), now());
      db.prepare('UPDATE conversations SET updated=? WHERE id=?').run(now(), run.convId);
    }
  } catch (e) {
    console.error('finalize failed', e);
  }
  run.finish();
}

module.exports = { runs, userRuns, startRun, finalizeRun };
