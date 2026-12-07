/* ==========================================================================
   markdown.js — Markdown reader/editor: split-pane editor + live preview,
   print, export to HTML, autosave, undo/redo. Renders via marked (GFM).
   ========================================================================== */

const MarkdownReader = (() => {
  let source = '';            // the markdown text
  let docName = 'Untitled-1.md';
  let docHandle = null;
  let dirty = false;
  // rev counts the edits, to tell whether the draft changed during a save.
  let rev = 0;
  // How the file was encoded when it was opened, so it is saved back that way.
  let docEncoding = null;
  let viewMode = 'split';     // 'split' | 'read'
  let renderTimer = null;
  let autosaveTimer = null;
  let undoTimer = null;
  let undoArmed = false;

  const $ = (id) => document.getElementById(id);

  // ---------- Layout + toolbar ----------
  function buildUI() {
    const root = $('mdContent');
    root.innerHTML = `
      <div class="md-toolbar" id="mdToolbar"></div>
      <div class="md-split" id="mdSplit">
        <div class="md-editor-pane" id="mdEditorPane">
          <textarea class="md-editor" id="mdEditor" spellcheck="false"
            placeholder="# Type markdown here…&#10;&#10;Live preview appears on the right."
            aria-label="Markdown source editor"></textarea>
        </div>
        <div class="md-divider" id="mdDivider"></div>
        <div class="md-preview-pane" id="mdPreviewPane">
          <div class="md-preview" id="mdPreview" role="region" aria-label="Markdown preview" aria-live="polite"></div>
        </div>
      </div>`;
    buildToolbar();
    wireEditor();
  }

  function buildToolbar() {
    const tb = $('mdToolbar');
    const btn = (label, fn, title, primary = false) => UI.button(label, { title, primary, onClick: fn });
    const sep = UI.sep;
    tb.innerHTML = '';
    tb.appendChild(btn('📂 Open', openDoc, 'Open .md / .markdown / .txt'));
    tb.appendChild(btn('💾 Save', () => saveDoc(false), 'Save (Ctrl+S)'));
    tb.appendChild(btn('Save As…', () => saveDoc(true), 'Save As…'));
    tb.appendChild(sep());
    tb.appendChild(btn('↶', doUndo, 'Undo (Ctrl+Z)'));
    tb.appendChild(btn('↷', doRedo, 'Redo (Ctrl+Y)'));
    tb.appendChild(sep());
    const viewBtn = btn('⇆ Split', toggleView, 'Toggle split / read-only view');
    viewBtn.id = 'mdViewToggle';
    tb.appendChild(viewBtn);
    tb.appendChild(sep());
    tb.appendChild(btn('📥 Export ▾', exportMenu, 'Export to HTML'));
    tb.appendChild(btn('🖨️', () => printDoc(), 'Print the rendered document', true));
    // Doc name + dirty indicator on the right
    const name = document.createElement('span');
    name.className = 'tb-label';
    name.id = 'mdDocName';
    name.style.marginLeft = 'auto';
    name.textContent = docName + (dirty ? ' •' : '');
    tb.appendChild(name);
    // Status (word count) is in the global status bar via updateStatus()
  }

  // ---------- Rendering ----------
  function render() {
    const preview = $('mdPreview');
    if (!preview) return;
    let html;
    try {
      html = marked.parse(source, { gfm: true, breaks: true });
    } catch (e) {
      html = '<p><em>(markdown parse error: ' + (e.message || e) + ')</em></p>';
    }
    preview.innerHTML = sanitizeHtml(html);
    updateStatus();
  }
  function scheduleRender() {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(render, 150);
  }

  // Shared DOMPurify-based cleaner (storage.js). Links open in a new tab so
  // clicking one in the preview can't navigate PocketOffice away. The tick
  // boxes of task lists are kept, disabled: they are for reading.
  const sanitizeHtml = (html) => Sanitize.html(html, { newTabLinks: true, checkboxes: true });

  // ---------- Editor wiring ----------
  function wireEditor() {
    const ta = $('mdEditor');
    // beforeinput: the undo entry is the text as it was BEFORE the change
    // (see "Undo"). It used to be taken on `input`, after the change, so
    // typing "hello" and pressing Ctrl+Z left an "h" that could never be undone.
    ta.addEventListener('beforeinput', () => { armSnapshot(); startBurst(); });
    ta.addEventListener('input', () => {
      source = ta.value;
      scheduleRender();
      markDirty();
    });
    // Tab key inserts two spaces (common in markdown editors)
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        takeSnapshot();   // an edit of its own
        const s = ta.selectionStart, en = ta.selectionEnd;
        ta.value = ta.value.substring(0, s) + '  ' + ta.value.substring(en);
        ta.selectionStart = ta.selectionEnd = s + 2;
        source = ta.value; scheduleRender(); markDirty();
        endBurst();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault(); saveDoc(false);
      }
    });
  }

  // ---------- View toggle ----------
  function toggleView() {
    viewMode = viewMode === 'split' ? 'read' : 'split';
    applyViewMode();
  }
  function applyViewMode() {
    const split = $('mdSplit');
    const editorPane = $('mdEditorPane');
    const divider = $('mdDivider');
    const btn = $('mdViewToggle');
    if (viewMode === 'read') {
      split.classList.add('md-readmode');
      editorPane.style.display = 'none';
      divider.style.display = 'none';
      if (btn) btn.textContent = '✎ Edit';
    } else {
      split.classList.remove('md-readmode');
      editorPane.style.display = '';
      divider.style.display = '';
      if (btn) btn.textContent = '⇆ Split';
    }
  }

  // ---------- Open / Save / Export ----------
  async function openDoc() {
    // Opening a file replaces what is in the editor. A draft with changes
    // that are in no file cannot be brought back afterwards, so ask first.
    if (dirty) {
      const ok = await UI.confirm({
        title: 'Open a file?',
        message: 'This draft has changes that are not saved in a file. Opening a file replaces it, and the draft cannot be brought back.',
        okText: 'Discard draft and open', danger: true,
      });
      if (!ok) return;
    }
    try {
      const f = await FS.open({
        accept: [
          { description: 'Markdown / text', accept: {
            'text/markdown': ['.md', '.markdown'],
            'text/plain': ['.txt'],
          } },
        ],
      });
      const text = await f.text();
      source = text;
      docName = f.name;
      docHandle = f.handle || null;
      docEncoding = f.encoding;
      dirty = false;
      rev = 0;
      const ta = $('mdEditor');
      ta.value = source;
      ta.scrollTop = 0;
      render();
      updateName();
      // The opened file starts with an empty history: undo must not bring
      // back the draft that was just replaced.
      History.reset('markdown');
      endBurst();
      autosaveSoon();
      UI.toast(`Opened ${f.name}`, 'success');
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('Open failed: ' + (e.message || e), 'error');
    }
  }

  async function saveDoc(asNew) {
    source = $('mdEditor').value;
    const ext = (docName.split('.').pop() || 'md').toLowerCase();
    const outName = (ext === 'md' || ext === 'markdown' || ext === 'txt') ? docName
      : docName.replace(/\.[^.]*$/, '') + '.md';
    const mime = outName.endsWith('.txt') ? 'text/plain' : 'text/markdown';
    // The file is written back in the encoding it was opened in; one saved
    // under a new name (Save As…) is UTF-8.
    const out = Util.encodeForSave(source, asNew ? 'utf-8' : (docEncoding || 'utf-8'));
    // The file gets the draft as it is now. Should the draft change while the
    // save is still waiting, it must not be shown as saved: rev is compared.
    const revAt = rev;
    try {
      const res = await FS.save({ name: outName, mime, bytes: out.bytes, handle: asNew ? null : docHandle });
      if (res.handle) docHandle = res.handle;
      docName = (res.handle && res.handle.name) || outName;
      if (out.changed) {
        UI.toast(`Saved as UTF-8: the file was ${Util.encodingName(docEncoding)}, which cannot hold every character in it now.`, 'warn', 7000);
      }
      docEncoding = out.encoding;
      if (rev === revAt) dirty = false;
      updateName();
      autosaveSoon();
      UI.toast(res.downloaded ? `Downloaded ${docName}` : `Saved ${docName}`, 'success');
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('Save failed: ' + (e.message || e), 'error');
    }
  }

  function exportMenu() {
    const body = document.createElement('div');
    body.style.cssText = 'min-width:240px';
    body.innerHTML = `
      <p class="muted mb-10">Export the rendered document.</p>
      <div class="menu-col">
        <button class="tb-btn justify-start" data-x="html">🌐 Web page (.html)</button>
      </div>`;
    const d = UI.dialog({ title: 'Export', body, okText: 'Close', cancelText: null });
    d.el.querySelectorAll('[data-x]').forEach(b => b.onclick = () => { d.close(); doExport(b.dataset.x); });
  }

  async function doExport(fmt) {
    // The draft as it is at the moment of the click.
    source = $('mdEditor').value;
    const base = docName.replace(/\.[^.]+$/, '');
    if (fmt === 'html') {
      // Standalone HTML with the markdown styles inlined.
      const rendered = marked.parse(source, { gfm: true, breaks: true });
      const safe = sanitizeHtml(rendered);
      const css = previewCssForExport();
      const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(base)}</title>
<style>${css}</style>
</head><body>
<article class="md-preview">
${safe}
</article>
</body></html>`;
      const bytes = new TextEncoder().encode(html);
      try {
        await FS.save({ name: base + '.html', mime: 'text/html', bytes, handle: null });
        UI.toast(`Exported ${base}.html`, 'success');
      } catch (e) {
        if (e.name !== 'AbortError') UI.toast('Export failed: ' + (e.message || e), 'error');
      }
    }
  }
  function escapeHtml(s) {
    return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }
  // The CSS shipped with the exported HTML so it looks the same standalone.
  function previewCssForExport() {
    return `
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #1c1e22; background: #fff; line-height: 1.6; margin: 0; }
      .md-preview { max-width: 760px; margin: 40px auto; padding: 0 24px; font-size: 16px; }
      .md-preview h1 { font-size: 2em; border-bottom: 1px solid #eee; padding-bottom: .3em; margin-top: 0; }
      .md-preview h2 { font-size: 1.5em; border-bottom: 1px solid #eee; padding-bottom: .3em; }
      .md-preview h3 { font-size: 1.25em; }
      .md-preview h4 { font-size: 1em; }
      .md-preview a { color: #1668e6; }
      .md-preview code { font-family: Consolas, "Liberation Mono", Menlo, monospace; background: #f4f5f7; padding: 2px 5px; border-radius: 4px; font-size: .9em; }
      .md-preview pre { background: #f4f5f7; padding: 14px; border-radius: 6px; overflow: auto; }
      .md-preview pre code { background: none; padding: 0; }
      .md-preview blockquote { border-left: 4px solid #d7dae0; margin: 0; padding: 4px 16px; color: #5a606b; }
      .md-preview table { border-collapse: collapse; }
      .md-preview th, .md-preview td { border: 1px solid #d7dae0; padding: 6px 12px; }
      .md-preview th { background: #f4f5f7; }
      .md-preview img { max-width: 100%; }
      .md-preview hr { border: 0; border-top: 2px solid #eee; margin: 24px 0; }
    `;
  }

  // ---------- Print ----------
  let lastPrintAt = 0;
  function printDoc() {
    // Guard: a second window.print() while the dialog is still open closes it
    // (double-click on the button, or button + Ctrl+P). Ignore repeats <1s.
    const now = Date.now();
    if (now - lastPrintAt < 1000) return;
    lastPrintAt = now;
    // Ensure preview is up to date before printing.
    render();
    // In read mode the editor is already hidden; in split mode, the @media print
    // rule hides .md-editor-pane / .md-divider and flattens .md-preview.
    window.print();
  }

  // ---------- Undo ----------
  // As in Writer: an entry is the text as it was BEFORE a change, so the
  // snapshot is taken on `beforeinput`, while the editor still holds the old
  // text. Typing that comes in quick succession is one entry: the first
  // keystroke of a burst takes the snapshot, the entry closes after 600 ms.
  // An entry also remembers the caret and the scroll position: writing the
  // text back drops both, and the next letter would go in at the start.
  const undoState = () => ({ text: source, caret: saveCaret() });
  function saveCaret() {
    const ta = $('mdEditor');
    return ta ? [ta.selectionStart, ta.selectionEnd, ta.selectionDirection || 'none', ta.scrollTop] : null;
  }
  function restoreState(s) {
    if (typeof s === 'string') s = { text: s };   // an entry taken before the caret was recorded
    source = s.text;
    const ta = $('mdEditor');
    if (ta) {
      ta.value = source;
      const c = s.caret;
      if (c) {
        try {
          ta.setSelectionRange(Math.min(c[0], source.length), Math.min(c[1], source.length), c[2]);
          ta.scrollTop = c[3];
        } catch (e) { /* the caret lands at the start */ }
      }
    }
    render();
    markDirty();
  }
  // A change the tool makes itself (the Tab key): one entry, closed at once.
  function takeSnapshot() { endBurst(); armSnapshot(); }
  function armSnapshot() {
    if (undoArmed) return;
    undoArmed = true;
    History.snapshot('markdown', undoState(), restoreState);
  }
  function startBurst() {
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => { undoArmed = false; }, 600);
  }
  // After an undo or a redo the next change is a new entry, even when it
  // comes at once: that entry is what clears the redo branch, so typing on
  // must not be able to "redo" over it.
  function endBurst() { clearTimeout(undoTimer); undoArmed = false; }
  // One Ctrl+Z is one visible step. The entries hold the text as it was before
  // each change, so after "undo, change, undo" the next entry holds the text
  // that is already showing; such an entry is stepped over.
  function step(where) {
    const text = $('mdEditor').value;
    do { History[where]('markdown'); } while ($('mdEditor').value === text && History.can('markdown')[where]);
  }
  function doUndo() { endBurst(); step('undo'); }
  function doRedo() { endBurst(); step('redo'); }

  // ---------- Dirty + autosave + status ----------
  function markDirty() {
    rev++;
    if (!dirty) { dirty = true; updateName(); }
    autosaveSoon();
    updateStatus();
  }
  function updateName() {
    const el = $('mdDocName');
    if (el) el.textContent = docName + (dirty ? ' •' : '');
  }
  // The status bar belongs to the tool on screen. (Rendering used to write
  // Markdown's counts there at any time, including at start-up, over the
  // counts of the tool that was actually open.)
  function updateStatus() {
    const info = $('statusInfo');
    const panel = $('panel-markdown');
    if (!info || !panel || !panel.classList.contains('active')) return;
    const words = source.trim() ? source.trim().split(/\s+/).length : 0;
    const lines = source.split('\n').length;
    info.textContent = `${lines} lines · ${words} words · ${source.length} chars`;
  }
  function autosaveSoon() {
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(autosaveNow, 800);
  }
  async function autosaveNow() {
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
    try {
      // The file handle is kept so Ctrl+S after a restart saves in place.
      const saved = await Util.saveWithHandles('markdown:doc', { source, name: docName, handle: docHandle, dirty, encoding: docEncoding },
        (r) => Object.assign({}, r, { handle: null }));
      // false: another window of PocketOffice owns the stored draft.
      if (saved === false) return;
      const el = $('statusAutosave');
      if (el) {
        const t = new Date().toLocaleTimeString();
        el.textContent = `autosaved ${t}`;
        setTimeout(() => { if (el.textContent === `autosaved ${t}`) el.textContent = ''; }, 2000);
      }
    } catch (e) { /* ignore */ }
  }

  // ---------- Boot ----------
  async function boot() {
    buildUI();
    // Undo and redo both restore through here; each entry also remembers the
    // caret (see undoState).
    History.registerCurrentSnapshot('markdown', undoState, restoreState);
    History.reset('markdown');
    // Restore last session.
    try {
      const saved = await Storage.load('markdown:doc');
      if (saved && typeof saved.source === 'string') {
        source = saved.source;
        if (saved.name) docName = saved.name;
        if (saved.handle && typeof saved.handle === 'object') docHandle = saved.handle;
        if (typeof saved.encoding === 'string') docEncoding = saved.encoding.slice(0, 32);
        dirty = !!saved.dirty;
        $('mdEditor').value = source;
        render();
        updateName();
      } else {
        // Seed with a friendly starter doc so the preview isn't blank.
        source = starterDoc();
        $('mdEditor').value = source;
        render();
      }
    } catch (e) { /* ignore */ }
  }

  function starterDoc() {
    return `# Welcome to Markdown

This is a **live** markdown editor — type on the left, see the rendered result on the right.

## What you can do

- **Bold**, *italic*, ~~strikethrough~~
- \`inline code\` and code blocks:
\`\`\`
function hello() {
  console.log("hi");
}
\`\`\`
- [Links](https://example.com)
- Task lists:
  - [x] Render markdown
  - [x] Print the result
  - [ ] Add syntax highlighting

## Tables

| Format | Reads | Writes |
|--------|-------|--------|
| .md    | ✓     | ✓      |
| .html  | —     | ✓      |

> Tip: use the **🖨️ Print** button (or Ctrl+P) to print or save as PDF.
`;
  }

  function onActivate() {
    // The status bar shows this tool's counts from now on.
    setTimeout(() => { if ($('mdEditor')) $('mdEditor').focus(); updateStatus(); }, 0);
  }

  // Called when the page is being hidden or closed: write any pending
  // autosave now rather than losing the last 800 ms of typing.
  function flush(force) {
    if (force || autosaveTimer) return autosaveNow();
  }

  return { boot, onActivate, flush, undo: doUndo, redo: doRedo };
})();
