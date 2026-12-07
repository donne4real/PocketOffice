// Unit tests for the pure helpers in js/storage.js. Run with:  node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const { Util, History } = require('../js/storage.js');

test('nextSeq continues after the highest id, not the count', () => {
  // v1 bug: restoring [w2, w3] set the counter to 3 and minted a second 'w3'.
  assert.equal(Util.nextSeq(['w2', 'w3'], 'w'), 4);
  assert.equal(Util.nextSeq([], 'w'), 1);
  assert.equal(Util.nextSeq(['s10', 's2', 'x99', null], 's'), 11);
});

test('safeColor only passes #hex colors', () => {
  assert.equal(Util.safeColor('#1a3a6c', '#000'), '#1a3a6c');
  assert.equal(Util.safeColor('#fff', '#000'), '#fff');
  assert.equal(Util.safeColor('"><img src=x onerror=alert(1)>', '#000'), '#000');
  assert.equal(Util.safeColor('red;background:url(x)', '#000'), '#000');
  assert.equal(Util.safeColor(undefined, '#abc'), '#abc');
});

test('safeNum rejects non-finite input', () => {
  assert.equal(Util.safeNum('12.5', 0), 12.5);
  assert.equal(Util.safeNum('x', 7), 7);
  assert.equal(Util.safeNum(Infinity, 7), 7);
});

test('History undo/redo round trip', () => {
  let doc = 'a';
  const key = 't1';
  History.reset(key);
  History.registerCurrentSnapshot(key, () => doc, (s) => { doc = s; });
  History.snapshot(key, doc, (s) => { doc = s; });
  doc = 'ab';
  assert.equal(History.undo(key), true);
  assert.equal(doc, 'a');
  assert.equal(History.redo(key), true);
  assert.equal(doc, 'ab');
});

test('History redo works for an empty-string document', () => {
  let doc = '';
  const key = 't2';
  History.reset(key);
  History.registerCurrentSnapshot(key, () => doc, (s) => { doc = s; });
  History.snapshot(key, doc, (s) => { doc = s; });
  doc = 'x';
  History.undo(key);
  assert.equal(doc, '');
  assert.equal(History.can(key).redo, true);
});

test('History drops the oldest string snapshots past the memory budget', () => {
  const key = 't3';
  History.reset(key);
  const big = 'x'.repeat(10e6);   // 10M chars each; budget is 25M
  for (let i = 0; i < 5; i++) History.snapshot(key, big + i, () => {});
  let n = 0;
  while (History.undo(key)) n++;
  assert.ok(n >= 1 && n <= 2, `expected 1-2 entries kept, got ${n}`);
});

// Writer's entries are { html, caret }: counted by their text, or they would
// take no room at all and the budget would never trim them.
test('History counts an entry by its text, whatever else it holds', () => {
  const key = 't4';
  History.reset(key);
  const big = 'x'.repeat(10e6);
  for (let i = 0; i < 5; i++) History.snapshot(key, { html: big + i, caret: [0, 0] }, () => {});
  let n = 0;
  while (History.undo(key)) n++;
  assert.ok(n >= 1 && n <= 2, `expected 1-2 entries kept, got ${n}`);
});

// --- text file encodings ---
const bytes = (...a) => Uint8Array.from(a);

test('sniffEncoding: byte-order marks, and UTF-8 otherwise', () => {
  assert.equal(Util.sniffEncoding(bytes(0xEF, 0xBB, 0xBF, 0x61)), 'utf-8-bom');
  assert.equal(Util.sniffEncoding(bytes(0xFF, 0xFE, 0x61, 0x00)), 'utf-16le');
  assert.equal(Util.sniffEncoding(bytes(0xFE, 0xFF, 0x00, 0x61)), 'utf-16be');
  assert.equal(Util.sniffEncoding(bytes(0x61, 0x62)), 'utf-8');
});

test('decodeText: UTF-8, and a file that is not UTF-8 is Windows-1252', () => {
  assert.deepEqual(Util.decodeText(bytes(0x63, 0x61, 0x66, 0xC3, 0xA9)), { text: 'café', encoding: 'utf-8' });
  assert.deepEqual(Util.decodeText(bytes(0x63, 0x61, 0x66, 0xE9)), { text: 'café', encoding: 'windows-1252' });
  assert.deepEqual(Util.decodeText(bytes(0xEF, 0xBB, 0xBF, 0x61)), { text: 'a', encoding: 'utf-8-bom' });
  assert.deepEqual(Util.decodeText(bytes(0xFF, 0xFE, 0xE9, 0x00)), { text: 'é', encoding: 'utf-16le' });
  assert.deepEqual(Util.decodeText(bytes(0xFE, 0xFF, 0x00, 0xE9)), { text: 'é', encoding: 'utf-16be' });
});

test('encodeText writes a text back in each encoding it can be read from', () => {
  assert.deepEqual([...Util.encodeText('café', 'windows-1252')], [0x63, 0x61, 0x66, 0xE9]);
  assert.deepEqual([...Util.encodeText('café', 'utf-8')], [0x63, 0x61, 0x66, 0xC3, 0xA9]);
  assert.deepEqual([...Util.encodeText('a', 'utf-8-bom')], [0xEF, 0xBB, 0xBF, 0x61]);
  assert.deepEqual([...Util.encodeText('é', 'utf-16le')], [0xFF, 0xFE, 0xE9, 0x00]);
  assert.deepEqual([...Util.encodeText('é', 'utf-16be')], [0xFE, 0xFF, 0x00, 0xE9]);
  const text = 'Grüße — “quotes” €100';
  for (const encoding of ['utf-8', 'utf-8-bom', 'utf-16le', 'utf-16be', 'windows-1252']) {
    assert.deepEqual(Util.decodeText(Util.encodeText(text, encoding)), { text, encoding: encoding === 'utf-8' ? 'utf-8' : encoding }, encoding);
  }
});

test('encodeForSave keeps the encoding while the text fits in it, and falls back to UTF-8 when it does not', () => {
  const same = Util.encodeForSave('café', 'windows-1252');
  assert.deepEqual([...same.bytes], [0x63, 0x61, 0x66, 0xE9]);
  assert.deepEqual({ encoding: same.encoding, changed: same.changed }, { encoding: 'windows-1252', changed: false });
  // Written as Windows-1252, the emoji would turn into '?' (two: one per
  // half of the surrogate pair).
  assert.equal(new TextDecoder('windows-1252').decode(Util.encodeText('café 🙂', 'windows-1252')), 'café ??');
  const changed = Util.encodeForSave('café 🙂', 'windows-1252');
  assert.deepEqual({ encoding: changed.encoding, changed: changed.changed }, { encoding: 'utf-8', changed: true });
  assert.equal(new TextDecoder().decode(changed.bytes), 'café 🙂');
  assert.deepEqual({ encoding: Util.encodeForSave('café', 'utf-16le').encoding, changed: Util.encodeForSave('café', 'utf-16le').changed }, { encoding: 'utf-16le', changed: false });
});

test('encodingName names an encoding the way a message would', () => {
  assert.equal(Util.encodingName('windows-1252'), 'Windows-1252');
  assert.equal(Util.encodingName('utf-16le'), 'UTF-16');
  assert.equal(Util.encodingName('utf-8'), 'UTF-8');
  assert.equal(Util.encodingName(null), 'UTF-8');
});
