// Regression checks for the tool fixes of v2.1.1 and v2.1.2. e2e.js calls this with the
// page, its helpers and ways to send real keys and mouse clicks: typing here
// goes through the browser itself, not through synthetic events, because undo
// is taken on `beforeinput`, which only real editing fires.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const ROOT = path.join(__dirname, '..', '..');

// The one compressed entry of a small zip file (a .docx is one).
function zipEntry(bytes, name) {
  const buf = Buffer.from(bytes);
  const sig = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  for (let at = buf.indexOf(sig); at >= 0; at = buf.indexOf(sig, at + 4)) {
    const n = buf.readUInt16LE(at + 26), x = buf.readUInt16LE(at + 28);
    if (buf.toString('utf8', at + 30, at + 30 + n) !== name) continue;
    const method = buf.readUInt16LE(at + 8), csize = buf.readUInt32LE(at + 18);
    const data = buf.subarray(at + 30 + n + x, at + 30 + n + x + csize);
    return (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');
  }
  throw new Error('no ' + name + ' in the zip');
}

// Helpers of the PDF Tools part, evaluated in the page.
const PDF_HELPERS = `
window.P = {
  // A two-page file: a blank first page, writing on the second, and a document information.
  async makePdf() {
    await Libs.need('pdflib');
    const doc = await PDFLib.PDFDocument.create();
    doc.addPage([612, 792]); const p2 = doc.addPage([612, 792]);
    const f = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
    p2.drawText('SECOND PAGE', { x: 72, y: 700, size: 24, font: f });
    doc.setTitle('Quarterly report'); doc.setAuthor('Ada Lovelace'); doc.setSubject('Accounts');
    doc.setKeywords(['quarter', 'report']); doc.setCreator('PocketOffice test');
    P.bytes = new Uint8Array(await doc.save());
    return P.bytes.length;
  },
  // Open it, answering "lose the changes" if the document on screen has some.
  async openPdf() {
    const restore = T.openWith({ name: 't.pdf', bytes: P.bytes.slice(0), handle: null });
    const before = T.openCalls;
    document.getElementById('pdfOpen').click();
    await T.sleep(150);
    const d = T.dlg(); if (d) T.clickText('Lose the changes');
    try {
      await T.waitFor(() => T.openCalls > before && document.getElementById('pdfZoomInfo').textContent === '120%');
      await T.waitFor(() => P.wraps() === 2);
      await T.sleep(700);
    } finally { restore(); }
  },
  async turn(times) {
    for (let i = 0; i < times; i++) { document.querySelector('#pdfPages .pdf-pagewrap[data-display="0"] [data-act=rotate]').click(); await T.sleep(350); }
    await T.sleep(300);
  },
  // Text through the dialog, at x, y (points from the top-left of the page as shown).
  async addText(text, x, y, size) {
    document.getElementById('pdfTextBtn').click();
    await T.waitFor(() => document.getElementById('atText'));
    const q = (id) => document.getElementById(id);
    q('atText').value = text; q('atX').value = x; q('atY').value = y; q('atSize').value = size;
    const hint = q('atHint').textContent;
    T.dlg().el.querySelector('[data-act=ok]').click();
    await T.sleep(400);
    return hint;
  },
  async saveBytes() {
    T.fakeSave(); T.saved.length = 0;
    document.getElementById('pdfSaveBtn').click();
    await T.waitFor(() => T.saved.length === 1, 20000);
    await T.sleep(300);
    return T.saved[0].bytes;
  },
  // A page of a saved file, rendered the way a viewer shows it.
  async renderSaved(bytes, pageNo = 1, scale = 2) {
    await Libs.need('pdfjs');
    pdfjsLib.workerSrc = 'lib/pdf.worker.min.js';
    if (pdfjsLib.GlobalWorkerOptions) pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';
    const doc = await pdfjsLib.getDocument({ data: bytes.slice(0), isEvalSupported: false }).promise;
    const page = await doc.getPage(pageNo);
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    return { canvas: c, rotate: page.rotate };
  },
  // The share of dark pixels in a box given in points of the page as shown.
  dark(canvas, x0, y0, x1, y1, scale) {
    const sx = Math.floor(x0 * scale), sy = Math.floor(y0 * scale);
    const w = Math.max(1, Math.round((x1 - x0) * scale)), h = Math.max(1, Math.round((y1 - y0) * scale));
    const d = canvas.getContext('2d').getImageData(sx, sy, w, h).data;
    let dark = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 384) dark++;
    return +(dark / (d.length / 4)).toFixed(3);
  },
  // The box around all that is dark on a canvas, in points of the page as shown; null when nothing is.
  inkBox(canvas, scale) {
    const W = canvas.width, H = canvas.height;
    const d = canvas.getContext('2d').getImageData(0, 0, W, H).data;
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (d[i] + d[i + 1] + d[i + 2] < 384) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    return x1 < 0 ? null : [x0 / scale, y0 / scale, (x1 + 1) / scale, (y1 + 1) / scale].map(v => +v.toFixed(1));
  },
  wraps() { return document.querySelectorAll('#pdfPages .pdf-pagewrap').length; },
  needsSave() { return document.getElementById('pdfSaveBtn').classList.contains('needs-save'); },
}; true;`;

// Where "L", 24 pt, typed in at the top-left (72, 72) of the page as shown has its ink.
const L_INK = [74, 73.5, 84.5, 91];
const near = (box, want, tol) => !!box && box.every((v, i) => Math.abs(v - want[i]) <= tol);
const sample = (rel) => fs.readFileSync(path.join(ROOT, rel)).toString('base64');
const teTabs = ".tool-panel[data-app=text] .te-tab";

module.exports = async function toolFixes({ b, run, check, tap, clickEl, drag, sleep, load }) {
  const ev = (expr) => b.evaluate(`(async () => { ${expr} })()`);
  const type = async (s) => { for (const ch of s) await tap(ch, 0, ch); };
  const CTRL = 2;
  let t;
  // Two things no test here means to do: ask for a place to save, or leave an
  // error unhandled. Both are recorded, across the reloads further down.
  const watch = () => ev(`window.__pick = []; window.__rej = []; const picker = window.showSaveFilePicker;
    window.showSaveFilePicker = function () { __pick.push(new Error().stack); return picker.apply(this, arguments); };
    addEventListener('unhandledrejection', e => __rej.push(String((e.reason && e.reason.stack) || e.reason))); return true;`);
  const stray = [];
  const collect = async () => { stray.push(...await ev(`return (window.__pick || []).map(s => 'save picker: ' + s).concat((window.__rej || []).map(s => 'unhandled: ' + s));`)); };
  const reload = async () => { await collect(); await load(); await watch(); };
  await watch();

  // ---------- Text Editor ----------
  await run(async () => { T.app('text'); await T.sleep(100); document.getElementById('teNew').click(); await T.sleep(200); return true; });
  await clickEl('#teTextarea');
  const teValue = () => ev(`return document.getElementById('teTextarea').value;`);
  await type('hello');
  check('Text Editor: typing goes in', await teValue() === 'hello');
  await tap('z', CTRL);
  t = await teValue();
  check('Text Editor: Ctrl+Z after typing "hello" empties the document (it used to leave an "h")', t === '', t);
  await tap('y', CTRL);
  check('Text Editor: Ctrl+Y brings it back', await teValue() === 'hello');
  await tap('z', CTRL); await type('x'); await tap('y', CTRL);
  check('Text Editor: typing after an undo discards what was undone (Ctrl+Y cannot bring it back over the new text)', await teValue() === 'x');
  await tap('a', CTRL); await tap('Delete'); await sleep(750);
  await type('ab'); await sleep(750); await type('cd');
  await tap('z', CTRL); await sleep(750); await type('X'); await sleep(750);
  await tap('z', CTRL);
  t = await teValue();
  check('Text Editor: "abcd", Ctrl+Z, "X", Ctrl+Z gives "ab"', t === 'ab', t);
  await tap('z', CTRL);
  t = await teValue();
  check('Text Editor: one more Ctrl+Z gives "" (no step in between that changes nothing)', t === '', t);

  // A file whose extension is not a known one kept being renamed to .txt on save.
  await ev(`
    const restore = T.openWith(T.file('deploy.yaml', new TextEncoder().encode('apiVersion: v1')));
    document.getElementById('teOpen').click();
    try { await T.waitFor(() => [...document.querySelectorAll('${teTabs}')].some(n => n.title === 'deploy.yaml')); } finally { restore(); }
    await T.sleep(300); T.fakeSave(); T.saved.length = 0; return true;`);
  await clickEl('#teTextarea', 80, 10);
  await tap('s', CTRL); await sleep(400);
  t = await ev(`const o = T.saved[0]; return o ? { name: o.name, mime: o.mime, tabs: [...document.querySelectorAll('${teTabs}')].map(n => n.title) } : null;`);
  check('Text Editor: Ctrl+S offers to save "deploy.yaml" under its own name, not as "deploy.txt"', !!t && t.name === 'deploy.yaml' && t.tabs.includes('deploy.yaml'), JSON.stringify(t));

  // A Windows-1252 text file: opened with its accents, saved back the same way.
  await ev(`
    const restore = T.openWith(T.file('note.txt', Util.encodeText('caf\\u00e9 world', 'windows-1252')));
    document.getElementById('teOpen').click();
    try { await T.waitFor(() => [...document.querySelectorAll('${teTabs}')].some(n => n.title === 'note.txt')); } finally { restore(); }
    await T.sleep(300); return true;`);
  await clickEl('#teTextarea', 80, 10);
  await ev(`const ta = document.getElementById('teTextarea'); ta.setSelectionRange(ta.value.length, ta.value.length); return true;`);
  await type('!');
  await ev(`T.fakeSave(); T.saved.length = 0; return true;`);
  await tap('s', CTRL); await sleep(400);
  t = await ev(`const o = T.saved[0]; return { text: document.getElementById('teTextarea').value, bytes: o ? [...o.bytes] : [] };`);
  check('Text Editor: a Windows-1252 text file opens with its accents and is saved back in Windows-1252',
    t.text === 'café world!' && t.bytes.includes(0xe9) && !t.bytes.includes(0xc3), JSON.stringify(t.text) + ', ' + t.bytes.length + ' bytes');

  // ---------- Markdown ----------
  t = await ev(`
    T.app('markdown'); await T.sleep(200);
    const ta = document.getElementById('mdEditor');
    ta.value = '# Heading\\n\\n- [x] done\\n- [ ] to do\\n';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    await T.sleep(400);
    const boxes = [...document.querySelectorAll('#mdPreview input[type=checkbox]')];
    const out = { boxes: boxes.length, disabled: boxes.every(x => x.disabled), checked: boxes.filter(x => x.checked).length, md: document.getElementById('statusInfo').textContent };
    T.app('text'); await T.sleep(200);
    out.te = document.getElementById('statusInfo').textContent;
    return out;`);
  check('Markdown: task lists show their tick boxes, for reading only', t.boxes === 2 && t.disabled && t.checked === 1, JSON.stringify(t));
  check('Markdown: the status bar counts the draft while Markdown is on screen', t.md === '5 lines · 10 words · 34 chars', t.md);
  check('Markdown: and the text file again once the Text Editor is back on screen', t.te === '1 lines · 2 words · 11 chars', t.te);

  await ev(`T.app('markdown'); await T.sleep(200); return true;`);
  await clickEl('#mdEditor');
  const mdBefore = await ev(`return document.getElementById('mdEditor').value;`);
  await tap('a', CTRL); await type('hello');
  check('Markdown: typing over a selection replaces it', await ev(`return document.getElementById('mdEditor').value;`) === 'hello');
  await tap('z', CTRL);
  check('Markdown: Ctrl+Z brings the text back as it was before the typing', await ev(`return document.getElementById('mdEditor').value;`) === mdBefore);
  t = await ev(`
    const restore = T.openWith(T.file('other.md', new TextEncoder().encode('# other')));
    T.tb('md', 'Open').click(); await T.sleep(250);
    const d = T.dlg(); const title = d ? d.title : null; const calls = T.openCalls;
    T.clickText('Cancel'); await T.sleep(200); restore();
    return { title, calls, same: document.getElementById('mdEditor').value === ${JSON.stringify(mdBefore)} };`);
  check('Markdown: Open on a draft with unsaved changes asks first; Cancel leaves the draft alone',
    t.title === 'Open a file?' && t.calls === 0 && t.same, JSON.stringify(t));

  await ev(`T.fakeSave(); T.tb('md', 'Save').click(); await T.sleep(400); return true;`);
  await ev(`
    const restore = T.openWith(T.file('old-notes.txt', Util.encodeText('caf\\u00e9', 'windows-1252')));
    T.tb('md', 'Open').click();
    try { await T.waitFor(() => document.getElementById('mdDocName').textContent.startsWith('old-notes.txt')); } finally { restore(); }
    await T.sleep(300); return true;`);
  await clickEl('#mdEditor', 60, 10);
  await ev(`const ta = document.getElementById('mdEditor'); ta.setSelectionRange(ta.value.length, ta.value.length); return true;`);
  await type('!');
  await ev(`T.fakeSave(); T.saved.length = 0; return true;`);
  await tap('s', CTRL); await sleep(400);
  t = await ev(`const o = T.saved[0]; return { text: document.getElementById('mdEditor').value, bytes: o ? [...o.bytes] : [], name: o && o.name };`);
  check('Markdown: a Windows-1252 text file is saved back in Windows-1252', t.text === 'café!' && t.name === 'old-notes.txt' && t.bytes.join() === [0x63, 0x61, 0x66, 0xe9, 0x21].join(), JSON.stringify(t));

  // ---------- Writer ----------
  await run(async () => { T.app('writer'); await T.sleep(100); document.querySelector('#writerToolbar .tb-btn[title="New document"]').click(); await T.sleep(200); return true; });
  await clickEl('.writer-doc');
  const wText = () => ev(`return document.querySelector('.writer-doc').textContent;`);
  await type('hello');
  check('Writer: typing goes in', await wText() === 'hello');
  await tap('z', CTRL);
  t = await wText();
  check('Writer: Ctrl+Z after typing "hello" empties the document (it used to leave an "h")', t === '', t);
  await tap('y', CTRL);
  check('Writer: Ctrl+Y brings it back', await wText() === 'hello');
  await tap('z', CTRL); await type('x'); await tap('y', CTRL);
  check('Writer: typing after an undo discards what was undone', await wText() === 'x');

  await tap('a', CTRL); await type('New document button'); await sleep(750);
  t = await ev(`
    T.tb('writer', 'Find').click(); await T.sleep(150);
    document.getElementById('frFind').value = 'DOCUMENT'; document.getElementById('frRepl').value = 'page';
    document.getElementById('frNext').click(); await T.sleep(100);
    const sel = getSelection();
    const out = { picked: sel.toString(), inDoc: document.querySelector('.writer-doc').contains(sel.anchorNode) };
    document.getElementById('frAll').click(); await T.sleep(100);
    out.text = document.querySelector('.writer-doc').textContent;
    out.newBtn = T.tb('writer', 'New').textContent;
    T.clickText('Close'); await T.sleep(100);
    return out;`);
  check('Writer: Find goes to the match in the document (whatever its case), not to a toolbar button', t.picked === 'document' && t.inDoc, JSON.stringify(t));
  check('Writer: Replace all changes the document and leaves the toolbar alone', t.text === 'New page button' && t.newBtn === '＋ New', JSON.stringify(t));
  await tap('z', CTRL);
  check('Writer: Replace all is one undo step', await wText() === 'New document button');

  t = await ev(`
    document.querySelector('.writer-doc').innerHTML = '<p>\\u043f\\u0440\\u0438\\u0432\\u0435\\u0442</p>';
    T.fakeSave(); T.saved.length = 0;
    T.tb('writer', 'Export').click(); await T.sleep(150);
    T.dlg().el.querySelector('[data-x=pdf]').click();
    await T.waitFor(() => T.dlg() && T.dlg().title.includes('cannot go into this PDF'));
    const title = T.dlg().title;
    T.clickText('Cancel'); await T.sleep(300);
    const afterCancel = T.saved.length;
    T.tb('writer', 'Export').click(); await T.sleep(150);
    T.dlg().el.querySelector('[data-x=pdf]').click();
    await T.waitFor(() => T.dlg() && T.dlg().title.includes('cannot go into this PDF'));
    T.clickText('Export anyway');
    await T.waitFor(() => T.saved.length === 1, 20000);
    return { title, afterCancel, mime: T.saved[0].mime };`);
  check('Writer: exporting a PDF with characters its fonts cannot draw warns first, and Cancel saves nothing', t.title === 'Some characters cannot go into this PDF' && t.afterCancel === 0, JSON.stringify(t));
  check('Writer: "Export anyway" goes ahead', t.mime === 'application/pdf', t.mime);

  t = await ev(`
    document.querySelector('.writer-doc').innerHTML = '<table><tr><td colspan="2">ab</td><td>c</td></tr><tr><td>d</td><td>e</td><td>f</td></tr></table>';
    T.fakeSave(); T.saved.length = 0;
    T.tb('writer', 'Export').click(); await T.sleep(150);
    T.dlg().el.querySelector('[data-x=docx]').click();
    await T.waitFor(() => T.saved.length === 1, 20000);
    let s = ''; const u8 = T.saved[0].bytes;
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);`);
  const xml = zipEntry(Buffer.from(t, 'base64'), 'word/document.xml');
  check('Writer: a cell merged across two columns keeps its span in the exported .docx',
    /<w:gridSpan w:val="2"\/>/.test(xml) && (xml.match(/<w:tc>/g) || []).length === 5);

  // Saving over a Word file that was opened, and typing while a save is waiting.
  t = await ev(`
    const bytes = Uint8Array.from(atob(${JSON.stringify(sample('samples/sample-document.docx'))}), c => c.charCodeAt(0));
    const restore = T.openWith(T.file('sample-document.docx', bytes, { name: 'sample-document.docx', kind: 'file' }));
    T.tb('writer', 'Open').click();
    try { await T.waitFor(() => [...document.querySelectorAll('#writerTabs .te-tab')].some(n => n.title === 'sample-document.docx'), 15000); } finally { restore(); }
    await T.sleep(500);
    return { text: document.querySelector('.writer-doc').textContent.trim().length };`);
  check('Writer: the bundled sample .docx opens', t.text > 20, t.text + ' characters');
  await clickEl('.writer-doc');
  await ev(`const s = getSelection(); const r = document.createRange(); r.selectNodeContents(document.querySelector('.writer-doc')); r.collapse(false); s.removeAllRanges(); s.addRange(r); document.querySelector('.writer-doc').focus(); return true;`);
  await type(' more'); await sleep(150);
  await ev(`T.saved.length = 0; T.fakeSave((o) => { T.saved.push(o); return { handle: o.handle || null, downloaded: true }; }); return true;`);
  await tap('s', CTRL); await sleep(400);
  t = await ev(`const d = T.dlg(); const out = d ? { title: d.title, body: d.body } : null; T.clickText('Cancel'); await T.sleep(300); return out ? Object.assign(out, { saved: T.saved.length }) : out;`);
  check('Writer: saving over an opened Word file asks first, and Cancel saves nothing', !!t && t.title === 'Overwrite sample-document.docx?' && t.saved === 0, JSON.stringify(t && t.title));
  check('Writer: the dialog says what is lost for good and what is kept', !!t && /lost for good: font, size, colour/.test(t.body) && /Kept: text, headings, lists, tables/.test(t.body));
  t = await ev(`
    T.saved.length = 0; T.fakeSave((o) => new Promise(r => { T.saved.push(o); T.finish = () => r({ handle: o.handle || null, downloaded: true }); }));
    T.tb('writer', 'Save (Ctrl+S)').click(); await T.sleep(300);
    if (T.dlg()) T.clickText('Overwrite');
    await T.waitFor(() => T.finish, 15000);
    return document.getElementById('writerDocName').textContent;`);
  check('Writer: the save is waiting on the file', t === 'sample-document.docx •', t);
  await type(' again'); await sleep(100);
  t = await ev(`T.finish(); await T.sleep(400); return document.getElementById('writerDocName').textContent;`);
  check('Writer: typed while the save was waiting — the document stays marked unsaved', t === 'sample-document.docx •', t);
  t = await ev(`T.fakeSave(); T.saved.length = 0; T.tb('writer', 'Save (Ctrl+S)').click(); await T.waitFor(() => T.saved.length === 1, 8000); await T.sleep(400); return document.getElementById('writerDocName').textContent;`);
  check('Writer: saving again clears the mark', t === 'sample-document.docx', t);

  await ev(`
    const restore = T.openWith(T.file('note.txt', Util.encodeText('caf\\u00e9 world', 'windows-1252')));
    T.tb('writer', 'Open').click();
    try { await T.waitFor(() => [...document.querySelectorAll('#writerTabs .te-tab')].some(n => n.title === 'note.txt')); } finally { restore(); }
    await T.sleep(300); return true;`);
  await clickEl('.writer-doc', 60, 10);
  await ev(`const s = getSelection(); const r = document.createRange(); r.selectNodeContents(document.querySelector('.writer-doc p')); r.collapse(false); s.removeAllRanges(); s.addRange(r); document.querySelector('.writer-doc').focus(); return true;`);
  await type('!');
  await ev(`T.fakeSave(); T.saved.length = 0; return true;`);
  await tap('s', CTRL); await sleep(400);
  t = await ev(`const o = T.saved[0]; return { text: document.querySelector('.writer-doc').textContent, bytes: o ? [...o.bytes] : [], name: o && o.name };`);
  check('Writer: a Windows-1252 text file is saved back in Windows-1252', t.text === 'café world!' && t.name === 'note.txt' && t.bytes.join() === [0x63, 0x61, 0x66, 0xe9, 0x20, 0x77, 0x6f, 0x72, 0x6c, 0x64, 0x21].join(), JSON.stringify(t));

  // ---------- Calc ----------
  t = await ev(`
    T.app('calc'); await T.sleep(150); await Libs.need('xlsx');
    const out = {};
    T.openWith(T.file('sample-spreadsheet.xlsx', Uint8Array.from(atob(${JSON.stringify(sample('samples/sample-spreadsheet.xlsx'))}), c => c.charCodeAt(0))));
    T.tb('calc', 'Import').click();
    await T.waitFor(() => [...document.querySelectorAll('#calcTabs .te-tab .name')].some(n => n.textContent.includes('sample-spreadsheet')));
    await T.sleep(400);
    out.sample = ['D4', 'D8', 'D9', 'D10'].map(a => T.cell(a).textContent).join(', ');
    const ws = XLSX.utils.aoa_to_sheet([['007', '12345678901234567890', '9.50']]);
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'T');
    T.openWith(T.file('text-cells.xlsx', new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }))));
    T.tb('calc', 'Import').click();
    await T.waitFor(() => [...document.querySelectorAll('#calcTabs .te-tab .name')].some(n => n.textContent.includes('text-cells')));
    await T.sleep(400);
    out.textShown = ['A1', 'B1', 'C1'].map(a => T.cell(a).textContent).join(' | ');
    T.fakeSave(); T.saved.length = 0; T.tb('calc', 'Export').click(); await T.sleep(150);
    document.querySelector('#dialogRoot [data-x=xlsx][data-scope=one]').click();
    await T.waitFor(() => T.saved.length, 15000);
    const back = XLSX.read(T.saved.pop().bytes, { type: 'array' }).Sheets['T'];
    out.exported = ['A1', 'B1'].map(a => a + ':' + back[a].t + '=' + back[a].v).join(' | ');
    T.tb('calc', 'New blank sheet').click(); await T.sleep(200);
    const set = async (addr, raw) => { await T.setCell(addr, raw); return T.cell(addr).textContent; };
    out.round = [
      await set('A1', '=ROUND(-2.5,0)'), await set('A2', '=ROUNDUP(1.1,2)'), await set('A3', '=ROUND(1.005,2)'), await set('A4', '=ROUND(1234.5678,0)'),
      await set('A5', '=ROUNDDOWN(99.99,-1)'), await set('A6', '=ROUND(500,-3)'),
    ].join(', ');
    out.display = [await set('B1', '1000000001'), await set('B2', '4111111111111111'), await set('B3', '=1/3'), await set('B4', '=0.1+0.2')].join(' | ');
    await set('C1', '1.005');
    T.cell('C1').click();
    const nf = document.getElementById('calcNumFmt'); nf.value = '$#,##0.00'; nf.dispatchEvent(new Event('change')); await T.sleep(60);
    out.numberFormat = T.cell('C1').textContent;
    const t0 = performance.now(); await set('D1', '=SUM(A2:A3000000)'); out.hugeRangeMs = Math.round(performance.now() - t0);
    T.cell('A1').click();
    return out;`);
  check('Calc: the bundled sample adds up (formulas without a saved result)', t.sample === '10, 64, 5.12, 69.12', t.sample);
  check('Calc: text cells stay text on screen', t.textShown === '007 | 12345678901234567890 | 9.50', t.textShown);
  check('Calc: and go back out as text', t.exported === 'A1:s=007 | B1:s=12345678901234567890', t.exported);
  check('Calc: rounding as Excel does it', t.round === '-3, 1.1, 1.01, 1235, 90, 1000', t.round);
  check('Calc: long numbers and fractions are shown in full', t.display === '1000000001 | 4111111111111111 | 0.3333333333 | 0.3', t.display);
  check('Calc: a number format applies', t.numberFormat === '$1.01', t.numberFormat);
  check('Calc: a formula over three million rows is entered quickly', t.hugeRangeMs < 2000, t.hugeRangeMs + ' ms');

  // Entering Calc by keyboard: from Calc's tab in the strip, Tab through the
  // toolbars to the grid. (The step above leaves a cell focused, and Tab on a
  // cell moves to the next cell.)
  await ev(`document.querySelector('.app-tab[data-app=calc]').focus(); return true;`);
  let tabs = 0;
  for (; tabs < 80; tabs++) { await tap('Tab'); if (await ev(`return document.activeElement.id === 'calcContent';`)) break; }
  for (let i = 0; i < 3; i++) await tap('ArrowDown');
  await tap('5', 0, '5'); await tap('Enter'); await sleep(200);
  t = await ev(`return { a4: T.cell('A4').textContent, active: document.getElementById('calcAddr').textContent };`);
  check('Calc: keyboard only — Tab reaches the grid, arrows move, typing enters', tabs < 80 && t.a4 === '5' && t.active === 'A5', JSON.stringify(t) + ' after ' + tabs + ' Tabs');

  // ---------- Impress ----------
  const describe = `[...document.querySelectorAll('#impCanvas .imp-el')].map(n => (n.classList.contains('imp-image') ? 'IMAGE' : n.classList.contains('imp-text') ? 'TEXT' : 'SHAPE') + (n.textContent ? ' "' + n.textContent + '"' : '')).join(' ; ')`;
  t = await ev(`
    T.app('impress'); await T.sleep(150); await Libs.need('pptx');
    const c = document.createElement('canvas'); c.width = 120; c.height = 80; const x = c.getContext('2d');
    x.fillStyle = '#2a9d5c'; x.fillRect(0, 0, 120, 80); x.fillStyle = '#fff'; x.font = '20px sans-serif'; x.fillText('IMG', 28, 46);
    const p = new PptxGenJS(); p.defineLayout({ name: 'W16x9', width: 13.333, height: 7.5 }); p.layout = 'W16x9';
    const s = p.addSlide();
    s.addText('Caption above the picture', { x: 0.5, y: 0.3, w: 6, h: 0.8, fontSize: 28 });
    s.addShape(p.ShapeType.rect, { x: 4.6, y: 1.4, w: 3, h: 1, fill: { color: 'DD8833' } });
    s.addImage({ data: c.toDataURL('image/png'), x: 0.5, y: 1.4, w: 3, h: 2 });
    s.addText('Label inside', { x: 5, y: 3, w: 3, h: 1, fill: { color: 'DD8833' }, align: 'center', fontSize: 20 });
    T.openWith(T.file('pictures.pptx', new Uint8Array(await p.write({ outputType: 'arraybuffer' }))));
    T.tb('impress', 'Open').click();
    await T.waitFor(() => [...document.querySelectorAll('#impressTabs .te-tab')].some(t => t.textContent.includes('pictures')));
    await T.sleep(500);
    return { elements: ${describe}, thumbLabel: [...document.querySelectorAll('.impress-thumb')].some(t => t.textContent.includes('Label inside')) };`);
  check('Impress: a .pptx opens with its picture, and the text written inside a shape',
    t.elements === 'TEXT "Caption above the picture" ; SHAPE ; IMAGE ; SHAPE "Label inside"' && t.thumbLabel, t.elements);
  t = await ev(`
    T.fakeSave(); T.saved.length = 0;
    T.tb('impress', 'Export').click(); await T.sleep(150);
    document.querySelector('#dialogRoot [data-x=pptx]').click();
    await T.waitFor(() => T.saved.length, 20000);
    T.openWith(T.file('pictures-round.pptx', T.saved.pop().bytes));
    T.tb('impress', 'Open').click();
    await T.waitFor(() => [...document.querySelectorAll('#impressTabs .te-tab')].some(t => t.textContent.includes('pictures-round')));
    await T.sleep(500);
    return ${describe};`);
  check('Impress: both survive a round trip through PocketOffice\'s own .pptx', t === 'TEXT "Caption above the picture" ; SHAPE ; IMAGE ; SHAPE "Label inside"', t);
  t = await ev(`
    [...document.querySelectorAll('#impressTabs .te-tab')].find(t => t.textContent.includes('pictures') && !t.textContent.includes('round')).click(); await T.sleep(200);
    const c = document.getElementById('impCanvas');
    const t = [...c.querySelectorAll('.imp-el')].find(n => n.textContent.includes('Caption'));
    return { size: parseFloat(getComputedStyle(t).fontSize), expect: +(28 * c.clientWidth / 960).toFixed(2) };`);
  check('Impress: text is drawn at the size the slide calls for', Math.abs(t.size - t.expect) < 0.5, t.size + 'px, expected ' + t.expect);
  await ev(`T.tb('impress', 'Present').click(); return true;`); await sleep(500);
  t = await ev(`
    const sl = document.querySelector('#impPresent .imp-pres-slide');
    const t = [...sl.children].find(n => n.textContent.includes('Caption'));
    return { size: parseFloat(getComputedStyle(t).fontSize), expect: +(28 * sl.clientWidth / 960).toFixed(2), label: [...sl.children].some(n => n.textContent.includes('Label inside')) };`);
  await tap('Escape'); await sleep(200);
  check('Impress: and at that size in Present mode, where the slide is larger', Math.abs(t.size - t.expect) < 0.5 && t.label, t.size + 'px, expected ' + t.expect);
  check('Impress: Esc leaves Present mode', await ev(`return !document.getElementById('impPresent');`));

  // Undo and redo are saved (with a pause before each key, so the autosave
  // after every change has run). Redo history is kept in memory only, so the
  // redo happens before the restart.
  const count = () => ev(`return document.querySelectorAll('#impCanvas .imp-shape').length;`);
  const addRect = async () => { await ev(`T.tb('impress', 'Add rectangle').click(); return true;`); await sleep(1500); };
  const undoKey = async (k) => { await ev(`document.getElementById('impCanvas').focus(); return true;`); await tap(k, CTRL); await sleep(1500); };
  const base = await count();
  await addRect(); await addRect();
  t = await count();
  check('Impress: two rectangles added', t === base + 2, base + ' -> ' + t);
  await undoKey('z');
  t = await count();
  check('Impress: Ctrl+Z takes one away', t === base + 1, t);
  await ev(`Impress.flush(); return true;`); await sleep(800);
  await reload();
  await ev(`T.app('impress'); await T.sleep(300); return true;`);
  t = await count();
  check('Impress: the undone rectangle is still gone after a restart', t === base + 1, t);
  await addRect();
  await undoKey('z');
  t = await count();
  check('Impress: another rectangle added and undone', t === base + 1, t);
  await ev(`document.getElementById('impCanvas').focus(); return true;`); await tap('y', CTRL); await sleep(300);
  t = await count();
  check('Impress: Ctrl+Y brings it back', t === base + 2, t);
  await ev(`Impress.flush(); return true;`); await sleep(800);
  await reload();
  await ev(`T.app('impress'); await T.sleep(300); return true;`);
  t = await count();
  check('Impress: and it is there after a restart', t === base + 2, t);

  // ---------- PDF Tools ----------
  await ev(PDF_HELPERS);
  await ev(`T.app('pdf'); await T.sleep(200); await P.makePdf(); await P.openPdf(); return true;`);
  t = await ev(`return { wraps: P.wraps(), info: document.getElementById('pdfPageInfo').textContent, zoom: document.getElementById('pdfZoomInfo').textContent, needsSave: P.needsSave() };`);
  check('PDF Tools: a file opens with its pages, and nothing to save', t.wraps === 2 && t.info === '2 pages' && t.zoom === '120%' && !t.needsSave, JSON.stringify(t));
  // A turn and a zoom started at once used to list the pages twice.
  t = await ev(`
    document.querySelector('#pdfPages .pdf-pagewrap[data-display="0"] [data-act=rotate]').click();
    document.getElementById('pdfZoomIn').click();
    await T.sleep(900);
    const c = document.querySelector('#pdfPages .pdf-pagewrap canvas');
    return { wraps: P.wraps(), landscape: c.width > c.height, zoom: document.getElementById('pdfZoomInfo').textContent, needsSave: P.needsSave() };`);
  check('PDF Tools: a turn and a zoom started at once list each page once', t.wraps === 2 && t.landscape && t.zoom === '138%', JSON.stringify(t));
  check('PDF Tools: a change marks the document as needing to be saved', t.needsSave);
  t = await ev(`
    P.turn(1);
    const restore = T.openWith({ name: 'x.pdf', bytes: new Uint8Array(), handle: null });
    document.getElementById('pdfOpen').click(); await T.sleep(250);
    const d = T.dlg(); const title = d ? d.title : null;
    const calls = T.openCalls;
    T.clickText('Cancel'); await T.sleep(200); restore();
    return { title, calls, stillOpen: P.wraps() };`);
  check('PDF Tools: opening a file over unsaved changes asks first; Cancel keeps the document on screen', t.title === 'Open another PDF?' && t.calls === 0 && t.stillOpen === 2, JSON.stringify(t));

  await ev(`await P.openPdf(); await P.turn(1); return true;`);
  await tap('z', CTRL); await sleep(700);
  t = await ev(`const c = document.querySelector('#pdfPages .pdf-pagewrap canvas'); return { portrait: c.width < c.height, needsSave: P.needsSave() };`);
  check('PDF Tools: Ctrl+Z turns the page back', t.portrait, JSON.stringify(t));
  check('PDF Tools: with the document back as it was opened, there is nothing to save', !t.needsSave);
  await tap('y', CTRL); await sleep(700);
  check('PDF Tools: Ctrl+Y turns it again, and it needs saving again', await ev(`const c = document.querySelector('#pdfPages .pdf-pagewrap canvas'); return c.width > c.height && P.needsSave();`));

  // Text put on a page has to come out in the saved file where it was put on
  // screen — on a turned page too, which is where it used to go wrong.
  for (const turns of [0, 3]) {
    t = await ev(`
      await P.openPdf(); await P.turn(${turns});
      const hint = await P.addText('L', 72, 72, 24);
      const preview = document.querySelector('#pdfPages .pdf-pagewrap canvas');
      const previewBox = P.inkBox(preview, preview.width / (preview.width > preview.height ? 792 : 612));
      const bytes = await P.saveBytes();
      const page = await P.renderSaved(bytes);
      return { hint, rotate: page.rotate, previewBox, savedBox: P.inkBox(page.canvas, 2) };`);
    const R = turns * 90;
    check(`PDF Tools: page turned ${R}°: the dialog gives the size the page is shown at`,
      t.hint === `Page 1 is shown ${R % 180 ? 792 : 612} × ${R % 180 ? 612 : 792} pt. X and Y are measured from its top-left corner, in points (1/72 inch).`, t.hint);
    check(`PDF Tools: page turned ${R}°: the letter is on screen where it was put`, near(t.previewBox, L_INK, 1.2), JSON.stringify(t.previewBox));
    check(`PDF Tools: page turned ${R}°: and in the saved file it is in the same place, turned with the page`, t.rotate === R && near(t.savedBox, L_INK, 1.2), JSON.stringify(t.savedBox));
  }

  t = await ev(`
    await P.openPdf();
    const bytes = await P.saveBytes();
    const lib = await PDFLib.PDFDocument.load(bytes);
    return { title: lib.getTitle(), author: lib.getAuthor(), subject: lib.getSubject(), keywords: lib.getKeywords(), pages: lib.getPages().length };`);
  check('PDF Tools: title, author, subject and keywords are carried into the saved file',
    t.title === 'Quarterly report' && t.author === 'Ada Lovelace' && t.subject === 'Accounts' && t.keywords === 'quarter report' && t.pages === 2, JSON.stringify(t));
  t = await ev(`
    T.fakeSave(); T.saved.length = 0; document.getElementById('pdfSplitBtn').click(); await T.sleep(150);
    document.getElementById('splitRange').value = '2';
    T.dlg().el.querySelector('[data-act=ok]').click();
    await T.waitFor(() => T.saved.length === 1, 20000); await T.sleep(300);
    const lib = await PDFLib.PDFDocument.load(T.saved[0].bytes);
    const page = await P.renderSaved(T.saved[0].bytes);
    return { pages: lib.getPages().length, title: lib.getTitle(), name: T.saved[0].name, ink: P.dark(page.canvas, 70, 70, 240, 96, 2), stillOpen: P.wraps() };`);
  check('PDF Tools: Split writes the page asked for, with the document information, and leaves the open file alone',
    t.pages === 1 && t.title === 'Quarterly report' && t.name === 't-extract.pdf' && t.ink > 0.1 && t.stillOpen === 2, JSON.stringify(t));
  t = await ev(`
    document.getElementById('pdfTextBtn').click(); await T.waitFor(() => document.getElementById('atText'));
    document.getElementById('atText').value = '\\u043f\\u0440\\u0438\\u0432\\u0435\\u0442';
    T.dlg().el.querySelector('[data-act=ok]').click(); await T.sleep(300);
    const out = { dialogs: document.querySelectorAll('#dialogRoot .dialog').length, toasts: T.toasts(), needsSave: P.needsSave() };
    T.clickText('Cancel'); await T.sleep(100);
    return out;`);
  check('PDF Tools: text in a script its font cannot write is refused with a message, not silently lost on saving',
    t.dialogs === 1 && t.toasts.some(s => /cannot write/.test(s)) && !t.needsSave, JSON.stringify(t.dialogs));

  // A signature: two strokes, with the pen lifted in between.
  await ev(`await P.openPdf(); document.getElementById('pdfSignBtn').click(); await T.waitFor(() => document.getElementById('sigCanvas')); return true;`);
  const r = await ev(`const c = document.getElementById('sigCanvas'); const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, cw: c.width, ch: c.height };`);
  const at = (cx, cy) => ({ x: Math.round(r.x + cx * r.w / r.cw), y: Math.round(r.y + cy * r.h / r.ch) });
  let a = at(20, 40), c = at(120, 40);
  await drag(a.x, a.y, c.x, c.y);
  a = at(200, 100); c = at(300, 100);
  await drag(a.x, a.y, c.x, c.y);
  t = await ev(`
    document.getElementById('sigX').value = 72; document.getElementById('sigY').value = 500; document.getElementById('sigW').value = 200;
    T.dlg().el.querySelector('[data-act=ok]').click(); await T.sleep(500);
    const page = await P.renderSaved(await P.saveBytes());
    return { stroke1: P.dark(page.canvas, 84, 518, 130, 523, 2), stroke2: P.dark(page.canvas, 174, 548, 220, 553, 2),
      between: P.dark(page.canvas, 134, 521, 172, 549, 2), elsewhere: P.dark(page.canvas, 300, 400, 400, 500, 2) };`);
  check('PDF Tools: both strokes of a signature are in the saved file', t.stroke1 > 0.15 && t.stroke2 > 0.15, JSON.stringify(t));
  check('PDF Tools: with no line between them where the pen was lifted', t.between < 0.01 && t.elsewhere === 0, JSON.stringify(t));

  // Leaving the page: no question with nothing to save, a question with something.
  const dialogsBefore = b.dialogs.length;
  await reload();
  check('PDF Tools: a page with nothing to save is left without asking', b.dialogs.length === dialogsBefore, b.dialogs.slice(dialogsBefore).join(' | '));
  await ev(PDF_HELPERS);
  await ev(`T.app('pdf'); await T.sleep(200); await P.makePdf(); await P.openPdf(); await P.turn(1); return P.needsSave();`);
  await reload();
  check('PDF Tools: a page with unsaved changes asks before it is left', b.dialogs.slice(dialogsBefore).some(d => d.startsWith('beforeunload')), b.dialogs.slice(dialogsBefore).join(' | '));

  await collect();
  check('nothing asked for a place to save or failed unhandled along the way', stray.length === 0, stray.slice(0, 3).join('\n    '));
};
