'use strict';
// Engine 2: Google's managed Antigravity agent (Gemini API Interactions API).
// Google hosts the Linux sandbox; Botifyx only streams, proxies files and keeps ids.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { db, now, getSetting, getSecretSetting } = require('./db');
const { userPaths, resolveInside, zipTo } = require('./files');

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const UPLOAD = 'https://generativelanguage.googleapis.com/upload/v1beta';
const IMAGE_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

db.exec(`
CREATE TABLE IF NOT EXISTS ag_env (user_id TEXT PRIMARY KEY, env_id TEXT NOT NULL, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS ag_conv (conv_id TEXT PRIMARY KEY, last_id TEXT NOT NULL);
`);
const getEnv = (u) => { const r = db.prepare('SELECT env_id FROM ag_env WHERE user_id=?').get(u); return r ? r.env_id : null; };
const setEnv = (u, e) => db.prepare('INSERT INTO ag_env(user_id,env_id,updated) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET env_id=excluded.env_id,updated=excluded.updated').run(u, e, now());
const clearEnv = (u) => db.prepare('DELETE FROM ag_env WHERE user_id=?').run(u);
const getLast = (c) => { const r = db.prepare('SELECT last_id FROM ag_conv WHERE conv_id=?').get(c); return r ? r.last_id : null; };
const setLast = (c, i) => db.prepare('INSERT INTO ag_conv(conv_id,last_id) VALUES(?,?) ON CONFLICT(conv_id) DO UPDATE SET last_id=excluded.last_id').run(c, i);
const clearLast = (c) => db.prepare('DELETE FROM ag_conv WHERE conv_id=?').run(c);

const abortErr = () => { const e = new Error('aborted'); e.name = 'AbortError'; return e; };
const sleep = (ms, signal) => new Promise((res, rej) => {
  const t = setTimeout(res, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); rej(abortErr()); }, { once: true });
});
function apiMsg(t) { try { const j = JSON.parse(t); return (j.error && (j.error.message || j.error)) || j.message || ''; } catch (_) { return String(t).slice(0, 240); } }
const enc = (p) => String(p).split('/').filter(Boolean).map(encodeURIComponent).join('/');

function cfg() {
  const rv = getSetting('ag_revision');
  return {
    key: getSecretSetting('gemini_key'),
    agent: getSetting('ag_agent') || 'antigravity-preview-09-2026',
    model: getSetting('ag_model') || 'gemini-3.8-flash',
    budget: Number(getSetting('ag_budget')) || 250000,
    revision: rv === null ? '2026-05-20' : rv
  };
}
const headers = (c) => ({ 'content-type': 'application/json', 'x-goog-api-key': c.key, ...(c.revision ? { 'Api-Revision': c.revision } : {}) });
const keyHeader = (c) => ({ 'x-goog-api-key': c.key, ...(c.revision ? { 'Api-Revision': c.revision } : {}) });

// Optional GitHub token: injected by Google's egress proxy, so it never enters the sandbox.
function envConfig() {
  const tok = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (!tok) return 'remote';
  return {
    type: 'remote',
    network: { allowlist: [
      { domain: 'github.com', transform: { Authorization: 'Basic ' + Buffer.from('x-oauth-basic:' + tok).toString('base64') } },
      { domain: 'api.github.com', transform: { Authorization: 'Bearer ' + tok } },
      { domain: '*' }
    ] }
  };
}

const SEND_FILE = {
  type: 'function', name: 'send_file',
  description: 'Send files or folders from the workspace to the user as a download card. Several paths or a folder are bundled into one zip.',
  parameters: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' }, description: 'Workspace paths, for example /workspace/app or app/index.html' }, zip_name: { type: 'string', description: 'Optional zip name without extension' } }, required: ['paths'] }
};
const TOOLS = [{ type: 'code_execution' }, { type: 'google_search' }, { type: 'url_context' }, SEND_FILE];

// ---------- helpers for streamed steps ----------
const isCmdCall = (t) => /_call$/.test(t) && /code_execution|bash|shell|command/.test(t);
const isCmdResult = (t) => /_result$/.test(t) && /code_execution|bash|shell|command/.test(t);
const parseArgs = (a) => { if (a && typeof a === 'object') return a; try { return JSON.parse(a || '{}'); } catch (_) { return {}; } };
function cmdText(step) { const a = parseArgs(step && step.arguments); return String(a.code || a.command || a.cmd || step.code || step.command || ''); }
function resText(step) {
  let r = step.result != null ? step.result : (step.output != null ? step.output : step.content);
  if (r == null) return '';
  if (typeof r === 'string') return r;
  if (Array.isArray(r)) return r.map((x) => (typeof x === 'string' ? x : x.text || x.output || '')).join('');
  const out = [r.output, r.stdout, r.text].filter((x) => typeof x === 'string').join('');
  return out + (typeof r.stderr === 'string' && r.stderr ? '\n' + r.stderr : '') || JSON.stringify(r);
}
function fnLabel(name, args) {
  const a = parseArgs(args), p = a.path || a.file_path || a.target_file || a.TargetFile || a.AbsolutePath || '';
  const map = { write_to_file: 'Wrote', replace_file_content: 'Edited', view_file: 'Read', read_file: 'Read', list_dir: 'Listed', list_directory: 'Listed', grep_search: 'Searched', find_by_name: 'Searched' };
  return (map[name] || String(name).replace(/_/g, ' ')) + (p ? ' ' + p : '');
}
const callLabel = (t) => (t.startsWith('google_search') ? 'Searching the web' : t.startsWith('url_context') ? 'Reading a web page' : t.replace(/_call$/, '').replace(/_/g, ' '));

async function* sse(res) {
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const raw = buf.slice(0, i); buf = buf.slice(i + 2);
      let ev = '', data = '';
      for (const line of raw.split('\n')) { if (line.startsWith('event:')) ev = line.slice(6).trim(); else if (line.startsWith('data:')) data += line.slice(5).trim(); }
      if (!data || data === '[DONE]') continue;
      try { const j = JSON.parse(data); if (!j.event_type) j.event_type = ev; yield j; } catch (_) {}
    }
  }
}

function onStart(run, steps, ev, st) {
  const step = ev.step || {}; const s = { type: step.type || '', name: step.name || '', id: null, buf: '' };
  steps[ev.index] = s;
  if (s.type === 'model_output' || s.type === 'thought') return;
  if (isCmdCall(s.type)) {
    s.id = run.nextId(); st.cmdIds.push(s.id); run.lastCmd = s.id;
    run.addBlock({ type: 'command', id: s.id, command: cmdText(step), output: '', status: 'running', _sent: 0 });
  } else if (isCmdResult(s.type)) s.id = run.lastCmd;
  else if (s.type === 'function_call') { if (s.name !== 'send_file') run.addBlock({ type: 'note', id: run.nextId(), label: fnLabel(s.name, step.arguments), status: 'done' }); }
  else if (/_call$/.test(s.type)) run.addBlock({ type: 'note', id: run.nextId(), label: callLabel(s.type), status: 'done' });
}
function onDelta(run, steps, ev) {
  const s = steps[ev.index]; if (!s) return; const d = ev.delta || {};
  if (s.type === 'model_output') { if (d.type === 'text' && d.text) run.text(d.text); return; }
  if (isCmdCall(s.type) && s.id) {
    const piece = d.code || d.command || d.arguments_delta || d.text || '';
    if (piece) { s.buf += piece; if (!/^\s*\{/.test(s.buf)) run.patch(s.id, { command: s.buf }); }
  } else if (isCmdResult(s.type) && s.id) {
    const piece = typeof d.output === 'string' ? d.output : (d.stdout || d.text || d.result || '');
    if (typeof piece === 'string' && piece) run.output(s.id, piece);
  }
}
function onStop(run, steps, ev) {
  const s = steps[ev.index]; if (!s || !s.id) return;
  if (isCmdCall(s.type) && /^\s*\{/.test(s.buf)) { const a = parseArgs(s.buf); const cmd = String(a.code || a.command || a.cmd || ''); if (cmd) run.patch(s.id, { command: cmd }); }
  if (isCmdResult(s.type)) run.patch(s.id, { status: 'done' });
}

async function withRetry(fn, signal, onWait) {
  let last;
  for (let i = 0; i < 6; i++) {
    try { return await fn(); } catch (e) {
      if (e.name === 'AbortError' || (signal && signal.aborted)) throw e;
      last = e; const rate = e.status === 429;
      if (!(rate || e.status >= 500) || i === (rate ? 5 : 2)) break;
      let wait = 1500 * Math.pow(2, i);
      const m = /(?:retry|try again)[^0-9]{0,20}([\d.]+)\s*(ms|s)/i.exec(String(e.message));
      if (m) wait = (m[2].toLowerCase() === 'ms' ? Number(m[1]) : Number(m[1]) * 1000) + 600;
      wait = Math.min(Math.max(wait, 800), 45000);
      if (onWait) onWait(Math.ceil(wait / 1000));
      await sleep(wait, signal);
    }
  }
  if (last && last.status === 429) last.message = 'Google is rate limiting requests right now. Wait a minute and say "continue".';
  throw last;
}

async function streamOnce(run, c, body, st) {
  const res = await fetch(BASE + '/interactions', { method: 'POST', signal: run.ac.signal, headers: headers(c), body: JSON.stringify({ ...body, stream: true }) });
  if (!res.ok) { const e = new Error(apiMsg(await res.text().catch(() => '')) || 'Antigravity error ' + res.status); e.status = res.status; throw e; }
  const steps = {}; const out = { id: null, status: null, envId: null };
  for await (const ev of sse(res)) {
    const t = ev.event_type;
    if (t === 'interaction.created' || t === 'interaction.completed') {
      const it = ev.interaction || {};
      if (it.id) out.id = it.id; if (it.environment_id) out.envId = it.environment_id; if (it.status) out.status = it.status;
    } else if (t === 'interaction.status_update') { if (ev.status) out.status = ev.status; }
    else if (t === 'step.start') onStart(run, steps, ev, st);
    else if (t === 'step.delta') onDelta(run, steps, ev);
    else if (t === 'step.stop') onStop(run, steps, ev);
    else if (t === 'error' || ev.error) throw new Error((ev.error && ev.error.message) || ev.message || 'Antigravity stream error');
  }
  return out;
}

async function getInteraction(c, id, signal) {
  const r = await fetch(`${BASE}/interactions/${encodeURIComponent(id)}`, { headers: keyHeader(c), signal });
  if (!r.ok) return null;
  return r.json().catch(() => null);
}

// Fill in commands and outputs from the final interaction, in case live deltas were sparse.
async function reconcile(run, c, id, st) {
  if (!id || !st.cmdIds.length) return;
  const it = await getInteraction(c, id, run.ac.signal);
  let k = -1;
  for (const s of (it && it.steps) || []) {
    const t = s.type || '';
    if (isCmdCall(t)) { k += 1; const bid = st.cmdIds[k]; const b = bid && run.find(bid); const cmd = cmdText(s); if (b && cmd && !b.command) run.patch(bid, { command: cmd }); }
    else if (isCmdResult(t)) {
      const bid = st.cmdIds[k]; const b = bid && run.find(bid);
      if (b) {
        const patch = { status: 'done' }; const o = resText(s);
        if (o && !b.output) patch.output = o;
        const ec = s.exit_code != null ? s.exit_code : (s.result && s.result.exit_code);
        if (typeof ec === 'number') patch.exitCode = ec;
        run.patch(bid, patch);
      }
    }
  }
  for (const bid of st.cmdIds) { const b = run.find(bid); if (b && b.status === 'running') run.patch(bid, { status: 'done' }); }
}

async function pendingCalls(c, id, signal) {
  const it = await getInteraction(c, id, signal); const steps = (it && it.steps) || [];
  const done = new Set(steps.filter((s) => s.type === 'function_result').map((s) => s.call_id));
  return steps.filter((s) => s.type === 'function_call' && !done.has(s.id)).map((s) => ({ id: s.id, name: s.name, args: parseArgs(s.arguments) }));
}

// ---------- sandbox files ----------
async function provision(c, userId, signal) {
  const r = await fetch(BASE + '/interactions', { method: 'POST', signal, headers: headers(c), body: JSON.stringify({ agent: c.agent, input: 'Reply with the single word ready.', environment: envConfig(), agent_config: { type: 'antigravity', model: c.model, max_total_tokens: 5000 } }) });
  const t = await r.text();
  if (!r.ok) throw new Error(apiMsg(t) || 'Could not create the sandbox (' + r.status + ')');
  let j = {}; try { j = JSON.parse(t); } catch (_) {}
  if (!j.environment_id) throw new Error('Google did not return a sandbox id.');
  setEnv(userId, j.environment_id);
  return j.environment_id;
}
async function syncUploads(c, envId, paths, attachments, signal) {
  for (const a of attachments) {
    const buf = fs.readFileSync(path.join(paths.files, a.path));
    const r = await fetch(`${UPLOAD}/environments/${envId}/files/workspace/${enc(a.path)}?overwrite=true`, { method: 'PUT', signal, headers: { 'x-goog-api-key': c.key, 'content-type': 'application/octet-stream' }, body: buf });
    if (!r.ok) throw new Error('Could not copy ' + a.name + ' into the sandbox: ' + (apiMsg(await r.text().catch(() => '')) || r.status));
  }
}
const remotePath = (p) => {
  let s = String(p).trim().replace(/^\.\//, '').replace(/^\/+/, '');
  return /^workspace(\/|$)/.test(s) ? s.replace(/\/+$/, '') : ('workspace/' + s).replace(/\/+$/, '');
};
function untar(buf, dir) {
  return new Promise((res, rej) => {
    const p = spawn('tar', ['-xf', '-', '-C', dir]); let err = '';
    p.stderr.on('data', (d) => { err += d; }); p.on('error', rej);
    p.on('close', (code) => (code === 0 ? res() : rej(new Error('tar failed: ' + err.trim()))));
    p.stdin.on('error', () => {}); p.stdin.end(buf);
  });
}
async function fetchToStage(c, envId, rels, stage, signal) {
  for (const rp of rels) {
    const url = `${BASE}/environments/${envId}/files/${enc(rp)}`;
    const meta = await fetch(url, { headers: keyHeader(c), signal });
    if (meta.status === 404) throw new Error('Not found: ' + rp.replace(/^workspace\//, ''));
    if (!meta.ok) throw new Error(apiMsg(await meta.text().catch(() => '')) || 'Could not read ' + rp);
    const j = await meta.json().catch(() => ({})); const f = j.files || [];
    const base = path.basename(rp) || 'workspace';
    if (f.length === 1 && f[0].type === 'FILE' && f[0].path === rp) {
      const r = await fetch(url + '?alt=media', { headers: keyHeader(c), signal });
      if (!r.ok) throw new Error('Could not download ' + rp);
      fs.writeFileSync(path.join(stage, base), Buffer.from(await r.arrayBuffer()));
    } else {
      const r = await fetch(url + '?alt=media&recursive=true', { headers: keyHeader(c), signal });
      if (!r.ok) throw new Error('Could not download folder ' + rp);
      const dir = path.join(stage, base); fs.mkdirSync(dir, { recursive: true });
      await untar(Buffer.from(await r.arrayBuffer()), dir);
    }
  }
}

async function list(userId, rel) {
  const c = cfg(); const envId = getEnv(userId);
  const clean = String(rel || '').replace(/^\/+|\/+$/g, '');
  if (!envId || !c.key) return { path: clean, items: [] };
  const full = remotePath(clean);
  const r = await fetch(`${BASE}/environments/${envId}/files/${enc(full)}`, { headers: keyHeader(c) });
  if (r.status === 404) return { path: clean, items: [] };
  if (!r.ok) throw new Error(apiMsg(await r.text().catch(() => '')) || 'Could not list files.');
  const j = await r.json().catch(() => ({})); const files = j.files || [];
  if (files.length === 1 && files[0].type === 'FILE' && files[0].path === full) throw new Error('Not a folder.');
  const items = files.map((f) => ({ name: f.name, type: f.type === 'DIRECTORY' ? 'dir' : 'file', size: Number(f.size_bytes) || 0, mtime: Date.parse(f.modified) || 0 }))
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
  return { path: clean, items };
}

async function download(userId, rel, res) {
  const c = cfg(); const envId = getEnv(userId);
  if (!envId) { res.status(404).json({ error: 'Your sandbox has no files yet.' }); return; }
  const paths = userPaths(userId); const stage = path.join(paths.root, 'tmp', 'dl-' + Date.now().toString(36));
  fs.mkdirSync(stage, { recursive: true });
  const clean = () => fs.rmSync(stage, { recursive: true, force: true });
  try {
    const rp = remotePath(rel); await fetchToStage(c, envId, [rp], stage);
    const name = path.basename(rp) || 'workspace'; const target = path.join(stage, name);
    res.setHeader('Content-Security-Policy', 'sandbox'); res.setHeader('X-Content-Type-Options', 'nosniff');
    if (fs.statSync(target).isFile()) {
      res.setHeader('Content-Type', 'application/octet-stream'); res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\w.\- ]/g, '_')}"`);
      fs.createReadStream(target).on('close', clean).pipe(res);
    } else {
      const zip = path.join(paths.root, 'tmp', 'dl-' + Date.now().toString(36) + '.zip');
      await zipTo(target, ['.'], zip);
      res.setHeader('Content-Type', 'application/zip'); res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\w.\- ]/g, '_')}.zip"`);
      fs.createReadStream(zip).on('close', () => { clean(); fs.rmSync(zip, { force: true }); }).pipe(res);
    }
  } catch (e) { clean(); res.status(400).json({ error: e.message }); }
}

async function sendFile(run, c, envId, userId, args) {
  try {
    const list0 = (Array.isArray(args.paths) ? args.paths : [args.paths || args.path]).filter(Boolean).map(String);
    if (!list0.length) return { error: 'paths is required' };
    const paths = userPaths(userId); const stage = path.join(paths.root, 'tmp', 'send-' + Date.now().toString(36));
    fs.mkdirSync(stage, { recursive: true });
    await fetchToStage(c, envId, list0.map(remotePath), stage, run.ac.signal);
    const entries = fs.readdirSync(stage); const outDir = path.join(paths.files, 'outputs'); fs.mkdirSync(outDir, { recursive: true });
    const stamp = Date.now().toString(36); let rel;
    if (entries.length === 1 && fs.statSync(path.join(stage, entries[0])).isFile() && !args.zip_name) {
      const name = entries[0].replace(/[^\w.\- ]/g, '_'); fs.copyFileSync(path.join(stage, entries[0]), path.join(outDir, name)); rel = 'outputs/' + name;
    } else {
      const base = String(args.zip_name || (entries.length === 1 ? entries[0] : 'files')).replace(/[^\w.\- ]/g, '_').slice(0, 60) || 'files';
      const name = `${base}-${stamp}.zip`; await zipTo(stage, ['.'], path.join(outDir, name)); rel = 'outputs/' + name;
    }
    fs.rmSync(stage, { recursive: true, force: true });
    const st = fs.statSync(path.join(paths.files, rel));
    run.addBlock({ type: 'file', id: run.nextId(), name: path.basename(rel), path: rel, size: st.size });
    return { ok: true, sent: path.basename(rel) };
  } catch (e) { if (e.name === 'AbortError') throw e; return { error: e.message }; }
}

// ---------- the run ----------
async function execute(run, user, message, attachments) {
  const { finalizeRun } = require('./agent');
  const c = cfg(); const paths = userPaths(user.id); const sig = run.ac.signal;
  const onWait = (w) => run.status('Rate limit reached. Retrying in ' + w + 's...');
  try {
    if (!c.key) throw Object.assign(new Error('Antigravity is not set up yet. The admin needs to add a Gemini key.'), { friendly: true });
    let envId = getEnv(user.id); let prev = envId ? getLast(run.convId) : null;
    const sync = async () => {
      if (!attachments.length) return;
      if (!envId) envId = await provision(c, user.id, sig);
      await syncUploads(c, envId, paths, attachments, sig);
    };
    await sync();

    const input = [{ type: 'text', text: (message || '(see attachments)') + (attachments.length ? '\n[Attached files are in the sandbox: ' + attachments.map((a) => '/workspace/' + a.path).join(', ') + ']' : '') }];
    for (const a of attachments) {
      const mime = IMAGE_MIME[path.extname(a.path).toLowerCase()];
      try { const full = resolveInside(paths.files, a.path); if (mime && fs.statSync(full).size <= 6000000) input.push({ type: 'image', data: fs.readFileSync(full).toString('base64'), mime_type: mime }); } catch (_) {}
    }
    const agentConfig = { type: 'antigravity', model: c.model, max_total_tokens: c.budget };
    let body = { agent: c.agent, input, agent_config: agentConfig, tools: TOOLS, environment: envId || envConfig() };
    if (envId && prev) body.previous_interaction_id = prev;

    let freshTried = false;
    for (let turn = 0; turn < 8; turn++) {
      const st = { cmdIds: [] }; let r;
      try { r = await withRetry(() => streamOnce(run, c, body, st), sig, onWait); }
      catch (e) {
        if (e.status === 404 && !freshTried && envId) {
          freshTried = true; clearEnv(user.id); clearLast(run.convId); envId = null; prev = null;
          run.text('Your previous sandbox expired, so I started a fresh one.\n\n');
          await sync();
          body = { agent: c.agent, input, agent_config: agentConfig, tools: TOOLS, environment: envId || envConfig() };
          turn -= 1; continue;
        }
        throw e;
      }
      if (r.envId && r.envId !== envId) { envId = r.envId; setEnv(user.id, envId); }
      if (r.id) setLast(run.convId, r.id);
      await reconcile(run, c, r.id, st);

      if (r.status === 'requires_action' && r.id) {
        const calls = await pendingCalls(c, r.id, sig); const results = [];
        for (const fc of calls) {
          const result = fc.name === 'send_file' ? await sendFile(run, c, envId, user.id, fc.args) : { error: 'Unsupported function ' + fc.name };
          results.push({ type: 'function_result', name: fc.name, call_id: fc.id, result });
        }
        if (!results.length) break;
        body = { agent: c.agent, previous_interaction_id: r.id, environment: envId, input: results, agent_config: agentConfig };
        continue;
      }
      if (r.status === 'incomplete') run.text('\n\nI reached the token budget for this message. Say continue and I will pick up where I left off.');
      else if (r.status === 'failed') throw new Error('The agent run failed on Google\'s side. Try again.');
      break;
    }
  } catch (e) {
    if (e.name === 'AbortError' || sig.aborted) {
      run.stopped = true; run.emit({ type: 'stopped' });
      const id = getLast(run.convId);
      if (id && c.key) fetch(`${BASE}/interactions/${encodeURIComponent(id)}:cancel`, { method: 'POST', headers: keyHeader(c) }).catch(() => {});
    } else {
      console.error('antigravity error:', e.message);
      const msg = e.friendly ? e.message : 'Something went wrong with the Antigravity agent: ' + String(e.message).slice(0, 240);
      run.blocks.push({ type: 'error', message: msg }); run.emit({ type: 'error', message: msg });
    }
  } finally { finalizeRun(run); }
}

async function test() {
  const c = cfg();
  if (!c.key) throw new Error('Save a Gemini key first.');
  const r = await fetch(BASE + '/interactions', { method: 'POST', headers: headers(c), body: JSON.stringify({ agent: c.agent, input: 'Run `echo botifyx-ok` in the shell, write that output to /workspace/test.txt, and reply with the output only.', environment: 'remote', agent_config: { type: 'antigravity', model: c.model, max_total_tokens: 30000 } }) });
  const t = await r.text();
  if (!r.ok) throw new Error(apiMsg(t) || 'Google returned ' + r.status);
  let j = {}; try { j = JSON.parse(t); } catch (_) {}
  if (j.environment_id) fetch(`${BASE}/environments/${j.environment_id}`, { method: 'DELETE', headers: keyHeader(c) }).catch(() => {});
  const steps = j.steps || [];
  const text = j.output_text || steps.filter((s) => s.type === 'model_output').map((s) => s.text || (s.content || []).map((p) => p.text || '').join('')).join('');
  return { ok: true, status: j.status, agent: c.agent, model: c.model, steps: steps.length, output: String(text).slice(0, 300) };
}

module.exports = { execute, list, download, test, getEnv };
