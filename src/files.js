'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const multer = require('multer');
const { DATA_DIR, getSetting } = require('./db');
const remote = () => true; // Antigravity-only: agent files live in Google sandbox
const ag = () => require('./antigravity');

const USERS_DIR = path.join(DATA_DIR, 'users');
const MAX_UPLOAD = 25 * 1024 * 1024;

function userPaths(id) {
  const root = path.join(USERS_DIR, id);
  const files = path.join(root, 'files');
  const home = path.join(root, 'home');
  fs.mkdirSync(files, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  return { root, files, home };
}

const inside = (base, t) => t === base || t.startsWith(base + path.sep);

function resolveInside(base, rel) {
  const baseReal = fs.realpathSync(base);
  const p = path.resolve(baseReal, '.' + path.sep + String(rel || ''));
  if (p.includes('\0') || !inside(baseReal, p)) throw new Error('That path is outside your files.');
  let cur = p;
  while (!fs.existsSync(cur)) { const up = path.dirname(cur); if (up === cur) break; cur = up; }
  if (!inside(baseReal, fs.realpathSync(cur))) throw new Error('That path is outside your files.');
  return p;
}

function listDir(full) {
  return fs.readdirSync(full, { withFileTypes: true }).map((d) => {
    let size = 0, mtime = 0;
    try { const s = fs.statSync(path.join(full, d.name)); size = s.size; mtime = s.mtimeMs; } catch (_) {}
    return { name: d.name, type: d.isDirectory() ? 'dir' : 'file', size, mtime };
  }).sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
}

function zipTo(cwd, relList, outFile) {
  return new Promise((resolve, reject) => {
    const p = spawn('zip', ['-r', '-q', outFile, ...relList], { cwd });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (c) => (c === 0 ? resolve() : reject(new Error('zip failed: ' + err.trim()))));
  });
}

const safeName = (n) => (String(n).replace(/[^\w.\- ()]/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'file');
function uniqueName(dir, name) {
  let n = safeName(name), i = 0;
  const ext = path.extname(n), base = path.basename(n, ext);
  while (fs.existsSync(path.join(dir, n))) { i += 1; n = `${base}-${i}${ext}`; }
  return n;
}
const disp = (name) => `attachment; filename="${safeName(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`;
const INLINE = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

function mount(app, requireUser) {
  const upload = multer({
    storage: multer.diskStorage({
      destination: (req, file, cb) => { const d = path.join(userPaths(req.user.id).files, 'uploads'); fs.mkdirSync(d, { recursive: true }); cb(null, d); },
      filename: (req, file, cb) => cb(null, uniqueName(path.join(userPaths(req.user.id).files, 'uploads'), file.originalname))
    }),
    limits: { fileSize: MAX_UPLOAD, files: 10 }
  });

  app.post('/api/files/upload', requireUser, (req, res) => {
    upload.array('files', 10)(req, res, (err) => {
      if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'That file is larger than 25 MB.' : err.message });
      res.json({ files: (req.files || []).map((f) => ({ name: f.filename, path: 'uploads/' + f.filename, size: f.size, mime: f.mimetype })) });
    });
  });

  app.get('/api/files', requireUser, async (req, res) => {
    try {
      if (remote()) return res.json(await ag().list(req.user.id, req.query.path));
      const { files } = userPaths(req.user.id);
      const full = resolveInside(files, req.query.path);
      if (!fs.existsSync(full)) return res.json({ path: '', items: [] });
      if (!fs.statSync(full).isDirectory()) return res.status(400).json({ error: 'Not a folder.' });
      res.json({ path: path.relative(files, full), items: listDir(full) });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  app.get('/api/files/download', requireUser, async (req, res) => {
    try {
      const { files } = userPaths(req.user.id);
      const full = resolveInside(files, req.query.path);
      if (!fs.existsSync(full)) { if (remote()) return await ag().download(req.user.id, req.query.path, res); return res.status(404).json({ error: 'Not found.' }); }
      res.setHeader('Content-Security-Policy', 'sandbox');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const st = fs.statSync(full);
      if (st.isDirectory()) {
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', disp((path.basename(full) || 'files') + '.zip'));
        const p = spawn('zip', ['-r', '-q', '-', '.'], { cwd: full });
        p.stdout.pipe(res);
        res.on('close', () => p.kill());
        return;
      }
      const ext = path.extname(full).toLowerCase();
      if (req.query.inline && INLINE[ext]) { res.setHeader('Content-Type', INLINE[ext]); res.setHeader('Content-Disposition', 'inline'); }
      else { res.setHeader('Content-Type', 'application/octet-stream'); res.setHeader('Content-Disposition', disp(path.basename(full))); }
      res.setHeader('Content-Length', st.size);
      fs.createReadStream(full).pipe(res);
    } catch (e) { res.status(400).json({ error: e.message }); }
  });

  app.delete('/api/files', requireUser, (req, res) => {
    try {
      const { files } = userPaths(req.user.id);
      const full = resolveInside(files, req.query.path);
      if (remote() && !(/^(uploads|outputs)(\/|$)/.test(String(req.query.path).replace(/^\/+/, '')) && fs.existsSync(full))) return res.status(400).json({ error: 'Deleting sandbox files is not supported on this engine. Ask Agent 1 to remove them.' });
      if (full === fs.realpathSync(files)) return res.status(400).json({ error: 'Cannot delete the root folder.' });
      fs.rmSync(full, { recursive: true, force: true });
      res.json({ ok: true });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });
}

module.exports = { mount, userPaths, resolveInside, listDir, zipTo, uniqueName };
