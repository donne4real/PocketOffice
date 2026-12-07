/* ==========================================================================
   pdftools.js — PDF Tools: view + merge + split + reorder + rotate + delete
                 + add-text + sign (draw) + export. All via pdf.js (render)
                 and pdf-lib (manipulate), 100% offline.
   ========================================================================== */

const PdfTools = (() => {
  // ---- pdf.js setup ----
  // pdf.js and pdf-lib load on first use. The standalone build supplies the
  // worker as a blob URL through window.PO_PDF_WORKER_SRC.
  async function ensurePdfjs() {
    await Libs.need('pdfjs');
    const src = window.PO_PDF_WORKER_SRC || 'lib/pdf.worker.min.js';
    pdfjsLib.workerSrc = src;
    if (pdfjsLib.GlobalWorkerOptions) pdfjsLib.GlobalWorkerOptions.workerSrc = src;
  }
  const PL = () => window.PDFLib;   // pdf-lib exposes PDFLib global

  // ---- Page space and display space ----
  // Everything put on a page (text, a signature) is kept in page space: points
  // measured from the page's bottom-left corner, the way a PDF stores them,
  // on the page as it is stored. The user puts it in display space: measured
  // from the top-left of the page as it is shown, turned as it was turned.
  // (It used to be kept in display space and written into the file as if it
  // were page space, so text put on a turned page came out in the wrong place
  // and the wrong way round.) R is the angle the page is shown turned by;
  // w × h is the size of the page as it is stored.
  function toPage(dx, dy, w, h, R) {
    switch (((R % 360) + 360) % 360) {
      case 90:  return { x: dy, y: dx };
      case 180: return { x: w - dx, y: dy };
      case 270: return { x: w - dy, y: h - dx };
      default:  return { x: dx, y: h - dy };
    }
  }
  function toDisplay(x, y, w, h, R) {
    switch (((R % 360) + 360) % 360) {
      case 90:  return { x: y, y: x };
      case 180: return { x: w - x, y: y };
      case 270: return { x: h - y, y: w - x };
      default:  return { x, y: h - y };
    }
  }
  const norm = (deg) => ((deg % 360) + 360) % 360;

  // ---- state ----
  let pdfBytes = null;          // Uint8Array of the currently loaded PDF
  let pdfDoc = null;            // pdf.js PDFDocumentProxy (for rendering)
  let fileName = 'document.pdf';
  let zoom = 1.0;
  let dirty = false;            // changed since it was opened or saved
  let savedState = '';          // what the document looked like then
  let renderSeq = 0;            // every run of renderAll has its own number
  let docSeq = 0;               // counts the documents loaded in this session
  // Working page order: array of indices into the original pdfBytes.
  // (Deletions and reorders mutate this list; saves flatten it.)
  let pageOrder = [];
  // What the user turned pages by, in degrees: turns[origPageIndex].
  const turns = {};
  // What was put on the pages, in page space:
  // overlays[origPageIndex] = [{ kind: 'text' | 'draw', ... }]
  const overlays = {};
  // What the file says about each page: { w, h, rotate } as stored.
  const pageFile = new Map();   // origPageIndex -> { w, h, rotate }
  // Each page as it is shown at the moment: { w, h, rotate } (turned).
  const pageShown = new Map();  // origPageIndex -> { w, h, rotate }

  const $ = (id) => document.getElementById(id);

  function setControlsVisible(v) {
    // Toggles the shared .hidden utility class rather than el.style.display:
    // a literal style="" attribute (or setAttribute('style', …)) needs
    // 'unsafe-inline' in the CSP style-src directive, but a class doesn't.
    for (const id of ['pdfClose','pdfNavSep','pdfPrev','pdfPageInfo','pdfNext','pdfZoomSep','pdfZoomOut','pdfZoomInfo','pdfZoomIn',
                      'pdfMergeBtn','pdfSplitBtn','pdfRotateBtn','pdfDeleteBtn','pdfTextBtn','pdfSignBtn','pdfSaveBtn','pdfSep2',
                      'pdfUndoBtn','pdfRedoBtn','pdfExportTextBtn','pdfFindBtn','pdfFormBtn']) {
      const el = $(id); if (el) el.classList.toggle('hidden', !v);
    }
    const empty = $('pdfEmpty'); if (empty) empty.classList.toggle('hidden', v);
    const pages = $('pdfPages'); if (pages) pages.classList.toggle('hidden', !v);
    const docName = $('pdfDocName'); if (docName) { docName.classList.toggle('hidden', !v); if (v) docName.textContent = fileName; }
    const hint = $('pdfHint'); if (hint) hint.classList.toggle('hidden', v);
    // The merge button is useful both with and without a doc; show it always.
    if ($('pdfMergeBtn')) $('pdfMergeBtn').classList.remove('hidden');
  }

  // ---- Open ----
  async function openFile() {
    if (!await confirmDiscard('Open another PDF')) return;
    try {
      const f = await FS.open({
        accept: [{ description: 'PDF document', accept: { 'application/pdf': ['.pdf'] } }],
      });
      await loadBytes(f.bytes, f.name);
      UI.toast(`Opened ${f.name}`, 'success');
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('PDF open failed: ' + (e.message || e), 'error');
    }
  }

  async function loadBytes(bytes, name, { dirty: isDirty = false } = {}) {
    await ensurePdfjs();
    pdfBytes = bytes;
    fileName = name || 'document.pdf';
    // isEvalSupported: false closes CVE-2024-4367 (a crafted font in a PDF
    // could run script) in the bundled pdf.js 3.11 — see lib/VERSIONS.md.
    const task = pdfjsLib.getDocument({ data: bytes.slice(0), isEvalSupported: false });
    pdfDoc = await task.promise;
    docSeq++;
    pageOrder = pdfDoc.numPages ? Array.from({ length: pdfDoc.numPages }, (_, i) => i) : [];
    for (const k of Object.keys(overlays)) delete overlays[k];
    for (const k of Object.keys(turns)) delete turns[k];
    pageFile.clear(); pageShown.clear();
    // Each page's size and turn as the file has it.
    for (let i = 0; i < pageOrder.length; i++) {
      const page = await pdfDoc.getPage(i + 1);
      const vp = page.getViewport({ scale: 1, rotation: 0 });
      pageFile.set(i, { w: vp.width, h: vp.height, rotate: page.rotate || 0 });
    }
    zoom = 1.0;
    showZoom();
    setControlsVisible(true);
    await renderAll();
    updatePageInfo();
    setDirty(isDirty);
    savedState = fingerprint();
    History.reset('pdf');
  }

  function closeDoc() {
    const doClose = () => {
      pdfBytes = null; pdfDoc = null; pageOrder = [];
      for (const k of Object.keys(overlays)) delete overlays[k];
      for (const k of Object.keys(turns)) delete turns[k];
      pageFile.clear(); pageShown.clear();
      docSeq++;
      setDirty(false);
      setControlsVisible(false);
      $('pdfPages').innerHTML = '';
      History.reset('pdf');
    };
    if (!dirty) { doClose(); return; }
    confirmDiscard('Close this PDF').then(ok => { if (ok) doClose(); });
  }

  // ---- Render ----
  // Rebuilds the list of pages. Several things start a rebuild (a turn, a
  // zoom, an undo) and each page takes a moment to render, so a second run
  // can begin while a first is still going. Each run has a number: a run that
  // finds another has started after it stops where it is. (It used to go on
  // adding its pages to the new list, so the list showed pages twice.)
  async function renderAll() {
    if (!pdfDoc) return;
    const run = ++renderSeq;
    const order = [...pageOrder];
    const container = $('pdfPages');
    container.innerHTML = '';
    for (let display = 0; display < order.length; display++) {
      if (run !== renderSeq) return;
      const wrap = document.createElement('div');
      wrap.className = 'pdf-pagewrap';
      wrap.dataset.display = display;
      const canvas = document.createElement('canvas');
      wrap.appendChild(canvas);
      const bar = document.createElement('div');
      bar.className = 'pdf-pagebar';
      bar.innerHTML = `<span class="pdf-pagelabel">Page ${display + 1}</span>
        <span class="flex-spacer"></span>
        <button class="tb-btn icon-only" data-act="up" title="Move up" aria-label="Move page up">▲</button>
        <button class="tb-btn icon-only" data-act="down" title="Move down" aria-label="Move page down">▼</button>
        <button class="tb-btn icon-only" data-act="rotate" title="Rotate 90°" aria-label="Rotate page">⟳</button>
        <button class="tb-btn icon-only" data-act="delete" title="Delete page" aria-label="Delete page">🗑</button>`;
      wrap.appendChild(bar);
      container.appendChild(wrap);
      await renderPage(order[display], canvas);
      // Superseded meanwhile? The newer run has cleared the list and is
      // filling it: leave it to that one.
      if (run !== renderSeq) return;
      // Wire bar buttons
      bar.querySelector('[data-act=up]').onclick = (e) => { e.stopPropagation(); movePage(display, -1); };
      bar.querySelector('[data-act=down]').onclick = (e) => { e.stopPropagation(); movePage(display, 1); };
      bar.querySelector('[data-act=rotate]').onclick = (e) => { e.stopPropagation(); rotatePage(display); };
      bar.querySelector('[data-act=delete]').onclick = (e) => { e.stopPropagation(); deletePage(display); };
      if (display < order.length - 1) await new Promise(r => setTimeout(r, 0));
    }
  }

  function rotationOf(origIdx) {
    const f = pageFile.get(origIdx);
    return norm((f ? f.rotate : 0) + (turns[origIdx] || 0));
  }
  const storedSize = (origIdx) => pageFile.get(origIdx) || { w: 612, h: 792, rotate: 0 };
  // Between the page as it is shown now and the page as it is stored. (The
  // maps need the stored size, which for a page turned 90° or 270° is not the
  // size it is shown at.)
  const fromDisplay = (origIdx, dx, dy) => {
    const f = storedSize(origIdx);
    return toPage(dx, dy, f.w, f.h, rotationOf(origIdx));
  };
  const toScreen = (origIdx, p) => {
    const f = storedSize(origIdx);
    return toDisplay(p.x, p.y, f.w, f.h, rotationOf(origIdx));
  };
  // The page as it is shown now: turned, with the size that goes with that.
  function shownSize(origIdx) {
    const f = storedSize(origIdx);
    const rotate = rotationOf(origIdx);
    return rotate % 180 ? { w: f.h, h: f.w, rotate } : { w: f.w, h: f.h, rotate };
  }

  async function renderPage(origIdx, canvas) {
    const page = await pdfDoc.getPage(origIdx + 1);
    const rotation = rotationOf(origIdx);
    const baseVp = page.getViewport({ scale: 1, rotation });
    pageShown.set(origIdx, { w: baseVp.width, h: baseVp.height, rotate: rotation });
    const viewport = page.getViewport({ scale: 1.2 * zoom, rotation });
    const ctx = canvas.getContext('2d');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    canvas.style.width = viewport.width + 'px';
    canvas.style.height = viewport.height + 'px';
    await page.render({ canvasContext: ctx, viewport }).promise;
    // Render overlays on top (text and drawings)
    renderOverlays(canvas, origIdx);
  }

  function renderOverlays(canvas, origIdx) {
    const list = overlays[origIdx];
    if (!list || !list.length) return;
    const shown = pageShown.get(origIdx);
    if (!shown) return;
    const ctx = canvas.getContext('2d');
    const sx = canvas.width / shown.w, sy = canvas.height / shown.h;
    // A point of the page, at its place on the canvas.
    const at = (p) => {
      const d = toScreen(origIdx, p);
      return { x: d.x * sx, y: d.y * sy };
    };
    for (const o of list) {
      if (o.kind === 'text') {
        const size = (o.size || 14) * sx;
        const p = at(o);
        ctx.save();
        ctx.translate(p.x, p.y);
        // Text was written on the page as it was shown at the time (o.rotate).
        // Turn the page since, and it turns with the page, like printed text.
        ctx.rotate((shown.rotate - o.rotate) * Math.PI / 180);
        ctx.fillStyle = o.color || '#000000';
        ctx.font = `${size}px Helvetica, Arial, sans-serif`;
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(o.text, 0, 0);
        ctx.restore();
      } else if (o.kind === 'draw') {
        // o.points: [{ x, y }] in page space
        if (o.points.length < 2) continue;
        ctx.strokeStyle = o.color || '#000000';
        ctx.lineWidth = (o.width || 1.5) * Math.min(sx, sy);
        ctx.lineJoin = 'round'; ctx.lineCap = 'round';
        ctx.beginPath();
        const first = at(o.points[0]);
        ctx.moveTo(first.x, first.y);
        for (let i = 1; i < o.points.length; i++) { const q = at(o.points[i]); ctx.lineTo(q.x, q.y); }
        ctx.stroke();
      }
    }
  }

  // ---- Page operations (mutate pageOrder / turns / overlays; re-render) ----
  const currentState = () => ({
    pageOrder: [...pageOrder],
    turns: { ...turns },
    overlays: Util.deepClone(overlays),
  });
  // The document as a string, to tell whether it is still as it was saved.
  const fingerprint = () => JSON.stringify(currentState());
  function restoreState(s) {
    pageOrder.length = 0; pageOrder.push(...s.pageOrder);
    for (const k of Object.keys(turns)) delete turns[k];
    Object.assign(turns, s.turns || {});
    for (const k of Object.keys(overlays)) delete overlays[k];
    Object.assign(overlays, Util.deepClone(s.overlays));
    renderAll(); updatePageInfo();
    setDirty(fingerprint() !== savedState);
  }
  function pdfSnapshot() { History.snapshot('pdf', currentState(), restoreState); }
  function doUndo() { History.undo('pdf'); }
  function doRedo() { History.redo('pdf'); }

  async function movePage(display, dir) {
    const j = display + dir;
    if (j < 0 || j >= pageOrder.length) return;
    pdfSnapshot();
    [pageOrder[display], pageOrder[j]] = [pageOrder[j], pageOrder[display]];
    await renderAll(); markDirty();
  }
  async function deletePage(display) {
    pdfSnapshot();
    pageOrder.splice(display, 1);
    await renderAll(); updatePageInfo(); markDirty();
    UI.toast(`Deleted page ${display + 1}`, 'success');
  }
  async function rotatePage(display) {
    pdfSnapshot();
    // A turn is kept with the page it was given to, so it survives reordering.
    const origIdx = pageOrder[display];
    turns[origIdx] = ((turns[origIdx] || 0) + 90) % 360;
    await renderAll(); markDirty();
    UI.toast(`Page ${display + 1} turned to ${rotationOf(origIdx)}°`, 'success');
  }

  function updatePageInfo() {
    const el = $('pdfPageInfo');
    if (el) el.textContent = `${pageOrder.length} page${pageOrder.length === 1 ? '' : 's'}`;
  }

  function setDirty(v) {
    dirty = !!v;
    // The Save button shows a coloured edge while there is something to save.
    if ($('pdfSaveBtn')) $('pdfSaveBtn').classList.toggle('needs-save', dirty);
  }
  function markDirty() { setDirty(true); }

  // Opening, closing or merging over a PDF with unsaved changes loses them.
  async function confirmDiscard(what) {
    if (!dirty) return true;
    return UI.confirm({
      title: `${what}?`,
      message: 'The changes made here — pages moved, turned or deleted, text and signatures put on them — are not saved in a file yet, and cannot be brought back.',
      okText: 'Lose the changes', danger: true,
    });
  }

  // ---- Building a file ----
  // The given pages (by their place in the list) as they are shown now: in
  // their order, turned as they were turned, with what was put on them.
  async function buildPdf(places, bytes = pdfBytes) {
    await Libs.need('pdflib');
    const lib = PL();
    const src = await lib.PDFDocument.load(bytes);
    const out = await lib.PDFDocument.create();
    const helv = await out.embedFont(lib.StandardFonts.Helvetica);
    copyMetadata(src, out);
    const state = { order: [...pageOrder], turns: { ...turns }, overlays: Util.deepClone(overlays) };
    for (const place of places) {
      const origIdx = state.order[place];
      if (origIdx == null) continue;
      const [copied] = await out.copyPages(src, [origIdx]);
      const page = out.addPage(copied);
      const rotate = norm(page.getRotation().angle + (state.turns[origIdx] || 0));
      if (rotate) page.setRotation(lib.degrees(rotate));
      for (const o of state.overlays[origIdx] || []) {
        if (o.kind === 'text') {
          // Written on the page as it was shown turned by o.rotate: in the
          // page's own space it has to be turned back by as much, so that the
          // viewer, which turns the whole page by that, shows it upright.
          page.drawText(o.text, { x: o.x, y: o.y, size: o.size || 14, font: helv,
            color: rgbOf(o.color), rotate: lib.degrees(norm(o.rotate || 0)) });
        } else if (o.kind === 'draw' && o.points.length >= 2) {
          const color = rgbOf(o.color), thickness = o.width || 1.5;
          for (let i = 1; i < o.points.length; i++) {
            page.drawLine({ start: { x: o.points[i - 1].x, y: o.points[i - 1].y },
              end: { x: o.points[i].x, y: o.points[i].y }, thickness, color });
          }
        }
      }
    }
    return out.save();
  }
  // What the file says about itself is taken over when its pages are rewritten.
  // (The library fills in the producer and the modification date when it writes.)
  function copyMetadata(src, out) {
    const take = (get, set) => { const v = src[get](); if (v) out[set](v); };
    take('getTitle', 'setTitle'); take('getAuthor', 'setAuthor');
    take('getSubject', 'setSubject'); take('getCreator', 'setCreator');
    // The file keeps the keywords as one string; the library writes them as a list.
    const keywords = String(src.getKeywords() || '').split(',').map(s => s.trim()).filter(Boolean);
    if (keywords.length) out.setKeywords(keywords);
    const created = src.getCreationDate();
    // None in the file: the library puts the moment of saving.
    if (created) out.setCreationDate(created);
  }
  // '#rrggbb' as pdf-lib's rgb(); anything else is black.
  function rgbOf(color) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(color || '').trim());
    const n = m ? parseInt(m[1], 16) : 0;
    return PL().rgb((n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255);
  }

  // ---- Merge ----
  async function mergePdfs() {
    if (!await confirmDiscard('Merge other PDFs')) return;
    try {
      const files = await FS.open({
        accept: [{ description: 'PDF documents', accept: { 'application/pdf': ['.pdf'] } }],
        multiple: true,
      });
      if (!files || !files.length) return;
      UI.toast(`Merging ${files.length} PDFs…`, 'info');
      await Libs.need('pdflib');
      const out = await PL().PDFDocument.create();
      let first = null;
      for (const f of files) {
        const src = await PL().PDFDocument.load(f.bytes);
        if (!first) first = src;
        const idxs = await out.copyPages(src, src.getPageIndices());
        idxs.forEach(p => out.addPage(p));
      }
      if (first) copyMetadata(first, out);
      const saved = await out.save();
      // The merged file is in no folder yet.
      await loadBytes(saved, 'merged.pdf', { dirty: true });
      UI.toast(`Merged ${files.length} PDFs into ${pageOrder.length} pages`, 'success');
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('Merge failed: ' + (e.message || e), 'error');
    }
  }

  // ---- Split (extract page range) ----
  async function splitPdf() {
    if (!pdfBytes) { UI.toast('Open a PDF first', 'warn'); return; }
    const body = document.createElement('div');
    body.style.minWidth = '320px';
    body.innerHTML = `
      <p class="muted mb-10">Extract pages into a new PDF. Enter ranges like 1-3, 5, 8-10.</p>
      <div class="row"><label for="splitRange">Pages</label><input type="text" id="splitRange" value="1-${pageOrder.length}"></div>
      <p class="muted small m-0">Total pages: ${pageOrder.length}. They come out as they are shown here, turns and all.</p>`;
    UI.dialog({
      title: 'Split / extract pages', body, okText: 'Extract',
      onOk: async () => {
        const spec = body.querySelector('#splitRange').value;
        const pages = parseRange(spec, pageOrder.length);
        if (!pages.length) { UI.toast('No valid pages in range', 'error'); return false; }
        try {
          const saved = await buildPdf(pages.map(p => p - 1));
          const name = (fileName.replace(/\.pdf$/i, '') || 'document') + '-extract.pdf';
          await FS.save({ name, mime: 'application/pdf', bytes: saved, handle: null });
          UI.toast(`Extracted ${pages.length} page${pages.length === 1 ? '' : 's'}`, 'success');
        } catch (e) {
          // A cancelled picker is not an error.
          if (e.name !== 'AbortError') UI.toast('Extract failed: ' + (e.message || e), 'error');
          return false;
        }
      },
    });
  }
  function parseRange(spec, max) {
    const out = [];
    for (const part of String(spec || '').split(/[,\s]+/)) {
      const m = /^(\d+)\s*-\s*(\d+)$/.exec(part);
      if (m) {
        let a = +m[1], b = +m[2];
        if (a > b) [a, b] = [b, a];
        for (let i = a; i <= b; i++) if (i >= 1 && i <= max) out.push(i);
      } else if (/^\d+$/.test(part)) {
        const n = +part;
        if (n >= 1 && n <= max) out.push(n);
      }
    }
    return [...new Set(out)];
  }

  // ---- Add text ----
  async function addTextOverlay() {
    if (!pdfBytes) { UI.toast('Open a PDF first', 'warn'); return; }
    const body = document.createElement('div');
    body.style.minWidth = '360px';
    body.innerHTML = `
      <div class="row"><label for="atText">Text</label><input type="text" id="atText" placeholder="Type to add…"></div>
      <div class="row"><label for="atPage">Page</label><input type="number" id="atPage" value="1" min="1" max="${pageOrder.length}"></div>
      <div class="row"><label for="atX">X (pt)</label><input type="number" id="atX" value="72"></div>
      <div class="row"><label for="atY">Y (pt)</label><input type="number" id="atY" value="72"></div>
      <div class="row"><label for="atSize">Size</label><input type="number" id="atSize" value="14"></div>
      <div class="row"><label for="atColor">Colour</label><input type="text" id="atColor" value="#000000"></div>
      <p class="muted small mt-6" id="atHint"></p>`;
    const hint = () => {
      const page = clampPage(body.querySelector('#atPage').value);
      const s = page ? shownSize(page - 1) : null;
      body.querySelector('#atHint').textContent = s
        ? `Page ${page} is shown ${Math.round(s.w)} × ${Math.round(s.h)} pt. X and Y are measured from its top-left corner, in points (1/72 inch).`
        : 'There is no such page.';
    };
    body.querySelector('#atPage').addEventListener('input', hint);
    hint();
    UI.dialog({
      title: 'Add text', body, okText: 'Add',
      onOk: async () => {
        const text = body.querySelector('#atText').value;
        const page = clampPage(body.querySelector('#atPage').value);
        if (!text) return false;
        // The file's one font, Helvetica, covers Latin scripts only; other
        // writing cannot be written, and the whole file would fail to save.
        if (!Util.fitsEncoding(text, 'windows-1252')) {
          UI.toast('This text has characters PDF Tools cannot write: its one font covers Latin scripts only. To put other writing on a PDF, print it with "Save as PDF".', 'error', 8000);
          return false;
        }
        if (!page) { UI.toast('Invalid page', 'error'); return false; }
        const origIdx = pageOrder[page - 1];
        const size = Math.max(1, +body.querySelector('#atSize').value || 14);
        // The text's top-left corner as typed, to where its first line starts in the page (the base line, 0.8 of the size down).
        const anchor = fromDisplay(origIdx, +body.querySelector('#atX').value || 0, (+body.querySelector('#atY').value || 0) + 0.8 * size);
        pdfSnapshot();
        overlays[origIdx] = overlays[origIdx] || [];
        overlays[origIdx].push({ kind: 'text', text, x: anchor.x, y: anchor.y, rotate: rotationOf(origIdx), size, color: body.querySelector('#atColor').value });
        await renderAll(); markDirty();
        UI.toast(`Added text to page ${page}`, 'success');
      },
    });
  }
  // A page number typed in a dialog, or 0 when there is no such page.
  function clampPage(v) {
    const n = Math.floor(+v);
    return n >= 1 && n <= pageOrder.length ? n : 0;
  }

  // ---- Sign by drawing ----
  async function signDraw() {
    if (!pdfBytes) { UI.toast('Open a PDF first', 'warn'); return; }
    const body = document.createElement('div');
    body.style.minWidth = '420px';
    body.innerHTML = `
      <p class="muted mb-8">Draw your signature below, then place it on a page.</p>
      <canvas id="sigCanvas" width="400" height="160" class="sig-canvas"></canvas>
      <div class="row"><label for="sigPage">Page</label><input type="number" id="sigPage" value="1" min="1" max="${pageOrder.length}"></div>
      <div class="row"><label for="sigX">X (pt)</label><input type="number" id="sigX" value="72"></div>
      <div class="row"><label for="sigY">Y (pt)</label><input type="number" id="sigY" value="72"></div>
      <div class="row"><label for="sigW">Width (pt)</label><input type="number" id="sigW" value="200"></div>
      <p class="muted small mt-6" id="sigHint"></p>`;
    const dlg = UI.dialog({ title: 'Sign (draw)', body, okText: 'Place signature', cancelText: 'Cancel' });
    // Drawing. Every time the pen is put down a new stroke begins: the strokes
    // were one long line, so lifting the pen drew a line to where it went down again.
    const canvas = body.querySelector('#sigCanvas');
    const ctx = canvas.getContext('2d');
    ctx.strokeStyle = '#111'; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    const strokes = [];
    let current = null, last = null;
    const pos = (e) => {
      const r = canvas.getBoundingClientRect();
      const t = e.touches ? e.touches[0] : e;
      const cx = t.clientX - r.left, cy = t.clientY - r.top;
      return { x: cx * canvas.width / r.width, y: cy * canvas.height / r.height };
    };
    const down = (e) => { e.preventDefault(); current = [pos(e)]; strokes.push(current); last = current[0]; };
    const move = (e) => {
      if (!current) return; e.preventDefault();
      const p = pos(e); current.push(p);
      ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
      last = p;
    };
    const up = () => { current = null; };
    canvas.addEventListener('mousedown', down); canvas.addEventListener('mousemove', move);
    canvas.addEventListener('mouseup', up); canvas.addEventListener('mouseleave', up);
    canvas.addEventListener('touchstart', down); canvas.addEventListener('touchmove', move); canvas.addEventListener('touchend', up);
    const hint = () => {
      const page = clampPage(body.querySelector('#sigPage').value);
      const s = page ? shownSize(page - 1) : null;
      body.querySelector('#sigHint').textContent = s
        ? `Page ${page} is shown ${Math.round(s.w)} × ${Math.round(s.h)} pt. X and Y are measured from its top-left corner, in points (1/72 inch).`
        : 'There is no such page.';
    };
    body.querySelector('#sigPage').addEventListener('input', hint);
    hint();
    // Replace the OK handler
    dlg.el.querySelector('[data-act=ok]').onclick = async () => {
      const drawn = strokes.filter(s => s.length >= 2);
      if (!drawn.length) { UI.toast('Draw a signature first', 'warn'); return; }
      const page = clampPage(body.querySelector('#sigPage').value);
      if (!page) { UI.toast('Invalid page', 'error'); return; }
      const origIdx = pageOrder[page - 1];
      // The drawing (canvas 400×160) is scaled to the chosen width, height in proportion.
      const targetW = Math.max(1, +body.querySelector('#sigW').value || 200);
      const scale = targetW / canvas.width;
      const x0 = +body.querySelector('#sigX').value || 0, y0 = +body.querySelector('#sigY').value || 0;
      pdfSnapshot();
      overlays[origIdx] = overlays[origIdx] || [];
      for (const stroke of drawn) {
        overlays[origIdx].push({
          kind: 'draw', color: '#111111', width: 1.5,
          points: stroke.map(p => fromDisplay(origIdx, x0 + p.x * scale, y0 + p.y * scale)),
        });
      }
      dlg.close();
      await renderAll(); markDirty();
      UI.toast(`Signature placed on page ${page}`, 'success');
    };
  }

  // ---- Save (the pages as they are shown, into a new PDF) ----
  async function exportText() {
    if (!pdfDoc) { UI.toast('Open a PDF first', 'warn'); return; }
    try {
      await ensurePdfjs();
      let out = '';
      for (let i = 0; i < pdfDoc.numPages; i++) {
        const page = await pdfDoc.getPage(i + 1);
        const tc = await page.getTextContent();
        const text = tc.items.map(it => it.str || '').join(' ').replace(/\s+/g, ' ').trim();
        out += '--- Page ' + (i + 1) + ' ---\n' + text + '\n\n';
      }
      const bytes = new TextEncoder().encode(out);
      await FS.save({ name: (fileName || 'document.pdf').replace(/\.pdf$/i, '') + '.txt', mime: 'text/plain', bytes });
      UI.toast('Exported text', 'success');
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('Text export failed: ' + (e.message || e), 'error');
    }
  }

  async function findInPdf() {
    if (!pdfDoc) { UI.toast('Open a PDF first', 'warn'); return; }
    const q = window.prompt('Find in PDF:');
    if (!q) return;
    const needle = q.toLowerCase();
    try {
      await ensurePdfjs();
      for (let i = 0; i < pdfDoc.numPages; i++) {
        const page = await pdfDoc.getPage(i + 1);
        const tc = await page.getTextContent();
        const text = tc.items.map(it => it.str || '').join(' ').toLowerCase();
        if (text.includes(needle)) {
          const wraps = document.querySelectorAll('.pdf-pagewrap');
          if (wraps[i]) wraps[i].scrollIntoView({ block: 'start' });
          UI.toast('Found on page ' + (i + 1), 'success', 2000);
          return;
        }
      }
      UI.toast('Not found', 'warn', 2000);
    } catch (e) {
      UI.toast('Search failed: ' + (e.message || e), 'error');
    }
  }

  async function fillForm() {
    if (!pdfBytes) { UI.toast('Open a PDF first', 'warn'); return; }
    try {
      await Libs.need('pdflib');
      const src = await PL().PDFDocument.load(pdfBytes);
      const form = src.getForm();
      const fields = form.getFields();
      if (!fields.length) { UI.toast('This PDF has no form fields', 'info'); return; }
      let changed = false;
      for (const field of fields) {
        const name = field.getName();
        const type = field.constructor && field.constructor.name;
        try {
          if (type === 'PDFTextField') {
            const v = window.prompt('Field: ' + name, field.getText() || '');
            if (v === null) continue;
            field.setText(v); changed = true;
          } else if (type === 'PDFCheckBox') {
            const v = window.prompt('Field: ' + name + ' (true/false)', field.isChecked() ? 'true' : 'false');
            if (v === null) continue;
            if (String(v).toLowerCase().startsWith('t')) field.check(); else field.uncheck();
            changed = true;
          } else if (type === 'PDFDropdown' || type === 'PDFOptionList' || type === 'PDFRadioGroup') {
            const opts = field.getOptions ? field.getOptions() : [];
            const cur = (field.getSelected && field.getSelected()) || '';
            const v = window.prompt('Field: ' + name + (opts.length ? '\nOptions: ' + opts.join(', ') : ''), cur);
            if (v === null) continue;
            if (opts.length && !opts.includes(v)) { UI.toast('Not a valid option for ' + name, 'warn'); continue; }
            field.select(v); changed = true;
          } else {
            // Unknown field type: skip silently.
          }
        } catch (e) { UI.toast('Could not set ' + name + ': ' + (e.message || e), 'warn'); }
      }
      if (!changed) return;
      const bytes = await src.save();
      await loadBytes(bytes, fileName, { dirty: true });
      UI.toast('Form filled and saved', 'success');
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('Form fill failed: ' + (e.message || e), 'error');
    }
  }

  async function saveDoc() {
    if (!pdfBytes) { UI.toast('Nothing to save', 'warn'); return; }
    const thisDoc = docSeq;
    const bytes = pdfBytes, name = fileName, count = pageOrder.length;
    try {
      UI.toast('Building PDF…', 'info');
      const saved = await buildPdf(pageOrder.map((_, i) => i), bytes);
      const res = await FS.save({ name, mime: 'application/pdf', bytes: saved, handle: null });
      const savedAs = (res.handle && res.handle.name) || name;
      UI.toast(`Saved ${savedAs} (${count} pages)`, 'success');
      // Reload from the saved bytes so further edits stack cleanly — unless
      // another file was opened while this one was being saved.
      if (thisDoc === docSeq) await loadBytes(saved, savedAs);
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('Save failed: ' + (e.message || e), 'error');
    }
  }

  // ---- Zoom ----
  function showZoom() {
    const el = $('pdfZoomInfo');
    if (el) el.textContent = Math.round(zoom * 120) + '%';
  }
  function zoomBy(delta) {
    zoom = Math.max(0.25, Math.min(4, +(zoom + delta).toFixed(2)));
    renderAll();
    showZoom();
  }

  // ---- Wire up ----
  function wire() {
    $('pdfOpen').onclick = openFile;
    $('pdfClose').onclick = closeDoc;
    $('pdfPrev').onclick = () => { const w = document.querySelector('.pdf-pagewrap'); if (w) w.scrollIntoView(); };
    $('pdfNext').onclick = () => { const ws = document.querySelectorAll('.pdf-pagewrap'); if (ws.length) ws[ws.length-1].scrollIntoView(); };
    $('pdfZoomIn').onclick = () => zoomBy(0.15);
    $('pdfZoomOut').onclick = () => zoomBy(-0.15);
    $('pdfMergeBtn').onclick = mergePdfs;
    // Empty-state shortcut buttons
    const emptyOpen = $('pdfEmptyOpen'); if (emptyOpen) emptyOpen.onclick = openFile;
    const emptyMerge = $('pdfEmptyMerge'); if (emptyMerge) emptyMerge.onclick = mergePdfs;
    $('pdfSplitBtn').onclick = splitPdf;
    $('pdfRotateBtn').onclick = () => {
      // rotate the first visible page as a quick action; full per-page via page bar
      if (!pdfBytes) { UI.toast('Open a PDF first', 'warn'); return; }
      rotatePage(0);
    };
    $('pdfDeleteBtn').onclick = () => {
      if (!pdfBytes) { UI.toast('Open a PDF first', 'warn'); return; }
      UI.prompt({ title: 'Delete page', label: 'Page #', value: '1' }).then(n => {
        if (n) { const p = +n; if (p >= 1 && p <= pageOrder.length) deletePage(p - 1); }
      });
    };
    $('pdfTextBtn').onclick = addTextOverlay;
    $('pdfSignBtn').onclick = signDraw;
    $('pdfSaveBtn').onclick = saveDoc;
    if ($('pdfExportTextBtn')) $('pdfExportTextBtn').onclick = exportText;
    if ($('pdfFindBtn')) $('pdfFindBtn').onclick = findInPdf;
    if ($('pdfFormBtn')) $('pdfFormBtn').onclick = fillForm;
    if ($('pdfUndoBtn')) $('pdfUndoBtn').onclick = doUndo;
    if ($('pdfRedoBtn')) $('pdfRedoBtn').onclick = doRedo;
    // Nothing keeps a PDF's changes but a saved file (the other tools remember
    // their documents; this one holds a whole file in memory): ask before the
    // page is closed with some.
    window.addEventListener('beforeunload', (e) => {
      if (!dirty) return;
      e.preventDefault();
      e.returnValue = '';
    });
  }

  function boot() {
    wire();
    History.registerCurrentSnapshot('pdf', currentState, restoreState);
    History.reset('pdf');
    setControlsVisible(false);
  }

  return { boot, undo: doUndo, redo: doRedo, parseRange, toPage, toDisplay };
})();

// Node (unit tests) can load the pure helpers from this file.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { parseRange: PdfTools.parseRange, toPage: PdfTools.toPage, toDisplay: PdfTools.toDisplay };
}
