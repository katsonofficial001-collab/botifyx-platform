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
            if (convId === c.id) { convId = null; detach(); showEmpty(); }
            loadConvs();
          }).catch(function (err) { toast(err.message); });
        };
        row.appendChild(t); row.appendChild(x); box.appendChild(row);
      });
    }).catch(function () {});
  }

  function loadConv(id) {
    detach();
    var mine = gen;
    api('/api/conversations/' + id).then(function (c) {
      if (mine !== gen) return;
      convId = c.id;
      hideEmpty();
      msgs.innerHTML = '';
      $('#title').textContent = c.title || 'Chat';
      (c.messages || []).forEach(function (m) {
        if (m.role === 'user') addUser(m.text, m.blocks || []);
        else addAssistantStatic(m.text, m.blocks || []);
      });
      if (c.activeRunId) { beginLive(); listen(c.activeRunId); }
      stick = true; scroll(true);
      loadConvs();
    }).catch(function (e) { toast(e.message); });
  }

  function newChat() {
    detach();
    convId = null;
    showEmpty();
    loadConvs();
    document.body.classList.remove('menu');
    input.focus();
  }

  // ---------- message rendering ----------
  function addUser(text, attachments) {
    hideEmpty();
    var row = el('div', 'msg user'), bubble = el('div', 'bubble');
    if (text) bubble.textContent = text;
    if (attachments && attachments.length) {
      var box = el('div', 'atts');
      attachments.forEach(function (a) { box.appendChild(tile(a)); });
      bubble.appendChild(box);
    }
    row.appendChild(bubble); msgs.appendChild(row); scroll();
  }

  function mdNode(text) {
    var md = el('div', 'md');
    md.innerHTML = renderMd(text);
    addCopy(md);
    return md;
  }
  function copyBtn(get) {
    var b = el('button', 'copy', 'Copy'); b.type = 'button';
    b.onclick = function (e) {
      e.stopPropagation();
      navigator.clipboard.writeText(get()).then(function () { b.textContent = 'Copied'; setTimeout(function () { b.textContent = 'Copy'; }, 1500); }, function () { toast('Could not copy'); });
    };
    return b;
  }
  function addCopy(root) {
    Array.prototype.forEach.call(root.querySelectorAll('pre'), function (pre) {
      var code = pre.textContent, wrap = el('div', 'codewrap');
      pre.parentNode.insertBefore(wrap, pre); wrap.appendChild(pre);
      wrap.appendChild(copyBtn(function () { return code; }));
    });
  }

  function makeStep(data) {
    var node = el('div', 'item step'), head = el('button', 'step-head'); head.type = 'button';
    var title = el('code', 'step-title'), meta = el('span', 'step-meta'), chev = el('span', 'chev');
    head.appendChild(title); head.appendChild(meta); head.appendChild(chev);
    var body = el('div', 'step-body'), cmdBox = el('div', 'codewrap'), cmd = el('pre', 'step-cmd'), out = el('pre', 'step-out');
    var st = { node: node, data: data, touched: false };
    cmdBox.appendChild(cmd); cmdBox.appendChild(copyBtn(function () { return cmd.textContent; }));
    body.appendChild(cmdBox); body.appendChild(out);
    node.appendChild(head); node.appendChild(body);
    head.onclick = function () { st.touched = true; setOpen(st, !node.classList.contains('open')); };
    st.head = head; st.title = title; st.meta = meta; st.cmd = cmd; st.out = out;
    refreshStep(st);
    return st;
  }
  function setOpen(st, open) { st.node.classList.toggle('open', open); st.head.setAttribute('aria-expanded', open); }
  function refreshStep(st) {
    var d = st.data, run = d.status === 'running';
    var code = d.exitCode != null ? d.exitCode : d.exit_code;
    var bad = d.ok === false || (code != null && code !== 0);
    st.node.classList.toggle('running', run);
    st.node.classList.toggle('err', bad);
    st.node.classList.toggle('ok', !run && !bad && d.status !== 'stopped');
    var cmd = d.command || d.code || d.name || 'Command';
    st.title.textContent = cmd.split('\n')[0];
    st.cmd.textContent = cmd;
    st.meta.textContent = run ? 'Running' : d.status === 'stopped' ? 'Stopped' : bad && code != null ? 'Failed, exit ' + code : bad ? 'Failed' : 'Done';
    st.out.hidden = !d.output;
    if (st.out.textContent !== (d.output || '')) { st.out.textContent = d.output || ''; st.out.scrollTop = st.out.scrollHeight; }
    if (!st.touched) setOpen(st, run || bad);
  }

  function makeBlock(b) {
    if (b.type === 'text') { var t = mdNode(b.text); t.classList.add('item', 'say'); return t; }
    if (b.type === 'command' || b.type === 'tool') return makeStep(b).node;
    if (b.type === 'note') return el('div', 'item note', b.label || 'Working');
    if (b.type === 'file' || b.type === 'download') { var w = el('div', 'item file'); w.appendChild(makeFileCard(b)); return w; }
    if (b.type === 'error') return el('div', 'item err-card', b.message || 'Error');
    return null;
  }

  function addAssistantStatic(text, blocks) {
    var row = el('div', 'msg assistant');
    // chats saved before the ordered timeline kept text apart from the steps
    if (text && !blocks.some(function (b) { return b.type === 'text'; })) blocks = [{ type: 'text', text: text }].concat(blocks);
    blocks.forEach(function (b) { var n = makeBlock(b); if (n) row.appendChild(n); });
    msgs.appendChild(row);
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
  var textSeg = null, frame = 0, ticker = 0, stopWanted = false, gen = 0;
  var calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function beginLive() {
    hideEmpty();
    liveRoot = el('div', 'msg assistant live');
    statusEl = el('div', 'status'); statusEl.setAttribute('role', 'status');
    var label = el('span', 'label', 'Working'), time = el('span', 'time', '0s'), start = Date.now();
    statusEl.appendChild(label); statusEl.appendChild(time);
    liveRoot.appendChild(statusEl);
    msgs.appendChild(liveRoot);
    ticker = setInterval(function () { var s = Math.floor((Date.now() - start) / 1000); time.textContent = s < 60 ? s + 's' : Math.floor(s / 60) + 'm ' + (s % 60) + 's'; }, 1000);
    stepEls = {}; textSeg = null; stopWanted = false;
    running = true; updateSendIcon();
    stick = true; scroll(true);
  }
  function setStatus(text) { if (statusEl) statusEl.querySelector('.label').textContent = text || 'Working'; }
  function append(node) { liveRoot.insertBefore(node, statusEl); }

  function paint(seg) {
    seg.node.innerHTML = renderMd(seg.raw.slice(0, seg.shown));
    addCopy(seg.node);
  }
  // reveal text a little per frame so bursts from the network read as a steady flow
  function tick() {
    frame = 0;
    var seg = textSeg;
    if (!seg || seg.shown >= seg.raw.length) return;
    seg.shown = calm ? seg.raw.length : Math.min(seg.raw.length, seg.shown + Math.max(3, Math.ceil((seg.raw.length - seg.shown) / 10)));
    paint(seg); scroll();
    if (seg.shown < seg.raw.length) frame = requestAnimationFrame(tick);
  }
  function closeText() {
    if (!textSeg) return;
    textSeg.shown = textSeg.raw.length; paint(textSeg);
    textSeg.node.classList.remove('typing');
    textSeg = null;
  }

  function endLive() {
    if (!liveRoot) return;
    closeText();
    Object.keys(stepEls).forEach(function (k) { var st = stepEls[k]; if (st.data.status === 'running') { st.data.status = 'stopped'; refreshStep(st); } });
    clearInterval(ticker);
    if (statusEl) statusEl.remove();
    liveRoot.classList.remove('live');
    liveRoot = statusEl = null;
    running = false; runId = null;
    updateSendIcon();
  }

  function onEvent(ev) {
    if (!ev || !ev.type || !liveRoot) return;
    if (ev.type === 'status') setStatus(ev.text);
    else if (ev.type === 'text') {
      if (!textSeg) {
        textSeg = { node: el('div', 'item say md typing'), raw: '', shown: 0 };
        append(textSeg.node); setStatus('Writing');
      }
      textSeg.raw += ev.delta || '';
      if (!frame) frame = requestAnimationFrame(tick);
    } else if (ev.type === 'block') {
      var b = ev.block || {};
      closeText();
      if (b.type === 'command' || b.type === 'tool') { var s = makeStep(b); stepEls[b.id] = s; append(s.node); setStatus('Running a command'); }
      else { var n = makeBlock(b); if (n) append(n); if (b.type === 'note') setStatus(b.label); }
      scroll();
    } else if (ev.type === 'block_patch' || ev.type === 'output' || ev.type === 'block_end') {
      var st = stepEls[ev.id];
      if (!st) return;
      if (ev.type === 'output') st.data.output = (st.data.output || '') + (ev.chunk || '');
      if (ev.patch) Object.assign(st.data, ev.patch);
      if (ev.type === 'block_end' && st.data.status === 'running') st.data.status = 'done';
      refreshStep(st);
      if (st.data.status !== 'running') setStatus('Working');
      scroll();
    } else if (ev.type === 'error') {
      closeText(); append(el('div', 'item err-card', ev.message || 'Error')); scroll();
    } else if (ev.type === 'done') {
      endLive(); scroll(); loadConvs();
      if (es) { es.close(); es = null; }
    }
  }

  // leave the view without stopping the agent
  function detach() {
    gen++;
    if (es) { es.close(); es = null; }
    endLive();
  }
  function stopRun() {
    stopWanted = true; setStatus('Stopping');
    if (runId) api('/api/runs/' + runId + '/stop', { method: 'POST', body: {} }).catch(function (e) { toast(e.message); });
  }

  function listen(id) {
    if (es) es.close();
    runId = id;
    es = new EventSource('/api/runs/' + id + '/events');
    es.onmessage = function (e) { try { onEvent(JSON.parse(e.data)); } catch (err) { console.error(err); } };
    es.onerror = function () {
      if (es && es.readyState === 2) { endLive(); toast('Lost the live connection. Reopen the chat to see the result.'); }
    };
  }

  var SEND = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
  function updateSendIcon() {
    sendBtn.innerHTML = running ? '<span class="stop"></span>' : SEND;
    sendBtn.setAttribute('aria-label', running ? 'Stop' : 'Send');
  }

  function send() {
    var text = input.value.trim();
    if (running || (!text && !atts.length)) return;
    if (uploading) return toast('Wait for uploads to finish');
    var payload = { message: text, conversationId: convId, attachments: atts.slice() };
    addUser(text, atts.slice());
    input.value = ''; autoSize(); atts = []; renderAtts();
    beginLive();
    var mine = gen;
    api('/api/chat', { method: 'POST', body: payload }).then(function (r) {
      loadConvs();
      if (mine !== gen) return;
      convId = r.conversationId;
      $('#title').textContent = r.title || 'Chat';
      listen(r.runId);
      if (stopWanted) stopRun();
    }).catch(function (e) {
      if (mine !== gen) return toast(e.message);
      append(el('div', 'item err-card', e.message));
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
      var fd = new FormData(); fd.append('files', f);
      api('/api/files/upload', { method: 'POST', body: fd }).then(function (r) {
        (r.files || []).forEach(function (u) { atts.push({ name: u.name, path: u.path, size: u.size }); });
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
  sendBtn.onclick = function () { if (running) stopRun(); else send(); };
  updateSendIcon();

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
      (r.items || []).forEach(function (f) {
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
      var seg = el('div', 'seg'), curT = document.documentElement.dataset.theme;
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
