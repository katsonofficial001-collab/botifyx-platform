(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var chat = $('#chat'), msgs = $('#messages'), input = $('#input'), sendBtn = $('#send'), atts = [];
  var convId = null, es = null, runId = null, running = false, stick = true, uploading = 0;
  var liveRoot = null, liveMd = null, statusEl = null, stepEls = {};

  function api(url, opt) {
    opt = opt || {};
    var o = { method: opt.method || 'GET', credentials: 'same-origin', headers: {} };
    if (opt.body && !(opt.body instanceof FormData)) { o.headers['content-type'] = 'application/json'; o.body = JSON.stringify(opt.body); }
    else if (opt.body) o.body = opt.body;
    return fetch(url, o).then(function (r) {
      if (r.status === 401) { location.href = '/login'; throw new Error('Please log in.'); }
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error(j.error || 'Request failed'); e.data = j; e.status = r.status; throw e; }
        return j;
      });
    });
  }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function toast(t) { var x = $('#toast'); x.textContent = t; x.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { x.hidden = true; }, 3500); }
  function size(n) { return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB'; }
  var FILE_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
  function isImg(n) { return /\.(png|jpe?g|gif|webp)$/i.test(n || ''); }
  function tile(a) {
    var t = el('div', 'tile' + (isImg(a.name) && a.path ? ' img' : ''));
    if (isImg(a.name) && a.path) { var im = el('img'); im.src = '/api/files/download?inline=1&path=' + encodeURIComponent(a.path); im.alt = a.name; t.appendChild(im); }
    else { var ic = el('div', 'ficon'); ic.innerHTML = FILE_SVG; t.appendChild(ic); var tx = el('div', 'ttxt'); tx.appendChild(el('b', '', a.name)); tx.appendChild(el('span', '', a.size ? size(a.size) : 'File')); t.appendChild(tx); }
    return t;
  }
  function scroll(force) { if (force || stick) chat.scrollTop = chat.scrollHeight; }
  chat.addEventListener('scroll', function () {
    stick = chat.scrollTop + chat.clientHeight >= chat.scrollHeight - 80;
    $('#down').hidden = stick;
  });
  $('#down').onclick = function () { stick = true; scroll(true); };

  function setTheme(t) {
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem('bx.theme', t); } catch (_) {}
  }
  function renderMd(text) {
    try {
      var html = marked.parse(text || '', { breaks: true });
      return DOMPurify.sanitize(html);
    } catch (_) { return (text || '').replace(/</g, '&lt;'); }
  }

  function showEmpty() {
    $('#empty').hidden = false;
    msgs.innerHTML = '';
    $('#title').textContent = 'New chat';
  }
  function hideEmpty() { $('#empty').hidden = true; }

  // ---------- conversation list ----------
  function loadConvs() {
    return api('/api/conversations').then(function (r) {
      var box = $('#convs'); box.innerHTML = '';
      (r.conversations || []).forEach(function (c) {
        var row = el('div', 'conv' + (c.id === convId ? ' on' : ''));
        var t = el('button', 't', c.title || 'Chat'); t.type = 'button';
        t.onclick = function () { loadConv(c.id); document.body.classList.remove('menu'); };
        var x = el('button', 'x', '×'); x.type = 'button'; x.title = 'Delete';
        x.onclick = function (e) {
          e.stopPropagation();
          if (!confirm('Delete this chat?')) return;
          api('/api/conversations/' + c.id, { method: 'DELETE' }).then(function () {
            if (convId === c.id) { convId = null; showEmpty(); stopStream(); }
            loadConvs();
          }).catch(function (err) { toast(err.message); });
        };
        row.appendChild(t); row.appendChild(x); box.appendChild(row);
      });
    }).catch(function () {});
  }

  function loadConv(id) {
    stopStream();
    api('/api/conversations/' + id).then(function (c) {
      convId = c.id;
      hideEmpty();
      msgs.innerHTML = '';
      $('#title').textContent = c.title || 'Chat';
      (c.messages || []).forEach(function (m) {
        if (m.role === 'user') addUser(m.text, m.blocks || []);
        else addAssistantStatic(m.text, m.blocks || []);
      });
      stick = true; scroll(true);
      loadConvs();
    }).catch(function (e) { toast(e.message); });
  }

  function newChat() {
    stopStream();
    convId = null;
    showEmpty();
    loadConvs();
    document.body.classList.remove('menu');
    input.focus();
  }

  // ---------- message rendering ----------
  function addUser(text, attachments) {
    hideEmpty();
    var row = el('div', 'msg user');
    var bubble = el('div', 'bubble');
    if (text) bubble.textContent = text;
    if (attachments && attachments.length) {
      var box = el('div', 'atts');
      attachments.forEach(function (a) { box.appendChild(tile(a)); });
      bubble.appendChild(box);
    }
    row.appendChild(bubble);
    msgs.appendChild(row);
    scroll();
  }

  function addAssistantStatic(text, blocks) {
    var row = el('div', 'msg assistant');
    if (text) {
      var md = el('div', 'md');
      md.innerHTML = renderMd(text);
      row.appendChild(md);
    }
    (blocks || []).forEach(function (b) {
      if (b.type === 'command' || b.type === 'tool') row.appendChild(makeStep(b, true));
      else if (b.type === 'file' || b.type === 'download') row.appendChild(makeFileCard(b));
      else if (b.type === 'error') { var e = el('div', 'err-card', b.message || 'Error'); row.appendChild(e); }
      else if (b.type === 'text' && b.text) {
        var md2 = el('div', 'md'); md2.innerHTML = renderMd(b.text); row.appendChild(md2);
      }
    });
    msgs.appendChild(row);
  }

  function makeStep(b, closed) {
    var step = el('div', 'step' + (b.ok === false ? ' err' : b.ok ? ' ok' : ''));
    if (!closed && b.running) step.classList.add('running', 'open');
    var head = el('div', 'step-head');
    var badge = el('span', 'step-badge', b.ok === false ? '!' : b.ok ? '✓' : '›');
    var title = el('span', 'step-title', b.title || b.command || b.name || 'Command');
    var meta = el('span', 'step-meta', b.exit_code != null ? 'exit ' + b.exit_code : (b.running ? 'running' : ''));
    head.appendChild(badge); head.appendChild(title); head.appendChild(meta);
    head.onclick = function () { step.classList.toggle('open'); };
    step.appendChild(head);
    var body = el('div', 'step-body');
    if (b.command || b.code) body.appendChild(el('pre', 'step-cmd', b.command || b.code));
    if (b.output) body.appendChild(el('pre', 'step-out', b.output));
    step.appendChild(body);
    return step;
  }

  function makeFileCard(b) {
    var a = el('a', 'file-card');
    a.href = b.url || ('/api/files/download?path=' + encodeURIComponent(b.path || ''));
    a.setAttribute('download', b.name || 'download');
    var ic = el('div', 'ficon'); ic.innerHTML = FILE_SVG; a.appendChild(ic);
    var tx = el('div', 'ttxt');
    tx.appendChild(el('b', '', b.name || 'Download'));
    tx.appendChild(el('span', '', b.size ? size(b.size) : 'Ready'));
    a.appendChild(tx);
    a.appendChild(el('span', 'dl', 'Download'));
    return a;
  }

  // ---------- live run ----------
  function beginLive() {
    hideEmpty();
    liveRoot = el('div', 'msg assistant');
    statusEl = el('div', 'status-bar');
    statusEl.appendChild(el('span', 'pulse'));
    statusEl.appendChild(el('span', '', 'Working in Google sandbox…'));
    liveRoot.appendChild(statusEl);
    liveMd = el('div', 'md caret');
    liveRoot.appendChild(liveMd);
    msgs.appendChild(liveRoot);
    stepEls = {};
    stick = true; scroll(true);
  }

  function setStatus(text) {
    if (!statusEl) return;
    var span = statusEl.querySelector('span:last-child');
    if (span) span.textContent = text || 'Working…';
  }

  function endLive() {
    if (statusEl) statusEl.classList.add('done');
    if (liveMd) liveMd.classList.remove('caret');
    running = false; runId = null;
    sendBtn.disabled = false;
    updateSendIcon();
  }

  function ensureStep(id, info) {
    if (stepEls[id]) return stepEls[id];
    var b = {
      id: id,
      title: info.title || info.command || info.name || 'Step',
      command: info.command || info.code || '',
      output: info.output || '',
      running: true
    };
    var node = makeStep(b, false);
    stepEls[id] = { node: node, data: b };
    // Insert before the trailing text if needed — append to live root
    liveRoot.appendChild(node);
    scroll();
    return stepEls[id];
  }

  function onEvent(ev) {
    if (!ev || !ev.type) return;
    if (ev.type === 'status') setStatus(ev.text);
    else if (ev.type === 'text') {
      if (!liveMd) return;
      var cur = liveMd.getAttribute('data-raw') || '';
      cur += (ev.delta || '');
      liveMd.setAttribute('data-raw', cur);
      liveMd.innerHTML = renderMd(cur);
      scroll();
    } else if (ev.type === 'block') {
      var b = ev.block || {};
      if (b.type === 'command' || b.type === 'tool') {
        var s = ensureStep(b.id || ('x' + Math.random()), b);
        s.data = Object.assign(s.data, b, { running: true });
        refreshStep(s);
      } else if (b.type === 'note') {
        setStatus(b.label || 'Working…');
      } else if (b.type === 'file' || b.type === 'download') {
        liveRoot.appendChild(makeFileCard(b));
        scroll();
      } else if (b.type === 'error') {
        liveRoot.appendChild(el('div', 'err-card', b.message || 'Error'));
        scroll();
      }
    } else if (ev.type === 'block_patch' || ev.type === 'output' || ev.type === 'block_end') {
      var st = stepEls[ev.id];
      if (!st) return;
      if (ev.type === 'output') st.data.output = (st.data.output || '') + (ev.chunk || '');
      if (ev.patch) Object.assign(st.data, ev.patch);
      if (ev.type === 'block_end' || (ev.type === 'block_patch' && ev.patch && ev.patch.status === 'done')) {
        st.data.running = false;
        if (ev.patch && ev.patch.ok != null) st.data.ok = ev.patch.ok;
        else if (st.data.exit_code != null) st.data.ok = st.data.exit_code === 0;
        else st.data.ok = true;
      }
      refreshStep(st);
      scroll();
    } else if (ev.type === 'error') {
      liveRoot.appendChild(el('div', 'err-card', ev.message || 'Error'));
      scroll();
    } else if (ev.type === 'stopped') {
      setStatus('Stopped');
    } else if (ev.type === 'done') {
      endLive();
      loadConvs();
    }
  }

  function refreshStep(st) {
    var d = st.data, node = st.node;
    node.className = 'step' + (d.running ? ' running open' : '') + (d.ok === false ? ' err' : d.ok ? ' ok' : '');
    node.querySelector('.step-badge').textContent = d.ok === false ? '!' : d.ok ? '✓' : (d.running ? '…' : '›');
    node.querySelector('.step-title').textContent = d.title || d.command || d.name || 'Step';
    node.querySelector('.step-meta').textContent = d.exit_code != null ? 'exit ' + d.exit_code : (d.running ? 'running' : '');
    var body = node.querySelector('.step-body');
    body.innerHTML = '';
    if (d.command || d.code) body.appendChild(el('pre', 'step-cmd', d.command || d.code));
    if (d.output) body.appendChild(el('pre', 'step-out', d.output));
  }

  function stopStream() {
    if (es) { try { es.close(); } catch (_) {} es = null; }
    if (runId && running) {
      api('/api/runs/' + runId + '/stop', { method: 'POST', body: {} }).catch(function () {});
    }
    running = false; runId = null;
    sendBtn.disabled = false;
    updateSendIcon();
    if (liveMd) liveMd.classList.remove('caret');
  }

  function listen(id) {
    if (es) { try { es.close(); } catch (_) {} }
    es = new EventSource('/api/runs/' + id + '/events');
    es.onmessage = function (e) {
      try { onEvent(JSON.parse(e.data)); } catch (_) {}
    };
    es.onerror = function () {
      // EventSource retries; if run is done the server closes
      if (!running) { try { es.close(); } catch (_) {} }
    };
  }

  function updateSendIcon() {
    sendBtn.innerHTML = running ? '■' : '↑';
    sendBtn.setAttribute('aria-label', running ? 'Stop' : 'Send');
  }

  function send() {
    if (running) { stopStream(); return; }
    var text = input.value.trim();
    if (!text && !atts.length) return;
    if (uploading) return toast('Wait for uploads to finish');
    sendBtn.disabled = true;
    var payload = { message: text, conversationId: convId, attachments: atts.slice() };
    addUser(text, atts.slice());
    input.value = '';
    autoSize();
    atts = [];
    renderAtts();
    beginLive();
    running = true;
    updateSendIcon();
    api('/api/chat', { method: 'POST', body: payload }).then(function (r) {
      convId = r.conversationId;
      runId = r.runId;
      $('#title').textContent = r.title || 'Chat';
      loadConvs();
      listen(r.runId);
    }).catch(function (e) {
      liveRoot.appendChild(el('div', 'err-card', e.message));
      endLive();
    });
  }

  // ---------- attachments ----------
  function renderAtts() {
    var box = $('#atts'); box.innerHTML = '';
    atts.forEach(function (a, i) {
      var t = tile(a);
      var x = el('button', 'icon', '×'); x.type = 'button'; x.style.marginLeft = '4px';
      x.onclick = function () { atts.splice(i, 1); renderAtts(); };
      t.appendChild(x); box.appendChild(t);
    });
  }
  function uploadFiles(files) {
    Array.prototype.forEach.call(files, function (f) {
      uploading++;
      var fd = new FormData(); fd.append('file', f);
      api('/api/files/upload', { method: 'POST', body: fd }).then(function (r) {
        atts.push({ name: r.name || f.name, path: r.path, size: r.size || f.size });
        renderAtts();
      }).catch(function (e) { toast(e.message); }).then(function () { uploading--; });
    });
  }
  $('#plus').onclick = function (e) {
    e.stopPropagation();
    var m = $('#plus-menu'); m.hidden = !m.hidden;
  };
  document.addEventListener('click', function () { $('#plus-menu').hidden = true; });
  $('#plus-menu').onclick = function (e) { e.stopPropagation(); };
  Array.prototype.forEach.call(document.querySelectorAll('#plus-menu [data-pick]'), function (btn) {
    btn.onclick = function () {
      $('#plus-menu').hidden = true;
      var id = btn.getAttribute('data-pick');
      if (id === 'file') $('#in-file').click();
      if (id === 'photo') $('#in-photo').click();
      if (id === 'camera') $('#in-camera').click();
    };
  });
  ['in-file', 'in-photo', 'in-camera'].forEach(function (id) {
    $('#' + id).onchange = function () { if (this.files) uploadFiles(this.files); this.value = ''; };
  });

  // ---------- composer ----------
  function autoSize() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 180) + 'px';
  }
  input.addEventListener('input', autoSize);
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  });
  sendBtn.onclick = send;

  Array.prototype.forEach.call(document.querySelectorAll('.chip'), function (c) {
    c.onclick = function () { input.value = c.textContent; autoSize(); input.focus(); };
  });

  // ---------- sheets ----------
  function openSheet(title) {
    $('#modal').hidden = false;
    $('#sheet-title').textContent = title;
    var body = $('#sheet-body'); body.innerHTML = '';
    return body;
  }
  $('#sheet-x').onclick = function () { $('#modal').hidden = true; };
  $('#modal').onclick = function (e) { if (e.target === $('#modal')) $('#modal').hidden = true; };

  $('#open-files').onclick = function () {
    document.body.classList.remove('menu');
    var body = openSheet('Files');
    body.appendChild(el('p', 'muted', 'Sandbox files live in Google\'s environment. Local uploads appear here and are synced when you chat.'));
    api('/api/files?path=').then(function (r) {
      var list = el('div');
      (r.entries || r || []).forEach(function (f) {
        var row = el('div', 'setrow');
        row.appendChild(el('b', '', f.name + (f.type === 'dir' ? '/' : '')));
        if (f.type !== 'dir') {
          var a = el('a', 'btn', 'Download');
          a.href = '/api/files/download?path=' + encodeURIComponent(f.name);
          row.appendChild(a);
        }
        list.appendChild(row);
      });
      if (!list.childNodes.length) list.appendChild(el('p', 'muted', 'No files yet.'));
      body.appendChild(list);
    }).catch(function (e) { body.appendChild(el('p', '', e.message)); });
  };

  $('#open-settings').onclick = function () {
    document.body.classList.remove('menu');
    var body = openSheet('Settings');
    api('/api/me').then(function (me) {
      var trow = el('div', 'setrow'), tl = el('div');
      tl.appendChild(el('b', '', 'Theme'));
      tl.appendChild(el('p', '', 'Choose light or dark.'));
      var seg = el('div', 'seg'), curT = me.theme || 'light';
      ['dark', 'light'].forEach(function (t) {
        var b = el('button', curT === t ? 'on' : '', t === 'dark' ? 'Dark' : 'Light'); b.type = 'button';
        b.onclick = function () {
          setTheme(t);
          Array.prototype.forEach.call(seg.children, function (x) { x.classList.toggle('on', x === b); });
          api('/api/me/settings', { method: 'PATCH', body: { theme: t } }).catch(function () {});
        };
        seg.appendChild(b);
      });
      trow.appendChild(tl); trow.appendChild(seg); body.appendChild(trow);
      body.appendChild(el('p', 'muted', 'Agent runs in Google\'s Antigravity sandbox. Commands execute automatically there.'));
      body.appendChild(el('p', 'muted', 'Signed in as ' + me.email));
      var out = el('a', 'btn', 'Log out'); out.href = '/logout'; body.appendChild(out);
    });
  };

  $('#new').onclick = newChat;
  $('#menu').onclick = function () { document.body.classList.toggle('menu'); };
  $('#scrim').onclick = function () { document.body.classList.remove('menu'); };

  loadConvs();
  showEmpty();
  api('/api/conversations').then(function (r) { if (r.activeConvId) loadConv(r.activeConvId); }).catch(function () {});
})();
