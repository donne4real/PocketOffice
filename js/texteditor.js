/* ==========================================================================
   texteditor.js — tabbed plain-text editor with autosave & native file I/O
   ========================================================================== */

const TextEditor = (() => {
  // Each buffer: { id, name, mode, text, dirty, handle, encoding, rev }
  const buffers = [];
  let activeId = null;
  let seq = 1;
  const closedBuffers = [];    // recently closed, for Ctrl+Shift+T reopen
  let tabs = null;             // shared tab strip (see Tabs in storage.js)

  const $ = (id) => document.getElementById(id);
  const els = {
    tabs:     () => $('teTabs'),
    gutter:   () => $('teGutter'),
    textarea: () => $('teTextarea'),
    mode:     () => $('teMode'),
    findBar:  () => $('teFindBar'),
    findIn:   () => $('teFindInput'),
    findCnt:  () => $('teFindCount'),
    status:   () => $('statusInfo'),
  };

  const EXT_FOR_MODE = { txt: 'txt', md: 'md', json: 'json', js: 'js', csv: 'csv', html: 'html', log: 'log', ini: 'ini' };
  const MODE_FOR_EXT = {
    txt: 'txt', text: 'txt', md: 'md', markdown: 'md',
    json: 'json', js: 'js', mjs: 'js', csv: 'csv', html: 'html', htm: 'html',
    log: 'log', ini: 'ini', cfg: 'ini', conf: 'ini', yaml: 'txt', yml: 'txt', xml: 'html',
  };

  function newBuffer({ name = null, text = '', mode = 'txt', handle = null, encoding = null } = {}) {
    const id = 'b' + (seq++);
    if (!name) name = `Untitled-${seq - 1}.${EXT_FOR_MODE[mode] || 'txt'}`;
    // rev counts the edits, to tell whether the text changed during a save.
    // encoding: how the file was encoded when it was opened, so it is saved back that way.
    buffers.push({ id, name, text, mode, dirty: false, handle, encoding, rev: 0 });
    activeId = id;
    History.reset('text:' + id);
    renderTabs();
    loadIntoEditor();
    autosaveSoon();
    return id;
  }

  function active() { return buffers.find(b => b.id === activeId); }

  function activate(id) {
    captureActive();
    teEndBurst();   // the buffer left starts a fresh undo entry when it comes back
    activeId = id;
    renderTabs();
    loadIntoEditor();
  }

  function closeBuffer(id) {
    const i = buffers.findIndex(b => b.id === id);
    if (i < 0) return;
    const b = buffers[i];
    const doClose = async () => {
      // Park the closed buffer for Ctrl+Shift+T reopen. Text is current:
      // inactive buffers hold theirs; the active one syncs just below.
      if (b.id === activeId) captureActive();
      closedBuffers.unshift(b);
      if (closedBuffers.length > 10) closedBuffers.length = 10;
      buffers.splice(i, 1);
      History.reset('text:' + b.id);
      if (activeId === id) {
        activeId = buffers.length ? buffers[Math.max(0, i - 1)].id : null;
      }
      if (!buffers.length) {
        newBuffer();
      } else {
        renderTabs();
        loadIntoEditor();
        autosaveSoon();
      }
    };
    if (b.dirty) {
      UI.confirm({ title: `Close ${b.name}?`, message: 'Unsaved changes will be lost.', okText: 'Close anyway', danger: true })
        .then(ok => { if (ok) doClose(); });
    } else {
      doClose();
    }
  }

  // Reopen the most recently closed buffer (Ctrl+Shift+T).
  function reopenBuffer() {
    if (!closedBuffers.length) { UI.toast('No recently closed tabs', 'info'); return; }
    const b = closedBuffers.shift();
    buffers.push(b);
    activeId = b.id;
    renderTabs();
    loadIntoEditor();
    autosaveSoon();
    UI.toast(`Reopened ${b.name}`, 'success');
  }

  function captureActive() {
    const b = active();
    if (b) { b.text = els.textarea().value; }
  }

  function loadIntoEditor() {
    const b = active();
    if (!b) { els.textarea().value = ''; updateGutter(); updateStatus(); return; }
    els.textarea().value = b.text;
    els.mode().value = b.mode;
    updateGutter();
    updateStatus();
    els.textarea().focus();
  }

  function renderTabs() {
    if (!tabs) return;
    tabs.render(buffers.map(b => ({ id: b.id, name: b.name, dirty: b.dirty })), activeId);
  }

  // Drag-to-reorder callback from the shared tab strip.
  function reorderBuffers(fromId, toId) {
    const from = buffers.findIndex(b => b.id === fromId);
    const to = buffers.findIndex(b => b.id === toId);
    if (from < 0 || to < 0 || from === to) return;
    const [moved] = buffers.splice(from, 1);
    buffers.splice(to, 0, moved);
    renderTabs();
    autosaveSoon();
  }

  // ----- Undo (per buffer) -----
  // As in Writer: an entry is the text as it was BEFORE a change, so the
  // snapshot is taken on `beforeinput`. (It used to be taken on `input`, after
  // the change: typing "hello" and pressing Ctrl+Z left an "h" that could
  // never be undone.) Typing in quick succession is one entry. An entry also
  // remembers the caret and the scroll position, which writing the text back
  // would drop.
  let teUndoTimer = null;
  const teUndoArmed = {};
  function teSnapshotKey() { const b = active(); return b ? 'text:' + b.id : null; }
  function teState() {
    const b = active(), ta = els.textarea();
    return b ? { text: ta.value, caret: [ta.selectionStart, ta.selectionEnd, ta.selectionDirection || 'none', ta.scrollTop] } : null;
  }
  function teRestore(s) {
    const b = active(); if (!b) return;
    if (typeof s === 'string') s = { text: s, caret: null };   // an entry taken before the caret was recorded
    const ta = els.textarea();
    b.text = s.text; ta.value = s.text;
    if (s.caret) {
      try {
        ta.setSelectionRange(Math.min(s.caret[0], s.text.length), Math.min(s.caret[1], s.text.length), s.caret[2]);
        ta.scrollTop = s.caret[3];
      } catch (e) { /* the caret lands at the start */ }
    }
    updateGutter(); updateStatus(); markDirty();
  }
  function teArmSnapshot() {
    const b = active(); if (!b) return;
    const key = 'text:' + b.id;
    if (teUndoArmed[key]) return;
    teUndoArmed[key] = true;
    History.registerCurrentSnapshot(key, () => teState(), teRestore);
    History.snapshot(key, teState(), teRestore);
  }
  function teStartBurst() {
    const key = teSnapshotKey();
    clearTimeout(teUndoTimer);
    teUndoTimer = setTimeout(() => { if (key) teUndoArmed[key] = false; }, 600);
  }
  // After an undo or a redo the next change is a new entry, even when it
  // comes at once: that entry is what clears the redo branch, so typing on
  // must not be able to "redo" over it.
  function teEndBurst() {
    clearTimeout(teUndoTimer);
    const key = teSnapshotKey();
    if (key) teUndoArmed[key] = false;
  }
  // One Ctrl+Z is one visible step. The entries hold the text as it was before
  // each change, so after "undo, change, undo" the next entry holds the text
  // that is already showing; such an entry is stepped over.
  function teStep(where) {
    const key = teSnapshotKey(); if (!key) return;
    const text = els.textarea().value;
    do { History[where](key); } while (els.textarea().value === text && History.can(key)[where]);
  }
  function teUndo() { teEndBurst(); teStep('undo'); }
  function teRedo() { teEndBurst(); teStep('redo'); }

  function markDirty() {
    const b = active();
    if (!b) return;
    b.text = els.textarea().value;
    b.rev++;
    if (!b.dirty) { b.dirty = true; renderTabs(); }
    updateGutter();
    updateStatus();
    autosaveSoon();
  }

  function updateGutter() {
    const ta = els.textarea();
    const lines = ta.value.split('\n').length;
    const nums = [];
    for (let i = 1; i <= lines; i++) nums.push(i);
    els.gutter().textContent = nums.join('\n');
  }

  // The status bar belongs to the tool on screen.
  function updateStatus() {
    const b = active();
    const panel = $('panel-text');
    if (!b) { els.status().textContent = ''; return; }
    if (!panel || !panel.classList.contains('active')) return;
    const text = b.text;
    const lines = text.split('\n').length;
    const chars = text.length;
    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    els.status().textContent = `${lines} lines · ${words} words · ${chars} chars`;
  }

  // ----- Save / Open -----
  async function openFile() {
    try {
      const f = await FS.open({ multiple: false });
      const text = await f.text();
      newBuffer({
        name: f.name, text, handle: f.handle || null, encoding: f.encoding,
        mode: MODE_FOR_EXT[(f.name.split('.').pop() || 'txt').toLowerCase()] || 'txt',
      });
      UI.toast(`Opened ${f.name}`, 'success');
      addRecent(f.handle || null, f.name);
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('Open failed: ' + e.message, 'error');
    }
  }

  async function saveFile(asNew = false) {
    const b = active();
    if (!b) return;
    b.text = els.textarea().value;
    // The file keeps its name. (It used to be renamed to the mode's extension
    // on every save: "deploy.yaml" was saved as "deploy.txt", a new file,
    // while the original stayed as it was.)
    const name = b.name;
    const mime = b.mode === 'html' ? 'text/html' : 'text/plain';
    // The file is written back in the encoding it was opened in; one saved
    // under a new name (Save As…) is UTF-8.
    const out = Util.encodeForSave(b.text, asNew ? 'utf-8' : (b.encoding || 'utf-8'));
    // The file gets the text as it is now. Should the text change while the
    // save is still waiting, it must not be shown as saved: rev is compared.
    const revAt = b.rev;
    try {
      const res = await FS.save({
        name,
        mime,
        bytes: out.bytes,
        handle: asNew ? null : b.handle,
      });
      if (res.handle) b.handle = res.handle;
      // The picker may have been given a different name; the handle knows.
      b.name = (res.handle && res.handle.name) || name;
      if (out.changed) {
        UI.toast(`Saved as UTF-8: the file was ${Util.encodingName(b.encoding)}, which cannot hold every character in it now.`, 'warn', 7000);
      }
      b.encoding = out.encoding;
      if (b.rev === revAt) b.dirty = false;
      renderTabs();
      autosaveSoon();
      UI.toast(res.downloaded ? `Downloaded ${b.name}` : `Saved ${b.name}`, 'success');
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('Save failed: ' + e.message, 'error');
    }
  }

  // ----- Find -----
  // Which match is the current one; the matches themselves are looked up
  // again every time (the text may have changed since the query was typed,
  // which used to leave the positions pointing at the wrong places).
  let findIdx = -1;

  function toggleFind() {
    const bar = els.findBar();
    bar.classList.toggle('open');
    if (bar.classList.contains('open')) { els.findIn().focus(); runFind(); }
    else els.textarea().focus();   // back to the document, at the match
  }

  // Where the query occurs in the editor's text, ignoring case.
  function findMatches(q) {
    const lower = els.textarea().value.toLowerCase(), lq = q.toLowerCase();
    const out = [];
    let i = 0;
    while (lq && (i = lower.indexOf(lq, i)) !== -1) { out.push(i); i += lq.length; }
    return out;
  }
  // Scroll the selection into view. A textarea does not tell where its caret
  // is, and neither setting its selection nor focusing it from a script
  // scrolls it, so the text up to the selection is measured in a hidden copy
  // of the textarea with the same font, width and padding. (A line count
  // times a fixed line height used to do this, and was wrong whenever a line
  // wrapped.)
  let mirror = null;
  function revealSelection(ta) {
    const cs = getComputedStyle(ta);
    if (!mirror) {
      mirror = document.createElement('div');
      mirror.setAttribute('aria-hidden', 'true');
      mirror.style.cssText = 'position:fixed;left:-9999px;top:0;height:auto;visibility:hidden;overflow:hidden;pointer-events:none';
    }
    for (const p of ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
      'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
      'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant', 'fontStretch', 'lineHeight',
      'letterSpacing', 'wordSpacing', 'textTransform', 'textIndent', 'tabSize', 'wordBreak']) {
      mirror.style[p] = cs[p];
    }
    // Whether a textarea's lines wrap follows its wrap attribute, not the
    // white-space of the element itself.
    const wraps = ta.wrap !== 'off';
    mirror.style.whiteSpace = wraps ? 'pre-wrap' : 'pre';
    mirror.style.overflowWrap = wraps ? 'break-word' : 'normal';
    const start = ta.selectionStart;
    // Without wrapping every line is one row high, so in a long file only the
    // last hundred lines have to be measured; the rows above just get counted.
    let from = 0, rowsBefore = 0;
    if (!wraps && start > 20000) {
      from = start;
      for (let n = 0; n < 100 && from > 0; n++) from = ta.value.lastIndexOf('\n', from - 1) + 1;
      for (let i = 0; i < from; i++) if (ta.value.charCodeAt(i) === 10) rowsBefore++;
    }
    mirror.textContent = ta.value.substring(from, start);
    const span = document.createElement('span');
    span.textContent = ta.value.substring(start, ta.selectionEnd) || '\u200b';
    mirror.appendChild(span);
    document.body.appendChild(mirror);
    const lineHeight = span.offsetHeight;
    const top = span.offsetTop + rowsBefore * lineHeight, bottom = top + lineHeight;
    mirror.remove();
    if (top < ta.scrollTop) ta.scrollTop = top;
    else if (bottom > ta.scrollTop + ta.clientHeight) ta.scrollTop = bottom - ta.clientHeight;
  }
  // The query changed: the first match is the current one.
  function runFind() {
    findIdx = findMatches(els.findIn().value).length ? 0 : -1;
    showMatch();
  }
  function showMatch() {
    const q = els.findIn().value;
    const matches = findMatches(q);
    const ta = els.textarea();
    if (!matches.length) { els.findCnt().textContent = q ? '0 / 0' : ''; return; }
    if (findIdx < 0 || findIdx >= matches.length) findIdx = 0;
    const start = matches[findIdx];
    // Typed or clicked in the search bar: the focus stays there, so a query
    // goes on in the box and is not typed into the document.
    const fromBar = els.findBar().contains(document.activeElement);
    ta.setSelectionRange(start, start + q.length);
    revealSelection(ta);
    if (fromBar) els.findIn().focus({ preventScroll: true });
    els.findCnt().textContent = `${findIdx + 1} / ${matches.length}`;
  }
  function jumpToMatch(dir = 1) {
    const matches = findMatches(els.findIn().value);
    if (!matches.length) { els.findCnt().textContent = '0 / 0'; return; }
    findIdx = (findIdx + dir + matches.length) % matches.length;
    showMatch();
  }
  // The text changed under an open search: the current match is the first
  // one at or after the caret. The caret stays where the user put it.
  function resyncFind() {
    if (!els.findBar().classList.contains('open')) return;
    const matches = findMatches(els.findIn().value);
    if (!matches.length) { findIdx = -1; els.findCnt().textContent = '0 / 0'; return; }
    const caret = els.textarea().selectionStart;
    findIdx = Math.max(0, matches.findIndex(s => s >= caret));
    els.findCnt().textContent = `${findIdx + 1} / ${matches.length}`;
  }

  // ----- Autosave to IndexedDB -----
  // One session record holds every tab in order, keyed by buffer id. (v1
  // stored each buffer under its file NAME: renaming or changing the mode
  // left the old entry behind as a ghost tab, and two files with the same
  // name overwrote each other.)
  const SESSION_KEY = 'texteditor:session';
  const RECENT_KEY = 'texteditor:recent';
  let autosaveTimer = null;
  function autosaveSoon() {
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(autosaveNow, 800);
  }
  async function autosaveNow() {
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
    captureActive();
    const record = {
      active: activeId,
      buffers: buffers.map(b => ({ id: b.id, name: b.name, text: b.text, mode: b.mode, dirty: b.dirty, handle: b.handle || null, encoding: b.encoding || null })),
    };
    try {
      const saved = await Util.saveWithHandles(SESSION_KEY, record,
        (r) => Object.assign({}, r, { buffers: r.buffers.map(b => Object.assign({}, b, { handle: null })) }));
      // false: another window of PocketOffice owns the stored tabs.
      if (saved === false) return;
    } catch (e) { return; }
    const el = document.getElementById('statusAutosave');
    if (el) {
      const t = new Date().toLocaleTimeString();
      el.textContent = `autosaved ${t}`;
      setTimeout(() => { if (el.textContent === `autosaved ${t}`) el.textContent = ''; }, 2000);
    }
  }

  // ----- Boot: restore from IndexedDB or start fresh -----
  async function boot() {
    // Swap the static #teTabs div for the shared Tabs strip (same classes,
    // plus drag-to-reorder) mounted in the same spot.
    const oldStrip = els.tabs();
    const mount = oldStrip.parentElement;
    oldStrip.remove();
    tabs = Tabs.create({
      mount,
      onActivate: activate,
      onClose: closeBuffer,
      onNew: () => newBuffer(),
      onReorder: reorderBuffers,
      newTitle: 'New text file',
    });
    wireEvents();
    try {
      const saved = await Storage.load(SESSION_KEY);
      if (saved && Array.isArray(saved.buffers) && saved.buffers.length) {
        const seen = new Set();
        for (const v of saved.buffers) {
          const id = (typeof v.id === 'string' && !seen.has(v.id)) ? v.id : null;
          if (id) seen.add(id);
          buffers.push({
            id, name: v.name || 'Untitled.txt', text: v.text || '', mode: v.mode || 'txt',
            dirty: !!v.dirty, handle: (v.handle && typeof v.handle === 'object') ? v.handle : null,
            encoding: typeof v.encoding === 'string' ? v.encoding.slice(0, 32) : null, rev: 0,
          });
        }
        seq = Util.nextSeq([...seen], 'b');
        buffers.forEach(b => { if (!b.id) b.id = 'b' + (seq++); });
        activeId = saved.active && buffers.some(b => b.id === saved.active) ? saved.active : buffers[0].id;
      } else {
        // Migrate v1's one-record-per-file-name autosave.
        const legacy = await Storage.list('text:');
        for (const it of legacy.reverse()) {    // oldest first ≈ original tab order
          const v = it.value || {};
          buffers.push({
            id: 'b' + (seq++), name: it.key.replace(/^text:/, ''),
            text: v.text || '', mode: v.mode || 'txt', dirty: false, handle: null, encoding: null, rev: 0,
          });
        }
        if (buffers.length) {
          activeId = buffers[0].id;
          renderTabs();
          loadIntoEditor();   // before saving: autosave reads the textarea
          await autosaveNow();
          for (const it of legacy) await Storage.remove(it.key);
        }
      }
      if (buffers.length) {
        renderTabs();
        loadIntoEditor();
        return;
      }
    } catch (e) { /* ignore */ }
    if (!buffers.length) newBuffer({ name: 'Untitled-1.txt', text: '', mode: 'txt' });
  }

  // Called when the page is being hidden or closed: write any pending
  // autosave now rather than losing the last 800 ms of typing.
  function flush(force) {
    if (force || autosaveTimer) return autosaveNow();
  }

  async function loadRecentHandles() {
    try {
      const r = await Storage.load(RECENT_KEY);
      if (r && Array.isArray(r.handles)) return r.handles.filter(h => h && typeof h === 'object');
    } catch (e) { /* ignore */ }
    return [];
  }
  async function saveRecentHandles(handles) {
    try { await Storage.save(RECENT_KEY, { handles }); } catch (e) { /* ignore */ }
  }
  async function addRecent(handle, name) {
    if (!handle) return;
    const list = await loadRecentHandles();
    // de-dupe by name
    const filtered = list.filter(h => !(h && h.name === name));
    filtered.unshift({ handle, name });
    if (filtered.length > 8) filtered.length = 8;
    await saveRecentHandles(filtered);
  }
  async function openRecent() {
    const list = await loadRecentHandles();
    if (!list.length) { UI.toast('No recent files', 'info'); return; }
    const body = document.createElement('div');
    body.className = 'about-body';
    const ul = document.createElement('ul');
    ul.style.listStyle = 'none';
    ul.style.padding = '0';
    list.forEach((entry, i) => {
      const li = document.createElement('li');
      li.style.margin = '4px 0';
      const btn = UI.button(entry.name || ('File ' + (i + 1)), { onClick: async () => {
        d.close();
        try {
          const handle = entry.handle;
          const f = await handle.getFile();
          const bytes = new Uint8Array(await f.arrayBuffer());
          const sniffed = Util.sniffEncoding(bytes);
          const decoded = Util.decodeText(bytes, sniffed);
          newBuffer({
            name: f.name, text: decoded.text, handle, encoding: decoded.encoding,
            mode: MODE_FOR_EXT[(f.name.split('.').pop() || 'txt').toLowerCase()] || 'txt',
          });
          UI.toast('Opened ' + f.name, 'success');
          addRecent(handle, f.name);
        } catch (e) {
          UI.toast('Could not reopen: ' + (e.message || e), 'error');
        }
      }});
      li.appendChild(btn);
      ul.appendChild(li);
    });
    body.appendChild(ul);
    const d = UI.dialog({ title: 'Recent files', body, okText: 'Close', cancelText: null });
  }

  function wireEvents() {
    const ta = els.textarea();
    // beforeinput: the undo entry is the text as it was BEFORE the change
    // (see "Undo"). `input` only marks the text as changed.
    ta.addEventListener('beforeinput', () => { teArmSnapshot(); teStartBurst(); });
    ta.addEventListener('input', () => { markDirty(); resyncFind(); });
    ta.addEventListener('keydown', (e) => {
      // Tab inserts 4 spaces instead of moving focus
      if (e.key === 'Tab') {
        e.preventDefault();
        teEndBurst(); teArmSnapshot();   // an edit of its own
        const s = ta.selectionStart, en = ta.selectionEnd;
        ta.value = ta.value.substring(0, s) + '    ' + ta.value.substring(en);
        ta.selectionStart = ta.selectionEnd = s + 4;
        markDirty();
        teEndBurst();
      }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        // Ctrl+Enter = quick save
        e.preventDefault();
        saveFile(false);
      }
      if (e.ctrlKey && (e.key === 's')) {
        e.preventDefault();
        saveFile(false);
      }
    });
    ta.addEventListener('scroll', () => { els.gutter().scrollTop = ta.scrollTop; });

    $('teNew').onclick = () => newBuffer();
    $('teOpen').onclick = openFile;
    const teRecent = $('teRecent'); if (teRecent) teRecent.onclick = openRecent;
    $('teSave').onclick = () => saveFile(false);
    $('teSaveAs').onclick = () => saveFile(true);

    els.mode().onchange = () => {
      const b = active(); if (!b) return;
      b.mode = els.mode().value;
      b.name = b.name.replace(/\.[^.]*$/, '') + '.' + (EXT_FOR_MODE[b.mode] || 'txt');
      markDirty();
      renderTabs();
    };

    $('teFind').onclick = toggleFind;
    $('teFindClose').onclick = toggleFind;
    $('teFindNext').onclick = () => jumpToMatch(1);
    $('teFindPrev').onclick = () => jumpToMatch(-1);
    els.findIn().addEventListener('input', runFind);
    els.findIn().addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); jumpToMatch(e.shiftKey ? -1 : 1); }
      if (e.key === 'Escape') toggleFind();
    });

    const wrapBtn = $('teWordWrap');
    let wrapped = false;
    wrapBtn.onclick = () => {
      wrapped = !wrapped;
      ta.wrap = wrapped ? 'soft' : 'off';
      wrapBtn.classList.toggle('active', wrapped);
    };
  }

  function onActivate() {
    // when switching TO text editor
    setTimeout(() => { els.textarea().focus(); updateStatus(); }, 0);
  }

  return { boot, newBuffer, onActivate, flush, undo: teUndo, redo: teRedo, reopen: reopenBuffer };
})();
