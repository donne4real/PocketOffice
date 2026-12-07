/* ==========================================================================
   impress.js — Impress: slide editor with text boxes, shapes, images;
   drag/resize, per-slide editing, present mode (fullscreen), and export
   to .pptx (PptxGenJS) and .pdf (jsPDF).
   ========================================================================== */

const Impress = (() => {
  // Each slide: { bg: '#ffffff', elements: [...], notes?: 'speaker notes' }
  // element: { id, kind:'text'|'rect'|'ellipse'|'image', x,y,w,h (in % of slide),
  //            text?, fontSize?, fontFamily?, color?, fill?, bold?, italic?, align?, dataUrl?,
  //            group?: 'g1' }
  // The order of `elements` is the stacking order: later ones are drawn on
  // top. Elements sharing a `group` id select, move and delete together.
  // Multi-deck: each deck owns { id, name, slides, current }. The live
  // `slides`/`current` bindings point at the active deck; unlike Calc, Impress
  // REASSIGNS slides (newDeck, imports…), so decks are re-synced on switch.
  const decks = [];
  let activeDeckId = null;
  let deckSeq = 1;
  const closedDecks = [];      // recently closed, for Ctrl+Shift+T reopen
  let tabs = null;
  let slides = [];
  let current = 0;
  let selected = null;           // the primary selected element (shown in the inspector)
  let selectedIds = new Set();   // every selected element, including group members
  let seq = 1;
  let dirty = false;
  let autosaveTimer = null;

  // Slide canvas dimensions (16:9). The on-screen canvas keeps this aspect.
  const SLIDE_W = 960;
  const SLIDE_H = 540;

  const $ = (id) => document.getElementById(id);

  function activeDeck() { return decks.find(d => d.id === activeDeckId); }
  function deckKey() { return 'impress:' + activeDeckId; }
  function isFreshSlides(ss) {
    return ss.length === 1 &&
      ss[0].elements && ss[0].elements.length === 1 &&
      ss[0].elements[0].text === 'Click to edit title';
  }

  function boot() {
    buildToolbar();
    buildLayout();
    wireCanvas();
    // Restore the last session's open decks. Per-deck history keys are
    // initialized lazily by activateDeck().
    tabs = Tabs.create({
      mount: $('impressTabs'),
      onActivate: activateDeck,
      onClose: closeDeck,
      onNew: newPresentation,
      onReorder: reorderDecks,
      newTitle: 'New presentation',
    });
    Storage.load('impress:decks').then(saved => {
      if (saved && Array.isArray(saved.decks) && saved.decks.length) {
        const seen = new Set();
        for (const d of saved.decks) {
          const id = (typeof d.id === 'string' && !seen.has(d.id)) ? d.id : null;
          if (id) seen.add(id);
          const sl = normalizeSlides(d.slides);
          decks.push({
            id,
            name: d.name || 'Deck',
            slides: sl.length ? sl : freshDeckSlides(),
            current: Math.min(Math.max(0, d.current | 0), Math.max(0, sl.length - 1)),
          });
        }
        // Continue numbering after the highest ids in use (not the counts).
        deckSeq = Util.nextSeq([...seen], 'd');
        decks.forEach(d => { if (!d.id) d.id = 'd' + (deckSeq++); });
        seq = Util.nextSeq(decks.flatMap(d => d.slides.flatMap(s => s.elements.map(e => e.id))), 'e');
        decks.forEach(d => ensureElementIds(d.slides));
        activateDeck(saved.active && decks.some(d => d.id === saved.active) ? saved.active : decks[0].id);
      } else {
        // Migrate the pre-tabs single-deck autosave (v1.2.x).
        Storage.load('impress:deck').then(legacy => {
          const sl = legacy ? normalizeSlides(legacy.slides) : [];
          if (sl.length) {
            ensureElementIds(sl);
            addDeck({ slides: sl });
          } else {
            addDeck();
          }
        }).catch(() => { if (!decks.length) addDeck(); });
      }
    }).catch(() => { if (!decks.length) addDeck(); });
  }

  // Deck data from files and storage is untrusted: keep only known element
  // kinds, finite numbers, #hex colors and base64 image data URLs. (v1
  // pasted these values into HTML strings, so a crafted .json deck could
  // inject markup.)
  const KINDS = new Set(['text', 'rect', 'ellipse', 'image']);
  const MAX_NOTES = 20000;   // characters of speaker notes kept per slide
  const IMG_URL = /^data:image\/(png|jpe?g|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]*$/;
  function normalizeSlides(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(sl => sl && typeof sl === 'object').map(sl => Object.assign({
      bg: Util.safeColor(sl.bg, '#ffffff'),
    }, typeof sl.notes === 'string' && sl.notes ? { notes: sl.notes.slice(0, MAX_NOTES) } : null, {
      elements: (Array.isArray(sl.elements) ? sl.elements : []).filter(e => e && KINDS.has(e.kind)).map(e => {
        const el = {
          id: typeof e.id === 'string' ? e.id : '', kind: e.kind,
          x: Util.safeNum(e.x, 10), y: Util.safeNum(e.y, 10),
          w: Util.safeNum(e.w, 20), h: Util.safeNum(e.h, 10),
        };
        if (e.text != null) el.text = String(e.text);
        if (e.fontSize != null) el.fontSize = Util.safeNum(e.fontSize, 18);
        if (typeof e.fontFamily === 'string' && e.fontFamily) el.fontFamily = e.fontFamily.replace(/["'<>;{}\\]/g, '');
        if (e.bold) el.bold = true;
        if (e.italic) el.italic = true;
        if (e.color) el.color = Util.safeColor(e.color, '#000000');
        if (e.fill) el.fill = Util.safeColor(e.fill, '#4a90e2');
        if (e.align === 'left' || e.align === 'center' || e.align === 'right') el.align = e.align;
        if (typeof e.dataUrl === 'string' && IMG_URL.test(e.dataUrl)) el.dataUrl = e.dataUrl;
        if (typeof e.group === 'string' && /^g\d{1,9}$/.test(e.group)) el.group = e.group;
        return el;
      }),
    }));
  }
  // Give every element a unique id within its deck, continuing `seq`.
  function ensureElementIds(sl) {
    const used = new Set();
    for (const slide of sl) {
      for (const el of slide.elements) {
        if (!el.id || used.has(el.id)) el.id = 'e' + (seq++);
        used.add(el.id);
      }
    }
  }
  const fileStem = () => ((activeDeck() && activeDeck().name) || 'presentation').replace(/[\\/:*?"<>|]/g, ' ').trim() || 'presentation';

  function freshDeckSlides() {
    return [{
      bg: '#ffffff',
      elements: [{
        id: 'e' + (seq++),
        kind: 'text',
        x: 10, y: 40, w: 80, h: 15,
        text: 'Click to edit title',
        fontSize: 40, bold: true, color: '#1a3a6c', align: 'center',
      }],
    }];
  }

  function newDeck() {
    slides = freshDeckSlides();
    current = 0;
    selected = null;
    renderSlideList();
    renderCanvas();
    markDirty();
  }

  // Start a fresh presentation in a new tab (nothing is discarded).
  function newPresentation() {
    addDeck();
  }

  function addDeckRaw({ name = null, slides: sl = null } = {}) {
    const n = deckSeq++;
    const id = 'd' + n;
    if (!name) name = 'Deck-' + n;
    const deck = { id, name, slides: sl || freshDeckSlides(), current: 0 };
    decks.push(deck);
    return deck;
  }
  function addDeck(opts) {
    const d = addDeckRaw(opts);
    activateDeck(d.id);
    markDirty();   // persist the new tab in the session manifest soon
    return d;
  }

  function activateDeck(id) {
    if (id === activeDeckId) { renderTabs(); return; }
    const cur = activeDeck();
    if (cur) { cur.slides = slides; cur.current = current; }
    activeDeckId = id;
    const d = activeDeck();
    slides = d.slides; current = d.current || 0;
    selected = null;
    const key = 'impress:' + id;
    if (!d.historyReady) {
      History.reset(key);
      // The restore also runs for the other direction of an undo or redo (see
      // History), so it is a change like any other and is autosaved like one.
      History.registerCurrentSnapshot(key,
        () => ({ slides: Util.deepClone(slides), current, selected }),
        (s) => { slides = s.slides; current = s.current; selected = s.selected; renderSlideList(); renderCanvas(); markDirty(); });
      d.historyReady = true;
    }
    renderSlideList();
    renderCanvas();
    renderTabs();
  }

  function closeDeck(id) {
    const i = decks.findIndex(d => d.id === id);
    if (i < 0) return;
    const d = decks[i];
    const live = d.id === activeDeckId ? slides : d.slides;
    const doClose = () => {
      // Park the closed deck for Ctrl+Shift+T reopen (live slides win: the
      // deck object's stored ref can be stale after in-place mutations).
      closedDecks.unshift({ id: d.id, name: d.name, slides: live, current: d.id === activeDeckId ? current : d.current });
      if (closedDecks.length > 10) closedDecks.length = 10;
      decks.splice(i, 1);
      if (activeDeckId === id) {
        activeDeckId = null;
        if (decks.length) activateDeck(decks[Math.max(0, i - 1)].id);
        else addDeck();
      } else {
        renderTabs();
      }
      markDirty();
    };
    if (!isFreshSlides(live)) {
      UI.confirm({ title: `Close ${d.name}?`, message: 'The deck contents will be lost.', okText: 'Close anyway', danger: true })
        .then(ok => { if (ok) doClose(); });
    } else {
      doClose();
    }
  }

  // Reopen the most recently closed deck (Ctrl+Shift+T).
  function reopenDeck() {
    if (!closedDecks.length) { UI.toast('No recently closed decks', 'info'); return; }
    const d = closedDecks.shift();
    decks.push({ id: d.id, name: d.name, slides: d.slides, current: d.current });
    activateDeck(d.id);
    markDirty();
    UI.toast(`Reopened ${d.name}`, 'success');
  }

  function renderTabs() {
    if (!tabs) return;
    tabs.render(decks.map(d => ({
      id: d.id, name: d.name,
      dirty: !isFreshSlides(d.id === activeDeckId ? slides : d.slides),
    })), activeDeckId);
  }

  // Drag-to-reorder callback from the shared tab strip.
  function reorderDecks(fromId, toId) {
    const from = decks.findIndex(d => d.id === fromId);
    const to = decks.findIndex(d => d.id === toId);
    if (from < 0 || to < 0 || from === to) return;
    const [moved] = decks.splice(from, 1);
    decks.splice(to, 0, moved);
    renderTabs();
    markDirty();
  }

  // ---------- Layout ----------
  function buildLayout() {
    const root = $('impressContent');
    root.innerHTML = `
      <div id="impressTabs"></div>
      <div class="impress-row">
        <div class="impress-sidebar" id="impSidebar">
          <div class="impress-sidehead">
            <span>Slides</span>
            <button class="tb-btn icon-only" id="impAddSlide" title="Add slide" aria-label="Add slide">＋</button>
          </div>
          <div class="impress-slidelist" id="impSlideList" role="listbox" aria-label="Slide list"></div>
        </div>
        <div class="impress-main">
          <div class="impress-stage" id="impStage">
            <div class="impress-canvas" id="impCanvas" tabindex="0" role="group" aria-label="Slide canvas. Arrow keys move the selected element, Delete removes it."></div>
          </div>
          <div class="impress-notes">
            <label for="impNotes">Speaker notes</label>
            <textarea id="impNotes" placeholder="Notes for this slide — shown in Present mode (press N) and saved to .pptx"></textarea>
          </div>
        </div>
        <div class="impress-inspector" id="impInspector"></div>
      </div>
    `;
    $('impAddSlide').onclick = addSlide;
    // Slide list keyboard: arrows / Enter choose a slide.
    $('impSlideList').addEventListener('keydown', (e) => {
      const it = e.target.closest('.impress-slideitem');
      if (!it || e.target !== it) return;
      const i = +it.dataset.idx;
      const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : (e.key === 'Enter' || e.key === ' ') ? i : -1;
      if (to < 0 || to >= slides.length) return;
      e.preventDefault();
      current = to; selected = null;
      renderSlideList(); renderCanvas();
      const next = $('impSlideList').querySelector('.impress-slideitem[data-idx="' + to + '"]');
      if (next) next.focus();
    });
    $('impSlideList').addEventListener('click', (e) => {
      const it = e.target.closest('.impress-slideitem');
      if (!it) return;
      if (e.target.classList.contains('dup')) { duplicateSlide(+it.dataset.idx); return; }
      if (e.target.classList.contains('del')) { deleteSlide(+it.dataset.idx); return; }
      if (e.target.classList.contains('up'))  { moveSlide(+it.dataset.idx, -1); return; }
      if (e.target.classList.contains('down')){ moveSlide(+it.dataset.idx, 1); return; }
      current = +it.dataset.idx; selected = null;
      renderSlideList(); renderCanvas();
    });
    // Speaker notes: one undo step per visit to the box.
    const notes = $('impNotes');
    let notesSnapped = false;
    notes.addEventListener('focus', () => { notesSnapped = false; });
    notes.addEventListener('input', () => {
      if (!notesSnapped) { snapshot(); notesSnapped = true; }
      const v = notes.value.slice(0, MAX_NOTES);
      if (v) slides[current].notes = v; else delete slides[current].notes;
      markDirty();
    });
  }

  const THEMES = [
    { name: 'Default', bg: '#ffffff', title: '#1a3a6c', body: '#333333' },
    { name: 'Dark', bg: '#1e1e2e', title: '#ffffff', body: '#d0d0d0' },
    { name: 'Ocean', bg: '#0b3c5d', title: '#ffffff', body: '#a7d5f2' },
    { name: 'Sunset', bg: '#2d1b2d', title: '#ffb347', body: '#f2d39b' },
    { name: 'Forest', bg: '#1b3a2d', title: '#a8e6a3', body: '#d6f5d6' },
    { name: 'Minimal', bg: '#f5f5f5', title: '#111111', body: '#444444' },
  ];
  function applyTheme() {
    const body = document.createElement('div');
    body.innerHTML = '<div class="row"><label>Theme</label><select id="themeSel">' +
      THEMES.map(t => '<option value="' + t.name + '">' + t.name + '</option>').join('') +
      '</select></div><p class="muted small">Applies background and text colors to every slide.</p>';
    UI.linkLabels(body);
    UI.dialog({
      title: 'Apply theme',
      body,
      okText: 'Apply',
      onOk: () => {
        const name = body.querySelector('#themeSel').value;
        const t = THEMES.find(x => x.name === name);
        if (!t) return;
        snapshot();
        for (const sl of slides) {
          sl.bg = t.bg;
          for (const el of (sl.elements || [])) {
            if (el.kind === 'text') {
              if (el.fontSize >= 24) el.color = t.title;
              else el.color = t.body;
            }
          }
        }
        renderCanvas(); renderSlideList(); markDirty();
        UI.toast('Theme applied: ' + name, 'success', 2000);
      },
    });
  }

  function buildToolbar() {
    const tb = $('impressToolbar');
    tb.innerHTML = '';
    const btn = (label, fn, title, primary=false) => UI.button(label, { title, primary, onClick: fn });
    const sep = UI.sep;

    tb.appendChild(btn('＋ New', newPresentation, 'New presentation'));
    tb.appendChild(btn('📂 Open', openPresentation, 'Open .pptx or .json'));
    tb.appendChild(btn('＋ Slide', addSlide, 'Add slide'));
    tb.appendChild(btn('Duplicate', () => duplicateSlide(current), 'Duplicate current'));
    tb.appendChild(sep());
    tb.appendChild(btn('↶', doUndo, 'Undo (Ctrl+Z)'));
    tb.appendChild(btn('↷', doRedo, 'Redo (Ctrl+Y)'));
    tb.appendChild(sep());
    // Insert element buttons
    tb.appendChild(btn('📝 Text', () => addElement('text'), 'Add text box'));
    tb.appendChild(btn('▭ Rect', () => addElement('rect'), 'Add rectangle'));
    tb.appendChild(btn('◯ Ellipse', () => addElement('ellipse'), 'Add ellipse'));
    tb.appendChild(btn('🖼️ Image', addImage, 'Add image'));
    tb.appendChild(sep());
    // Background
    const bg = document.createElement('input');
    bg.type = 'color'; bg.value = '#ffffff'; bg.title = 'Slide background';
    bg.style.width = '34px'; bg.style.height = '30px'; bg.style.padding = '0'; bg.style.border = '1px solid var(--border)'; bg.style.borderRadius = '6px';
    bg.onchange = () => { snapshot(); slides[current].bg = bg.value; renderCanvas(); renderSlideList(); markDirty(); };
    tb.appendChild(bg);
    tb.appendChild(btn('🎨 Theme', applyTheme, 'Apply a theme to all slides'));
    tb.appendChild(sep());
    tb.appendChild(btn('▶ Present', startPresent, 'Present (Esc to exit)', true));
    tb.appendChild(btn('💾 Save', saveJson, 'Save deck (.json) — re-openable later'));
    tb.appendChild(btn('📥 Export ▾', exportMenu, 'Export to .pptx or .pdf'));
    tb.appendChild(btn('🖨️', printDoc, 'Print all slides'));
  }

  // ---------- Slide list (thumbnails) ----------
  function renderSlideList() {
    const list = $('impSlideList');
    list.innerHTML = '';
    slides.forEach((s, i) => {
      const item = document.createElement('div');
      item.className = 'impress-slideitem' + (i === current ? ' active' : '');
      item.dataset.idx = i;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', i === current ? 'true' : 'false');
      item.setAttribute('aria-label', 'Slide ' + (i + 1) + ' of ' + slides.length);
      item.tabIndex = i === current ? 0 : -1;
      item.innerHTML = `
        <div class="impress-thumb"></div>
        <div class="impress-slidemeta">
          <span class="num">${i + 1}</span>
          <span class="flex-spacer"></span>
          <button class="up" title="Move up" aria-label="Move slide up">▲</button>
          <button class="down" title="Move down" aria-label="Move slide down">▼</button>
          <button class="dup" title="Duplicate" aria-label="Duplicate slide">⧉</button>
          <button class="del" title="Delete" aria-label="Delete slide">🗑</button>
        </div>`;
      // Render thumbnail content
      const thumb = item.querySelector('.impress-thumb');
      thumb.style.background = Util.safeColor(s.bg, '#ffffff');
      thumb.style.position = 'relative';
      s.elements.forEach(el => thumb.appendChild(thumbEl(el)));
      list.appendChild(item);
    });
    // Update bg color picker
    const bg = $('impressToolbar') && $('impressToolbar').querySelector('input[type=color]');
    if (bg && slides[current]) bg.value = slides[current].bg || '#ffffff';
  }
  function thumbEl(el) {
    const d = document.createElement('div');
    d.style.cssText = `position:absolute;left:${el.x}%;top:${el.y}%;width:${el.w}%;height:${el.h}%;`;
    if (el.kind === 'text') {
      d.style.display = 'flex'; d.style.alignItems = 'center'; d.style.justifyContent = el.align === 'center' ? 'center' : el.align === 'right' ? 'flex-end' : 'flex-start';
      d.style.color = el.color || '#000'; d.style.fontWeight = el.bold ? '700' : '400';
      d.style.fontFamily = el.fontFamily || '';
      d.style.fontSize = Math.max(4, (el.fontSize || 18) / 6) + 'px';
      d.style.padding = '0 2px'; d.style.overflow = 'hidden'; d.style.whiteSpace = 'pre-wrap';
      d.textContent = el.text || '';
    } else if (el.kind === 'rect' || el.kind === 'ellipse') {
      d.style.background = el.fill || '#4a90e2';
      if (el.kind === 'ellipse') d.style.borderRadius = '50%'; else d.style.border = '1px solid rgba(0,0,0,.1)';
      if (el.text) {
        d.style.display = 'flex'; d.style.alignItems = 'center'; d.style.justifyContent = 'center';
        d.style.overflow = 'hidden'; d.style.color = el.color || '#222';
        d.style.fontSize = Math.max(4, (el.fontSize || 18) / 6) + 'px';
        d.textContent = el.text;
      }
    } else if (el.kind === 'image' && el.dataUrl) {
      d.style.background = `url(${el.dataUrl}) center/cover`;
    }
    return d;
  }

  // ---------- Canvas ----------
  // The slide is laid out on a 960 x 540 grid (SLIDE_W points wide, one grid
  // unit per point) and font sizes are in points. The slide is as wide as it
  // happens to be on the canvas, in Present mode and on paper, so text is
  // scaled to match: a fixed pixel size was right in only one of them.
  const fontPx = (el, scale) => ((el.fontSize || 18) * scale).toFixed(2) + 'px';

  function renderCanvas() {
    const c = $('impCanvas');
    c.innerHTML = '';
    const slide = slides[current];
    syncSelection();
    c.style.background = slide.bg || '#ffffff';
    const scale = c.clientWidth / SLIDE_W || 1;
    slide.elements.forEach(el => {
      const node = makeElementNode(el, scale);
      c.appendChild(node);
    });
    const notes = $('impNotes');
    if (notes && notes.value !== (slide.notes || '')) notes.value = slide.notes || '';
    renderInspector();
  }

  // ---------- Selection, groups, stacking order ----------
  const els = () => slides[current].elements;
  const groupMembers = (el) => el.group ? els().filter(x => x.group === el.group) : [el];
  const selectedEls = () => els().filter(x => selectedIds.has(x.id));
  // Much of the code just assigns `selected`; bring selectedIds in line with
  // it (and with the elements that still exist) before every paint.
  function syncSelection() {
    const byId = new Map(els().map(x => [x.id, x]));
    if (!selected || !byId.has(selected)) { selected = null; selectedIds = new Set(); return; }
    selectedIds = new Set([...selectedIds].filter(id => byId.has(id)));
    if (!selectedIds.has(selected)) selectedIds = new Set(groupMembers(byId.get(selected)).map(x => x.id));
  }
  // Select an element (and its group). additive = Shift+click: add/remove.
  function selectEl(el, additive) {
    const ids = groupMembers(el).map(x => x.id);
    if (!additive) { selectedIds = new Set(ids); selected = el.id; return; }
    if (selectedIds.has(el.id)) {
      ids.forEach(id => selectedIds.delete(id));
      selected = selectedIds.size ? [...selectedIds][selectedIds.size - 1] : null;
    } else {
      ids.forEach(id => selectedIds.add(id));
      selected = el.id;
    }
  }
  function selectAllEls() {
    if (!els().length) return;
    selectedIds = new Set(els().map(x => x.id));
    selected = els()[els().length - 1].id;
    renderCanvas();
  }
  function deleteSelected() {
    if (!selectedIds.size) return;
    snapshot();
    slides[current].elements = els().filter(x => !selectedIds.has(x.id));
    selected = null; renderCanvas(); renderSlideList(); markDirty();
  }
  function groupSelected() {
    const items = selectedEls();
    if (items.length < 2) { UI.toast('Select two or more elements first (Shift+click adds to the selection).', 'info'); return; }
    snapshot();
    const gid = 'g' + Util.nextSeq(els().map(x => x.group).filter(Boolean), 'g');
    items.forEach(x => { x.group = gid; });
    renderCanvas(); markDirty();
    UI.toast('Grouped ' + items.length + ' elements', 'success');
  }
  function ungroupSelected() {
    const gids = new Set(selectedEls().map(x => x.group).filter(Boolean));
    if (!gids.size) return;
    snapshot();
    els().forEach(x => { if (gids.has(x.group)) delete x.group; });
    renderCanvas(); markDirty();
    UI.toast('Ungrouped', 'info');
  }
  // Move the selection in the stacking order: 'front' | 'back' | 'forward' | 'backward'.
  function reorderSelected(mode) {
    const list = els();
    const moving = list.filter(x => selectedIds.has(x.id));
    if (!moving.length) return;
    const rest = list.filter(x => !selectedIds.has(x.id));
    const unselectedBelow = (idx) => list.slice(0, idx).filter(x => !selectedIds.has(x.id)).length;
    let at;
    if (mode === 'front') at = rest.length;
    else if (mode === 'back') at = 0;
    else if (mode === 'forward') at = Math.min(rest.length, unselectedBelow(list.indexOf(moving[moving.length - 1])) + 1);
    else at = Math.max(0, unselectedBelow(list.indexOf(moving[0])) - 1);
    const next = rest.slice(0, at).concat(moving, rest.slice(at));
    if (next.every((x, i) => x === list[i])) return;
    snapshot();
    slides[current].elements = next;
    renderCanvas(); renderSlideList(); markDirty();
  }

  function makeElementNode(el, scale = 1) {
    const node = document.createElement('div');
    node.className = 'imp-el' + (selectedIds.has(el.id) ? ' selected' : '');
    node.dataset.id = el.id;
    node.setAttribute('role', 'img');
    node.setAttribute('aria-label', (el.kind === 'text' || el.text ? 'Text: ' + String(el.text || '').slice(0, 80)
      : el.kind === 'rect' ? 'Rectangle' : el.kind === 'ellipse' ? 'Ellipse' : 'Image') +
      (selectedIds.has(el.id) ? ', selected' : ''));
    node.style.left = el.x + '%';
    node.style.top = el.y + '%';
    node.style.width = el.w + '%';
    node.style.height = el.h + '%';
    if (el.kind === 'text') {
      node.classList.add('imp-text');
      node.style.color = el.color || '#000';
      node.style.fontWeight = el.bold ? '700' : '400';
      node.style.fontStyle = el.italic ? 'italic' : '';
      node.style.fontFamily = el.fontFamily || '';
      node.style.fontSize = fontPx(el, scale);
      node.style.textAlign = el.align || 'left';
      node.style.display = 'flex';
      node.style.alignItems = 'center';
      node.style.justifyContent = el.align === 'center' ? 'center' : el.align === 'right' ? 'flex-end' : 'flex-start';
      node.style.whiteSpace = 'pre-wrap';
      node.style.overflow = 'hidden';
      node.textContent = el.text || '';
      node.title = 'Double-click to edit text';
    } else if (el.kind === 'rect' || el.kind === 'ellipse') {
      node.classList.add('imp-shape');
      node.style.background = el.fill || '#4a90e2';
      if (el.kind === 'ellipse') node.style.borderRadius = '50%';
      // A filled shape that carries text (a labelled box from a .pptx). It was
      // imported but never drawn, so the label was invisible and unsaved.
      if (el.text) {
        node.style.display = 'flex'; node.style.alignItems = 'center';
        node.style.justifyContent = el.align === 'center' ? 'center' : el.align === 'right' ? 'flex-end' : 'flex-start';
        node.style.color = el.color || '#222';
        node.style.fontWeight = el.bold ? '700' : '400';
        node.style.fontStyle = el.italic ? 'italic' : '';
        node.style.fontFamily = el.fontFamily || '';
        node.style.fontSize = fontPx(el, scale);
        node.style.whiteSpace = 'pre-wrap';
        node.style.overflow = 'hidden';
        node.textContent = el.text;
        node.title = 'Double-click to edit text';
      }
    } else if (el.kind === 'image') {
      node.classList.add('imp-image');
      if (el.dataUrl) node.style.background = `url(${el.dataUrl}) center/cover`;
    }
    if (selected === el.id) {
      // Resize handle (bottom-right)
      const rh = document.createElement('div');
      rh.className = 'imp-resize';
      node.appendChild(rh);
    }
    return node;
  }

  function wireCanvas() {
    const c = $('impCanvas');
    let drag = null;
    // Text is drawn at the canvas's scale: repaint when the canvas changes size.
    // (The observer reports once at once, before the first deck is loaded.)
    if (window.ResizeObserver) new ResizeObserver(() => { if (!drag && slides[current]) renderCanvas(); }).observe(c);

    c.addEventListener('mousedown', (e) => {
      const elNode = e.target.closest('.imp-el');
      if (elNode) {
        const el = slides[current].elements.find(x => x.id === elNode.dataset.id);
        if (!el) return;
        // Click on resize handle?
        if (e.target.classList.contains('imp-resize')) {
          const rect = c.getBoundingClientRect();
          drag = { mode: 'resize', el, rect, snapped: false };
        } else if (e.shiftKey) {
          selectEl(el, true);
          renderCanvas();
        } else {
          // Pressing on something already selected keeps the whole selection,
          // so several elements (or a group) can be dragged together.
          if (selectedIds.has(el.id)) selected = el.id; else selectEl(el, false);
          const rect = c.getBoundingClientRect();
          drag = {
            mode: 'move', el, rect,
            startMx: e.clientX, startMy: e.clientY,
            items: selectedEls().map(x => ({ el: x, x: x.x, y: x.y })),
            snapped: false,
          };
          renderCanvas();
        }
        c.focus({ preventScroll: true });
        e.preventDefault();
      } else {
        // Click on empty canvas — deselect
        selected = null;
        renderCanvas();
      }
    });

    document.addEventListener('mousemove', (e) => {
      if (!drag) return;
      const { el, rect } = drag;
      // Snapshot once at the first actual movement of this drag.
      if (!drag.snapped) { snapshot(); drag.snapped = true; }
      if (drag.mode === 'move') {
        const dxPct = (e.clientX - drag.startMx) / rect.width * 100;
        const dyPct = (e.clientY - drag.startMy) / rect.height * 100;
        for (const it of drag.items) {
          it.el.x = Math.max(-50, Math.min(100, it.x + dxPct));
          it.el.y = Math.max(-50, Math.min(100, it.y + dyPct));
        }
      } else if (drag.mode === 'resize') {
        const wPct = (e.clientX - (rect.left + el.x/100*rect.width)) / rect.width * 100;
        const hPct = (e.clientY - (rect.top + el.y/100*rect.height)) / rect.height * 100;
        el.w = Math.max(2, wPct);
        el.h = Math.max(2, hPct);
      }
      // live update the nodes
      for (const m of (drag.mode === 'move' ? drag.items.map(it => it.el) : [el])) {
        const node = c.querySelector(`.imp-el[data-id="${m.id}"]`);
        if (!node) continue;
        node.style.left = m.x + '%';
        node.style.top = m.y + '%';
        node.style.width = m.w + '%';
        node.style.height = m.h + '%';
      }
    });
    document.addEventListener('mouseup', () => {
      if (drag) { drag = null; markDirty(); renderSlideList(); renderInspector(); }
    });

    // Double-click to edit text
    c.addEventListener('dblclick', (e) => {
      const elNode = e.target.closest('.imp-el');
      if (!elNode) return;
      const el = slides[current].elements.find(x => x.id === elNode.dataset.id);
      if (!el) return;
      if (el.kind === 'text' || el.text) editText(el);
    });

    // Keyboard: delete selected, arrow keys nudge
    let nudgeCoalesce = 0;
    c.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && !e.altKey && k === 'a') { e.preventDefault(); selectAllEls(); return; }
      // Tab walks through the elements, so the canvas works without a mouse.
      if (e.key === 'Tab' && els().length && !mod && !e.altKey) {
        const i = els().findIndex(x => x.id === selected);
        const j = i + (e.shiftKey ? -1 : 1);
        if (j < 0 || j >= els().length) { if (selected) { selected = null; renderCanvas(); } return; }   // let focus leave the canvas
        e.preventDefault();
        selectEl(els()[j], false);
        renderCanvas();
        return;
      }
      if (!selected) return;
      const el = slides[current].elements.find(x => x.id === selected);
      if (!el) return;
      if (mod && !e.altKey && k === 'g') { e.preventDefault(); if (e.shiftKey) ungroupSelected(); else groupSelected(); return; }
      if (mod && !e.altKey && (e.key === ']' || e.key === '}')) { e.preventDefault(); reorderSelected(e.shiftKey ? 'front' : 'forward'); return; }
      if (mod && !e.altKey && (e.key === '[' || e.key === '{')) { e.preventDefault(); reorderSelected(e.shiftKey ? 'back' : 'backward'); return; }
      if (e.key === 'Escape') { selected = null; renderCanvas(); return; }
      if (e.key === 'Enter' && (el.kind === 'text' || el.text)) { e.preventDefault(); editText(el); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteSelected();
      } else if (e.key.startsWith('Arrow')) {
        e.preventDefault();
        // Coalesce rapid arrow nudges into one undo entry (~800ms window).
        const now = Date.now();
        if (now - nudgeCoalesce > 800) { snapshot(); nudgeCoalesce = now; }
        const d = e.shiftKey ? 5 : 1;
        for (const m of selectedEls()) {
          if (e.key === 'ArrowLeft') m.x -= d;
          if (e.key === 'ArrowRight') m.x += d;
          if (e.key === 'ArrowUp') m.y -= d;
          if (e.key === 'ArrowDown') m.y += d;
        }
        renderCanvas(); markDirty();
        c.focus({ preventScroll: true });
      }
    });
  }

  async function editText(el) {
    const v = await prompt_full('Edit text', el.text || '', 'Type text (Ctrl+Enter to finish)');
    if (v === null) return;
    snapshot();
    el.text = v;
    renderCanvas(); renderSlideList(); markDirty();
  }
  // A multiline text editor dialog
  function prompt_full(title, value, placeholder) {
    return new Promise((resolve) => {
      const body = document.createElement('div');
      const ta = document.createElement('textarea');
      ta.value = value; ta.placeholder = placeholder || '';
      ta.style.cssText = 'width:420px;max-width:80vw;height:140px;font-family:inherit;font-size:13px;padding:8px;border:1px solid var(--border);border-radius:6px;resize:vertical;background:var(--surface);color:var(--text)';
      body.appendChild(ta);
      const d = UI.dialog({ title, body, okText: 'OK', cancelText: 'Cancel',
        onOk: () => resolve(ta.value), onCancel: () => resolve(null) });
      ta.focus();
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); d.close(); resolve(ta.value); }
        if (e.key === 'Escape') { d.close(); resolve(null); }
      });
    });
  }

  // ---------- Inspector (right panel) ----------
  const num1 = (n) => Util.safeNum(n, 0).toFixed(1);
  function renderInspector() {
    const ins = $('impInspector');
    if (!selected) {
      ins.innerHTML = `<div class="imp-noinspect">No element selected.<br><br>Click an element to edit it, or use the toolbar to add text, shapes, or images.<br><br>Shift+click selects several elements, which can then be grouped.</div>`;
      return;
    }
    const el = slides[current].elements.find(x => x.id === selected);
    if (!el) { selected = null; renderInspector(); return; }
    ins.innerHTML = `
      <div class="imp-inspecthead">${KINDS.has(el.kind) ? el.kind.toUpperCase() : ''}${selectedIds.size > 1 ? ` · ${selectedIds.size} selected` : ''}${el.group ? ' · grouped' : ''}</div>
      <div class="imp-field"><label>Left</label><input type="number" id="iX" value="${num1(el.x)}"></div>
      <div class="imp-field"><label>Top</label><input type="number" id="iY" value="${num1(el.y)}"></div>
      <div class="imp-field"><label>Width</label><input type="number" id="iW" value="${num1(el.w)}"></div>
      <div class="imp-field"><label>Height</label><input type="number" id="iH" value="${num1(el.h)}"></div>
      ${el.kind === 'text' ? `
        <div class="imp-field"><label>Font</label><select id="iFont">
          <option value="">Theme default</option>
          ${Fonts.options(el.fontFamily || '')}
        </select></div>
        <div class="imp-field"><label>Font size</label><input type="number" id="iFS" value="${Util.safeNum(el.fontSize, 18)}"></div>
        <div class="imp-field"><label>Color</label><input type="color" id="iCol" value="${Util.safeColor(el.color, '#000000')}"></div>
        <div class="imp-field"><label>Align</label><select id="iAlign">
          <option value="left" ${el.align==='left'?'selected':''}>Left</option>
          <option value="center" ${el.align==='center'?'selected':''}>Center</option>
          <option value="right" ${el.align==='right'?'selected':''}>Right</option>
        </select></div>
        <div class="imp-field"><label>Style</label>
          <label class="imp-check"><input type="checkbox" id="iBold" ${el.bold?'checked':''}> Bold</label>
          <label class="imp-check"><input type="checkbox" id="iItalic" ${el.italic?'checked':''}> Italic</label>
        </div>
        <button class="tb-btn w-100" id="iEditText">✏ Edit text</button>
      ` : ''}
      ${(el.kind === 'rect' || el.kind === 'ellipse') ? `
        <div class="imp-field"><label>Fill</label><input type="color" id="iFill" value="${Util.safeColor(el.fill, '#4a90e2')}"></div>
      ` : ''}
      <div class="imp-field"><label>Arrange</label>
        <div class="imp-arrange">
          <button class="tb-btn" id="iFront" title="Bring to front (Ctrl+Shift+])" aria-label="Bring to front">⤒ Front</button>
          <button class="tb-btn" id="iForward" title="Bring forward (Ctrl+])" aria-label="Bring forward">↑</button>
          <button class="tb-btn" id="iBackward" title="Send backward (Ctrl+[)" aria-label="Send backward">↓</button>
          <button class="tb-btn" id="iBack" title="Send to back (Ctrl+Shift+[)" aria-label="Send to back">⤓ Back</button>
        </div>
      </div>
      ${selectedIds.size > 1 && !selectedEls().every(x => x.group && x.group === el.group) ? '<button class="tb-btn w-100" id="iGroup" title="Group (Ctrl+G)">⧉ Group selected</button>' : ''}
      ${selectedEls().some(x => x.group) ? '<button class="tb-btn w-100" id="iUngroup" title="Ungroup (Ctrl+Shift+G)">Ungroup</button>' : ''}
      <button class="tb-btn w-100 text-danger" id="iDelete">🗑 Delete ${selectedIds.size > 1 ? selectedIds.size + ' elements' : 'element'}</button>
    `;
    ins.querySelector('#iFront').onclick = () => reorderSelected('front');
    ins.querySelector('#iForward').onclick = () => reorderSelected('forward');
    ins.querySelector('#iBackward').onclick = () => reorderSelected('backward');
    ins.querySelector('#iBack').onclick = () => reorderSelected('back');
    const iGroup = ins.querySelector('#iGroup'); if (iGroup) iGroup.onclick = groupSelected;
    const iUngroup = ins.querySelector('#iUngroup'); if (iUngroup) iUngroup.onclick = ungroupSelected;
    UI.linkLabels(ins);
    const bindNum = (id, prop) => { const e = ins.querySelector(id); if (e) e.onchange = () => { el[prop] = +e.value; renderCanvas(); renderSlideList(); markDirty(); }; };
    bindNum('#iX','x'); bindNum('#iY','y'); bindNum('#iW','w'); bindNum('#iH','h');
    const iFont = ins.querySelector('#iFont'); if (iFont) iFont.onchange = () => { el.fontFamily = iFont.value || undefined; renderCanvas(); renderSlideList(); markDirty(); };
    const iFS = ins.querySelector('#iFS'); if (iFS) iFS.onchange = () => { el.fontSize = +iFS.value; renderCanvas(); markDirty(); };
    const iCol = ins.querySelector('#iCol'); if (iCol) iCol.oninput = () => { el.color = iCol.value; renderCanvas(); renderSlideList(); markDirty(); };
    const iAlign = ins.querySelector('#iAlign'); if (iAlign) iAlign.onchange = () => { el.align = iAlign.value; renderCanvas(); markDirty(); };
    const iBold = ins.querySelector('#iBold'); if (iBold) iBold.onchange = () => { el.bold = iBold.checked; renderCanvas(); markDirty(); };
    const iItalic = ins.querySelector('#iItalic'); if (iItalic) iItalic.onchange = () => { el.italic = iItalic.checked; renderCanvas(); markDirty(); };
    const iFill = ins.querySelector('#iFill'); if (iFill) iFill.oninput = () => { el.fill = iFill.value; renderCanvas(); renderSlideList(); markDirty(); };
    const iEditText = ins.querySelector('#iEditText'); if (iEditText) iEditText.onclick = () => editText(el);
    ins.querySelector('#iDelete').onclick = deleteSelected;
    // Snapshot once when any inspector input is focused, so a whole field edit
    // is a single undo entry regardless of which property changes.
    let insSnapped = false;
    ins.querySelectorAll('input, select').forEach(inp => {
      inp.addEventListener('focus', () => { if (!insSnapped) { snapshot(); insSnapped = true; } });
      inp.addEventListener('blur', () => { insSnapped = false; });
    });
  }

  // ---------- Add elements ----------
  function addElement(kind) {
    snapshot();
    const el = { id: 'e' + (seq++), kind, x: 25, y: 25, w: 50, h: 25 };
    if (kind === 'text') { el.text = 'New text'; el.fontSize = 24; el.color = '#222'; el.align = 'left'; }
    if (kind === 'rect' || kind === 'ellipse') el.fill = '#4a90e2';
    slides[current].elements.push(el);
    selected = el.id;
    renderCanvas(); renderSlideList(); markDirty();
  }
  async function addImage() {
    try {
      const f = await FS.open({ accept: [{ description: 'Image', accept: { 'image/png': ['.png'], 'image/jpeg': ['.jpg','.jpeg'] } }] });
      const b64 = Util.bytesToBase64(f.bytes, f.name);
      snapshot();
      const el = { id: 'e' + (seq++), kind: 'image', x: 20, y: 20, w: 60, h: 50, dataUrl: b64 };
      slides[current].elements.push(el);
      selected = el.id;
      renderCanvas(); renderSlideList(); markDirty();
    } catch (e) { if (e.name !== 'AbortError') UI.toast('Image failed: ' + e.message, 'error'); }
  }

  // ---------- Open / import ----------
  // EMU (English Metric Units): 914400 per inch. Slide is 13.333" x 7.5" (16:9).
  const EMU_W = 12192000;   // 13.333 * 914400
  const EMU_H = 6858000;    // 7.5 * 914400
  const tag = (ns, local) => new RegExp('^[a-z]+:' + local + '$').test(ns);

  async function openPresentation() {
    try {
      const f = await FS.open({
        accept: [
          { description: 'Presentation', accept: {
            'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['.pptx'],
            'application/json': ['.json'],
          } },
        ],
      });
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      if (ext === 'json') return openJson(f);
      if (ext === 'pptx') return openPptx(f);
      UI.toast('Unsupported file type', 'warn');
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('Open failed: ' + (e.message || e), 'error');
    }
  }

  // Load an opened deck into the pristine active tab, or a new tab.
  function openIntoDeck(name, sl) {
    sl = normalizeSlides(sl);
    if (!sl.length) { UI.toast('No slides found in file', 'warn'); return; }
    // Fresh ids from the running counter (v1 reset it to 1, which could
    // collide with elements already in other open decks).
    sl.forEach(s => s.elements.forEach(el => (el.id = '')));
    ensureElementIds(sl);
    const cur = activeDeck();
    if (cur && isFreshSlides(slides)) {
      slides = sl; current = 0; selected = null;
      cur.slides = slides;
      cur.name = name;
      History.reset(deckKey());
      renderSlideList(); renderCanvas(); markDirty();
    } else {
      addDeck({ name, slides: sl });
    }
  }

  async function openJson(f) {
    try {
      const text = await f.text();
      const data = JSON.parse(text);
      if (!data || !Array.isArray(data.slides)) throw new Error('Not a PocketOffice deck');
      openIntoDeck(f.name.replace(/\.[^.]+$/, ''), data.slides);
      UI.toast(`Opened ${f.name} (${data.slides.length} slides)`, 'success');
    } catch (e) {
      UI.toast('Could not read deck: ' + (e.message || e), 'error');
    }
  }

  async function openPptx(f) {
    UI.toast(`Opening ${f.name}…`, 'info');
    try {
      await Libs.need('jszip');
      const zip = await window.JSZip.loadAsync(f.bytes);
      // Find all slide XML files and sort by slide number.
      const slideFiles = Object.keys(zip.files)
        .filter(n => /ppt\/slides\/slide\d+\.xml$/.test(n))
        .sort((a, b) => {
          const na = +a.match(/slide(\d+)\.xml/)[1];
          const nb = +b.match(/slide(\d+)\.xml/)[1];
          return na - nb;
        });
      if (!slideFiles.length) { UI.toast('No slides found in file', 'warn'); return; }

      // Build a relationship map for each slide (to resolve images and notes).
      const slideRels = {};
      const slideNotes = {};   // slide number -> path of its notes part
      for (const sf of slideFiles) {
        const num = sf.match(/slide(\d+)\.xml/)[1];
        const relPath = `ppt/slides/_rels/slide${num}.xml.rels`;
        const relFile = zip.file(relPath);
        if (relFile) {
          const relXml = await relFile.async('string');
          const map = {};
          // Each Relationship: <Relationship Id="rId1" Type="…/image" Target="../media/image1.png"/>
          // (attribute order varies between writers, so read them one by one).
          const re = /<Relationship\b([^>]*)>/g;
          let m;
          while ((m = re.exec(relXml))) {
            const a = (name) => { const x = new RegExp('\\b' + name + '="([^"]*)"').exec(m[1]); return x ? x[1] : ''; };
            if (a('Id')) map[a('Id')] = a('Target');
            if (/\/notesSlide$/.test(a('Type'))) slideNotes[num] = a('Target').replace(/^\.\.\//, 'ppt/');
          }
          slideRels[num] = map;
        }
      }

      const parser = new DOMParser();
      const newSlides = [];
      for (const sf of slideFiles) {
        const xml = await zip.file(sf).async('string');
        const doc = parser.parseFromString(xml, 'application/xml');
        const num = sf.match(/slide(\d+)/)[1];
        const slide = parseSlide(doc, zip, slideRels[num] || {});
        const notesFile = slideNotes[num] && zip.file(slideNotes[num]);
        if (notesFile) {
          try {
            const notes = parseNotes(parser.parseFromString(await notesFile.async('string'), 'application/xml'));
            if (notes) slide.notes = notes;
          } catch (e) { /* notes are optional */ }
        }
        newSlides.push(slide);
      }
      // Second pass: resolve image placeholders (need async reads).
      for (const s of newSlides) {
        for (const el of (s.elements || [])) {
          if (el.kind === 'image' && el._imgTarget) {
            // Only formats the browser can draw. Metafiles (EMF, WMF) and TIFF
            // cannot be shown here; such a picture is counted as skipped below
            // rather than left as an empty frame.
            const ext = (el._imgTarget.split('.').pop() || '').toLowerCase();
            if (/^(png|jpe?g|gif|webp|bmp)$/.test(ext)) {
              try {
                const imgFile = zip.file(el._imgTarget);
                if (imgFile) el.dataUrl = Util.bytesToBase64(new Uint8Array(await imgFile.async('uint8array')), 'image.' + ext);
              } catch (e) { /* unreadable: skipped below */ }
            }
            if (!el.dataUrl) el._unsupported = true;
            delete el._imgTarget;
          }
        }
      }
      const skipped = newSlides.reduce((n, s) => n + (s.elements || []).filter(e => e._unsupported).length, 0);
      for (const s of newSlides) s.elements = s.elements.filter(e => !e._unsupported);
      openIntoDeck(f.name.replace(/\.[^.]+$/, ''), newSlides);
      UI.toast(`Imported ${newSlides.length} slide${newSlides.length === 1 ? '' : 's'}${skipped ? ` (${skipped} item${skipped===1?'':'s'} skipped)` : ''}`, 'success');
    } catch (e) {
      UI.toast(`Could not read ${f.name}: ${e.message || e}`, 'error');
    }
  }

  // Speaker notes live in the notes page's "body" placeholder, one <a:p> per line.
  function parseNotes(doc) {
    const all = (root, ln) => [...root.getElementsByTagName('*')].filter(n => n.localName === ln);
    for (const sp of all(doc.documentElement, 'sp')) {
      const ph = all(sp, 'ph')[0];
      if (!ph || ph.getAttribute('type') !== 'body') continue;
      return all(sp, 'p').map(para => all(para, 't').map(t => t.textContent).join('')).join('\n').trim();
    }
    return '';
  }

  function parseSlide(doc, zip, rels) {
    const slide = { bg: '#ffffff', elements: [] };
    // Manual walk of the namespaced XML (CSS selectors don't work well with namespaces).
    const find = (root, names) => {
      // names is an array of local-names; descend matching any-namespace.
      let node = root;
      for (const ln of names) {
        let next = null;
        for (const c of node.children) {
          if (c.localName === ln) { next = c; break; }
        }
        if (!next) return null;
        node = next;
      }
      return node;
    };
    const findAll = (root, ln) => {
      const out = [];
      const walk = (n) => { for (const c of n.children) { if (c.localName === ln) out.push(c); walk(c); } };
      walk(root);
      return out;
    };
    const attr = (el, name) => el ? el.getAttribute(name) : null;

    // Background: p:cSld/p:bg/p:bgPr/a:solidFill/a:srgbClr@val
    const bgClrEl = find(doc.documentElement, ['cSld','bg','bgPr','solidFill','srgbClr']);
    if (bgClrEl) slide.bg = '#' + attr(bgClrEl, 'val');

    // Shapes and pictures in the order they are stacked in the file. (Collecting
    // them separately put every picture above every shape.)
    const spTree = find(doc.documentElement, ['cSld','spTree']);
    if (!spTree) return slide;
    const items = [];
    const stack = (n) => { for (const c of n.children) { if (c.localName === 'sp' || c.localName === 'pic') items.push(c); stack(c); } };
    stack(spTree);
    for (const sp of items) {
      const el = parseShape(sp, find, findAll, attr, rels, zip);
      if (el) slide.elements.push(el);
    }
    return slide;
  }

  function parseShape(sp, find, findAll, attr, rels, zip) {
    const isPic = sp.localName === 'pic';
    // Position + size from a:xfrm/a:off and a:ext (EMU). Some pics store it in pic/xfrm.
    const off = find(sp, ['spPr','xfrm','off']) || find(sp, ['xfrm','off']);
    const ext = find(sp, ['spPr','xfrm','ext']) || find(sp, ['xfrm','ext']);
    if (!off || !ext) return null;
    const x = +attr(off, 'x'), y = +attr(off, 'y');
    const cx = +attr(ext, 'cx'), cy = +attr(ext, 'cy');
    if (!cx || !cy) return null;
    const xp = x / EMU_W * 100, yp = y / EMU_H * 100;
    const wp = cx / EMU_W * 100, hp = cy / EMU_H * 100;

    // Image (p:pic): resolve via the blip's relationship. The reference is
    // r:embed. Asking for a plain "embed" matched nothing, so every picture in
    // every .pptx was dropped. (A writer may use another prefix for the
    // relationships namespace: look it up by namespace as well.)
    if (isPic) {
      const blip = find(sp, ['blipFill','blip']);
      const embed = blip ? (blip.getAttribute('r:embed') || blip.getAttributeNS(blip.lookupNamespaceURI('r'), 'embed') || blip.getAttribute('embed')) : null;
      if (embed && rels[embed]) {
        const target = rels[embed].replace(/^\.\.\//, 'ppt/');
        const imgFile = zip.file(target);
        if (imgFile) {
          // We can't await inside this sync parser easily; resolve bytes synchronously via base64.
          // JSZip.file(...).async is async, but we can mark this element and resolve later.
          // Simpler: read as base64 here using the sync internals is not safe; instead push a
          // placeholder and resolve in a second pass. For now, read via async wrapper below.
          return { kind: 'image', x: xp, y: yp, w: wp, h: hp, _imgTarget: target };
        }
      }
      return null;
    }

    // Shape geometry from a:prstGeom prst
    const geom = find(sp, ['spPr','prstGeom']);
    const prst = geom ? attr(geom, 'prst') : 'rect';
    // Fill color
    const fillClr = find(sp, ['spPr','solidFill','srgbClr']);
    const fill = fillClr ? '#' + attr(fillClr, 'val') : null;
    const noFill = find(sp, ['spPr','noFill']);

    // Text body
    const txBody = find(sp, ['txBody']);
    let text = '', fontSize = 18, bold = false, italic = false, color = '#222222', align = 'left', fontFamily = '';
    if (txBody) {
      // Concatenate all <a:t> runs, joining paragraphs with \n
      const paras = findAll(txBody, 'p');
      const paraTexts = [];
      for (const p of paras) {
        const runs = findAll(p, 'r');
        let para = '';
        let firstRunFmt = null;
        for (const r of runs) {
          const t = find(r, ['t']);
          if (t) para += t.textContent;
          if (!firstRunFmt) {
            const rPr = find(r, ['rPr']);
            if (rPr) firstRunFmt = rPr;
          }
        }
        paraTexts.push(para);
        // Alignment from p:pPr@algn (first paragraph wins)
        const pPr = find(p, ['pPr']);
        if (pPr && paraTexts.length === 1) {
          const a = attr(pPr, 'algn');
          if (a === 'ctr') align = 'center';
          else if (a === 'r') align = 'right';
        }
      }
      text = paraTexts.join('\n');
      // Formatting from the first run's rPr
      const firstP = paras[0];
      if (firstP) {
        const firstR = find(firstP, ['r']);
        if (firstR) {
          const rPr = find(firstR, ['rPr']);
          if (rPr) {
            const sz = attr(rPr, 'sz');        // half-points
            if (sz) fontSize = Math.round(+sz / 100);
            if (attr(rPr, 'b') === '1') bold = true;
            if (attr(rPr, 'i') === '1') italic = true;
            const clrEl = find(rPr, ['solidFill','srgbClr']);
            if (clrEl) color = '#' + attr(clrEl, 'val');
            const latinEl = find(rPr, ['latin']);
            if (latinEl) fontFamily = attr(latinEl, 'typeface') || '';
          }
        }
      }
    }

    // Decide kind: ellipse/circle vs rectangle vs text box
    let kind = 'rect';
    if (prst === 'ellipse' || prst === 'ellipse') kind = 'ellipse';

    // If there is text and no explicit fill shape geometry, treat as a text box.
    if (text && (noFill || !fill)) {
      return { kind: 'text', x: xp, y: yp, w: wp, h: hp, text, fontSize, bold, italic, color, align, fontFamily: fontFamily || undefined };
    }
    if (text) {
      // A filled shape with text inside — keep as shape but carry the text.
      return { kind, x: xp, y: yp, w: wp, h: hp, fill: fill || '#4a90e2', text, fontSize, bold, italic, color, align, fontFamily: fontFamily || undefined };
    }
    return { kind, x: xp, y: yp, w: wp, h: hp, fill: fill || '#4a90e2' };
  }

  // ---------- Slide operations ----------
  function addSlide() {
    snapshot();
    slides.splice(current + 1, 0, { bg: '#ffffff', elements: [] });
    current = current + 1;
    selected = null;
    renderSlideList(); renderCanvas(); markDirty();
  }
  function duplicateSlide(i) {
    snapshot();
    const copy = JSON.parse(JSON.stringify(slides[i]));
    copy.elements.forEach(e => e.id = 'e' + (seq++));
    slides.splice(i + 1, 0, copy);
    current = i + 1;
    renderSlideList(); renderCanvas(); markDirty();
  }
  function deleteSlide(i) {
    if (slides.length <= 1) { UI.toast('Need at least one slide', 'warn'); return; }
    snapshot();
    slides.splice(i, 1);
    if (current >= slides.length) current = slides.length - 1;
    selected = null;
    renderSlideList(); renderCanvas(); markDirty();
  }
  function moveSlide(i, dir) {
    const j = i + dir;
    if (j < 0 || j >= slides.length) return;
    snapshot();
    [slides[i], slides[j]] = [slides[j], slides[i]];
    if (current === i) current = j; else if (current === j) current = i;
    renderSlideList(); renderCanvas(); markDirty();
  }

  // ---------- Present ----------
  function startPresent() {
    const overlay = document.createElement('div');
    overlay.id = 'impPresent';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'Presentation');
    overlay.innerHTML = `<div class="imp-pres-slide"></div>
      <div class="imp-pres-notes hidden" id="presNotes" aria-live="polite"></div>
      <div class="imp-pres-controls">
        <button id="presPrev" title="Previous slide (←)" aria-label="Previous slide">◀</button>
        <span id="presCount"></span>
        <button id="presNext" title="Next slide (→)" aria-label="Next slide">▶</button>
        <button id="presNotesBtn" class="wide" title="Show or hide speaker notes (N)" aria-pressed="false">📝 Notes</button>
        <button id="presExit" class="wide" title="Exit (Esc)">✕ Exit</button>
      </div>`;
    document.body.appendChild(overlay);
    let idx = current;
    const slideEl = overlay.querySelector('.imp-pres-slide');
    const countEl = overlay.querySelector('#presCount');
    const notesEl = overlay.querySelector('#presNotes');
    const notesBtn = overlay.querySelector('#presNotesBtn');
    let showNotes = false;
    function show() {
      const s = slides[idx];
      slideEl.style.background = s.bg || '#fff';
      slideEl.innerHTML = '';
      const scale = slideEl.clientWidth / SLIDE_W || 1;
      s.elements.forEach(el => slideEl.appendChild(presentEl(el, scale)));
      countEl.textContent = (idx + 1) + ' / ' + slides.length;
      notesEl.textContent = s.notes || '(No notes for this slide)';
      notesEl.classList.toggle('hidden', !showNotes);
    }
    function toggleNotes() {
      showNotes = !showNotes;
      notesBtn.setAttribute('aria-pressed', showNotes ? 'true' : 'false');
      show();
    }
    notesBtn.onclick = toggleNotes;
    function nav(d) { idx = Math.max(0, Math.min(slides.length - 1, idx + d)); show(); }
    overlay.querySelector('#presPrev').onclick = () => nav(-1);
    overlay.querySelector('#presNext').onclick = () => nav(1);
    overlay.querySelector('#presExit').onclick = close;
    function onKey(e) {
      if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') nav(1);
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') nav(-1);
      else if (e.key === 'n' || e.key === 'N') toggleNotes();
      else if (e.key === 'Escape') close();
    }
    document.addEventListener('keydown', onKey);
    // The slide changes size when the browser goes fullscreen (and back).
    window.addEventListener('resize', show);
    function close() {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', show);
      overlay.remove();
      if (overlay.requestFullscreen && document.fullscreenElement) document.exitFullscreen().catch(()=>{});
    }
    show();
    if (overlay.requestFullscreen) overlay.requestFullscreen().catch(()=>{});
  }
  // scale: how wide the slide is here, relative to the 960-unit design grid
  // (see fontPx). It is 1 on paper, where the slide is printed 960 pixels wide.
  function presentEl(el, scale = 1) {
    const d = document.createElement('div');
    d.style.cssText = `position:absolute;left:${el.x}%;top:${el.y}%;width:${el.w}%;height:${el.h}%;`;
    const pad = (8 * scale).toFixed(2) + 'px';
    if (el.kind === 'text') {
      d.style.display = 'flex'; d.style.alignItems = 'center';
      d.style.justifyContent = el.align === 'center' ? 'center' : el.align === 'right' ? 'flex-end' : 'flex-start';
      d.style.color = el.color || '#000'; d.style.fontWeight = el.bold ? '700' : '400';
      d.style.fontStyle = el.italic ? 'italic' : '';
      d.style.fontFamily = el.fontFamily || '';
      d.style.fontSize = fontPx(el, scale);
      d.style.whiteSpace = 'pre-wrap'; d.style.padding = '0 ' + pad;
      d.textContent = el.text || '';
    } else if (el.kind === 'rect' || el.kind === 'ellipse') {
      d.style.background = el.fill || '#4a90e2';
      if (el.kind === 'ellipse') d.style.borderRadius = '50%';
      // The label of a filled shape, as on the canvas.
      if (el.text) {
        d.style.display = 'flex'; d.style.alignItems = 'center';
        d.style.justifyContent = el.align === 'center' ? 'center' : el.align === 'right' ? 'flex-end' : 'flex-start';
        d.style.color = el.color || '#222'; d.style.fontWeight = el.bold ? '700' : '400';
        d.style.fontStyle = el.italic ? 'italic' : '';
        d.style.fontFamily = el.fontFamily || '';
        d.style.fontSize = fontPx(el, scale);
        d.style.whiteSpace = 'pre-wrap'; d.style.overflow = 'hidden'; d.style.padding = '0 ' + pad;
        d.textContent = el.text;
      }
    } else if (el.kind === 'image' && el.dataUrl) {
      d.style.background = `url(${el.dataUrl}) center/cover`;
    }
    return d;
  }

  // ---------- Save (PocketOffice's own .json — fully re-editable) ----------
  async function saveJson() {
    try {
      // Strip transient fields, keep only editable props.
      const clean = slides.map(s => Object.assign({
        bg: s.bg || '#ffffff',
      }, s.notes ? { notes: s.notes } : null, {
        elements: (s.elements || []).map(el => {
          const e = { id: el.id, kind: el.kind, x: el.x, y: el.y, w: el.w, h: el.h };
          if (el.text != null) e.text = el.text;
          if (el.fontFamily) e.fontFamily = el.fontFamily;
          if (el.fontSize != null) e.fontSize = el.fontSize;
          if (el.bold) e.bold = true;
          if (el.italic) e.italic = true;
          if (el.color) e.color = el.color;
          if (el.fill) e.fill = el.fill;
          if (el.align) e.align = el.align;
          if (el.dataUrl) e.dataUrl = el.dataUrl;
          if (el.group) e.group = el.group;
          return e;
        }),
      }));
      const bytes = new TextEncoder().encode(JSON.stringify({ slides: clean }, null, 2));
      const res = await FS.save({
        name: fileStem() + '.json',
        mime: 'application/json',
        bytes,
        handle: null,
      });
      UI.toast(`Saved ${(res.handle && res.handle.name) || fileStem() + '.json'} (re-openable in Impress)`, 'success');
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('Save failed: ' + (e.message || e), 'error');
    }
  }

  // ---------- Print ----------
  // Build a hidden container with all slides stacked one-per-page, print, remove.
  let lastPrintAt = 0;
  function printDoc() {
    // Guard against double-click firing window.print() twice (2nd call closes the dialog).
    const now = Date.now();
    if (now - lastPrintAt < 1000) return;
    lastPrintAt = now;
    // Remove any leftover print container.
    document.getElementById('impPrint')?.remove();
    const wrap = document.createElement('div');
    wrap.id = 'impPrint';
    wrap.style.display = 'none';
    slides.forEach((s) => {
      const slideEl = document.createElement('div');
      slideEl.className = 'imp-print-slide';
      slideEl.style.background = s.bg || '#fff';
      s.elements.forEach(el => slideEl.appendChild(presentEl(el)));
      wrap.appendChild(slideEl);
    });
    document.body.appendChild(wrap);
    const cleanup = () => { wrap.remove(); window.removeEventListener('afterprint', cleanup); };
    window.addEventListener('afterprint', cleanup);
    wrap.style.display = 'block';
    window.print();
    setTimeout(() => { wrap.remove(); }, 2000);   // fallback cleanup
  }

  // ---------- Export ----------
  function exportMenu() {
    const body = document.createElement('div');
    body.style.cssText = 'min-width:240px';
    body.innerHTML = `
      <div class="menu-col">
        <button class="tb-btn justify-start" data-x="pptx">📽️ PowerPoint (.pptx)</button>
        <button class="tb-btn justify-start" data-x="pdf">📕 PDF (.pdf)</button>
      </div>`;
    const d = UI.dialog({ title: 'Export presentation', body, okText: 'Close', cancelText: null });
    d.el.querySelectorAll('[data-x]').forEach(b => b.onclick = () => { d.close(); doExport(b.dataset.x); });
  }
  async function doExport(fmt) {
    if (fmt === 'pptx') return exportPptx();
    if (fmt === 'pdf')  return exportPdf();
  }
  async function exportPptx() {
    try {
      await Libs.need('pptx');
      const P = window.PptxGenJS;
      const p = new P();
      // 13.33 x 7.5 inches = 16:9 widescreen
      p.defineLayout({ name: 'WIDE', width: 13.333, height: 7.5 });
      p.layout = 'WIDE';
      const IN = (pct) => pct / 100 * 13.333;
      const INH = (pct) => pct / 100 * 7.5;
      for (const s of slides) {
        const slide = p.addSlide();
        slide.background = { color: hexNo(s.bg || '#ffffff') };
        if (s.notes) slide.addNotes(s.notes);
        for (const el of s.elements) {
          const opts = { x: IN(el.x), y: INH(el.y), w: IN(el.w), h: INH(el.h) };
          if (el.kind === 'text') {
            Object.assign(opts, {
              fontSize: (el.fontSize || 18) * 1.0,
              bold: !!el.bold, italic: !!el.italic,
              color: hexNo(el.color || '#000000'),
              align: el.align || 'left',
              valign: 'middle',
              wrap: true,
            });
            if (el.fontFamily) opts.fontFace = el.fontFamily;
            slide.addText(el.text || '', opts);
          } else if (el.kind === 'rect' || el.kind === 'ellipse') {
            const shape = el.kind === 'ellipse' ? p.ShapeType.ellipse : p.ShapeType.rect;
            Object.assign(opts, { fill: { color: hexNo(el.fill || '#4a90e2') }, line: { color: hexNo(el.fill || '#4a90e2') } });
            if (el.text) {
              // A labelled shape: text and fill as one object, as PowerPoint keeps it.
              slide.addText(el.text, Object.assign(opts, {
                shape, fontSize: el.fontSize || 18, bold: !!el.bold, italic: !!el.italic,
                color: hexNo(el.color || '#222222'), align: el.align || 'left', valign: 'middle', margin: 0,
              }));
            } else {
              slide.addShape(shape, opts);
            }
          } else if (el.kind === 'image' && el.dataUrl) {
            try { slide.addImage({ data: el.dataUrl, ...opts }); } catch (e) { /* ignore */ }
          }
        }
      }
      const b64 = await p.write({ outputType: 'base64' });
      const bytes = base64ToBytes(b64);
      await FS.save({ name: fileStem() + '.pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', bytes, handle: null });
      UI.toast(`Exported ${fileStem()}.pptx`, 'success');
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('PPTX export failed: ' + (e.message || e), 'error');
    }
  }
  async function exportPdf() {
    try {
      await Libs.need('jspdf');
      const { jsPDF } = window.jspdf;
      const pdf = new jsPDF({ orientation: 'landscape', unit: 'pt', format: [SLIDE_W, SLIDE_H] });
      PdfFonts.register(pdf);   // bundled families become usable below
      slides.forEach((s, idx) => {
        if (idx > 0) pdf.addPage([SLIDE_W, SLIDE_H], 'landscape');
        // background
        pdf.setFillColor(...hexToRgb(s.bg || '#ffffff'));
        pdf.rect(0, 0, SLIDE_W, SLIDE_H, 'F');
        // Text of a text box, or the label of a filled shape.
        const drawText = (el, x, y, w, h) => {
          pdf.setFontSize(el.fontSize || 18);
          const { family, style } = PdfFonts.pick(el.fontFamily || null, !!el.bold, !!el.italic);
          pdf.setFont(family, style);
          pdf.setTextColor(...hexToRgb(el.color || '#000000'));
          const lines = pdf.splitTextToSize(el.text || '', w);
          // vertical centering-ish
          pdf.text(lines, el.align === 'center' ? x + w/2 : el.align === 'right' ? x + w : x,
                   y + h/2, { align: el.align === 'center' ? 'center' : el.align === 'right' ? 'right' : 'left', baseline: 'middle' });
        };
        for (const el of s.elements) {
          const x = el.x/100*SLIDE_W, y = el.y/100*SLIDE_H, w = el.w/100*SLIDE_W, h = el.h/100*SLIDE_H;
          if (el.kind === 'text') {
            drawText(el, x, y, w, h);
          } else if (el.kind === 'rect' || el.kind === 'ellipse') {
            pdf.setFillColor(...hexToRgb(el.fill || '#4a90e2'));
            if (el.kind === 'ellipse') pdf.ellipse(x + w/2, y + h/2, w/2, h/2, 'F');
            else pdf.rect(x, y, w, h, 'F');
            if (el.text) drawText(el, x, y, w, h);
          } else if (el.kind === 'image' && el.dataUrl) {
            try {
              const fmt = el.dataUrl.indexOf('image/png') >= 0 ? 'PNG' : 'JPEG';
              pdf.addImage(el.dataUrl, fmt, x, y, w, h);
            } catch (e) { /* ignore */ }
          }
        }
      });
      const ab = pdf.output('arraybuffer');
      await FS.save({ name: fileStem() + '.pdf', mime: 'application/pdf', bytes: new Uint8Array(ab), handle: null });
      UI.toast(`Exported ${fileStem()}.pdf`, 'success');
    } catch (e) {
      if (e.name !== 'AbortError') UI.toast('PDF export failed: ' + (e.message || e), 'error');
    }
  }
  function hexNo(s) { return (s || '').replace('#','').toUpperCase(); }
  function hexToRgb(s) {
    const h = (s || '#000').replace('#','');
    return [parseInt(h.substr(0,2),16), parseInt(h.substr(2,2),16), parseInt(h.substr(4,2),16)];
  }
  function base64ToBytes(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  // ---------- Undo ----------
  // Snapshot the deck (deep copy) + cursor before a mutation. seq stays monotonic.
  function snapshot() {
    const snap = { slides: Util.deepClone(slides), current, selected };
    History.snapshot(deckKey(), snap, (s) => {
      slides = s.slides; current = s.current; selected = s.selected;
      renderSlideList(); renderCanvas();
      // An undo is a change like any other. Without this it was never
      // autosaved, and the undone edit was back after a restart.
      markDirty();
    });
  }
  function doUndo() { History.undo(deckKey()); }
  function doRedo() { History.redo(deckKey()); }

  // ---------- Dirty + autosave ----------
  function markDirty() {
    dirty = true;
    renderTabs();
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(autosaveNow, 800);
  }
  async function autosaveNow() {
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
    try {
      const dumpDecks = decks.map(d => ({
        id: d.id, name: d.name,
        slides: d.id === activeDeckId ? slides : d.slides,
        current: d.id === activeDeckId ? current : d.current,
      }));
      // false: saving is paused in this window (PocketOffice is open in another one).
      if (await Storage.save('impress:decks', { decks: dumpDecks, active: activeDeckId }) === false) return;
      dirty = false;
    } catch (e) { /* ignore */ }
  }
  // Page is being hidden or closed: write any pending autosave now. With
  // `force` it saves even with none pending (the shell asks for that when this
  // window becomes the one that saves).
  function flush(force) {
    if (force || autosaveTimer) autosaveNow();
  }

  function onActivate() {
    setTimeout(() => $('impCanvas') && $('impCanvas').focus(), 0);
  }

  return { boot, onActivate, flush, undo: doUndo, redo: doRedo, reopen: reopenDeck, normalizeSlides, ensureElementIds };
})();

// Node (unit tests) can load the pure deck-sanitizing helpers from this file.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { normalizeSlides: Impress.normalizeSlides, ensureElementIds: Impress.ensureElementIds };
}
