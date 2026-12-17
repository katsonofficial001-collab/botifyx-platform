'use strict';
const fs = require('fs');
const os = require('os');
const { WebSocketServer } = require('ws');
const pty = require('node-pty');
const { userFromReq } = require('./auth');
const { userPaths } = require('./files');
const { agentEnv } = require('./exec');

const RCFILE = '/opt/kawaii/bashrc';
const MAX_PER_USER = 4;
const BUFFER_LIMIT = 200000;
const TTL = 12 * 3600 * 1000;
const sessions = new Map(); // `${uid}:${sid}` -> session
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

function create(key, user, cols, rows) {
  const paths = userPaths(user.id);
  const env = Object.assign(agentEnv(paths.home), { TERM: 'xterm-256color', COLORTERM: 'truecolor', SHELL: '/bin/bash' });
  const args = fs.existsSync(RCFILE) ? ['--rcfile', RCFILE, '-i'] : ['-i'];
  const p = pty.spawn('/bin/bash', args, { name: 'xterm-256color', cols, rows, cwd: paths.files, env });
  const s = { key, userId: user.id, pty: p, buf: [], size: 0, clients: new Set(), last: Date.now() };
  p.onData((d) => {
    s.buf.push(d); s.size += d.length;
    while (s.size > BUFFER_LIMIT && s.buf.length > 1) s.size -= s.buf.shift().length;
    for (const c of s.clients) if (c.readyState === 1) c.send(d);
  });
  p.onExit(() => { sessions.delete(key); for (const c of s.clients) { try { c.close(4001, 'exited'); } catch (_) {} } });
  sessions.set(key, s);
  return s;
}

function attach(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const reject = (l) => { socket.write(`HTTP/1.1 ${l}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    let url; try { url = new URL(req.url, 'http://localhost'); } catch (_) { return reject('400 Bad Request'); }
    if (url.pathname !== '/ws/terminal') return reject('404 Not Found');
    const user = userFromReq(req);
    if (!user) return reject('401 Unauthorized');
    if (req.headers.origin) { let ok = false; try { ok = new URL(req.headers.origin).host === req.headers.host; } catch (_) {} if (!ok) return reject('403 Forbidden'); }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, url, user));
  });

  wss.on('connection', (ws, req, url, user) => {
    const sid = url.searchParams.get('sid') || '';
    const cols = clamp(parseInt(url.searchParams.get('cols'), 10) || 80, 10, 500);
    const rows = clamp(parseInt(url.searchParams.get('rows'), 10) || 24, 4, 200);
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(sid)) return ws.close(4000, 'bad session id');
    const key = user.id + ':' + sid;
    let s = sessions.get(key);
    if (!s) {
      if ([...sessions.values()].filter((x) => x.userId === user.id).length >= MAX_PER_USER) return ws.close(4002, 'too many sessions');
      s = create(key, user, cols, rows);
    } else { try { s.pty.resize(cols, rows); } catch (_) {} }
    s.clients.add(ws); s.last = Date.now(); ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    if (s.buf.length) ws.send(s.buf.join(''));
    ws.on('message', (data) => {
      let m; try { m = JSON.parse(data.toString()); } catch (_) { return; }
      s.last = Date.now();
      if (m.t === 'i' && typeof m.d === 'string') s.pty.write(m.d.slice(0, 100000));
      else if (m.t === 'r') { try { s.pty.resize(clamp(parseInt(m.cols, 10) || 80, 10, 500), clamp(parseInt(m.rows, 10) || 24, 4, 200)); } catch (_) {} }
      else if (m.t === 'kill') { try { s.pty.kill(); } catch (_) {} }
    });
    ws.on('close', () => { s.clients.delete(ws); s.last = Date.now(); });
    ws.on('error', () => {});
  });

  setInterval(() => { for (const ws of wss.clients) { if (ws.isAlive === false) { ws.terminate(); continue; } ws.isAlive = false; try { ws.ping(); } catch (_) {} } }, 25000).unref();
  setInterval(() => { const t = Date.now(); for (const s of sessions.values()) if (!s.clients.size && t - s.last > TTL) { try { s.pty.kill(); } catch (_) {} } }, 600000).unref();
  return () => { for (const s of sessions.values()) { try { s.pty.kill(); } catch (_) {} } };
}
module.exports = { attach };
