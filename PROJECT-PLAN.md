# PocketOffice — Remaining Work Plan

Last updated: 2026-12-07 (v2.1.9)

## Status
Core suite (Writer, Calc, Impress, Text Editor, PDF Tools, Markdown) is feature-complete for an offline, zero-dependency browser app. Tests: 80 unit + e2e (CI). Remaining items are large, opt-in enhancements.

## Remaining items

### 1. Tracked changes (Writer) — XL
- **Goal:** record insertions/deletions with accept/reject, like Word.
- **Approach:** wrap edits in `<ins>`/`<del>` via a MutationObserver or input handler; store a change log with author + timestamp; accept/reject rewrites HTML.
- **Risks:** contenteditable mutation tracking is fragile; undo integration; export to .docx.
- **Effort:** 2-3 weeks.

### 2. Module split + bundler — XL
- **Goal:** convert monolithic JS to ES modules + Vite, keep single-file build artifact.
- **Approach:** introduce `src/` modules, Vite build producing `PocketOffice-standalone.html`; update tests to import modules; keep `lib/` vendored.
- **Risks:** breaks file:// usage if not careful; CI changes.
- **Effort:** 2-3 weeks.

### 3. OCR for scanned PDFs — L
- **Goal:** extract text from image-only PDFs offline.
- **Approach:** bundle tesseract.js + eng.traineddata (~10MB+) or lazy-load from CDN with service-worker cache; add "OCR page" button.
- **Risks:** bundle size, performance, accuracy.
- **Effort:** 1-2 weeks.

### 4. i18n expansion — L
- **Goal:** translate all UI strings; add locales beyond en/es.
- **Approach:** extract strings into locale JSON; replace literals with `I18n.t()`; community translations.
- **Effort:** 2-4 weeks (mechanical).

### 5. Data safety polish — M
- Auto-snapshot version history (named versions, roll back) — builds on snapshots.
- Encrypted backups already done; add password strength hints.

### 6. UX polish — M
- Mobile/tablet layout.
- Recent files reopen (already Text Editor; extend to Writer/Calc/Impress).
- Command palette: add recent files + more actions.

### 7. PDF Tools polish — M
- Redaction (black rectangles + flatten).
- AcroForm filling already done; add form creation? (out of scope).

### 8. Performance — M
- Virtualize Calc grid (already chunked); benchmark 10k rows.
- Lazy-load heavy libs (already on first use).

## Recommended sequence
1. Module split + bundler (foundation) — enables safer future work.
2. i18n (mechanical, can run in parallel).
3. OCR (high user value, isolated to PDF Tools).
4. Tracked changes (largest, needs stable foundation).
5. Data safety / UX polish (incremental).

## Done (v2.1.9)
Command palette, shortcuts help, Calc find/replace/conditional formatting/arrays/pivot/charts, PDF text export/find/form fill, encrypted backups, snapshots, Writer comments, Impress themes, Text Editor recent files, i18n scaffold, CSP hardening, docs.

## Notes
- Keep zero-dependency runtime for the folder version; bundler only for dev/build.
- Any new feature must keep `npm test` green and the standalone build working.
