'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
const { attachUser, requireUser, mount: mountAuth } = require('./auth');
const files = require('./files');
const chat = require('./chat');
const admin = require('./admin');
const terminal = require('./terminal');
const pages = require('./pages');

const PORT = parseInt(process.env.PORT, 10) || 3000;
const ROOT = path.join(__dirname, '..');
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.get('/health', (req, res) => res.type('text').send('ok'));
app.use(express.json({ limit: '2mb' }));
app.use(attachUser);

const nm = (...p) => path.join(ROOT, 'node_modules', ...p);
const vendor = {
  'xterm.js': nm('@xterm', 'xterm', 'lib', 'xterm.js'),
  'xterm.css': nm('@xterm', 'xterm', 'css', 'xterm.css'),
  'addon-fit.js': nm('@xterm', 'addon-fit', 'lib', 'addon-fit.js'),
  'addon-web-links.js': nm('@xterm', 'addon-web-links', 'lib', 'addon-web-links.js'),
  'marked.js': nm('marked', 'lib', 'marked.umd.js'),
  'purify.js': nm('dompurify', 'dist', 'purify.min.js')
};
app.get('/vendor/:f', (req, res) => (vendor[req.params.f] ? res.sendFile(vendor[req.params.f]) : res.status(404).end()));

// public pages
const page = (fn) => (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.type('html').send(fn()); };
app.get('/', (req, res) => (req.user && req.query.landing === undefined ? res.redirect('/app') : page(pages.landing)(req, res)));
app.get('/login', (req, res) => (req.user ? res.redirect('/app') : page(pages.login)(req, res)));
app.get('/signup', (req, res) => (req.user ? res.redirect('/app') : page(pages.signup)(req, res)));
for (const k of ['docs', 'terms', 'privacy', 'billing', 'refunds']) app.get('/' + k, page(pages[k]));

mountAuth(app);
admin.mount(app);
files.mount(app, requireUser);
chat.mount(app, requireUser);

const view = (f) => (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.sendFile(path.join(ROOT, 'views', f)); };
app.get('/app', requireUser, view('app.html'));
app.get('/terminal', requireUser, view('terminal.html'));
app.get('/admin', view('admin.html'));

app.use(express.static(path.join(ROOT, 'public'), { index: false, maxAge: '1h' }));
app.use((req, res) => (req.originalUrl.startsWith('/api/') ? res.status(404).json({ error: 'Not found.' }) : res.status(404).type('html').send(pages.notFound())));
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Server error.' }); });

const server = http.createServer(app);
const killTerminals = terminal.attach(server);
const shutdown = () => { killTerminals(); process.exit(0); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
server.listen(PORT, '0.0.0.0', () => console.log('Botifyx listening on :' + PORT));
