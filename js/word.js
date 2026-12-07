/* ==========================================================================
   word.js — Writer: a rich-text word processor using contentEditable.
   Toolbar with formatting, table/image/link, page breaks, a running
   header/footer, find&replace, autosave, and export to .html / .txt /
   .pdf (jsPDF) / .docx (docx lib).
   ========================================================================== */

const Writer = (() => {
  // Open documents: { id, name, handle, dirty, html, header, footer }. The
  // active tab's content lives in the editor DOM; inactive tabs park theirs
  // in .html. header/footer are one-line templates printed on every page;
  // they may use {page}, {pages}, {title} and {date}.
  const docs = [];
  let activeId = null;
  let docSeq = 1;
  const closedDocs = [];       // recently closed, for Ctrl+Shift+T reopen
  let autosaveTimer = null;
  let tabs = null;            // shared tab strip (see Tabs in storage.js)

  const $ = (id) => document.getElementById(id);
  let editor = null;          // the contenteditable div

  function activeDoc() { return docs.find(d => d.id === activeId); }
  function docKey() { return 'writer:' + activeId; }
  // A pristine untitled tab (never typed in, never saved) can be reused in
  // place when opening a file — browser-style.
  function isPristine() {
    const d = activeDoc();
    return !!d && !d.dirty && /^Untitled-\d+\.html$/.test(d.name) &&
      editor.textContent.trim() === '' && !editor.querySelector('img, table, hr, a');
  }

  // ----- Toolbar definition (rendered into #writerToolbar) -----
  const SIZES = [1, 2, 3, 4, 5, 6, 7];   // document.execCommand fontSize uses 1..7

  function buildToolbar() {
    const tb = $('writerToolbar');
    tb.innerHTML = '';

    const group = (items) => {
      const g = document.createElement('span');
      g.className = 'tb-group';
      items.forEach(i => g.appendChild(i));
      tb.appendChild(g);
      tb.appendChild(UI.sep());
    };
    const btn = (label, cmd, title, opts = {}) => {
      const b = UI.button(label, { title, primary: opts.primary, iconOnly: opts.iconOnly, html: opts.html });
      b.onclick = () => { editor.focus(); run(cmd, opts.value); };
      return b;
    };

    // File group
    group([
      btn('＋ New', 'new', 'New document'),
      btn('📂 Open', 'open', 'Open…'),
      btn('💾 Save', 'save', 'Save (Ctrl+S)'),
      btn('Save As…', 'saveas', 'Save As…'),
      btn('Export ▾', 'export', 'Export to .docx / .pdf', { iconOnly: false }),
      btn('🖨️', 'print', 'Print'),
    ]);

    // Undo/redo
    const undoBtn = UI.button('↶', { title: 'Undo (Ctrl+Z)', iconOnly: true, onClick: () => { editor.focus(); doUndo(); } });
    const redoBtn = UI.button('↷', { title: 'Redo (Ctrl+Y)', iconOnly: true, onClick: () => { editor.focus(); doRedo(); } });
    group([undoBtn, redoBtn]);

    // Font + size
    const fontSel = document.createElement('select');
    fontSel.className = 'tb-select';
    fontSel.innerHTML = Fonts.options('Calibri');
    fontSel.style.minWidth = '130px';
    fontSel.setAttribute('aria-label', 'Font');
    fontSel.onchange = () => { editor.focus(); run('fontname', fontSel.value); };
    const sizeSel = document.createElement('select');
    sizeSel.className = 'tb-select';
    sizeSel.style.width = '60px';
    sizeSel.setAttribute('aria-label', 'Font size');
    sizeSel.innerHTML = SIZES.map(s => `<option value="${s}">${s}</option>`).join('');
    sizeSel.value = 3;
    sizeSel.onchange = () => { editor.focus(); run('fontsize', sizeSel.value); };
    group([fontSel, sizeSel]);

    // Inline format
    group([
      btn('<b>B</b>', 'bold', 'Bold (Ctrl+B)', { html: true }),
      btn('<i>I</i>', 'italic', 'Italic (Ctrl+I)', { html: true }),
      btn('<u>U</u>', 'underline', 'Underline (Ctrl+U)', { html: true }),
      btn('<s>S</s>', 'strikeThrough', 'Strikethrough', { html: true }),
      btn('🎨', 'foreColor', 'Text color', { value: null }),
      btn('🟡', 'hiliteColor', 'Highlight', { value: null }),
    ]);

    // Block format
    const blockSel = document.createElement('select');
    blockSel.className = 'tb-select';
    blockSel.style.minWidth = '110px';
    blockSel.setAttribute('aria-label', 'Paragraph style');
    blockSel.innerHTML = `
      <option value="p">Paragraph</option>
      <option value="h1">Heading 1</option>
      <option value="h2">Heading 2</option>
      <option value="h3">Heading 3</option>
      <option value="h4">Heading 4</option>
      <option value="pre">Code</option>
      <option value="blockquote">Quote</option>`;
    blockSel.onchange = () => {
      editor.focus();
      const v = blockSel.value;
      if (v === 'pre' || v === 'blockquote') run('formatBlock', '<' + v + '>');
      else run('formatBlock', '<' + v + '>');
    };
    group([blockSel]);

    // Alignment + list
    group([
      btn('⬅', 'justifyLeft', 'Align left'),
      btn('⬌', 'justifyCenter', 'Center'),
      btn('➡', 'justifyRight', 'Align right'),
      btn('⚖', 'justifyFull', 'Justify'),
      btn('•≡', 'insertUnorderedList', 'Bulleted list'),
      btn('1.≡', 'insertOrderedList', 'Numbered list'),
      btn('⇥', 'indent', 'Increase indent'),
      btn('⇤', 'outdent', 'Decrease indent'),
    ]);

    // Insert
    group([
      btn('🔗', 'createLink', 'Insert link', { value: null }),
      btn('🖼️', 'insertImage', 'Insert image', { value: null }),
      btn('▦', 'insertTable', 'Insert table'),
      btn('―', 'insertHorizontalRule', 'Horizontal rule'),
      btn('⤓ Page break', 'pageBreak', 'Insert page break (Ctrl+Enter)'),
      btn('▤ Header/footer', 'pageSetup', 'Header and footer for printing and export'),
      btn('Comment', 'comment', 'Add a comment to the selection'),
      btn('Comments', 'comments', 'View comments'),
    ]);

    // Tools
    group([
      btn('🔍', 'find', 'Find & replace'),
      btn('🧹', 'removeFormat', 'Clear formatting'),
    ]);

    // Status: dirty indicator (re-used)
    const name = document.createElement('span');
    name.className = 'tb-label';
    name.id = 'writerDocName';
    name.style.marginLeft = 'auto';
    const d0 = activeDoc();
    name.textContent = (d0 ? d0.name : '') + (d0 && d0.dirty ? ' •' : '');
    tb.appendChild(name);
  }

  // ----- Command runner (delegates to execCommand or shows a dialog) -----
  async function run(cmd, value) {
    switch (cmd) {
      case 'new':        return newDoc();
      case 'open':       return openDoc();
      case 'save':       return saveDoc(false);
      case 'saveas':     return saveDoc(true);
      case 'export':     return exportMenu();
      case 'print':      return printDoc();
      case 'find':       return findReplace();
      case 'foreColor': {
        const c = await pickColor('Text color'); if (c) exec('foreColor', c); return;
      }
      case 'hiliteColor': {
        const c = await pickColor('Highlight'); if (c) exec('hiliteColor', c); return;
      }
      case 'createLink': {
        const url = await UI.prompt({ title: 'Insert link', label: 'URL', value: 'https://' });
        if (url) exec('createLink', url); return;
      }
      case 'insertImage': {
        // Offer file-from-disk (default) or URL. The disk path uses the shared
        // FS picker + Util.bytesToBase64 to produce a data URL.
        const body = document.createElement('div');
        body.style.cssText = 'min-width:320px';
        body.innerHTML = `
          <p class="muted mb-12">Insert an image from your computer or by URL.</p>
          <div class="flex-row">
            <button class="tb-btn primary flex-1" id="imgFile">📂 From file…</button>
            <button class="tb-btn flex-1" id="imgUrl">🔗 From URL…</button>
          </div>`;
        const d = UI.dialog({ title: 'Insert image', body, okText: 'Cancel', cancelText: null });
        d.el.querySelector('[data-act=ok]').textContent = 'Close';
        d.el.querySelector('#imgFile').onclick = async () => {
          d.close();
          try {
            const f = await FS.open({ accept: [{ description: 'Image', accept: { 'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'], 'image/gif': ['.gif'], 'image/webp': ['.webp'] } }] });
            const dataUrl = Util.bytesToBase64(f.bytes, f.name);
            exec('insertImage', dataUrl);
          } catch (e) { if (e.name !== 'AbortError') UI.toast('Image failed: ' + e.message, 'error'); }
        };
        d.el.querySelector('#imgUrl').onclick = async () => {
          d.close();
          const url = await UI.prompt({ title: 'Insert image from URL', label: 'URL', value: 'https://' });
          if (url) exec('insertImage', url);
        };
        return;
      }
      case 'insertTable': return insertTable();
      case 'pageBreak':   return insertPageBreak();
      case 'pageSetup':   return pageSetup();
      case 'comment':   return addComment();
      case 'comments':  return showComments();
      default:
        exec(cmd, value);
    }
  }

  function exec(cmd, value) {
    editor.focus();
    // A toolbar command is an undo entry of its own (see armSnapshot): open
    // one now, while the document is still unchanged, so that the command's
    // own beforeinput event does not add a second entry for the same change.
    if (cmd !== 'undo' && cmd !== 'redo') takeSnapshot();
    // document.execCommand is deprecated but still the only reliable way to
    // apply rich-text formatting in a contentEditable surface. Wrap it so
    // the tool degrades gracefully if the API is ever removed.
    if (typeof document.execCommand !== 'function') {
      UI.toast('Formatting is not supported in this browser (missing execCommand)', 'error');
      return;
    }
    // Some browsers want styleWithCSS on for color/hilite.
    try { document.execCommand('styleWithCSS', false, (cmd === 'foreColor' || cmd === 'hiliteColor') + ''); } catch (e) {}
    document.execCommand(cmd, false, value === undefined ? null : value);
    markDirty();
    updateToolbarState();
  }

  function pickColor(title) {
    return new Promise((resolve) => {
      const palette = ['#000000','#444444','#666666','#999999','#cccccc','#ffffff',
        '#ff0000','#ff9900','#ffff00','#00cc00','#0066cc','#6633cc','#cc0099',
        '#e6194b','#3cb44b','#ffe119','#4363d8','#f58231','#911eb4','#42d4f4',
        '#f032e6','#9a6324','#800000','#808000','#000075','#469990'];
      const body = document.createElement('div');
      body.style.cssText = 'display:grid;grid-template-columns:repeat(8,1fr);gap:4px;';
      palette.forEach(c => {
        const sw = document.createElement('button');
        sw.className = 'tb-btn';
        sw.style.cssText = `width:30px;height:30px;background:${c};border:1px solid #ccc;padding:0;`;
        sw.title = c;
        sw.setAttribute('aria-label', 'Colour ' + c);
        sw.onclick = () => { d.close(); resolve(c); };
        body.appendChild(sw);
      });
      const d = UI.dialog({ title, body, okText: 'None', cancelText: 'Cancel',
        onOk: () => { resolve(null); }, onCancel: () => { resolve(null); } });
    });
  }

  // Build the table as real DOM nodes with styles set via the .style property
  // rather than an HTML string with style="" baked in. The border/padding
  // need to be inline (not a CSS class) so the table still looks right when
  // Writer exports to a standalone .html file, which carries no stylesheet —
  // but a style="" attribute parsed out of a markup string needs
  // 'unsafe-inline' in the CSP style-src directive, while the exact same
  // attribute set via element.style.* does not, and still serializes into
  // outerHTML/innerHTML identically. So build nodes, not markup.
  function buildTable(rows, cols) {
    const table = document.createElement('table');
    table.style.borderCollapse = 'collapse';
    table.style.border = '1px solid #888';
    table.style.width = '100%';
    for (let i = 0; i < rows; i++) {
      const tr = document.createElement('tr');
      for (let j = 0; j < cols; j++) {
        const td = document.createElement('td');
        td.style.border = '1px solid #888';
        td.style.padding = '6px';
        td.style.minWidth = '60px';
        td.innerHTML = '&nbsp;';
        tr.appendChild(td);
      }
      table.appendChild(tr);
    }
    return table;
  }

  // Insert a node at the current caret inside `editor` (or at its end if the
  // selection isn't inside it), then place the caret in a fresh paragraph
  // right after it.
  function insertNodeInEditor(node) {
    const sel = window.getSelection();
    let range;
    if (sel && sel.rangeCount && editor.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      range = sel.getRangeAt(0);
    } else {
      range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
    }
    range.deleteContents();
    range.insertNode(node);
    const p = document.createElement('p');
    p.innerHTML = '<br>';
    node.after(p);
    const after = document.createRange();
    after.setStart(p, 0);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);
  }

  // ----- Page breaks -----
  // A page break is <hr class="page-break">: it cannot be typed into, a
  // Backspace removes it, and its inline break-after style still works when
  // the document is saved as a standalone .html and printed elsewhere.
  function stylePageBreak(hr) {
    hr.style.pageBreakAfter = 'always';
    hr.style.breakAfter = 'page';
    hr.setAttribute('aria-label', 'Page break');
  }
  const fixPageBreaks = () => editor.querySelectorAll('hr.page-break').forEach(stylePageBreak);
  function insertPageBreak() {
    editor.focus();
    takeSnapshot();   // one undo entry of its own
    const hr = document.createElement('hr');
    hr.className = 'page-break';
    stylePageBreak(hr);
    // Break after the block the caret is in (or at the end of the document).
    const sel = window.getSelection();
    let block = sel && sel.rangeCount && editor.contains(sel.anchorNode) ? sel.anchorNode : null;
    while (block && block.parentNode !== editor) block = block.parentNode;
    if (block) block.after(hr); else editor.appendChild(hr);
    const p = document.createElement('p');
    p.innerHTML = '<br>';
    hr.after(p);
    const r = document.createRange();
    r.setStart(p, 0);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    markDirty();
    endBurst();   // typing at once afterwards is its own undo step
  }

  // ----- Comments -----
  function addComment() {
    const sel = window.getSelection();
    const text = sel && sel.rangeCount && !sel.isCollapsed && editor.contains(sel.anchorNode) ? sel.toString().trim() : '';
    if (!text) { UI.toast('Select some text first', 'warn'); return; }
    const note = window.prompt('Comment on: "' + text.slice(0, 60) + (text.length > 60 ? '...' : '') + '"');
    if (note === null || note.trim() === '') return;
    const d = activeDoc();
    if (!d.comments) d.comments = [];
    d.comments.push({ id: 'c' + Date.now(), text, note: note.trim(), date: new Date().toISOString() });
    d.dirty = true;
    autosaveSoon();
    UI.toast('Comment added', 'success', 1800);
  }
  function showComments() {
    const d = activeDoc();
    const comments = d.comments || [];
    const body = document.createElement('div');
    body.className = 'about-body';
    if (!comments.length) {
      body.innerHTML = '<p class="muted">No comments yet. Select text and click Comment.</p>';
    } else {
      const ul = document.createElement('ul');
      ul.style.listStyle = 'none';
      ul.style.padding = '0';
      comments.forEach(c => {
        const li = document.createElement('li');
        li.style.margin = '8px 0';
        li.style.borderBottom = '1px solid var(--border)';
        li.style.paddingBottom = '8px';
        const q = document.createElement('div');
        q.style.fontStyle = 'italic';
        q.textContent = '"' + c.text + '"';
        const n = document.createElement('div');
        n.textContent = c.note;
        const meta = document.createElement('div');
        meta.className = 'muted small';
        meta.textContent = new Date(c.date).toLocaleString();
        const del = UI.button('Delete', { onClick: () => {
          d.comments = (d.comments || []).filter(x => x.id !== c.id);
          d.dirty = true;
          autosaveSoon();
          showComments();
        } });
        li.append(q, n, meta, del);
        ul.appendChild(li);
      });
      body.appendChild(ul);
    }
    UI.dialog({ title: 'Comments', body, okText: 'Close', cancelText: null });
  }

  // ----- Header & footer -----
  const pageInfo = () => {
    const d = activeDoc() || {};
    return { header: d.header || '', footer: d.footer || '', title: stripExt(d.name || ''), date: new Date().toLocaleDateString() };
  };
  function pageSetup() {
    const d = activeDoc();
    if (!d) return;
    const body = document.createElement('div');
    body.style.cssText = 'min-width:380px';
    body.innerHTML = `
      <p class="muted small">One line at the top and bottom of every page when you print or export to PDF or Word.</p>
      <div class="row"><label for="psHead">Header</label><input type="text" id="psHead" maxlength="200" placeholder="e.g. {title}"></div>
      <div class="row"><label for="psFoot">Footer</label><input type="text" id="psFoot" maxlength="200" placeholder="e.g. Page {page} of {pages}"></div>
      <p class="muted small">You can use <b>{page}</b>, <b>{pages}</b>, <b>{title}</b> and <b>{date}</b>.
        <button class="tb-btn" id="psNumbers" type="button">Add page numbers</button></p>`;
    const head = body.querySelector('#psHead'), foot = body.querySelector('#psFoot');
    head.value = d.header || '';
    foot.value = d.footer || '';
    body.querySelector('#psNumbers').onclick = () => { foot.value = 'Page {page} of {pages}'; };
    UI.dialog({
      title: 'Header & footer', body, okText: 'Apply',
      onOk: () => {
        const h = head.value.trim(), f = foot.value.trim();
        if (h === (d.header || '') && f === (d.footer || '')) return;
        d.header = h; d.footer = f;
        markDirty();
        UI.toast(h || f ? 'Header/footer set — it appears when you print or export.' : 'Header/footer removed.', 'success');
      },
    });
    setTimeout(() => head.focus(), 0);
  }
  // Printing: Chromium (131+) draws @page margin boxes, so the header and
  // footer are injected as a temporary stylesheet while Writer prints.
  const cssString = (s) => '"' + String(s).replace(/[\\"]/g, '\\$&').replace(/[\r\n]+/g, ' ') + '"';
  function pageCss() {
    const info = pageInfo();
    const content = (tpl) => DocExport.headerParts(tpl, info)
      .map(x => typeof x === 'string' ? cssString(x) : 'counter(' + x.field + ')').join(' ') || 'none';
    const box = 'font: 9pt sans-serif; color: #666;';
    return '@page {' +
      (info.header ? ' @top-center { content: ' + content(info.header) + '; ' + box + ' }' : '') +
      (info.footer ? ' @bottom-center { content: ' + content(info.footer) + '; ' + box + ' }' : '') + ' }';
  }
  function wirePrintHeader() {
    window.addEventListener('beforeprint', () => {
      document.getElementById('writerPageStyle')?.remove();
      const panel = $('panel-writer');
      const info = pageInfo();
      if (!panel || !panel.classList.contains('active') || !(info.header || info.footer)) return;
      const st = document.createElement('style');
      st.id = 'writerPageStyle';
      st.textContent = pageCss();
      document.head.appendChild(st);
    });
    window.addEventListener('afterprint', () => document.getElementById('writerPageStyle')?.remove());
  }

  function insertTable() {
    const body = document.createElement('div');
    body.innerHTML = `<div class="row"><label>Rows</label><input type="number" id="tR" value="3" min="1" max="50"></div>
                      <div class="row"><label>Columns</label><input type="number" id="tC" value="3" min="1" max="20"></div>`;
    UI.dialog({
      title: 'Insert table', body, okText: 'Insert',
      onOk: () => {
        const r = +body.querySelector('#tR').value || 3;
        const c = +body.querySelector('#tC').value || 3;
        editor.focus();
        insertNodeInEditor(buildTable(r, c));
        markDirty();
      }
    });
  }

  // ----- Find & replace -----
  // Works on the document's own text only. It used to call window.find,
  // which searches the whole page: looking for "New" selected the toolbar's
  // "New document" button, and Replace renamed it. Matching ignores case,
  // for Find and Replace alike.
  function findReplace() {
    const body = document.createElement('div');
    body.style.cssText = 'min-width:380px';
    body.innerHTML = `
      <div class="row"><label for="frFind">Find</label><input type="text" id="frFind"></div>
      <div class="row"><label for="frRepl">Replace</label><input type="text" id="frRepl"></div>
      <div class="actions justify-start mt-8">
        <button class="tb-btn" id="frNext">Find next</button>
        <button class="tb-btn" id="frOne">Replace</button>
        <button class="tb-btn primary" id="frAll">Replace all</button>
        <span class="tb-label" id="frInfo"></span>
      </div>
      <p class="muted small">Searches this document. Upper and lower case are treated the same.</p>`;
    const dlg = UI.dialog({ title: 'Find & replace', body, okText: 'Close', cancelText: null,
      onOk: () => {} });
    dlg.el.querySelector('[data-act=cancel]')?.remove();

    const findInp = body.querySelector('#frFind');
    const replInp = body.querySelector('#frRepl');
    const info = body.querySelector('#frInfo');
    const sel = window.getSelection();

    // The document's text as one string, with each text node's position in it.
    function textIndex() {
      const nodes = [];
      let text = '';
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) { nodes.push({ node: n, start: text.length }); text += n.data; }
      return { text, nodes };
    }
    // Character offset of a point in the document (-1: the point is outside it).
    function offsetOf(node, offset) {
      if (!editor.contains(node)) return -1;
      const { text, nodes } = textIndex();
      if (node.nodeType === 3) {
        const at = nodes.find(x => x.node === node);
        return at ? at.start + offset : text.length;
      }
      const child = node.childNodes[offset];
      const next = child ? nodes.find(x => child === x.node || child.contains(x.node)) : null;
      return next ? next.start : text.length;
    }
    // The first match at or after `from`; past the end it wraps around.
    function findFrom(from) {
      const needle = findInp.value;
      if (!needle) return null;
      const { text, nodes } = textIndex();
      const hay = text.toLowerCase(), want = needle.toLowerCase();
      let start = hay.indexOf(want, Math.max(0, Math.min(from, text.length)));
      if (start < 0 && from > 0) start = hay.indexOf(want);
      if (start < 0) return null;
      return { start, end: start + needle.length, nodes };
    }
    function rangeOf(m, start, end) {
      const point = (off) => {
        for (let i = m.nodes.length - 1; i >= 0; i--) if (m.nodes[i].start <= off) return [m.nodes[i].node, Math.min(off - m.nodes[i].start, m.nodes[i].node.data.length)];
        return [editor, 0];
      };
      const r = document.createRange();
      r.setStart(...point(start));
      r.setEnd(...point(end));
      return r;
    }
    function findNext() {
      const m = findFrom(sel.rangeCount ? offsetOf(sel.focusNode, sel.focusOffset) + (sel.isCollapsed ? 0 : 1) : 0);
      if (!m) { info.textContent = 'No matches'; return null; }
      const r = rangeOf(m, m.start, m.end);
      sel.removeAllRanges(); sel.addRange(r);
      editor.focus({ preventScroll: true });
      const block = r.startContainer.parentElement;
      if (block && block.scrollIntoView) block.scrollIntoView({ block: 'nearest' });
      info.textContent = 'Found';
      return m;
    }
    // The caller takes the undo entry: Replace all is one entry, not one per
    // occurrence.
    function replaceRange(r) {
      r.deleteContents();
      const t = document.createTextNode(replInp.value);
      r.insertNode(t);
      markDirty();
      const after = document.createRange();
      after.setStartAfter(t); after.collapse(true);
      sel.removeAllRanges(); sel.addRange(after);
    }
    function replaceOne() {
      if (!findInp.value) return;
      // Replace what Find selected, if it is still selected; otherwise find first.
      if (sel.rangeCount && editor.contains(sel.anchorNode) && sel.toString().toLowerCase() === findInp.value.toLowerCase()) {
        takeSnapshot();
        replaceRange(sel.getRangeAt(0));
        endBurst();   // one entry for the replacement
      }
      findNext();
    }
    function replaceAll() {
      if (!findInp.value) return;
      takeSnapshot();
      let count = 0, from = 0, m;
      // Stop once the search has wrapped around to where it started.
      while ((m = findFrom(from)) && m.start >= from && count < 20000) {
        replaceRange(rangeOf(m, m.start, m.end));
        count++;
        from = m.start + replInp.value.length;
      }
      endBurst();   // typing at once afterwards is its own undo step
      info.textContent = `Replaced ${count} occurrence${count === 1 ? '' : 's'}`;
    }
    body.querySelector('#frNext').onclick = findNext;
    body.querySelector('#frOne').onclick = replaceOne;
    body.querySelector('#frAll').onclick = replaceAll;
    findInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); findNext(); } });
    findInp.focus();
  }

  // ----- Open / Save / Export -----
  // Start a fresh document in a new tab (nothing is discarded).
  function newDoc() {
    addDoc();
    editor.focus();
  }

  function addDoc({ name = null, html = '<p><br></p>', handle = null, header = '', footer = '', encoding = null } = {}) {
    const n = docSeq++;
    const id = 'w' + n;
    if (!name) name = 'Untitled-' + n + '.html';
    // rev counts the edits made to the document (see afterSave).
    const doc = { id, name, handle, dirty: false, html, header, footer, encoding, comments: [], rev: 0 };
    docs.push(doc);
    activateDoc(id);
    autosaveSoon();   // persist the new tab in the session manifest soon
    return doc;
  }

  function activateDoc(id) {
    const cur = activeDoc();
    if (cur) cur.html = editor.innerHTML;
    activeId = id;
    const d = activeDoc();
    editor.innerHTML = d.html || '<p><br></p>';
    fixPageBreaks();
    endBurst();   // a fresh tab starts a fresh undo entry
    // Initialize undo once per document — switching tabs must NOT wipe a
    // doc's accumulated undo stack, so guard with a per-doc flag.
    if (!d.historyReady) {
      History.reset('writer:' + id);
      // Undo and redo both restore through here; each entry also remembers
      // where the caret was (see undoState).
      History.registerCurrentSnapshot('writer:' + id, undoState, restoreState);
      d.historyReady = true;
    }
    updateName(); renderTabs(); updateStatus();
  }

  function closeDoc(id) {
    const i = docs.findIndex(d => d.id === id);
    if (i < 0) return;
    const d = docs[i];
    const doClose = () => {
      // Park the closed doc for Ctrl+Shift+T reopen (content snapshot first).
      d.html = d.id === activeId ? editor.innerHTML : d.html;
      closedDocs.unshift({ id: d.id, name: d.name, handle: d.handle, dirty: d.dirty, html: d.html, header: d.header || '', footer: d.footer || '', encoding: d.encoding || null, comments: d.comments || [] });
      if (closedDocs.length > 10) closedDocs.length = 10;
      docs.splice(i, 1);
      if (activeId === id) {
        activeId = null;
        if (docs.length) activateDoc(docs[Math.max(0, i - 1)].id);
        else addDoc();
      } else {
        renderTabs();
      }
      autosaveSoon();
    };
    if (d.dirty) {
      UI.confirm({ title: `Close ${d.name}?`, message: 'Unsaved changes will be lost.', okText: 'Close anyway', danger: true })
        .then(ok => { if (ok) doClose(); });
    } else {
      doClose();
    }
  }

  // Reopen the most recently closed document (Ctrl+Shift+T).
  function reopenDoc() {
    if (!closedDocs.length) { UI.toast('No recently closed documents', 'info'); return; }
    const d = closedDocs.shift();
    docs.push({ id: d.id, name: d.name, handle: d.handle, dirty: d.dirty, html: d.html, header: d.header || '', footer: d.footer || '', encoding: d.encoding || null, comments: d.comments || [], rev: 0 });
    activateDoc(d.id);
    autosaveSoon();
    UI.toast(`Reopened ${d.name}`, 'success');
  }

  function renderTabs() {
    if (!tabs) return;
    tabs.render(docs.map(d => ({ id: d.id, name: d.name, dirty: d.dirty })), activeId);
  }

  // Drag-to-reorder callback from the shared tab strip.
  function reorderDocs(fromId, toId) {
    const from = docs.findIndex(d => d.id === fromId);
    const to = docs.findIndex(d => d.id === toId);
    if (from < 0 || to < 0 || from === to) return;
    const [moved] = docs.splice(from, 1);
    docs.splice(to, 0, moved);
    renderTabs();
    autosaveSoon();
  }

  // Load opened file content into the pristine active tab, or a new tab.
  // encoding: how a plain-text file was encoded, so it is saved back that way.
  function openIntoDoc(name, handle, html, { header = '', footer = '', encoding = null } = {}) {
    if (isPristine()) {
      const d = activeDoc();
      editor.innerHTML = html;
      fixPageBreaks();
      d.name = name; d.handle = handle; d.dirty = false;
      d.header = header; d.footer = footer; d.encoding = encoding;
      History.reset(docKey());
      endBurst();   // typing into the opened file starts a fresh undo entry
      updateName(); renderTabs(); autosaveSoon(); updateStatus();
    } else {
      addDoc({ name, handle, html, header, footer, encoding });
    }
  }
  // Header/footer travel in a saved .html as <meta name="po:header|po:footer">.
  function metaTag(name, value) {
    return value ? '<meta name="po:' + name + '" content="' + escapeHtml(value) + '">' : '';
  }
  function readMeta(htmlText, name) {
    const m = new RegExp('<meta\\s+name="po:' + name + '"\\s+content="([^"]*)"', 'i').exec(htmlText);
    if (!m) return '';
    return m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').slice(0, 200);
  }
  function htmlFile(title, d) {
    return '<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>' + escapeHtml(title) + '</title>' +
      metaTag('header', d.header) + metaTag('footer', d.footer) +
      '</head><body>\n' + editor.innerHTML + '\n</body></html>';
  }

  async function openDoc() {
    try {
      const f = await FS.open({
        accept: [
          // Word's old .doc format is not listed: the converter reads .docx only.
          { description: 'Documents', accept: {
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
            'text/html': ['.html', '.htm'],
            'text/plain': ['.txt'],
            'application/pdf': ['.pdf'],
          } },
        ],
      });
      const name = f.name.toLowerCase();
      const ext = name.split('.').pop();
      if (ext === 'pdf') {
        // Switch to PDF viewer and load it there
        document.querySelector('.app-tab[data-app=pdf]').click();
        UI.toast('PDFs open in the PDF Tools tab. Switching…', 'warn');
        return;
      }
      if (ext === 'docx' || ext === 'doc') {
        await openDocx(f);
        return;
      }
      const text = await f.text();
      if (ext === 'html' || ext === 'htm') {
        openIntoDoc(f.name, f.handle || null, Sanitize.html(Sanitize.bodyOf(text)),
          { header: readMeta(text, 'header'), footer: readMeta(text, 'footer') });
      } else {
        // Plain text: convert to paragraphs
        const html = text.split(/\r?\n/).map(l => `<p>${escapeHtml(l) || '<br>'}</p>`).join('');
        openIntoDoc(f.name, f.handle || null, html, { encoding: f.encoding });
      }
      UI.toast(`Opened ${f.name}`, 'success');
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('Open failed: ' + e.message, 'error');
    }
  }

  // Read a .docx (ZIP of WordprocessingML) and convert to editable HTML via mammoth.
  async function openDocx(f) {
    UI.toast(`Opening ${f.name}…`, 'info');
    try {
      await Libs.need('mammoth');
      // mammoth needs an ArrayBuffer view of the bytes
      const ab = f.bytes.buffer.slice(f.bytes.byteOffset, f.bytes.byteOffset + f.bytes.byteLength);
      // Word page breaks become Writer page breaks (mammoth drops them by default).
      const result = await window.mammoth.convertToHtml({ arrayBuffer: ab }, { styleMap: ["br[type='page'] => hr.page-break"] });
      const html = result.value || '<p><br></p>';
      openIntoDoc(f.name, f.handle || null, Sanitize.html(html));
      const warns = (result.messages || []).filter(m => m.type === 'warning').length;
      UI.toast(`Opened ${f.name}${warns ? ` (${warns} formatting hints skipped)` : ''}`, 'success');
    } catch (e) {
      UI.toast(`Could not read ${f.name}: ${e.message || e}`, 'error');
    }
  }

  function escapeHtml(s) {
    return s.replace(/[&<>"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
  }
  const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  async function saveDoc(asNew) {
    const d = activeDoc(); if (!d) return;
    const ext = d.name.split('.').pop().toLowerCase();
    try {
      // Word documents save back as Word. (v1 saved them as .html — and
      // wrote that HTML into the opened .docx file itself.)
      if (ext === 'docx' || ext === 'doc') return await saveWord(d, asNew, ext);
      // Everything else defaults to .html, which round-trips losslessly.
      const outName = (ext === 'html' || ext === 'htm' || ext === 'txt') ? d.name : stripExt(d.name) + '.html';
      let content, mime, out;
      if (outName.endsWith('.txt')) {
        content = editor.innerText;
        mime = 'text/plain';
        // A text file is written back in the encoding it was opened in; one
        // saved under a new name (Save As…) is UTF-8.
        out = Util.encodeForSave(content, asNew ? 'utf-8' : (d.encoding || 'utf-8'));
      } else {
        content = htmlFile(stripExt(d.name), d);
        mime = 'text/html';
        out = Util.encodeForSave(content, 'utf-8');
      }
      const bytes = out.bytes;
      // The file gets the document as it is now. Should the document change
      // while the save is still waiting (on a permission prompt, say), it
      // must not be shown as saved: afterSave compares the edit count.
      const rev = d.rev;
      const sameFile = outName === d.name;
      const res = await FS.save({ name: outName, mime, bytes, handle: asNew || !sameFile ? null : d.handle });
      // A character the file's old encoding has no byte for (see
      // Util.encodeForSave): the file is UTF-8 from now on. Say so: it is a
      // change to the file the user did not ask for.
      if (out.changed) {
        UI.toast(`Saved as UTF-8: the file was ${Util.encodingName(d.encoding)}, which cannot hold every character in it now.`, 'warn', 7000);
      }
      d.encoding = out.encoding;
      afterSave(d, res, outName, rev);
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('Save failed: ' + e.message, 'error');
    }
  }

  async function saveWord(d, asNew, ext) {
    const canOverwrite = !asNew && ext === 'docx' && d.handle;
    if (canOverwrite && !d.docxOverwriteOk) {
      const ok = await UI.confirm({
        title: `Overwrite ${d.name}?`,
        // Say what is really gone. "Character formatting is kept" was untrue
        // for a file from Word: opening it drops font, size, colour,
        // highlighting and alignment, and the rewrite made that permanent.
        message: 'PocketOffice rewrites the Word file from what you see here. What was dropped when the file was opened ' +
          'is lost for good: font, size, colour, highlighting and alignment, page layout, headers and footers, comments and ' +
          'tracked changes. Kept: text, headings, lists, tables, images, links, bold, italic and underline. ' +
          'Use Save As… to keep the original file untouched.',
        okText: 'Overwrite',
      });
      if (!ok) return;
      d.docxOverwriteOk = true;
    }
    // Read the document before anything is awaited: a library may still have to load.
    const rev = d.rev, data = DocExport.collect(editor), info = pageInfo();
    await Libs.need('docx');
    const bytes = await DocExport.toDocx(editor, info, data);
    const outName = stripExt(d.name) + '.docx';
    const res = await FS.save({ name: outName, mime: DOCX_MIME, bytes, handle: canOverwrite ? d.handle : null });
    afterSave(d, res, outName, rev);
  }

  // rev: the document's edit count when its content was read for the file.
  function afterSave(d, res, outName, rev) {
    if (res.handle) d.handle = res.handle;
    // The picker may have been given a different name; the handle knows.
    d.name = (res.handle && res.handle.name) || outName;
    // Typed in while the save was under way? Then it is not all in the file.
    if (rev == null || d.rev === rev) d.dirty = false;
    updateName();
    renderTabs();
    autosaveSoon();
    UI.toast(res.downloaded ? `Downloaded ${d.name}` : `Saved ${d.name}`, 'success');
  }

  async function exportMenu() {
    const body = document.createElement('div');
    body.style.cssText = 'min-width:280px';
    body.innerHTML = `
      <p class="muted mb-10">Export the current document to a downloadable file.</p>
      <div class="menu-col">
        <button class="tb-btn justify-start" data-x="docx">📄 Microsoft Word (.docx)</button>
        <button class="tb-btn justify-start" data-x="pdf">📕 PDF (.pdf)</button>
        <button class="tb-btn justify-start" data-x="html">🌐 Web page (.html)</button>
        <button class="tb-btn justify-start" data-x="txt">📝 Plain text (.txt)</button>
      </div>`;
    const d = UI.dialog({ title: 'Export document', body, okText: 'Cancel', cancelText: null });
    d.el.querySelector('[data-act=ok]').textContent = 'Close';
    d.el.querySelectorAll('[data-x]').forEach(b => b.onclick = () => { d.close(); doExport(b.dataset.x); });
  }

  async function doExport(fmt) {
    const d = activeDoc(); if (!d) return;
    const base = stripExt(d.name);
    // Everything is read now, before a library may have to load: the user can
    // switch tabs meanwhile, and the export would follow the new tab.
    const info = pageInfo();
    const data = (fmt === 'pdf' || fmt === 'docx') ? DocExport.collect(editor) : null;
    const html = fmt === 'html' ? htmlFile(base, d) : '';
    const text = fmt === 'txt' ? editor.innerText : '';
    try {
      if (fmt === 'html') {
        await FS.save({ name: base + '.html', mime: 'text/html', bytes: new TextEncoder().encode(html), handle: null });
      } else if (fmt === 'txt') {
        // UTF-8: this is a new file, whatever the document was opened as.
        await FS.save({ name: base + '.txt', mime: 'text/plain', bytes: new TextEncoder().encode(text), handle: null });
      } else if (fmt === 'pdf') {
        if (!await exportPdf(base, data, info)) return;
      } else if (fmt === 'docx') {
        await exportDocx(base, data, info);
      }
      UI.toast(`Exported ${base}.${fmt}`, 'success');
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('Export failed: ' + e.message, 'error');
    }
  }

  // Inline formatting, links, images, nested lists and tables are kept —
  // see docexport.js. Returns false when the user chose not to export.
  async function exportPdf(base, data, info) {
    // Text that the PDF fonts cannot draw would go into the file as garbage.
    const bad = DocExport.unsupportedText(data.blocks, info);
    if (bad.length) {
      const shown = bad.slice(0, 8).join(', ');
      const ok = await UI.confirm({
        title: 'Some characters cannot go into this PDF',
        message: 'The document has text that PocketOffice cannot put into a PDF, because its bundled fonts cover ' +
          'Latin scripts only. These characters would come out as garbage: ' + shown +
          (bad.length > 8 ? `, and ${bad.length - 8} more` : '') +
          '. For a faithful PDF, use Print and choose "Save as PDF" there.',
        okText: 'Export anyway', cancelText: 'Cancel',
      });
      if (!ok) return false;
    }
    await Libs.need('jspdf');
    const bytes = await DocExport.toPdf(editor, info, data);
    await FS.save({ name: base + '.pdf', mime: 'application/pdf', bytes, handle: null });
    return true;
  }

  async function exportDocx(base, data, info) {
    await Libs.need('docx');
    const bytes = await DocExport.toDocx(editor, info, data);
    await FS.save({ name: base + '.docx', mime: DOCX_MIME, bytes, handle: null });
  }

  // ----- Print -----
  let lastPrintAt = 0;
  function printDoc() {
    // Guard against double-click firing window.print() twice (2nd call closes the dialog).
    const now = Date.now();
    if (now - lastPrintAt < 1000) return;
    lastPrintAt = now;
    window.print();
  }

  // ----- Undo -----
  // An undo entry is the document as it was BEFORE a change, so the snapshot
  // is taken on `beforeinput`, which fires while the document is still as it
  // was. (It used to be taken on `input`, after the change: typing "hello"
  // and pressing Ctrl+Z left an "h" that could never be undone.) Typing that
  // comes in quick succession is one entry: the first keystroke of a burst
  // takes the snapshot, and the entry is closed after a pause of 600 ms.
  let undoTimer = null;
  let undoArmed = false;
  // An entry also remembers where the caret was: replacing the editor's
  // content drops the selection, and the next letter would go in at the start.
  const undoState = () => ({ html: editor.innerHTML, caret: saveCaret() });
  function restoreState(s) {
    if (typeof s === 'string') s = { html: s };   // an entry taken before the caret was recorded
    editor.innerHTML = s.html;
    fixPageBreaks();
    markDirty();
    restoreCaret(s.caret);
  }
  // Where the caret is: the path of child indices from the editor down to its
  // node and the offset in it, and, as a fallback, its character offset in
  // the document's text.
  function saveCaret() {
    const sel = window.getSelection();
    if (!sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    if (!editor.contains(r.startContainer)) return null;
    const path = [];
    for (let n = r.startContainer; n && n !== editor; n = n.parentNode) path.unshift([...n.parentNode.childNodes].indexOf(n));
    const before = r.cloneRange();
    before.selectNodeContents(editor);
    before.setEnd(r.startContainer, r.startOffset);
    return { path, offset: r.startOffset, char: before.toString().length };
  }
  function restoreCaret(c) {
    const sel = window.getSelection();
    const put = (node, offset) => {
      try {
        const r = document.createRange();
        r.setStart(node, offset); r.collapse(true);
        sel.removeAllRanges(); sel.addRange(r);
        return true;
      } catch (e) { return false; }
    };
    if (c && c.path) {
      let node = editor, ok = true;
      for (const i of c.path) { node = node.childNodes[i]; if (!node) { ok = false; break; } }
      if (ok) {
        const limit = node.nodeType === 3 ? node.data.length : node.childNodes.length;
        if (c.offset <= limit && put(node, c.offset)) return true;
      }
    }
    // The path did not fit (writing the content back can merge neighbouring
    // text nodes): go by the caret's character offset.
    const want = c && typeof c.char === 'number' ? c.char : 0;
    let seen = 0;
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (seen + n.data.length >= want) return put(n, Math.min(want - seen, n.data.length));
      seen += n.data.length;
    }
    return put(editor, editor.childNodes.length);   // past the end of the text
  }
  // An edit of its own (a toolbar command, a replacement, a page break):
  // one entry holding the document as it is now.
  function takeSnapshot() { undoArmed = false; armSnapshot(); startBurst(); }
  function armSnapshot() {
    if (undoArmed) return;
    undoArmed = true;
    History.snapshot(docKey(), undoState(), restoreState);
  }
  function startBurst() {
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => { undoArmed = false; }, 600);
  }
  // After an undo or a redo the next change is a new entry, even when it
  // comes at once: that entry is what clears the redo branch, so typing on
  // must not be able to "redo" over it.
  function endBurst() { clearTimeout(undoTimer); undoArmed = false; }
  // One Ctrl+Z is one visible step. The entries hold the document as it was
  // before each change, so after "undo, change, undo" the next entry holds
  // what is already showing; such an entry is stepped over.
  function step(where) {
    const html = editor.innerHTML;
    do { History[where](docKey()); } while (editor.innerHTML === html && History.can(docKey())[where]);
  }
  function doUndo() { endBurst(); step('undo'); }
  function doRedo() { endBurst(); step('redo'); }

  // ----- Dirty + autosave -----
  function markDirty() {
    const d = activeDoc();
    // rev counts the edits, to tell whether a document changed during a save.
    if (d) d.rev = (d.rev || 0) + 1;
    if (d && !d.dirty) { d.dirty = true; updateName(); renderTabs(); }
    autosaveSoon();
    updateStatus();
  }
  function updateName() {
    const el = $('writerDocName');
    const d = activeDoc();
    if (el) el.textContent = (d ? d.name : '') + (d && d.dirty ? ' •' : '');
  }
  const countWords = (t) => (t.trim().match(/\S+/g) || []).length;
  // Word/character count in the status bar; with text selected, the count
  // of the selection too. Only while Writer is the tool on screen.
  function updateStatus() {
    const info = $('statusInfo');
    const panel = $('panel-writer');
    if (!info || !editor || !panel || !panel.classList.contains('active')) return;
    const text = editor.innerText;
    const words = countWords(text);
    const breaks = editor.querySelectorAll('hr.page-break').length;
    const sel = window.getSelection();
    const picked = sel && sel.rangeCount && !sel.isCollapsed && editor.contains(sel.anchorNode) ? sel.toString() : '';
    info.textContent = (picked.trim() ? `${countWords(picked)} of ${words} words selected` : `${words} words`) +
      ` · ${text.length} chars` + (breaks ? ` · ${breaks} page break${breaks === 1 ? '' : 's'}` : '');
  }
  function autosaveSoon() {
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(autosaveNow, 800);
  }
  async function autosaveNow() {
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
    if (!editor || !docs.length) return;
    // File handles are stored too, so Ctrl+S after a restart saves back to
    // the same file instead of asking where.
    const record = {
      active: activeId,
      docs: docs.map(d => ({
        id: d.id, name: d.name, dirty: d.dirty, handle: d.handle || null,
        html: d.id === activeId ? editor.innerHTML : d.html,
        header: d.header || '', footer: d.footer || '',
        comments: d.comments || [],
        // How a plain-text file was encoded: it is saved back that way.
        encoding: d.encoding || null,
      })),
    };
    try {
      const saved = await Util.saveWithHandles('writer:docs', record,
        (r) => Object.assign({}, r, { docs: r.docs.map(d => Object.assign({}, d, { handle: null })) }));
      // false: another window of PocketOffice owns the stored documents.
      if (saved === false) return;
      const el = $('statusAutosave');
      if (el) {
        const t = new Date().toLocaleTimeString();
        el.textContent = `autosaved ${t}`;
        setTimeout(() => { if (el.textContent === `autosaved ${t}`) el.textContent = ''; }, 2000);
      }
    } catch (e) { /* ignore */ }
  }
  // Called when the page is being hidden or closed: write any pending
  // autosave now rather than losing the last 800 ms of typing.
  function flush(force) {
    if (force || autosaveTimer) return autosaveNow();
  }

  // ----- Toolbar state (active buttons) -----
  function updateToolbarState() {
    // Reflect bold/italic/underline active state.
    document.querySelectorAll('#writerToolbar .tb-btn').forEach(b => {
      // Lightweight: only check the three basics.
    });
  }

  function stripExt(n) { return n.replace(/\.[^.]+$/, ''); }

  // ----- Boot -----
  async function boot() {
    editor = $('writerContent');
    // Convert the placeholder into a real editor surface.
    editor.className = 'writer-surface';
    editor.innerHTML = '';
    const doc = document.createElement('div');
    doc.className = 'writer-doc';
    doc.contentEditable = 'true';
    doc.spellcheck = true;
    doc.setAttribute('aria-label', 'Document editor');
    doc.setAttribute('role', 'textbox');
    doc.setAttribute('aria-multiline', 'true');
    doc.innerHTML = '<p><br></p>';
    editor.appendChild(doc);
    editor = doc;

    buildToolbar();

    // Warn once at boot if the deprecated execCommand API is missing.
    if (typeof document.execCommand !== 'function') {
      UI.toast('Writer: rich-text formatting is not available in this browser', 'warn', 6000);
    }

    tabs = Tabs.create({
      mount: $('writerTabs'),
      onActivate: activateDoc,
      onClose: closeDoc,
      onNew: newDoc,
      onReorder: reorderDocs,
      newTitle: 'New document',
    });

    // beforeinput: the undo entry is the document as it was BEFORE the change
    // (see "Undo" above). `input` only marks the document as changed.
    editor.addEventListener('beforeinput', () => { armSnapshot(); startBurst(); });
    editor.addEventListener('input', () => markDirty());
    editor.addEventListener('keyup', updateToolbarState);
    editor.addEventListener('mouseup', updateToolbarState);

    // Keyboard shortcuts at the editor level
    editor.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault(); saveDoc(false);
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key === 'Enter') {
        e.preventDefault(); insertPageBreak();
      }
    });
    wirePrintHeader();
    // Selection word count (throttled: innerText forces a layout).
    let selTimer = null;
    document.addEventListener('selectionchange', () => {
      if (selTimer) return;
      selTimer = setTimeout(() => { selTimer = null; updateStatus(); }, 200);
    });

    // Restore last session: the open tabs and their content.
    try {
      const saved = await Storage.load('writer:docs');
      if (saved && Array.isArray(saved.docs) && saved.docs.length) {
        const seen = new Set();
        saved.docs.forEach((s) => {
          const id = (typeof s.id === 'string' && !seen.has(s.id)) ? s.id : null;
          if (id) seen.add(id);
          docs.push({
            id,
            name: s.name || 'Untitled.html',
            handle: (s.handle && typeof s.handle === 'object') ? s.handle : null,
            dirty: !!s.dirty,
            html: s.html || '<p><br></p>',
            header: typeof s.header === 'string' ? s.header.slice(0, 200) : '',
            footer: typeof s.footer === 'string' ? s.footer.slice(0, 200) : '',
            comments: Array.isArray(s.comments) ? s.comments : [],
            encoding: typeof s.encoding === 'string' ? s.encoding.slice(0, 32) : null,
            rev: 0,
          });
        });
        // Continue numbering after the highest id in use (not the tab count).
        docSeq = Util.nextSeq([...seen], 'w');
        docs.forEach(d => { if (!d.id) d.id = 'w' + (docSeq++); });
        activateDoc(saved.active && docs.some(d => d.id === saved.active) ? saved.active : docs[0].id);
      } else {
        // Migrate the pre-tabs single-document autosave (v1.2.x).
        const legacy = await Storage.load('writer:doc');
        if (legacy && legacy.html) {
          addDoc({ name: legacy.name || 'Untitled-1.html', html: legacy.html });
        } else {
          addDoc();
        }
      }
    } catch (e) {
      if (!docs.length) addDoc();
    }
    updateStatus();
  }

  function onActivate() {
    setTimeout(() => { if (editor) { editor.focus(); updateStatus(); } }, 0);
  }

  return { boot, onActivate, flush, undo: doUndo, redo: doRedo, reopen: reopenDoc };
})();
