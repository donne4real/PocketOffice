// Unit tests for the pure helpers in js/docexport.js. Run with:  node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../js/docexport.js');

// --- parseColor ---

test('parseColor: rgb() standard', () => {
  assert.deepEqual(D.parseColor('rgb(255, 0, 0)'), [255, 0, 0]);
  assert.deepEqual(D.parseColor('rgb(10, 20, 30)'), [10, 20, 30]);
});

test('parseColor: rgba() with opaque alpha', () => {
  assert.deepEqual(D.parseColor('rgba(0, 128, 255, 1)'), [0, 128, 255]);
  assert.deepEqual(D.parseColor('rgba(50, 50, 50, 0.8)'), [50, 50, 50]);
});

test('parseColor: rgba() with alpha 0 is transparent', () => {
  assert.equal(D.parseColor('rgba(0, 0, 0, 0)'), null);
});

test('parseColor: invalid / empty input returns null', () => {
  assert.equal(D.parseColor(''), null);
  assert.equal(D.parseColor(null), null);
  assert.equal(D.parseColor(undefined), null);
  assert.equal(D.parseColor('red'), null);
  assert.equal(D.parseColor('#ff0000'), null);
  assert.equal(D.parseColor('hsl(0, 100%, 50%)'), null);
});

test('parseColor: fractional values', () => {
  const c = D.parseColor('rgb(12.5, 200.3, 99.9)');
  assert.ok(Math.abs(c[0] - 12.5) < 0.01);
  assert.ok(Math.abs(c[1] - 200.3) < 0.01);
  assert.ok(Math.abs(c[2] - 99.9) < 0.01);
});

// --- hex ---

test('hex: basic colors', () => {
  assert.equal(D.hex([255, 0, 0]), 'FF0000');
  assert.equal(D.hex([0, 128, 255]), '0080FF');
  assert.equal(D.hex([0, 0, 0]), '000000');
  assert.equal(D.hex([255, 255, 255]), 'FFFFFF');
});

test('hex: rounds fractional values', () => {
  assert.equal(D.hex([12.4, 200.6, 99.1]), '0CC963');
});

test('hex: single-digit values are zero-padded', () => {
  assert.equal(D.hex([1, 2, 3]), '010203');
});

// --- tableRows: merged and missing cells ---

const cell = (col, colSpan = 1, rowSpan = 1, text = 'x' + col) => ({ col, colSpan, rowSpan, header: false, runs: text ? [{ text }] : [] });
const shape = (cells) => cells.map(c => c.col + ':' + c.colSpan + 'x' + c.rowSpan + (c.runs.length ? '' : '(empty)')).join(' ');

test('tableRows: a cell merged across two columns keeps its width', () => {
  const t = { cols: 3, rows: [[cell(0, 2), cell(2)], [cell(0), cell(1), cell(2)]] };
  assert.deepEqual(D.tableRows(t).map(shape), ['0:2x1 2:1x1', '0:1x1 1:1x1 2:1x1']);
});

test('tableRows: a cell merged down two rows is not repeated, and the rows below are not pushed aside', () => {
  const t = { cols: 3, rows: [[cell(0, 1, 2), cell(1), cell(2)], [cell(1), cell(2)], [cell(0), cell(1, 1, 1, ''), cell(2, 1, 1, '')]] };
  assert.deepEqual(D.tableRows(t).map(shape), ['0:1x2 1:1x1 2:1x1', '1:1x1 2:1x1', '0:1x1 1:1x1(empty) 2:1x1(empty)']);
});

test('tableRows: a cell merged over a block of 2x2', () => {
  const t = { cols: 3, rows: [[cell(0, 2, 2), cell(2)], [cell(2)], [cell(0), cell(1), cell(2)]] };
  assert.deepEqual(D.tableRows(t).map(shape), ['0:2x2 2:1x1', '2:1x1', '0:1x1 1:1x1 2:1x1']);
});

test('tableRows: a ragged row gets empty cells only where nothing covers the column', () => {
  const t = { cols: 3, rows: [[cell(0), cell(1)], [cell(0)]] };
  assert.deepEqual(D.tableRows(t).map(shape), ['0:1x1 1:1x1 2:1x1(empty)', '0:1x1 1:1x1(empty) 2:1x1(empty)']);
});

// --- cmapCodePoints: which characters a bundled font can draw ---

const fs = require('fs');
const path = require('path');
const font = (name) => fs.readFileSync(path.join(__dirname, '..', 'lib', 'fonts', 'ttf', name)).toString('base64');

test('cmapCodePoints: the bundled Latin subset has Latin text and no Cyrillic or Chinese', () => {
  const inter = D.cmapCodePoints(font('inter-400.ttf'));
  for (const ch of 'Aéñß€—–’“”…•£¥') assert.ok(inter.has(ch.codePointAt(0)), ch);
  for (const ch of 'п按中') assert.ok(!inter.has(ch.codePointAt(0)), ch);
  const mono = D.cmapCodePoints(font('jbmono-400.ttf'));
  assert.ok(mono.has('A'.codePointAt(0)));
  assert.ok(!mono.has('п'.codePointAt(0)));
});