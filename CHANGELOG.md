# Changelog

## v2.1.8 — 2026-12-07

### Added
- Command palette (Ctrl/Cmd+K) for switching tools and common actions; `?` opens a keyboard-shortcuts help overlay.
- Calc: Find and Find & Replace; conditional formatting rules; dynamic array spill for array-valued formulas; basic pivot table generator; charts gained area/doughnut/radar types, legend, title and axis titles.
- PDF Tools: export all text to .txt; find text (jumps to page); fill AcroForm fields.
- Backup: in-browser snapshots (up to 10) with one-click restore; password-encrypted backups (.enc, AES-GCM).
- Writer: comments (add / view / delete, persisted with the document).
- Impress: theme presets applied to all slides.
- Text Editor: Recent files reopen.
- i18n scaffold with embedded English/Spanish locales and a language toggle.
- CSP hardened with `frame-ancestors 'none'`.


## v2.1.2 — 2026-12-07

### Fixes
- Undo in the Text Editor and Markdown: Ctrl+Z takes away what was typed. The
  entry used to be taken after the first keystroke, so undoing “hello” left an
  “h” behind that nothing could undo.
- Undo there also remembers the caret and the scroll position, so it puts the
  caret back where it was instead of at the start of the document.
- Undo in Writer, the Text Editor and Markdown: typing right after an undo
  discards what was undone, as in other editors. Ctrl+Y used to bring it back
  over the new text.
- One Ctrl+Z is one visible step: after “undo, type, undo” there is no press in
  between that changes nothing.
- Writer: Replace all is one undo step.
- Markdown: opening a file starts a fresh history, so undo cannot bring back
  the draft the file replaced.
- Text files keep their encoding (Writer, Text Editor, Markdown). A
  Windows-1252 file is saved back in Windows-1252; it used to be reported as
  UTF-8 when opened, and so saved.
- If a character is added that the file’s encoding has no byte for (an emoji
  in a Windows-1252 file), the file is saved as UTF-8 instead and a notice says so.
- Text Editor: Save keeps the file’s name. A file with an extension the Text
  Editor did not know, such as `deploy.yaml`, was saved as `deploy.txt`: a new
  file, with the original left as it was.
- Text Editor: Find starts on the first match (it used to skip to the second),
  keeps its places as the text changes, leaves the keyboard focus where it
  was, and scrolls to the match however the text is wrapped.
- The status bar shows the counts of the tool on screen, not of another one.
- Text Editor and Markdown: text typed while a save is still waiting keeps the
  document marked unsaved.
- PDF Tools: text and a signature put on a turned page are saved where they
  were put, turned with the page. They used to come out somewhere else on the
  page, and the wrong way round.
- PDF Tools: lifting the pen while signing no longer draws a line to where it
  goes down again.
- PDF Tools: a turn and a zoom started at once no longer list every page twice.
- PDF Tools: title, author, subject and keywords are carried into the saved file.
- PDF Tools: a turn stays with its page when pages are reordered.

### Improvements
- Markdown: task lists show their tick boxes in the preview, for reading.
- Markdown: Open asks before replacing a draft that has changes in no file.
- PDF Tools: Save shows a coloured edge while there is something to save.
  Opening, closing or merging over unsaved changes asks first, as does
  leaving the page with some.
- PDF Tools: the text and signature dialogs give the size of the page as it is
  shown, and Split writes the pages as they are shown, turns and all.
- PDF Tools: text in a script its font cannot write is refused with a message.
  It used to make the whole file fail to save.

### Project
- The browser suite has a regression check for every fix above
  (`tests/browser/e2e-tools.js`), driven with real keystrokes and mouse clicks.
- The About and Backup dialogs, the README and START-HERE say that PDF Tools
  keeps a PDF and its changes only by saving a file. The Save button's tooltip
  says what its coloured edge means.
- Version bumped to 2.1.2 so the service worker cache refreshes.


## v2.1.1 — 2026-11-28

### Fixes
- Writer: undo now works — `scheduleSnapshot` was missing, so every keystroke threw and nothing was autosaved.
- Autosave: `flush(true)` now actually saves in Text Editor, Writer and Markdown (used by “Keep this window’s documents”).
- Second window: the “autosave is paused” notice appears immediately instead of after boot.
- Writer: an undo entry is the document as it was before the change, with the caret where it was, and a toolbar command (bold, a page break, …) is an entry of its own.
- Writer: Find and Replace work on the document only. They used to search the whole window, so looking for “New” selected the toolbar's “New document” button, and Replace renamed it.
- Writer: a merged cell keeps its span in `.docx` and in PDF export. It used to come out as one cell, with the rest of its row pushed aside.
- Writer: the question before saving over an opened Word file says what is really lost for good (font, size, colour, highlighting, alignment, page layout, headers and footers, comments, tracked changes). It used to say that character formatting is kept.
- Writer: a document changed while its save is still waiting, on a permission prompt say, is not shown as saved.
- Writer: Export takes the document as it was at the click. It used to follow whichever tab was on top while a library was still loading.
- Writer: Open no longer offers Word's old `.doc` files, which cannot be read.
- Text files: a Windows-1252 or UTF-16 file opened as replacement characters, and saving wrote the damage back.
- Calc: can be used without a mouse. Tab reaches the grid, where the arrows, typing, Enter, Delete and the clipboard work.
- Calc: scrolling down no longer freezes the page for about half a second at a time.
- Calc: cells a spreadsheet holds as text (“007”, a long account number) stay text.
- Calc: formulas the file holds without a saved result are imported, with their number formats. Files from tools that do not calculate hold no other kind, so the bundled sample opened without its formulas.
- Calc: rounding as Excel does it. `ROUND(-2.5)` gave -2, `ROUND(1.005, 2)` gave 1 and `ROUNDUP(1.1, 2)` gave 1.11.
- Calc: results are shown in full. 1000000001 came back as 1000000000.9999999.
- Calc: a formula over a huge range, such as `A1:A3000000`, no longer takes seconds on every edit.
- Impress: pictures in an opened `.pptx` are no longer dropped. Every picture in every file was.
- Impress: a filled shape that carries text is drawn, can be edited and is saved. It was imported but never drawn, so its label was invisible and lost.
- Impress: shapes and pictures keep the order they are stacked in the file. Pictures used to come out above every shape.
- Impress: text is drawn at the size the slide calls for, on the canvas, in Present mode and on paper. A fixed pixel size was right in only one of them.
- Impress: Ctrl+Z in a text box other than the document, such as the speaker notes, is the browser's undo again. It used to undo a slide change and lose what was typed.
- Writer, Calc, Impress: undo and redo are autosaved like any other change. The undone edit used to be back after a restart.
- A save or export that fails inside a click handler is reported. It used to end in the console only, and the button seemed to do nothing.
- A tool that cannot restore its documents says so. An empty panel looked like an empty document.
- An opened HTML file can no longer decide where PocketOffice's own messages appear. A file carrying `<div id="dialogRoot">` could.
- Opened from a folder (`file://`), PocketOffice no longer logs an error about the app manifest.
- `start.bat` looks for Edge or Chrome before trying the Windows file association. `start` reports success even when the `.html` file is blocked or handed to an editor, so the rest of the script never ran.

### Improvements
- PDF Tools: overlays now use per-page dimensions (rotation-aware) instead of a hard-coded 612×792.
- Backup: tightened key validation and added a format-version check on restore.
- Writer: exporting a PDF with text its fonts cannot draw (Cyrillic, Greek, Chinese…) warns first and points to Print → “Save as PDF”. It used to go into the file as garbage, unsaid.
- PocketOffice open twice: two windows each saved their whole session over the other's, so edits made in one of them were gone at the next start. The first window keeps saving; a later one pauses autosave and says so, and when the other window is closed it asks which set of documents to keep. Backup is refused in a paused window, where it would silently miss that window's latest changes.
- Save on close: a change made just before a reload or close is kept. A write started on the way out did not finish before the page was gone, so the last keystrokes were lost.
- PocketOffice reopens on the tool that was in use last time.
- Impress: Present mode follows the window size, and changing the slide background is an undo step.
- Impress: pictures in BMP format are read; pictures the browser cannot draw (WMF, EMF, TIFF) are skipped and counted in the message after opening.
- Version bumped to 2.1.1 so the service worker cache refreshes.

### Project
- The browser checks send real keystrokes and mouse clicks, answer “Leave site?” prompts so that a run goes on, and open a second tab to try two windows.
- CI checks that every script parses. A single misplaced `const` once kept all of Calc from loading.
- Undo history keeps a running total of its size instead of measuring every entry on each keystroke.
- The PDF Tools start screen no longer offers pictures, which cannot be put on a PDF.


## v2.1.0 — 2026-11-11

### Calc
- Range selection (drag, Shift+click, Shift+arrows, column/row headers, Ctrl+A)
  with Sum / Average / Count in the status bar.
- Copy, cut and paste as tab-separated text, so blocks move to and from Excel
  and web tables. Pasting copied cells shifts relative formula references.
- Cell formatting: bold, italic, underline, alignment, fill and text colour,
  and number formats (number, currency, percent, date, time, scientific,
  custom codes). Number formats are kept in `.xlsx` import and export.
- Sort (by column, header-aware), filter rows by a condition, freeze row 1.
- About 35 new functions: `SUMIFS`, `COUNTIFS`, `AVERAGEIFS`, `MAXIFS`,
  `MINIFS`, `IFS`, `SWITCH`, `XLOOKUP`, `CHOOSE`, `SUMPRODUCT`, `DATE`,
  `EDATE`, `EOMONTH`, `DATEDIF`, `WEEKDAY`, `DAYS`, `TEXTJOIN`, `FIND`,
  `SEARCH`, `PROPER`, `LARGE`, `SMALL`, and more. `TEXT()` now honours
  format codes. `NOW()`/`TODAY()` use local time.

### Impress
- Speaker notes per slide (kept in `.pptx` and `.json`; press N while
  presenting to show them).
- Layering (bring forward / send back) and Shift+click multi-select with
  grouping (Ctrl+G / Ctrl+Shift+G).

### Writer
- Page breaks (Ctrl+Enter), kept through `.docx`, `.pdf`, print and `.html`.
- Header and footer text with `{page}`, `{pages}`, `{title}`, `{date}`.
- Word count of the current selection.

### Reliability
- Backup button (🛟): one `.zip` of everything, plus plain copies of each
  document; restore from it later. Storage use is shown.
- Visible warnings when autosave fails or browser storage is nearly full;
  the browser is asked to keep the data.
- The hosted copy works offline and can be installed as an app (service
  worker + web app manifest).

### Accessibility
- Dialogs trap focus, close on Escape and give focus back; fields are linked
  to their labels; arrow keys move between tools, document tabs and slides;
  every toolbar and button has a name; visible focus ring; improved text
  contrast; honours "reduce motion".

### Project
- `release.yml` publishes the standalone file and a zip when a `v*` tag is pushed.
- CI e2e job runs on Node 22 with the runner's Chrome and builds the
  standalone file first.

## v2.0.1 — 2026-09-24

### Security hardening
- **CSP:** Added `Content-Security-Policy` meta tag restricting scripts to
  `'self'`, blocking `object`, `frame`, and `eval`, and allowing `data:` and
  `blob:` only for images and workers.
- **SRI:** Every `<script>` and `<link>` tag (static and dynamically loaded)
  now carries a `sha384` integrity hash. The dynamic loader (`js/libs.js`)
  sets `integrity` + `crossOrigin` on injected scripts.
- **XSS:** Toolbar `btn()` helpers across Writer, Calc, Impress and Markdown
  now use `textContent` by default; only the four rich-formatting buttons
  (`<b>B</b>` etc.) opt in via `{ html: true }`.
- **Inline handlers:** Removed the two `onclick` attributes from the PDF
  empty-state buttons (CSP blocks inline event handlers); wired them in
  `pdftools.js` instead.
- **Formula cap:** The tokenizer caps at 10,000 tokens and the parser at
  100 nesting levels, preventing DoS from crafted formulas.

### Accessibility (ARIA)
- App tab strip: `role="tablist"`, `role="tab"`, `aria-selected`, roving
  `tabindex`; each tool panel gets `role="tabpanel"`.
- Document tabs (shared `Tabs` component): `role="tablist"`, `role="tab"`,
  `aria-selected`, `aria-label` on close buttons.
- Calc grid: `role="grid"` / `role="gridcell"` / `aria-label="{cell addr}"`.
- Impress slide list: `role="listbox"` / `role="option"` / `aria-selected`.
- Writer editor: `role="textbox"`, `aria-multiline`.
- Markdown preview: `role="region"`, `aria-live="polite"`.
- Dialogs: `role="dialog"`, `aria-modal`, `aria-labelledby`.
- Toasts: `role="status"`, `aria-live="polite"`.
- `aria-label` on every icon-only button (PDF page bar, zoom, undo/redo,
  find bar, slide actions, theme toggle, about).
- Formula bar, textareas, and the contentEditable editor have `aria-label`.

### Performance
- Calc initial grid reduced from 10,000 cells (100 rows) to 2,000 cells
  (20 rows). Scroll handler still loads more on demand.
- Chart.js instances are now destroyed when a sheet is closed or when the
  chart layer is re-rendered, preventing memory leaks.

### Robustness
- `document.execCommand` deprecation shim: `word.js` now checks for the API
  at runtime and shows a toast if it's missing; `insertHTML` falls back to
  `insertAdjacentHTML`.
- IndexedDB handle persistence: `FS.rememberHandle()` now surfaces a warning
  toast on `QuotaExceededError` or `DataCloneError` instead of swallowing
  silently.

### Cross-platform
- Added `start.sh` launcher for macOS and Linux (tries `open` / `xdg-open`,
  then common browser names).

### Testing
- New `tests/docexport.test.js` (8 tests) covering `parseColor` and `hex`
  helpers. Total: 32 tests, 0 failures.

### Documentation
- README: mentioned `start.sh`, added SheetJS CE commercial-license note,
  updated architecture diagram with `scripts/` directory.
- CSS: fallback values before `var()` on critical properties; browser
  requirement documented in header comment.
- `lib/VERSIONS.md`: documented SRI hash location in `libs.js`.

### Housekeeping
- Moved `_build-single-file.js` and `_gen-embedded-fonts.js` into `scripts/`.
  Updated `package.json`, README, and `lib/VERSIONS.md` references.

## v2.0.0 — 2026-09-23

v1.4.0 is archived unchanged in `../PocketOffice-archive/PocketOffice-v1.4.0/`.
Existing autosaved work from v1 is picked up automatically.

### Security
- **PDF Tools:** PDFs are opened with `isEvalSupported: false`, which closes
  CVE-2024-4367 (a crafted PDF could run script) in the bundled pdf.js.
- **Calc:** SheetJS upgraded 0.18.5 → 0.20.3 (CVE-2023-30533, CVE-2024-22363).
- **Writer / Markdown:** HTML from opened files and Markdown previews is
  cleaned by DOMPurify 3.2.6 instead of two hand-rolled copies of a partial
  sanitizer. Markdown preview links open in a new tab.
- **Impress:** deck data from `.json`/`.pptx` files and storage is validated
  (element kinds, numbers, `#hex` colors, image data URLs) and is no longer
  pasted into HTML strings, so a crafted deck can't inject markup.

### Data-loss fixes
- Writer, Calc and Impress no longer hand out a tab id that is already in
  use after a restart (restoring tabs `w2, w3` used to create a second `w3`).
  Impress element ids are unique too.
- Text Editor autosave is keyed by tab, not by file name: renaming a file or
  changing its mode no longer leaves a ghost tab, two files with the same
  name no longer overwrite each other, and tab order and unsaved markers
  survive a restart.
- Every tool writes its pending autosave when the page is hidden or closed
  (previously the last ~800 ms of typing could be lost).
- **Writer:** saving a document opened from `.docx` now writes a real `.docx`
  (after a one-time "Overwrite?" confirmation). v1 wrote HTML into the
  original `.docx` file.
- Writer, Text Editor and Markdown remember which file each tab came from, so
  Ctrl+S after a restart saves in place (the browser asks for permission once).
- Save dialogs: if you rename the file in the picker, the tab shows the new name.

### Calc
- New formula engine (`js/formula.js`), unit-tested: unknown characters and
  leftover tokens are errors instead of silently wrong answers (`=50%` was
  50, `=1 2` was 1); `%`, `$A$1` absolute references and `Sheet!A1` /
  `'Sheet name'!A1` references work; Excel operator precedence; errors
  propagate; `IF`/`IFERROR` evaluate lazily; case-insensitive text comparison;
  new `COUNTIF`, `SUMIF`, `AVERAGEIF`, `COUNTBLANK`, `IFNA`, `ISNA`, `ISERR`,
  `ISLOGICAL`, `COLUMN`; `ROW()` works; cycles show `#CYCLE!`.
- Typed values: only whole-string numbers become numbers (`2026-09-23` stays
  text instead of becoming 2026; `1,000` is 1000; `50%` is 0.5).
- Charts stay draggable (v1 lost the drag after any other click).
- Ctrl+D fill down works, and adjusts relative references like Excel.
- Import reads every worksheet (each becomes a tab; their cross-sheet formulas
  resolve). Export to `.xlsx` keeps formulas, can include all open sheets,
  and is named after the sheet (was always `Sheet1.xlsx`).
- The grid is built as you scroll instead of 100,000 cells at startup, and a
  recalculation touches only cells whose display changed.

### Writer
- `.docx` and PDF export keep inline formatting (bold, italic, underline,
  strikethrough, colors, highlight, fonts, sizes), links, images, nested
  lists, alignment and tables (`js/docexport.js`). PDF export maps system
  serif and monospace fonts to Times and Courier.

### Impress
- "Edit text" works (v1 replaced the text with `[object Promise]`).
- Save and export use the deck name instead of `presentation.*`.

### Performance
- The large libraries (pdf.js, pdf-lib, jsPDF, SheetJS, docx, mammoth, JSZip,
  PptxGenJS, Chart.js) load the first time a tool needs them (`js/libs.js`)
  instead of at startup.
- Undo history for text documents is capped at about 50 MB per document, so
  pasting large images no longer grows memory without limit.

### Other
- Ctrl+Z / Ctrl+Y now work in Markdown and PDF Tools.
- The version lives in one place (`js/version.js`); the About box lists all
  six tools.
- CSS that four modules injected from JavaScript now lives in `css/app.css`.
- Tests: `node --test tests/*.test.js` (formula engine and shared helpers)
  and browser checks in `tests/browser/`. Library versions and advisories
  are tracked in `lib/VERSIONS.md`.
