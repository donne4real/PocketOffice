/* ==========================================================================
   app.js — shell controller: tab switching, theme, status bar, boot
   ========================================================================== */

(function () {
  const APP_LABELS = {
    writer:  'Writer',
    calc:    'Calc',
    impress: 'Impress',
    text:    'Text Editor',
    pdf:     'PDF Tools',
    markdown:'Markdown',
  };

  const DOCUMENT_TOOLS = [() => Writer, () => Calc, () => Impress, () => TextEditor, () => MarkdownReader];

  let currentApp = 'text';
  const apps = ['writer', 'calc', 'impress', 'text', 'pdf', 'markdown'];

  function setApp(name) {
    if (!apps.includes(name)) return;
    currentApp = name;
    // Reopen on this tool next time.
    try { localStorage.setItem('po:tool', name); } catch (e) { /* ignore */ }
    document.querySelectorAll('.app-tab').forEach(t => {
      const isActive = t.dataset.app === name;
      t.classList.toggle('active', isActive);
      t.setAttribute('aria-selected', isActive ? 'true' : 'false');
      t.setAttribute('tabindex', isActive ? '0' : '-1');
    });
    document.querySelectorAll('.tool-panel').forEach(p => {
      p.classList.toggle('active', p.dataset.app === name);
    });
    document.getElementById('statusApp').textContent = APP_LABELS[name];
    if (name === 'text' && TextEditor.onActivate) TextEditor.onActivate();
    if (name === 'writer' && Writer.onActivate) Writer.onActivate();
    if (name === 'calc' && Calc.onActivate) Calc.onActivate();
    if (name === 'impress' && Impress.onActivate) Impress.onActivate();
    if (name === 'markdown' && MarkdownReader.onActivate) MarkdownReader.onActivate();
  }

  function setTheme(theme) {
    document.body.classList.toggle('theme-dark', theme === 'dark');
    try { localStorage.setItem('po:theme', theme); } catch (e) { /* ignore */ }
    const btn = document.getElementById('themeToggle');
    if (btn) btn.textContent = theme === 'dark' ? '☀️' : '🌙';
  }

  function toggleTheme() {
    const isDark = document.body.classList.contains('theme-dark');
    setTheme(isDark ? 'light' : 'dark');
  }

  function showAbout() {
    const body = document.createElement('div');
    body.className = 'about-body';
    body.innerHTML = `
      <p><b>PocketOffice v${PO_VERSION.version}</b> (${PO_VERSION.date}) — a tiny office suite that runs in your browser,
      with no install, no admin rights, and no internet.</p>
      <p><b>What's inside</b></p>
      <ul>
        <li><b>Writer</b> — word processor (.docx/.pdf/.html)</li>
        <li><b>Calc</b> — spreadsheet with formulas and charts (.xlsx/.csv)</li>
        <li><b>Impress</b> — slides (.pptx/.pdf)</li>
        <li><b>Text Editor</b> — tabbed code/text editor</li>
        <li><b>PDF Tools</b> — view, merge, split, annotate, sign PDFs</li>
        <li><b>Markdown</b> — live-preview editor, print and HTML export</li>
      </ul>
      <p class="muted tight">Documents in Writer, Calc, Impress, the Text Editor and Markdown autosave to your browser's storage.
      What you do in PDF Tools is kept only by saving the file.
      Use the toolbar buttons to open and save real files, and the 🛟 button to back everything up.</p>
      <p class="muted spaced">Built with pdf.js, pdf-lib, jsPDF, SheetJS, docx, mammoth, PptxGenJS,
      Chart.js, marked and DOMPurify (all bundled locally — see lib/VERSIONS.md).</p>
    `;
    if (installPrompt) {
      const p = document.createElement('p');
      const b = UI.button('⬇ Install PocketOffice as an app', { title: 'Adds PocketOffice to this device so it opens in its own window and works offline' });
      b.classList.add('primary');
      b.onclick = async () => {
        const ev = installPrompt;
        installPrompt = null;
        b.remove();
        try { await ev.prompt(); } catch (e) { /* dismissed */ }
      };
      p.appendChild(b);
      body.appendChild(p);
    }
    UI.dialog({ title: 'About PocketOffice', body, okText: 'Close', cancelText: null });
  }

  function showShortcuts() {
    const body = document.createElement('div');
    body.className = 'about-body';
    const rows = [
      ['Alt+1 … Alt+6', 'Switch to Writer / Calc / Impress / Text Editor / PDF Tools / Markdown'],
      ['Ctrl/Cmd+K', 'Open the command palette'],
      ['Ctrl/Cmd+S', 'Save the current document'],
      ['Ctrl/Cmd+Z', 'Undo'],
      ['Ctrl/Cmd+Y', 'Redo'],
      ['Ctrl/Cmd+F', 'Find (where available)'],
      ['?', 'Show this shortcuts list'],
      ['Esc', 'Close dialogs and palettes'],
    ];
    const table = document.createElement('table');
    table.style.width = '100%';
    table.style.borderCollapse = 'collapse';
    rows.forEach(([k, v]) => {
      const tr = document.createElement('tr');
      const td1 = document.createElement('td');
      td1.style.padding = '4px 8px 4px 0';
      td1.style.fontFamily = 'var(--font-mono)';
      td1.style.whiteSpace = 'nowrap';
      td1.textContent = k;
      const td2 = document.createElement('td');
      td2.style.padding = '4px 0';
      td2.textContent = v;
      tr.appendChild(td1);
      tr.appendChild(td2);
      table.appendChild(tr);
    });
    body.appendChild(table);
    UI.dialog({ title: 'Keyboard shortcuts', body, okText: 'Close', cancelText: null });
  }

  // ---- Backup & storage ----
  const fmtBytes = (n) => n == null ? '?' : n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + ' KB'
    : n < 1024 * 1024 * 1024 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(1) + ' GB';
  const lastBackupText = () => {
    let t = null;
    try { t = localStorage.getItem('po:lastBackup'); } catch (e) { /* ignore */ }
    const d = t ? new Date(t) : null;
    return d && !isNaN(d) ? d.toLocaleString() : 'never';
  };

  async function backupNow() {
    // Nothing typed in this window has been stored (see "Autosave paused"
    // below), so a backup made here would silently miss it.
    if (Storage.role === 'secondary') {
      UI.toast('Autosave is paused in this window, so a backup here would miss its latest changes. Back up from the other PocketOffice window.', 'warn', 9000);
      return false;
    }
    try {
      flushAll();
      await new Promise(r => setTimeout(r, 400));   // let pending autosaves land
      const b = await Backup.create();
      const res = await FS.save({ name: b.name, mime: 'application/zip', bytes: b.bytes, handle: null });
      try { localStorage.setItem('po:lastBackup', new Date().toISOString()); } catch (e) { /* ignore */ }
      UI.toast((res.downloaded ? 'Downloaded ' : 'Saved ') + ((res.handle && res.handle.name) || b.name) + ' — ' + b.documents + ' document' + (b.documents === 1 ? '' : 's'), 'success', 5000);
      return true;
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('Backup failed: ' + (e.message || e), 'error', 6000);
      return false;
    }
  }

  async function restoreBackup() {
    // A restore replaces everything the other window is still working on.
    if (Storage.role === 'secondary') {
      UI.toast('Close the other PocketOffice window first, then restore the backup here.', 'warn', 8000);
      return;
    }
    let f;
    try {
      f = await FS.open({ accept: [{ description: 'PocketOffice backup', accept: { 'application/zip': ['.zip'] } }] });
    } catch (e) {
      if (e.name !== 'AbortError' && e.message !== 'cancelled') UI.toast('Could not open the file: ' + (e.message || e), 'error');
      return;
    }
    let data;
    try { data = await Backup.read(f.bytes); } catch (e) { UI.toast(e.message || String(e), 'error', 6000); return; }
    const when = data.created && !isNaN(new Date(data.created)) ? new Date(data.created).toLocaleString() : 'an unknown date';
    const ok = await UI.confirm({
      title: 'Restore this backup?',
      message: 'Everything now open in PocketOffice (all tabs in every tool) will be replaced by the backup from ' + when +
        '. Files saved on your disk are not touched. PocketOffice will reload.',
      okText: 'Replace and reload', danger: true,
    });
    if (!ok) return;
    try {
      window.PO_RESTORING = true;   // stop the page-hide flush from saving the old documents back
      await Storage.replaceAll(data.records);
      location.reload();
    } catch (e) {
      window.PO_RESTORING = false;
      UI.toast('Restore failed: ' + (e.message || e), 'error', 6000);
    }
  }

  const SNAP_KEY = 'backup:snapshots';
  const plainValue = (v) => JSON.parse(JSON.stringify(v, (k, val) => (k === 'handle' ? null : val)));
  async function listSnapshots() {
    try { const r = await Storage.load(SNAP_KEY); return (r && Array.isArray(r.list)) ? r.list : []; }
    catch (e) { return []; }
  }
  async function saveSnapshot() {
    if (Storage.role === 'secondary') { UI.toast('Close the other PocketOffice window first.', 'warn', 8000); return; }
    try {
      flushAll();
      await new Promise(r => setTimeout(r, 400));
      const records = (await Storage.list())
        .filter(r => typeof r.key === 'string' && !r.key.startsWith('fs:'))
        .map(r => ({ key: r.key, value: plainValue(r.value), updatedAt: r.updatedAt || Date.now() }));
      const list = await listSnapshots();
      list.unshift({ id: Date.now(), name: 'Snapshot ' + new Date().toLocaleString(), created: new Date().toISOString(), records });
      if (list.length > 10) list.length = 10;
      await Storage.save(SNAP_KEY, { list });
      UI.toast('Snapshot saved', 'success', 2500);
      refreshSnapshots();
    } catch (e) { UI.toast('Snapshot failed: ' + (e.message || e), 'error', 6000); }
  }
  async function refreshSnapshots() {
    const list = await listSnapshots();
    const container = document.getElementById('snapList');
    if (!container) return;
    container.innerHTML = '';
    if (!list.length) { container.innerHTML = '<p class="muted small">No snapshots yet.</p>'; return; }
    list.forEach(snap => {
      const row = document.createElement('div');
      row.className = 'menu-col';
      row.style.flexDirection = 'row';
      row.style.alignItems = 'center';
      row.style.gap = '8px';
      const label = document.createElement('span');
      label.style.flex = '1';
      label.textContent = snap.name + ' (' + (snap.records ? snap.records.length : 0) + ' keys)';
      const btn = UI.button('Restore', { onClick: async () => {
        const ok = await UI.confirm({ title: 'Restore snapshot?', message: 'Replace all open documents with this snapshot and reload?', okText: 'Replace and reload', danger: true });
        if (!ok) return;
        try {
          window.PO_RESTORING = true;
          await Storage.replaceAll(snap.records);
          location.reload();
        } catch (e) { window.PO_RESTORING = false; UI.toast('Restore failed: ' + (e.message || e), 'error'); }
      } });
      row.appendChild(label);
      row.appendChild(btn);
      container.appendChild(row);
    });
  }

  async function deriveKey(password, salt) {
    const enc = new TextEncoder();
    const km = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, km,
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function encryptBytes(bytes, password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(password, salt);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes);
    const out = new Uint8Array(16 + 12 + ct.byteLength);
    out.set(salt, 0); out.set(iv, 16); out.set(new Uint8Array(ct), 28);
    return out;
  }
  async function decryptBytes(bytes, password) {
    if (bytes.length < 28) throw new Error('Not an encrypted backup');
    const salt = bytes.slice(0, 16), iv = bytes.slice(16, 28), ct = bytes.slice(28);
    const key = await deriveKey(password, salt);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    return new Uint8Array(pt);
  }
  async function backupEncrypted() {
    if (Storage.role === 'secondary') { UI.toast('Close the other PocketOffice window first.', 'warn', 8000); return; }
    if (!crypto || !crypto.subtle) { UI.toast('Encryption is not available in this browser/context.', 'error', 6000); return; }
    const pw = window.prompt('Password to encrypt the backup:');
    if (!pw) return;
    const pw2 = window.prompt('Confirm password:');
    if (pw2 !== pw) { UI.toast('Passwords do not match', 'error'); return; }
    try {
      flushAll();
      await new Promise(r => setTimeout(r, 400));
      const b = await Backup.create();
      const enc = await encryptBytes(b.bytes, pw);
      const res = await FS.save({ name: b.name.replace(/\.zip$/i, '.enc'), mime: 'application/octet-stream', bytes: enc, handle: null });
      UI.toast((res.downloaded ? 'Downloaded ' : 'Saved ') + ((res.handle && res.handle.name) || 'encrypted backup'), 'success', 5000);
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('Encrypted backup failed: ' + (e.message || e), 'error', 6000);
    }
  }
  async function restoreEncrypted() {
    if (Storage.role === 'secondary') { UI.toast('Close the other PocketOffice window first.', 'warn', 8000); return; }
    if (!crypto || !crypto.subtle) { UI.toast('Decryption is not available in this browser/context.', 'error', 6000); return; }
    let f;
    try {
      f = await FS.open({ accept: [{ description: 'Encrypted backup', accept: { 'application/octet-stream': ['.enc'] } }] });
    } catch (e) {
      if (e.name !== 'AbortError' && e.message !== 'cancelled') UI.toast('Could not open the file: ' + (e.message || e), 'error');
      return;
    }
    const pw = window.prompt('Password to decrypt:');
    if (!pw) return;
    let data;
    try {
      const bytes = await decryptBytes(f.bytes, pw);
      data = await Backup.read(bytes);
    } catch (e) { UI.toast(e.message || 'Decryption failed (wrong password?)', 'error', 6000); return; }
    const when = data.created && !isNaN(new Date(data.created)) ? new Date(data.created).toLocaleString() : 'an unknown date';
    const ok = await UI.confirm({
      title: 'Restore this encrypted backup?',
      message: 'Everything now open in PocketOffice will be replaced by the backup from ' + when + '. PocketOffice will reload.',
      okText: 'Replace and reload', danger: true,
    });
    if (!ok) return;
    try {
      window.PO_RESTORING = true;
      await Storage.replaceAll(data.records);
      location.reload();
    } catch (e) {
      window.PO_RESTORING = false;
      UI.toast('Restore failed: ' + (e.message || e), 'error', 6000);
    }
  }

  async function showBackup() {
    const body = document.createElement('div');
    body.className = 'about-body';
    body.innerHTML = `
      <p>PocketOffice keeps your open documents in this browser's storage so they are still here next time.
      That storage belongs to the browser: clearing browsing data, a profile reset or an IT clean-up removes it.
      PDF Tools keeps nothing: a PDF and the changes made to it are kept only by saving a file.</p>
      <p><b>A backup is one .zip file</b> with everything PocketOffice keeps here, plus ordinary copies of each document.</p>
      <div class="menu-col">
        <button class="tb-btn primary justify-start" id="bkNow">💾 Back up all documents (.zip)</button>
        <button class="tb-btn justify-start" id="bkRestore">📂 Restore from a backup…</button>
        <button class="tb-btn justify-start" id="bkEnc">🔐 Back up encrypted (.enc)</button>
        <button class="tb-btn justify-start" id="bkEncRestore">🔓 Restore encrypted backup…</button>
      </div>
      <p class="muted tight" style="margin-top:10px"><b>Snapshots</b> (stored in this browser, up to 10):</p>
      <div class="menu-col">
        <button class="tb-btn justify-start" id="bkSnap">📸 Save snapshot now</button>
      </div>
      <div id="snapList" class="menu-col"></div>
      <p class="muted tight" id="bkLast"></p>
      <p class="muted tight" id="bkUsage">Checking storage…</p>
      <p class="muted tight" id="bkPersist"></p>`;
    const d = UI.dialog({ title: I18n.t('backup.title'), body, okText: I18n.t('common.close'), cancelText: null });
    const last = body.querySelector('#bkLast');
    const showLast = () => { last.textContent = 'Last backup from this browser: ' + lastBackupText(); };
    showLast();
    body.querySelector('#bkNow').onclick = async () => { if (await backupNow()) showLast(); };
    body.querySelector('#bkRestore').onclick = () => { d.close(); restoreBackup(); };
    body.querySelector('#bkEnc').onclick = () => { d.close(); backupEncrypted(); };
    body.querySelector('#bkEncRestore').onclick = () => { d.close(); restoreEncrypted(); };
    body.querySelector('#bkSnap').onclick = () => saveSnapshot();
    refreshSnapshots();
    const h = await Storage.health();
    const usage = body.querySelector('#bkUsage'), persist = body.querySelector('#bkPersist');
    if (!usage.isConnected) return;
    usage.textContent = h.usage == null ? 'Storage use: not reported by this browser.'
      : 'Storage used: ' + fmtBytes(h.usage) + ' of about ' + fmtBytes(h.quota) + ' available.';
    persist.textContent = h.persisted == null ? ''
      : h.persisted ? 'Protected: the browser will not clear this data on its own when the disk runs low.'
      : 'Not protected: the browser may clear this data if the disk runs low — keep a backup.';
  }

  // ---- Autosave paused: PocketOffice is already open in another window ----
  // Every tool saves its whole session, so two windows each holding a copy of
  // the documents used to overwrite each other, and the edits made in one of
  // them were gone at the next start (see Storage). The first window keeps
  // saving; a later one does not, and says so here until the other is closed.
  function pausedBar() {
    let bar = document.getElementById('pausedBar');
    if (bar) return bar;
    bar = document.createElement('div');
    bar.id = 'pausedBar';
    bar.className = 'paused-bar';
    bar.setAttribute('role', 'status');
    document.getElementById('app').insertBefore(bar, document.querySelector('.workspace'));
    const status = document.getElementById('statusAutosave');
    if (status) status.textContent = 'autosave paused';
    return bar;
  }
  function barText(bar, text) {
    const msg = document.createElement('span');
    msg.textContent = text;
    return bar.appendChild(msg);
  }
  function showPaused() {
    const bar = pausedBar();
    bar.innerHTML = '';
    barText(bar, 'PocketOffice is already open in another window, so autosave is paused here — the two would otherwise overwrite ' +
      'each other\'s work. Save your files to disk from this window, or close the other one.');
    bar.appendChild(UI.button('The other window is closed', {
      title: 'Tell PocketOffice that the other window is gone (a window that crashed cannot)',
      onClick: () => Storage.otherClosed(),
    }));
  }
  // The window that was saving is gone. By now the two windows can hold
  // different documents, so nothing is saved until the user says which to keep.
  function showChoice() {
    const bar = pausedBar();
    bar.innerHTML = '';
    barText(bar, 'The other PocketOffice window is closed. Autosave stays paused until you choose which documents to keep.');
    bar.appendChild(UI.button('Keep this window\'s documents', {
      title: 'Save everything open here. Changes made in the other window after this one was opened are replaced.',
      primary: true,
      onClick: () => {
        // Another window may have been opened in the meantime.
        if (Storage.othersAlive()) { UI.toast('Another PocketOffice window is open, so autosave stays paused.', 'warn', 6000); showPaused(); return; }
        Storage.startSaving();
        bar.remove();
        // Nothing typed here has been stored: save all of it now.
        saveAllNow();
        UI.toast('Autosave is back on in this window.', 'success', 4000);
      },
    }));
    bar.appendChild(UI.button('Use the other window\'s documents', {
      title: 'Reload what the other window saved. Anything typed in this window that is not saved to disk is discarded.',
      onClick: () => {
        // Nothing from this window is to be journaled on the way out.
        window.PO_RESTORING = true;
        location.reload();
      },
    }));
  }
  window.addEventListener('po:alone', showChoice);
  window.addEventListener('po:not-alone', showPaused);
  function saveAllNow() {
    const status = document.getElementById('statusAutosave');
    if (status && status.textContent === 'autosave paused') status.textContent = '';
    for (const tool of DOCUMENT_TOOLS) {
      try { const t = tool(); if (t && typeof t.flush === 'function') t.flush(true); } catch (e) { /* keep going */ }
    }
  }

  // Storage problems must be visible: a silent autosave failure looks
  // exactly like everything being fine.
  let lastStorageWarn = 0;
  function wireStorageHealth() {
    window.addEventListener('po:storage-error', (e) => {
      const el = document.getElementById('statusAutosave');
      if (el) el.textContent = '⚠ autosave is failing';
      if (Date.now() - lastStorageWarn < 60000) return;
      lastStorageWarn = Date.now();
      const full = e.detail && e.detail.name === 'QuotaExceededError';
      UI.toast((full ? 'Browser storage is full' : 'The browser refused to store your documents') +
        ' — changes are NOT being autosaved. Save your files to disk, or use Backup (🛟) now.', 'error', 12000);
    });
    Storage.requestPersist();
    Storage.health().then(h => {
      if (h.usage != null && h.quota && h.usage / h.quota > 0.8) {
        UI.toast('Browser storage is ' + Math.round(h.usage / h.quota * 100) + '% full. Back up (🛟) and close documents you no longer need.', 'warn', 9000);
      }
    });
  }

  // A save or export that fails deep inside a click handler used to end in
  // the console only: the button seemed to do nothing.
  function wireErrors() {
    const show = (err) => UI.toast('Something went wrong: ' + ((err && err.message) || err), 'error', 7000);
    window.addEventListener('unhandledrejection', (e) => show(e.reason));
    window.addEventListener('error', (e) => { if (e.error) show(e.error); });
  }

  // ---- Offline use of the hosted copy (service worker) ----
  // Only over http(s): opened from a folder (file://) the app is already
  // fully offline and service workers are not available there.
  let installPrompt = null;
  function wireOffline() {
    window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; });
    window.addEventListener('appinstalled', () => { installPrompt = null; });
    // The web-app manifest matters over http(s) only (installing the hosted
    // copy as an app). Linked from index.html, fetching it from file:// was
    // the one console error the app made when opened from a folder.
    if (/^https?:$/.test(location.protocol)) {
      const link = document.createElement('link');
      link.rel = 'manifest';
      link.href = 'manifest.webmanifest';
      document.head.appendChild(link);
    }
    if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
    // The single-file build carries everything inside itself and has no
    // sw.js beside it (PO_PDF_WORKER_SRC is set only by that build).
    if (window.PO_PDF_WORKER_SRC) return;
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (!e.data || e.data.type !== 'po:offline-ready') return;
      let seen = null;
      try { seen = localStorage.getItem('po:offlineReady'); } catch (err) { /* ignore */ }
      if (seen === e.data.version) return;
      try { localStorage.setItem('po:offlineReady', e.data.version); } catch (err) { /* ignore */ }
      UI.toast('PocketOffice is saved on this device — it now works without internet.', 'success', 6000);
    });
    navigator.serviceWorker.register('sw.js').catch(() => { /* offline support is optional */ });
  }

  // ---- Global keyboard shortcuts ----
  // Route undo/redo through each tool's own API: since v1.3.0 the History
  // keys are per-document ('writer:w2', …), so only the tool knows its
  // active key. Text Editor is the same (per-buffer keys).
  function toolFor(app) {
    return { writer: Writer, calc: Calc, impress: Impress, text: TextEditor, pdf: PdfTools, markdown: MarkdownReader }[app];
  }

  // Autosaves wait 800 ms after the last change. When the page is hidden or
  // closed, write whatever is pending straight away so nothing is lost.
  function flushAll() {
    if (window.PO_RESTORING) return;
    for (const tool of DOCUMENT_TOOLS) {
      try { const t = tool(); if (t && typeof t.flush === 'function') t.flush(); } catch (e) { /* keep going */ }
    }
  }
  function doUndoRedo(which) {
    const tool = toolFor(currentApp);
    if (!tool) return;
    if (which === 'undo' && typeof tool.undo === 'function') return tool.undo();
    if (which === 'redo' && typeof tool.redo === 'function') return tool.redo();
  }
  function doReopen() {
    const tool = toolFor(currentApp);
    if (tool && typeof tool.reopen === 'function') tool.reopen();
  }

  function wireShortcuts() {
    document.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      // Form fields keep the browser's own undo — except the textareas that
      // are the document in the Text Editor and Markdown and have their own
      // history. (Impress's speaker-notes box used to lose the whole note.)
      const nativeUndo = tag === 'input' || tag === 'select' ||
        (tag === 'textarea' && currentApp !== 'text' && currentApp !== 'markdown');

      // Alt+1..6 switches apps
      if (e.altKey && /^[1-6]$/.test(e.key)) {
        e.preventDefault();
        setApp(apps[+e.key - 1]);
      }
      // Ctrl/Cmd+Shift+T reopens the last closed tab (browser convention)
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 't') {
        e.preventDefault(); doReopen(); return;
      }
      // Ctrl/Cmd+Shift+D toggles theme
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault(); toggleTheme(); return;
      }
      // Ctrl+Z / Ctrl+Y (or Ctrl+Shift+Z) undo/redo — only in the active tool,
      // and only when the focus is in the document area (not a toolbar input).
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = e.key.toLowerCase();
        // Leave toolbar inputs the tool manages internally (formula bar, find
        // bar, …) to the browser.
        if (nativeUndo) return;
        if (k === 'z' && !e.shiftKey) {
          e.preventDefault(); doUndoRedo('undo');
        } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
          e.preventDefault(); doUndoRedo('redo');
        }
      }
    });
  }

  // ---- Boot ----
  window.addEventListener('DOMContentLoaded', async () => {
    // Before anything is restored: the first window opened owns saving, a
    // later one pauses it (see "Autosave paused" above).
    Storage.claimWindow();
    // Show the paused state right away, so a second window never looks like
    // it is saving normally while its tools are still booting.
    if (Storage.role === 'secondary') showPaused();

    // theme: the one chosen before, else the system's
    let theme = 'light';
    try {
      theme = localStorage.getItem('po:theme')
        || (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    } catch (e) { /* ignore */ }
    setTheme(theme);

    // tab strip
    const appTabs = [...document.querySelectorAll('.app-tab')];
    appTabs.forEach((t, i) => {
      t.addEventListener('click', () => setApp(t.dataset.app));
      // Tab-list keyboard pattern: arrows (and Home/End) move between tools.
      t.addEventListener('keydown', (e) => {
        const to = e.key === 'ArrowRight' ? (i + 1) % appTabs.length
          : e.key === 'ArrowLeft' ? (i + appTabs.length - 1) % appTabs.length
          : e.key === 'Home' ? 0 : e.key === 'End' ? appTabs.length - 1 : -1;
        if (to < 0) return;
        e.preventDefault();
        setApp(appTabs[to].dataset.app);
        appTabs[to].focus();
      });
    });
    document.getElementById('themeToggle').addEventListener('click', toggleTheme);
    document.getElementById('aboutBtn').addEventListener('click', showAbout);
    const langBtn = document.getElementById('langBtn');
    if (langBtn) langBtn.addEventListener('click', () => {
      const langs = I18n.available();
      const cur = I18n.getLang();
      const next = langs[(langs.indexOf(cur) + 1) % langs.length];
      I18n.setLang(next);
    });
    document.getElementById('backupBtn').addEventListener('click', showBackup);
    wireStorageHealth();
    wireOffline();
    wireErrors();

    wireShortcuts();
    // On the way out, save what is pending. Storage journals that write at
    // once: the IndexedDB write itself may not finish before the page is gone.
    window.addEventListener('pagehide', () => {
      Storage.beginFlush();
      flushAll();
      Storage.releaseWindow();
    });
    // A page kept in the back/forward cache comes back as it was, but it gave
    // up its turn to save on the way out.
    window.addEventListener('pageshow', (e) => {
      if (!e.persisted) return;
      Storage.claimWindow();
      if (Storage.role === 'secondary') showPaused();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushAll();
    });

    const ver = document.getElementById('statusVersion');
    if (ver) ver.textContent = `v${PO_VERSION.version} · ${PO_VERSION.date}`;

    // boot tools (each is independent). A tool that cannot restore its
    // documents must say so: an empty panel looks like an empty document.
    const bootTool = (name, tool) => tool.boot().catch(e => {
      console.error(name + ' boot:', e);
      UI.toast(name + ' could not restore its documents (' + (e.message || e) + '). '
        + 'Do not type into it; use Backup (🛟) first.', 'error', 12000);
    });
    try { await bootTool('Text Editor', TextEditor); } catch (e) { /* reported above */ }
    try { await bootTool('Writer', Writer); } catch (e) { /* reported above */ }
    try { await bootTool('Calc', Calc); } catch (e) { /* reported above */ }
    try { await bootTool('Impress', Impress); } catch (e) { /* reported above */ }
    try { await bootTool('PDF Tools', PdfTools); } catch (e) { /* reported above */ }
    try { await bootTool('Markdown', MarkdownReader); } catch (e) { /* reported above */ }

    if (Storage.role === 'secondary') showPaused();

    // Name each toolbar for assistive technology (the tools build theirs at boot).
    document.querySelectorAll('.tool-panel').forEach(panel => {
      panel.querySelectorAll('.toolbar, .md-toolbar').forEach(tb => {
        if (!tb.getAttribute('role')) tb.setAttribute('role', 'toolbar');
        if (!tb.getAttribute('aria-label')) tb.setAttribute('aria-label', (APP_LABELS[panel.dataset.app] || '') + ' toolbar');
      });
    });

    // Reopen on the tool that was in use last time.
    let last = 'text';
    try { last = localStorage.getItem('po:tool') || 'text'; } catch (e) { /* ignore */ }
    setApp(apps.includes(last) ? last : 'text');
    UI.toast(I18n.t('app.ready'), 'success', 4000);
  // ---- Command palette (Ctrl/Cmd+K) ----
  const COMMANDS = () => [
    { id: 'app:writer',   label: 'Switch to Writer',        run: () => setApp('writer') },
    { id: 'app:calc',     label: 'Switch to Calc',          run: () => setApp('calc') },
    { id: 'app:impress',  label: 'Switch to Impress',       run: () => setApp('impress') },
    { id: 'app:text',     label: 'Switch to Text Editor',   run: () => setApp('text') },
    { id: 'app:pdf',      label: 'Switch to PDF Tools',     run: () => setApp('pdf') },
    { id: 'app:markdown', label: 'Switch to Markdown',      run: () => setApp('markdown') },
    { id: 'theme',        label: 'Toggle dark / light theme', run: () => toggleTheme() },
    { id: 'backup',       label: 'Backup all documents',    run: () => backupNow() },
    { id: 'about',        label: 'About PocketOffice',      run: () => showAbout() },
    { id: 'shortcuts',   label: 'Keyboard shortcuts',      run: () => showShortcuts() },
  ];

  let cmdkBackdrop = null, cmdkActive = 0, cmdkFiltered = [];
  function closeCmdk() {
    if (cmdkBackdrop) { cmdkBackdrop.remove(); cmdkBackdrop = null; }
  }
  function openCmdk() {
    closeCmdk();
    cmdkBackdrop = document.createElement('div');
    cmdkBackdrop.className = 'cmdk-backdrop';
    const box = document.createElement('div');
    box.className = 'cmdk';
    const input = document.createElement('input');
    input.className = 'cmdk-input';
    input.type = 'text';
    input.placeholder = 'Type a command…';
    input.setAttribute('aria-label', 'Command palette');
    const list = document.createElement('ul');
    list.className = 'cmdk-list';
    box.appendChild(input);
    box.appendChild(list);
    cmdkBackdrop.appendChild(box);
    document.body.appendChild(cmdkBackdrop);

    const render = () => {
      const q = input.value.trim().toLowerCase();
      cmdkFiltered = COMMANDS().filter(c => !q || c.label.toLowerCase().includes(q));
      if (cmdkActive >= cmdkFiltered.length) cmdkActive = Math.max(0, cmdkFiltered.length - 1);
      list.innerHTML = '';
      if (!cmdkFiltered.length) {
        const li = document.createElement('li');
        li.className = 'cmdk-empty';
        li.textContent = 'No matching commands';
        list.appendChild(li);
        return;
      }
      cmdkFiltered.forEach((c, i) => {
        const li = document.createElement('li');
        li.className = 'cmdk-item' + (i === cmdkActive ? ' active' : '');
        li.textContent = c.label;
        li.addEventListener('click', () => runCmdk(i));
        list.appendChild(li);
      });
    };
    const runCmdk = (i) => {
      const c = cmdkFiltered[i];
      if (!c) return;
      closeCmdk();
      try { c.run(); } catch (e) { console.error(e); }
    };
    input.addEventListener('input', () => { cmdkActive = 0; render(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closeCmdk(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); cmdkActive = Math.min(cmdkFiltered.length - 1, cmdkActive + 1); render(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); cmdkActive = Math.max(0, cmdkActive - 1); render(); }
      else if (e.key === 'Enter') { e.preventDefault(); runCmdk(cmdkActive); }
    });
    cmdkBackdrop.addEventListener('click', (e) => { if (e.target === cmdkBackdrop) closeCmdk(); });
    render();
    input.focus();
  }

  document.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable);
    if (!typing && e.key === '?') { e.preventDefault(); showShortcuts(); return; }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      if (cmdkBackdrop) closeCmdk(); else openCmdk();
    }
  });

  });
})();
