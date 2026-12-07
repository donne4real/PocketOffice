// Unit tests for the pure page-range parser in js/pdftools.js. Run with:  node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../js/pdftools.js');

test('parseRange: single pages', () => {
  assert.deepEqual(P.parseRange('1, 3, 5', 10), [1, 3, 5]);
});

test('parseRange: a dash range', () => {
  assert.deepEqual(P.parseRange('1-3', 10), [1, 2, 3]);
});

test('parseRange: reversed dash range is swapped', () => {
  assert.deepEqual(P.parseRange('5-3', 10), [3, 4, 5]);
});

test('parseRange: mixed ranges and singles, like the UI placeholder', () => {
  assert.deepEqual(P.parseRange('1-3, 5, 8-10', 10), [1, 2, 3, 5, 8, 9, 10]);
});

test('parseRange: out-of-bounds pages are dropped, not clamped', () => {
  assert.deepEqual(P.parseRange('0, 1, 10, 11', 10), [1, 10]);
});

test('parseRange: duplicates across overlapping parts collapse once', () => {
  assert.deepEqual(P.parseRange('1-3, 2-4', 10), [1, 2, 3, 4]);
});

test('parseRange: garbage input yields no pages, not a crash', () => {
  assert.deepEqual(P.parseRange('', 10), []);
  assert.deepEqual(P.parseRange('abc', 10), []);
  assert.deepEqual(P.parseRange('--', 10), []);
});

// --- page space and display space ---
// A letter page as the file stores it: 612 wide, 792 high. Display space is
// measured from the top-left of the page as it is shown, page space from the
// bottom-left of the page as it is stored.
const pt = (p) => ({ x: +p.x.toFixed(6), y: +p.y.toFixed(6) });
const corners = {
  bottomLeft: { x: 0, y: 0 }, bottomRight: { x: 612, y: 0 }, topLeft: { x: 0, y: 792 }, topRight: { x: 612, y: 792 },
};

test('toPage: a page that is not turned', () => {
  assert.deepEqual(P.toPage(0, 0, 612, 792, 0), corners.topLeft);
  assert.deepEqual(P.toPage(612, 792, 612, 792, 0), corners.bottomRight);
  assert.deepEqual(P.toPage(100, 200, 612, 792, 0), { x: 100, y: 592 });
  assert.deepEqual(P.toPage(612, 792, 612, 792, 360), corners.bottomRight, 'a full turn is no turn');
  assert.deepEqual(P.toPage(612, 792, 612, 792, -360), corners.bottomRight);
});

test('toPage: a page turned 90° (clockwise) has its left edge at the top of the display', () => {
  // The display is 792 wide and 612 high.
  assert.deepEqual(P.toPage(0, 0, 612, 792, 90), corners.bottomLeft, 'display top-left');
  assert.deepEqual(P.toPage(792, 0, 612, 792, 90), corners.topLeft, 'display top-right');
  assert.deepEqual(P.toPage(0, 612, 612, 792, 90), corners.bottomRight, 'display bottom-left');
  assert.deepEqual(P.toPage(792, 612, 612, 792, 90), corners.topRight, 'display bottom-right');
});

test('toPage: a page turned 180° lies upside down in the display', () => {
  assert.deepEqual(P.toPage(0, 0, 612, 792, 180), corners.bottomRight, 'display top-left');
  assert.deepEqual(P.toPage(612, 0, 612, 792, 180), corners.bottomLeft, 'display top-right');
  assert.deepEqual(P.toPage(0, 792, 612, 792, 180), corners.topRight, 'display bottom-left');
});

test('toPage: a page turned 270° has its left edge at the bottom of the display', () => {
  assert.deepEqual(P.toPage(0, 0, 612, 792, 270), corners.topRight, 'display top-left');
  assert.deepEqual(P.toPage(792, 0, 612, 792, 270), corners.bottomRight, 'display top-right');
  assert.deepEqual(P.toPage(0, 612, 612, 792, 270), corners.topLeft, 'display bottom-left');
  assert.deepEqual(P.toPage(792, 612, 612, 792, 270), corners.bottomLeft, 'display bottom-right');
});

test('toDisplay: the page\'s corners by the turn they are shown with', () => {
  assert.deepEqual(P.toDisplay(0, 792, 612, 792, 0), { x: 0, y: 0 }, 'not turned: top-left of the page is top-left of the display');
  assert.deepEqual(P.toDisplay(612, 0, 612, 792, 180), { x: 0, y: 0 }, 'turned 180°: bottom-right of the page is top-left');
  assert.deepEqual(P.toDisplay(0, 0, 612, 792, 90), { x: 0, y: 0 }, 'turned 90°: bottom-left of the page is top-left');
  assert.deepEqual(P.toDisplay(612, 792, 612, 792, 270), { x: 0, y: 0 }, 'turned 270°: top-right of the page is top-left');
});

test('toPage and toDisplay are each other\'s inverse, whatever the turn', () => {
  for (const R of [0, 90, 180, 270, 450, -90, 720]) {
    for (const [dx, dy] of [[0, 0], [72, 72], [300, 500], [612, 792]]) {
      assert.deepEqual(pt(P.toDisplay(...Object.values(P.toPage(dx, dy, 612, 792, R)), 612, 792, R)), { x: dx, y: dy }, `display (${dx}, ${dy}) at ${R}°`);
    }
    for (const [x, y] of [[0, 0], [72, 72], [612, 0], [612, 792]]) {
      assert.deepEqual(pt(P.toPage(...Object.values(P.toDisplay(x, y, 612, 792, R)), 612, 792, R)), { x, y }, `page (${x}, ${y}) at ${R}°`);
    }
  }
});
