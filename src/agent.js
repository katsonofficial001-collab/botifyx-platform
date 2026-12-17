'use strict';
const fs = require('fs');
const path = require('path');
const { db, now, getSetting, getSecretSetting } = require('./db');
const { userPaths, resolveInside, listDir, zipTo } = require('./files');
const { runCommand, clip } = require('./exec');

const MAIN_STEPS = 30;
const SUB_STEPS = 14;
const IMAGE_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

const abortErr = () => { const e = new Error('aborted'); e.name = 'AbortError'; return e; };
const sleep = (ms, signal) => new Promise((res, rej) => {
  const t = setTimeout(res, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); rej(abortErr()); }, { once: true });
});
async function withRetry(fn, signal, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) {
      if (e.name === 'AbortError' || (signal && signal.aborted)) throw e;
      last = e;
      if (!(e.status === 429 || e.status >= 500)) throw e;
      await sleep(1200 * Math.pow(2, i), signal);
    }
  }
  throw last;
}
function apiMsg(text) { try { const j = JSON.parse(text); return (j.error && (j.error.message || j.error)) || j.message || ''; } catch (_) { return String(text).slice(0, 200); } }
const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };

// ---------- providers ----------
async function geminiStream({ key, model, system, contents, tools, signal, onText }) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, tools: [{ functionDeclarations: tools }] })
  });
  if (!res.ok) { const e = new Error(apiMsg(await res.text().catch(() => '')) || 'Gemini error ' + res.status); e.status = res.status; throw e; }
  const parts = []; let finish = null, buf = '';
  const reader = res.body.getReader(); const dec = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const j = line.slice(5).trim();
      if (!j || j === '[DONE]') continue;
      let o; try { o = JSON.parse(j); } catch (_) { continue; }
      if (o.error) throw new Error(o.error.message || 'Gemini error');
      const c = o.candidates && o.candidates[0];
      if (!c) { if (o.promptFeedback && o.promptFeedback.blockReason) finish = 'BLOCKED'; continue; }
      if (c.content && c.content.parts) for (const p of c.content.parts) { parts.push(p); if (typeof p.text === 'string' && p.text && !p.thought) onText(p.text); }
      if (c.finishReason) finish = c.finishReason;
    }
  }
  return { parts, finish };
}

async function geminiOnce({ key, model, system, prompt, signal }) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }] })
  });
  if (!res.ok) { const e = new Error(apiMsg(await res.text().catch(() => '')) || 'Gemini error ' + res.status); e.status = res.status; throw e; }
  const j = await res.json();
  const parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
  return parts.map((p) => p.text || '').join('');
}

async function groqChat({ key, model, messages, tools, signal }) {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
    body: JSON.stringify({ model, messages, tools, tool_choice: 'auto', temperature: 0.2, max_tokens: 2048 })
  });
  if (!res.ok) { const e = new Error(apiMsg(await res.text().catch(() => '')) || 'Groq error ' + res.status); e.status = res.status; throw e; }
  const j = await res.json();
  return j.choices[0].message;
}

// ---------- tool schemas ----------
const S = (props, required) => ({ type: 'object', properties: props, required: required || [] });
const str = (d) => ({ type: 'string', description: d });
const MAIN_TOOLS = [
  { name: 'run_command', description: 'Run a bash command in the user workspace. No stdin, so never run interactive programs. Returns exit code and output.', parameters: S({ command: str('The bash command'), timeout_seconds: { type: 'integer', description: 'Default 120, max 600' } }, ['command']) },
  { name: 'read_file', description: 'Read a text file (max 300 KB) in the workspace.', parameters: S({ path: str('Path relative to the workspace') }, ['path']) },
  { name: 'write_file', description: 'Create or overwrite a text file in the workspace. Parent folders are created.', parameters: S({ path: str('Path relative to the workspace'), content: str('Full file content') }, ['path', 'content']) },
  { name: 'list_dir', description: 'List a folder in the workspace.', parameters: S({ path: str('Folder path, empty for the workspace root') }) },
  { name: 'send_file', description: 'Send files to the user as a download card. Give one file path to send it as is, or several paths (or a folder) to bundle them into a zip.', parameters: S({ paths: { type: 'array', items: { type: 'string' }, description: 'Workspace paths' }, zip_name: str('Optional zip name without extension') }, ['paths']) },
  { name: 'delegate_task', description: 'Give a task to your sub-agent. It has the same workspace and can run commands but cannot see this conversation, so describe the task completely. Use it to verify finished work, or set background=true to run a side task while you keep working.', parameters: S({ task: str('Complete instructions, including what to report back'), background: { type: 'boolean', description: 'true = return a task_id immediately' } }, ['task']) },
  { name: 'collect_report', description: 'Wait for a background sub-agent task and return its report.', parameters: S({ task_id: str('The task_id from delegate_task') }, ['task_id']) }
];
const SUB_TOOLS = MAIN_TOOLS.filter((t) => ['run_command', 'read_file', 'write_file', 'list_dir'].includes(t.name))
  .map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));

const MAIN_SYSTEM = () => `You are Agent 1, the coding agent inside Botifyx. You work in the user's private workspace on a Linux server (Debian, root, bash). Today is ${new Date().toDateString()}.

How you work:
- Do real work with tools. Run commands, write files, test what you build. Install software with "pkg install <name>", pip or npm. Commands have no stdin and time out, so use non-interactive flags (-y) and never leave servers running in the foreground.
- Files the user uploads are in the uploads/ folder of the workspace. Photos attached to a message are also shown to you directly.
- Check your work before you report it. For anything non-trivial, hand your sub-agent a precise verification task with delegate_task. For independent side jobs, use delegate_task with background=true, keep working, then collect_report. The sub-agent only reports to you, so judge its report yourself.
- When the user wants something to download, or you made several files, use send_file (it zips folders and multiple paths for you).
- Be concise. Do not paste long files into the chat; say what you made and where. If something fails, read the error and fix it rather than asking, unless you are truly blocked.
- If the user denies a command, do not retry it; ask what they would like instead.`;

const SUB_SYSTEM = `You are the sub-agent of Botifyx's Agent 1. You receive one task from the main agent, work in the same workspace with your tools, and finish with a concise plain-text report: what you did, the commands you ran, the results, and a clear pass/fail or answer. You cannot talk to users. Be efficient and factual, and never claim something worked unless a command output showed it.`;

const REVIEW_SYSTEM = `You supervise a sub-agent that works inside a user's workspace. Decide whether one shell command is acceptable. Approve normal development and verification work: reading files, git clone/fetch/log/diff/status, running tests and builds, installing packages the task needs, small scripts in the workspace. Deny anything destructive or unrelated: deleting outside the task's files, sudo/system changes, reading or printing environment secrets or tokens, piping unknown downloads into a shell, scanning networks, or anything not needed for the task. Reply with exactly "APPROVE" or "DENY: <short reason>".`;

// ---------- runs ----------
const runs = new Map();
const userRuns = new Map();
let runSeq = 0;

class Run {
  constructor(id, userId, convId) {
    Object.assign(this, { id, userId, convId, events: [], subs: new Set(), done: false, blocks: [], approvals: new Map(), tasks: new Map(), pending: new Map(), timer: null, seq: 0 });
    this.ac = new AbortController();
  }
  emit(ev) {
    ev.i = this.events.length; this.events.push(ev);
    const data = `id: ${ev.i}\ndata: ${JSON.stringify(ev)}\n\n`;
    for (const r of this.subs) { try { r.write(data); } catch (_) {} }
  }
  text(delta) {
    const l = this.blocks[this.blocks.length - 1];
    if (l && l.type === 'text') l.text += delta; else this.blocks.push({ type: 'text', text: delta });
    this.emit({ type: 'text', delta });
  }
  addBlock(b) { this.blocks.push(b); this.emit({ type: 'block', block: b }); }
  find(id) { return this.blocks.find((b) => b.id === id); }
  output(id, chunk) {
    const b = this.find(id); if (!b) return;
    if (b.output.length < 30000) b.output += chunk;
    this.pending.set(id, (this.pending.get(id) || '') + chunk);
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 120);
  }
  flush() {
    this.timer = null;
    for (const [id, chunk] of this.pending) { const b = this.find(id); if (b && b._sent < 60000) { b._sent += chunk.length; this.emit({ type: 'output', id, chunk }); } }
    this.pending.clear();
  }
  end(id, patch) { this.flush(); const b = this.find(id); if (b) Object.assign(b, patch); this.emit({ type: 'block_end', id, patch }); }
  nextId() { this.seq += 1; return 't' + this.seq; }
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
    this.approvals.delete(id); f(!!ok);
    this.emit({ type: 'approval_done', id, allow: !!ok });
    return true;
  }
  stop() { this.ac.abort(); for (const id of [...this.approvals.keys()]) this.decide(id, false); }
  finish() {
    this.flush(); this.done = true; this.emit({ type: 'done' });
    for (const r of this.subs) { try { r.end(); } catch (_) {} }
    this.subs.clear();
    if (userRuns.get(this.userId) === this) userRuns.delete(this.userId);
    setTimeout(() => runs.delete(this.id), 10 * 60000).unref();
  }
}

function startRun(user, convId, message, attachments) {
  const run = new Run('r' + (++runSeq).toString(36) + Math.random().toString(36).slice(2, 8), user.id, convId);
  runs.set(run.id, run); userRuns.set(user.id, run);
  executeRun(run, user, message, attachments).catch((e) => console.error('run crashed', e));
  return run;
}

// ---------- the run ----------
function config() {
  return { geminiKey: getSecretSetting('gemini_key'), groqKey: getSecretSetting('groq_key'), mainModel: getSetting('main_model'), subModel: getSetting('sub_model') };
}

function fileTools(paths) {
  return {
    read(a) {
      try {
        const full = resolveInside(paths.files, a.path); const st = fs.statSync(full);
        if (st.isDirectory()) return { error: 'That is a folder. Use list_dir.' };
        if (st.size > 300000) return { error: 'File is larger than 300 KB.' };
        const buf = fs.readFileSync(full);
        return buf.includes(0) ? { error: 'Binary file.' } : { content: buf.toString('utf8') };
      } catch (e) { return { error: e.message }; }
    },
    write(a) {
      try {
        const full = resolveInside(paths.files, a.path); const data = String(a.content == null ? '' : a.content);
        if (Buffer.byteLength(data) > 2000000) return { error: 'Content is larger than 2 MB.' };
        fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, data);
        return { ok: true, bytes: Buffer.byteLength(data) };
      } catch (e) { return { error: e.message }; }
    },
    list(a) {
      try {
        const full = resolveInside(paths.files, a.path);
        if (!fs.statSync(full).isDirectory()) return { error: 'Not a folder.' };
        return { entries: listDir(full).slice(0, 300).map((e) => `${e.type === 'dir' ? 'dir ' : 'file'} ${e.name}${e.type === 'file' ? ' (' + e.size + ' bytes)' : ''}`) };
      } catch (e) { return { error: e.message }; }
    }
  };
}

async function executeRun(run, user, message, attachments) {
  const c = config();
  const paths = userPaths(user.id);
  const sig = run.ac.signal;
  const yolo = () => { const r = db.prepare('SELECT yolo FROM users WHERE id=?').get(user.id); return !r || !!r.yolo; };
  const ft = fileTools(paths);
  try {
    if (!c.geminiKey || !c.mainModel) throw Object.assign(new Error('Agent 1 is not set up yet. The admin needs to add a Gemini key and choose a model.'), { friendly: true });

    // history (everything before this turn) as plain text turns
    const last = db.prepare('SELECT MAX(id) AS id FROM messages WHERE conv_id=? AND role=\'user\'').get(run.convId).id;
    const rows = db.prepare('SELECT role,text,blocks FROM messages WHERE conv_id=? AND id<? ORDER BY id DESC LIMIT 40').all(run.convId, last).reverse();
    const contents = [];
    for (const r of rows) {
      let t = r.text || '';
      if (r.role === 'user') { try { const at = JSON.parse(r.blocks).filter((b) => b.type === 'attachment'); if (at.length) t += `\n[Attached: ${at.map((a) => a.path).join(', ')}]`; } catch (_) {} }
      if (!t.trim()) continue;
      contents.push({ role: r.role === 'user' ? 'user' : 'model', parts: [{ text: t }] });
    }
    while (contents.length && contents[0].role !== 'user') contents.shift();

    const parts = [{ text: (message || '(see attachments)') + (attachments.length ? `\n[Attached files saved in your workspace: ${attachments.map((a) => a.path).join(', ')}]` : '') }];
    for (const a of attachments) {
      const mime = IMAGE_MIME[path.extname(a.path).toLowerCase()];
      try { const full = resolveInside(paths.files, a.path); if (mime && fs.statSync(full).size <= 6000000) parts.push({ inlineData: { mimeType: mime, data: fs.readFileSync(full).toString('base64') } }); } catch (_) {}
    }
    contents.push({ role: 'user', parts });

    const subReady = !!(c.groqKey && c.subModel);
    const startTask = (task) => {
      const id = 'task' + (run.tasks.size + 1);
      const p = runSubAgent({ task, paths, c, yolo, signal: sig, review: (cmd) => reviewCommand(c, task, cmd, sig) })
        .catch((e) => { if (e.name === 'AbortError') throw e; return 'Sub-agent failed: ' + e.message; });
      p.catch(() => {});
      run.tasks.set(id, p);
      return { id, p };
    };

    const tools = {
      async run_command(a) {
        const command = String(a.command || '').trim();
        if (!command) return { error: 'command is required' };
        const id = run.nextId();
        run.addBlock({ type: 'command', id, command, output: '', status: 'running', _sent: 0 });
        if (!yolo() && !(await run.askApproval(id, command))) {
          run.end(id, { status: 'denied' });
          return { error: 'The user did not approve this command. Do not retry it; ask what they would like instead.' };
        }
        const r = await runCommand({ command, cwd: paths.files, home: paths.home, timeoutMs: num(a.timeout_seconds, 1, 600, 120) * 1000, signal: sig, onData: (s) => run.output(id, s) });
        if (r.aborted) { run.end(id, { status: 'stopped' }); throw abortErr(); }
        run.end(id, { status: 'done', exitCode: r.exitCode, timedOut: r.timedOut });
        return { exit_code: r.exitCode, timed_out: r.timedOut, output: clip(r.output) };
      },
      async read_file(a) { const id = run.nextId(); const r = ft.read(a); run.addBlock({ type: 'note', id, label: 'Read ' + a.path, status: 'done' }); return r; },
      async write_file(a) { const id = run.nextId(); const r = ft.write(a); run.addBlock({ type: 'note', id, label: (r.error ? 'Could not write ' : 'Wrote ') + a.path, status: 'done' }); return r; },
      async list_dir(a) { const id = run.nextId(); const r = ft.list(a); run.addBlock({ type: 'note', id, label: 'Listed ' + (a.path || 'workspace'), status: 'done' }); return r; },
      async send_file(a) {
        try {
          const list = (Array.isArray(a.paths) ? a.paths : [a.paths]).map(String).filter(Boolean);
          if (!list.length) return { error: 'paths is required' };
          const fulls = list.map((p) => resolveInside(paths.files, p));
          for (const f of fulls) if (!fs.existsSync(f)) return { error: 'Not found: ' + path.relative(paths.files, f) };
          let rel;
          if (fulls.length === 1 && fs.statSync(fulls[0]).isFile() && !a.zip_name) rel = path.relative(paths.files, fulls[0]);
          else {
            const base = safe(a.zip_name || (fulls.length === 1 ? path.basename(fulls[0]) : 'files')) || 'files';
            const name = `${base}-${Date.now().toString(36)}.zip`;
            const tmp = path.join(paths.root, 'tmp'); const outDir = path.join(paths.files, 'outputs');
            fs.mkdirSync(tmp, { recursive: true }); fs.mkdirSync(outDir, { recursive: true });
            await zipTo(paths.files, fulls.map((f) => path.relative(paths.files, f) || '.'), path.join(tmp, name));
            fs.renameSync(path.join(tmp, name), path.join(outDir, name)); rel = 'outputs/' + name;
          }
          const st = fs.statSync(path.join(paths.files, rel));
          run.addBlock({ type: 'file', id: run.nextId(), name: path.basename(rel), path: rel, size: st.size });
          return { ok: true, sent: path.basename(rel) };
        } catch (e) { return { error: e.message }; }
      },
      async delegate_task(a) {
        if (!subReady) return { error: 'No sub-agent is configured. Verify the work yourself with commands.' };
        const task = String(a.task || '').trim(); if (!task) return { error: 'task is required' };
        if (run.tasks.size >= 6) return { error: 'Too many sub-agent tasks in this run.' };
        const { id, p } = startTask(task);
        if (a.background) return { task_id: id, status: 'running' };
        return { report: await p };
      },
      async collect_report(a) { const p = run.tasks.get(String(a.task_id)); return p ? { report: await p } : { error: 'Unknown task_id' }; }
    };

    for (let step = 0; step < MAIN_STEPS; step++) {
      if (sig.aborted) throw abortErr();
      const { parts: out, finish } = await withRetry(() => geminiStream({ key: c.geminiKey, model: c.mainModel, system: MAIN_SYSTEM(), contents, tools: MAIN_TOOLS, signal: sig, onText: (d) => run.text(d) }), sig);
      const calls = out.filter((p) => p.functionCall);
      if (!out.length && finish && finish !== 'STOP') throw new Error('The model returned no answer (' + finish + ').');
      if (out.length) contents.push({ role: 'model', parts: out });
      if (!calls.length) break;
      const responses = [];
      for (const p of calls) {
        const fc = p.functionCall; let r;
        try { r = tools[fc.name] ? await tools[fc.name](fc.args || {}) : { error: 'Unknown tool ' + fc.name }; }
        catch (e) { if (e.name === 'AbortError') throw e; r = { error: e.message }; }
        responses.push({ functionResponse: { name: fc.name, response: r } });
      }
      contents.push({ role: 'user', parts: responses });
      if (step === MAIN_STEPS - 1) run.text('\n\nI reached my step limit for one request. Tell me to continue and I will pick up from here.');
    }
  } catch (e) {
    if (e.name === 'AbortError' || sig.aborted) { run.stopped = true; run.emit({ type: 'stopped' }); }
    else {
      console.error('agent error:', e.message);
      const msg = e.friendly ? e.message : 'Something went wrong while talking to the model: ' + String(e.message).slice(0, 240);
      run.blocks.push({ type: 'error', message: msg }); run.emit({ type: 'error', message: msg });
    }
  } finally {
    run.ac.abort();
    for (const b of run.blocks) { if (b.status === 'running') b.status = 'stopped'; delete b._sent; }
    if (run.blocks.length) {
      const text = run.blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      db.prepare('INSERT INTO messages(conv_id,role,text,blocks,created) VALUES(?,?,?,?,?)').run(run.convId, 'assistant', text, JSON.stringify(run.blocks), now());
      db.prepare('UPDATE conversations SET updated=? WHERE id=?').run(now(), run.convId);
    }
    run.finish();
  }
}
const safe = (s) => String(s).replace(/[^\w.\- ]/g, '_').slice(0, 60);

// ---------- sub-agent ----------
async function reviewCommand(c, task, command, signal) {
  try {
    const t = await geminiOnce({ key: c.geminiKey, model: c.mainModel, system: REVIEW_SYSTEM, prompt: `Task given to the sub-agent:\n${task}\n\nCommand it wants to run:\n${command}`, signal });
    return { ok: /^\s*APPROVE/i.test(t), reason: t.replace(/^\s*(APPROVE|DENY)\s*:?\s*/i, '').slice(0, 300) };
  } catch (e) { if (e.name === 'AbortError') throw e; return { ok: false, reason: 'reviewer unavailable' }; }
}

async function runSubAgent({ task, paths, c, yolo, signal, review }) {
  const ft = fileTools(paths);
  const messages = [{ role: 'system', content: SUB_SYSTEM }, { role: 'user', content: task }];
  for (let i = 0; i < SUB_STEPS; i++) {
    const msg = await withRetry(() => groqChat({ key: c.groqKey, model: c.subModel, messages, tools: SUB_TOOLS, signal }), signal);
    messages.push({ role: 'assistant', content: msg.content || '', tool_calls: msg.tool_calls });
    if (!msg.tool_calls || !msg.tool_calls.length) return msg.content || '(empty report)';
    for (const tc of msg.tool_calls) {
      let a = {}; try { a = JSON.parse(tc.function.arguments || '{}'); } catch (_) {}
      let out;
      if (tc.function.name === 'run_command') {
        const command = String(a.command || '').trim();
        const v = !command ? { ok: false, reason: 'empty command' } : yolo() ? { ok: true } : await review(command);
        if (!v.ok) out = { error: 'Command not approved by the main agent: ' + (v.reason || 'denied') };
        else {
          const r = await runCommand({ command, cwd: paths.files, home: paths.home, timeoutMs: num(a.timeout_seconds, 1, 300, 90) * 1000, signal });
          if (r.aborted) throw abortErr();
          out = { exit_code: r.exitCode, timed_out: r.timedOut, output: clip(r.output, 8000) };
        }
      } else if (tc.function.name === 'read_file') out = ft.read(a);
      else if (tc.function.name === 'write_file') out = ft.write(a);
      else if (tc.function.name === 'list_dir') out = ft.list(a);
      else out = { error: 'Unknown tool' };
      messages.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(out).slice(0, 14000) });
    }
  }
  return 'Step limit reached. Partial work only; check the workspace.';
}

module.exports = { runs, userRuns, startRun };
