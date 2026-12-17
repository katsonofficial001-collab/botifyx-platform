(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var chat = $('#chat'), msgs = $('#messages'), input = $('#input'), sendBtn = $('#send'), atts = [];
  var convId = null, es = null, runId = null, running = false, ctx = null, stick = true, yolo = true, uploading = 0;

  // ---------- helpers ----------
  function api(url, opt) {
    opt = opt || {};
    var o = { method: opt.method || 'GET', credentials: 'same-origin', headers: {} };
    if (opt.body && !(opt.body instanceof FormData)) { o.headers['content-type'] = 'application/json'; o.body = JSON.stringify(opt.body); }
    else if (opt.body) o.body = opt.body;
    return fetch(url, o).then(function (r) {
      if (r.status === 401) { location.href = '/login'; throw new Error('Please log in.'); }
      return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) { var e = new Error(j.error || 'Request failed'); e.data = j; e.status = r.status; throw e; } return j; });
    });
  }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function toast(t) { var x = $('#toast'); x.textContent = t; x.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { x.hidden = true; }, 3500); }
  function size(n) { return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB'; }
  function scroll(force) { if (force || stick) chat.scrollTop = chat.scrollHeight; }
  chat.addEventListener('scroll', function () { stick = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 90; $('#down').hidden = stick; });
  $('#down').addEventListener('click', function () { stick = true; scroll(true); });

  if (window.DOMPurify) DOMPurify.addHook('afterSanitizeAttributes', function (n) { if (n.tagName === 'A') { n.setAttribute('target', '_blank'); n.setAttribute('rel', 'noopener noreferrer'); } });
  function renderMd(node, raw) {
    node.innerHTML = DOMPurify.sanitize(marked.parse(raw, { gfm: true, breaks: true }));
    node.querySelectorAll('pre').forEach(function (pre) {
      if (pre.querySelector('.copy')) return;
      var b = el('button', 'copy', 'Copy'); b.type = 'button';
      b.onclick = function () { var c = pre.querySelector('code'); navigator.clipboard && navigator.clipboard.writeText((c || pre).textContent).then(function () { b.textContent = 'Copied'; setTimeout(function () { b.textContent = 'Copy'; }, 1500); }); };
      pre.appendChild(b);
    });
  }

  // ---------- assistant message builder ----------
  function newAssistant() {
    var root = el('div', 'm assistant');
    msgs.appendChild(root);
    return { root: root, cur: null, raw: '', raf: 0, cards: {}, typing: null };
  }
  function typing(c, on) {
    if (on && !c.typing) { c.typing = el('div', 'typing'); c.typing.innerHTML = '<i></i><i></i><i></i>'; }
    if (on) c.root.appendChild(c.typing); else if (c.typing && c.typing.parentNode) c.typing.remove();
  }
  function addText(c, d) {
    if (!c.cur) { c.cur = el('div', 'md'); c.raw = ''; c.root.appendChild(c.cur); }
    c.raw += d;
    if (!c.raf) c.raf = requestAnimationFrame(function () { c.raf = 0; renderMd(c.cur, c.raw); scroll(); });
  }
  function cmdStatus(d, b) {
    var lbl = d.querySelector('.lbl'), cls = 'tool';
    if (b.status === 'running') { lbl.textContent = 'Running command'; cls += ' running'; }
    else if (b.status === 'waiting') { lbl.textContent = 'Waiting for your approval'; cls += ' wait'; }
    else if (b.status === 'denied') { lbl.textContent = 'Command denied'; cls += ' bad'; }
    else if (b.status === 'stopped') { lbl.textContent = 'Stopped'; cls += ' bad'; }
    else if (b.timedOut) { lbl.textContent = 'Timed out'; cls += ' bad'; }
    else if (b.exitCode && b.exitCode !== 0) { lbl.textContent = 'Failed (exit ' + b.exitCode + ')'; cls += ' bad'; }
    else lbl.textContent = 'Ran command';
    d.className = cls;
  }
  function addBlock(c, b) {
    c.cur = null;
    var node;
    if (b.type === 'command') {
      node = el('details', 'tool');
      node.innerHTML = '<summary><span class="st"></span><span class="lbl"></span><code></code></summary><pre></pre>';
      node.querySelector('code').textContent = b.command;
      node.querySelector('pre').textContent = b.output || '';
      cmdStatus(node, b);
      c.cards[b.id] = node;
    } else if (b.type === 'note') {
      node = el('div', 'note'); node.innerHTML = '<span class="st" style="width:9px;height:9px;border-radius:50%;background:var(--ok);display:inline-block"></span>'; node.appendChild(el('span', '', b.label));
    } else if (b.type === 'file') {
      node = el('div', 'filecard'); node.appendChild(el('b', '', b.name)); node.appendChild(el('span', '', size(b.size || 0)));
      var a = el('a', 'btn primary', 'Download'); a.href = '/api/files/download?path=' + encodeURIComponent(b.path); a.style.minHeight = '36px'; node.appendChild(a);
    } else if (b.type === 'error') { node = el('div', 'errbox', b.message); }
    else if (b.type === 'text') { addText(c, b.text); c.cur = null; return; }
    if (node) { c.root.appendChild(node); }
    if (c.typing) typing(c, true);
    scroll();
  }
  function handle(ev) {
    var c = ctx; if (!c) return;
    if (ev.type === 'text') { addText(c, ev.delta); if (c.typing) typing(c, true); }
    else if (ev.type === 'block') addBlock(c, ev.block);
    else if (ev.type === 'output') { var d = c.cards[ev.id]; if (d) { var p = d.querySelector('pre'); p.textContent += ev.chunk; p.scrollTop = p.scrollHeight; scroll(); } }
    else if (ev.type === 'block_end') { var d2 = c.cards[ev.id]; if (d2) { var b = Object.assign({ status: 'done' }, ev.patch); cmdStatus(d2, b); d2.querySelector('.appr') && d2.querySelector('.appr').remove(); } }
    else if (ev.type === 'approval') approval(c, ev);
    else if (ev.type === 'approval_done') { var d3 = c.cards[ev.id]; if (d3) { var ap = d3.querySelector('.appr'); if (ap) ap.remove(); if (ev.allow) cmdStatus(d3, { status: 'running' }); } }
    else if (ev.type === 'stopped') { c.cur = null; c.root.appendChild(el('div', 'stoppedtag', 'Stopped.')); }
    else if (ev.type === 'error') { c.cur = null; c.root.appendChild(el('div', 'errbox', ev.message)); }
    else if (ev.type === 'done') finish();
  }
  function approval(c, ev) {
    var d = c.cards[ev.id]; if (!d) return;
    cmdStatus(d, { status: 'waiting' }); d.open = true;
    var row = el('div', 'appr');
    var ok = el('button', 'btn primary', 'Allow'), no = el('button', 'btn', 'Deny');
    ok.onclick = function () { decide(ev.id, true); }; no.onclick = function () { decide(ev.id, false); };
    row.appendChild(ok); row.appendChild(no); d.appendChild(row); scroll();
  }
  function decide(id, allow) { api('/api/runs/' + runId + '/approve', { method: 'POST', body: { toolId: id, allow: allow } }).catch(function () {}); }

  // ---------- streaming ----------
  function setRunning(on) {
    running = on;
    sendBtn.classList.toggle('stop', on);
    sendBtn.innerHTML = on ? '&#9632;' : '&#8593;';
    sendBtn.setAttribute('aria-label', on ? 'Stop' : 'Send');
  }
  function startStream(id) {
    runId = id; setRunning(true);
    ctx = newAssistant(); typing(ctx, true);
    if (es) es.close();
    es = new EventSource('/api/runs/' + id + '/events?after=-1');
    es.onmessage = function (e) { try { handle(JSON.parse(e.data)); } catch (_) {} };
    es.onerror = function () { if (es && es.readyState === 2 && running) { finish(); loadConv(convId, true); } };
  }
  function finish() {
    if (es) { es.close(); es = null; }
    if (ctx) { if (ctx.raf) { cancelAnimationFrame(ctx.raf); ctx.raf = 0; if (ctx.cur) renderMd(ctx.cur, ctx.raw); } typing(ctx, false); }
    setRunning(false); runId = null; ctx = null; loadConvs();
  }

  // ---------- conversations ----------
  function showEmpty() { $('#empty').style.display = msgs.children.length ? 'none' : ''; }
  function renderUser(m) {
    var w = el('div', 'm user');
    (m.blocks || []).filter(function (b) { return b.type === 'attachment'; }).forEach(function (a) { var c = el('div', 'attchip'); c.appendChild(el('span', '', a.name)); w.appendChild(c); });
    if (m.text) w.appendChild(el('div', 'bubble', m.text));
    msgs.appendChild(w);
  }
  function renderAssistant(m) {
    var c = newAssistant();
    (m.blocks || []).forEach(function (b) { if (b.type === 'text') { c.cur = null; addText(c, b.text); } else addBlock(c, b); });
    if (c.raf) { cancelAnimationFrame(c.raf); c.raf = 0; if (c.cur) renderMd(c.cur, c.raw); }
  }
  function loadConv(id, keepScroll) {
    return api('/api/conversations/' + id).then(function (c) {
      convId = c.id; msgs.innerHTML = ''; $('#title').textContent = c.title;
      c.messages.forEach(function (m) { m.role === 'user' ? renderUser(m) : renderAssistant(m); });
      showEmpty(); stick = true; scroll(true);
      if (c.activeRunId && !running) startStream(c.activeRunId);
      loadConvs(); document.body.classList.remove('menu');
    }).catch(function (e) { toast(e.message); });
  }
  function loadConvs() {
    api('/api/conversations').then(function (r) {
      var box = $('#convs'); box.innerHTML = '';
      r.conversations.forEach(function (c) {
        var row = el('div', 'conv' + (c.id === convId ? ' on' : ''));
        var t = el('button', 't', c.title); t.onclick = function () { if (!running || c.id !== convId) { if (es) { es.close(); es = null; } setRunning(false); ctx = null; loadConv(c.id); } };
        var x = el('button', 'x', '\u00d7'); x.setAttribute('aria-label', 'Delete conversation');
        x.onclick = function () { if (!confirm('Delete this conversation?')) return; api('/api/conversations/' + c.id, { method: 'DELETE' }).then(function () { if (c.id === convId) newChat(); else loadConvs(); }); };
        row.appendChild(t); row.appendChild(x); box.appendChild(row);
      });
    }).catch(function () {});
  }
  function newChat() {
    if (es) { es.close(); es = null; } setRunning(false); ctx = null; convId = null; msgs.innerHTML = ''; $('#title').textContent = 'New chat';
    showEmpty(); loadConvs(); document.body.classList.remove('menu'); input.focus();
  }

  // ---------- sending ----------
  function send() {
    if (running) { if (runId) api('/api/runs/' + runId + '/stop', { method: 'POST' }).catch(function () {}); return; }
    if (uploading) return toast('Wait for the upload to finish.');
    var text = input.value.trim();
    if (!text && !atts.length) return;
    sendBtn.disabled = true;
    api('/api/chat', { method: 'POST', body: { conversationId: convId, message: text, attachments: atts.map(function (a) { return a.path; }) } }).then(function (r) {
      convId = r.conversationId; if (r.title) $('#title').textContent = r.title;
      renderUser({ text: text, blocks: atts.map(function (a) { return { type: 'attachment', name: a.name }; }) });
      input.value = ''; autosize(); atts = []; renderAtts(); showEmpty(); stick = true; scroll(true);
      startStream(r.runId); loadConvs();
    }).catch(function (e) {
      toast(e.message);
      if (e.status === 409 && e.data && e.data.runId) { convId = e.data.conversationId; loadConv(convId); }
    }).then(function () { sendBtn.disabled = false; });
  }
  sendBtn.addEventListener('click', send);
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && window.matchMedia('(pointer:fine)').matches) { e.preventDefault(); if (!running) send(); }
  });
  function autosize() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 180) + 'px'; }
  input.addEventListener('input', autosize);
  document.querySelectorAll('.chip').forEach(function (c) { c.onclick = function () { input.value = c.textContent; autosize(); input.focus(); }; });

  // ---------- attachments ----------
  function renderAtts() {
    var box = $('#atts'); box.innerHTML = '';
    atts.forEach(function (a, i) {
      var c = el('div', 'attchip'); c.appendChild(el('span', '', a.name));
      var x = el('button', 'rm', '\u00d7'); x.type = 'button'; x.setAttribute('aria-label', 'Remove ' + a.name); x.onclick = function () { atts.splice(i, 1); renderAtts(); };
      c.appendChild(x); box.appendChild(c);
    });
    if (uploading) box.appendChild(el('div', 'attchip', 'Uploading\u2026'));
  }
  function upload(list) {
    if (!list || !list.length) return;
    var fd = new FormData(); Array.prototype.forEach.call(list, function (f) { fd.append('files', f); });
    uploading++; renderAtts();
    api('/api/files/upload', { method: 'POST', body: fd }).then(function (r) { atts = atts.concat(r.files); toast('Saved to your files'); })
      .catch(function (e) { toast(e.message); }).then(function () { uploading--; renderAtts(); });
  }
  var menu = $('#plus-menu');
  $('#plus').addEventListener('click', function (e) { e.stopPropagation(); menu.hidden = !menu.hidden; });
  document.addEventListener('click', function () { menu.hidden = true; });
  menu.addEventListener('click', function (e) { var k = e.target.getAttribute('data-pick'); if (k) { $('#in-' + k).click(); } });
  ['file', 'photo', 'camera'].forEach(function (k) { var i = $('#in-' + k); i.addEventListener('change', function () { upload(i.files); i.value = ''; }); });

  // ---------- modals ----------
  var modal = $('#modal');
  function openSheet(title) { $('#sheet-title').textContent = title; $('#sheet-body').innerHTML = ''; modal.hidden = false; document.body.classList.remove('menu'); return $('#sheet-body'); }
  $('#sheet-x').onclick = function () { modal.hidden = true; };
  modal.addEventListener('click', function (e) { if (e.target === modal) modal.hidden = true; });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') modal.hidden = true; });

  function openFiles(p) {
    var body = openSheet('Your files');
    api('/api/files?path=' + encodeURIComponent(p || '')).then(function (r) {
      var cr = el('div', 'crumbs'), acc = '';
      var root = el('button', '', 'Files'); root.onclick = function () { openFiles(''); }; cr.appendChild(root);
      (r.path ? r.path.split('/') : []).forEach(function (seg) { acc += (acc ? '/' : '') + seg; var p2 = acc; cr.appendChild(el('span', '', '/')); var b = el('button', '', seg); b.onclick = function () { openFiles(p2); }; cr.appendChild(b); });
      body.appendChild(cr);
      if (!r.items.length) body.appendChild(el('p', 'muted', 'Nothing here yet. Files you upload or Agent 1 creates will show up here.'));
      r.items.forEach(function (it) {
        var full = (r.path ? r.path + '/' : '') + it.name;
        var row = el('div', 'frow');
        var n = el('button', 'n', (it.type === 'dir' ? '\uD83D\uDCC1 ' : '') + it.name);
        if (it.type === 'dir') n.onclick = function () { openFiles(full); }; else n.onclick = function () { location.href = '/api/files/download?path=' + encodeURIComponent(full); };
        row.appendChild(n);
        if (it.type === 'file') row.appendChild(el('span', 's', size(it.size)));
        var dl = el('a', '', it.type === 'dir' ? 'Zip' : 'Download'); dl.href = '/api/files/download?path=' + encodeURIComponent(full); row.appendChild(dl);
        var rm = el('button', 'sm', 'Delete'); rm.onclick = function () { if (confirm('Delete ' + it.name + '?')) api('/api/files?path=' + encodeURIComponent(full), { method: 'DELETE' }).then(function () { openFiles(r.path); }).catch(function (e) { toast(e.message); }); };
        row.appendChild(rm); body.appendChild(row);
      });
    }).catch(function (e) { body.appendChild(el('p', 'errbox', e.message)); });
  }
  $('#open-files').onclick = function () { openFiles(''); };

  $('#open-settings').onclick = function () {
    var body = openSheet('Settings');
    api('/api/me').then(function (me) {
      yolo = me.yolo;
      var row = el('div', 'setrow');
      var left = el('div'); left.appendChild(el('b', '', 'Auto-run commands')); left.appendChild(el('p', '', 'On: Agent 1 runs commands without asking. Off: you approve each command first.'));
      var sw = el('label', 'switch'); var cb = el('input'); cb.type = 'checkbox'; cb.checked = yolo; cb.setAttribute('aria-label', 'Auto-run commands'); sw.appendChild(cb); sw.appendChild(el('i'));
      cb.onchange = function () { api('/api/me/settings', { method: 'PATCH', body: { yolo: cb.checked } }).then(function (r) { yolo = r.yolo; toast(r.yolo ? 'Auto-run is on' : 'Auto-run is off: you will approve commands'); }).catch(function (e) { cb.checked = !cb.checked; toast(e.message); }); };
      row.appendChild(left); row.appendChild(sw); body.appendChild(row);
      body.appendChild(el('p', 'muted', 'Signed in as ' + me.email));
      var out = el('a', 'btn', 'Log out'); out.href = '/logout'; body.appendChild(out);
    });
  };

  // ---------- chrome ----------
  $('#new').onclick = newChat;
  $('#menu').onclick = function () { document.body.classList.toggle('menu'); };
  $('#scrim').onclick = function () { document.body.classList.remove('menu'); };

  loadConvs(); showEmpty();
  api('/api/conversations').then(function (r) { if (r.activeConvId) loadConv(r.activeConvId); }).catch(function () {});
})();
