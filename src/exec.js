'use strict';
const os = require('os');
const { spawn } = require('child_process');

const MAX_KEEP = 300000;
const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07]*\x07/g;
const stripAnsi = (s) => String(s).replace(ANSI, '');

function clip(s, max = 12000) {
  if (s.length <= max) return s;
  const h = Math.floor(max * 0.35);
  return s.slice(0, h) + `\n...[${s.length - max} characters omitted]...\n` + s.slice(-(max - h));
}

function agentEnv(home) {
  return {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: home, USER: os.userInfo().username,
    LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', TERM: 'xterm-256color',
    GIT_TERMINAL_PROMPT: '0', PIP_BREAK_SYSTEM_PACKAGES: '1', DEBIAN_FRONTEND: 'noninteractive',
    // optional tokens: with a token git can reach private repos, without one it just works on public ones
    ...(process.env.GITHUB_TOKEN ? { GITHUB_TOKEN: process.env.GITHUB_TOKEN } : {}),
    ...(process.env.GH_TOKEN ? { GH_TOKEN: process.env.GH_TOKEN } : {})
  };
}

const PREFIX =
  '[ -f "$HOME/.agent_env" ] && { set -a; . "$HOME/.agent_env"; set +a; }; ' +
  'if [ -n "$GITHUB_TOKEN" ] || [ -n "$GH_TOKEN" ]; then ' +
  'export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="url.https://x-access-token:${GITHUB_TOKEN:-$GH_TOKEN}@github.com/.insteadOf" GIT_CONFIG_VALUE_0="https://github.com/"; fi\n';

function runCommand({ command, cwd, home, timeoutMs = 120000, signal, onData }) {
  return new Promise((resolve) => {
    let out = '', total = 0, timedOut = false, aborted = false, done = false;
    const child = spawn('bash', ['-c', PREFIX + command], { cwd, env: agentEnv(home), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch (_) { try { child.kill('SIGKILL'); } catch (_) {} } };
    const onAbort = () => { aborted = true; kill(); };
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    const take = (d) => {
      const s = stripAnsi(d.toString('utf8'));
      total += s.length;
      if (out.length < MAX_KEEP) out += s;
      if (onData) onData(s);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const finish = (code) => {
      if (done) return; done = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({ exitCode: code, output: out, timedOut, aborted, truncated: total > MAX_KEEP });
    };
    child.on('exit', (code) => setTimeout(() => finish(code), 150));
    child.on('error', (e) => { out += String(e.message); finish(-1); });
  });
}

module.exports = { runCommand, clip, stripAnsi, agentEnv };
