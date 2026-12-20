import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { addMarks, colorOf, describe, fill } from '../src/pdf/pdf.js';
import { findIn, readText } from '../src/pdf/text.js';

async function pdf() {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), p = doc.addPage([612, 792]);
  p.drawText('Pay Alice 12% now', { x: 72, y: 700, size: 12, font }); p.drawText('Pay Bob', { x: 72, y: 680, size: 12, font });
  p.drawText('Left', { x: 72, y: 600, size: 12, font }); p.drawText('Right', { x: 300, y: 600, size: 12, font });
  return Buffer.from(await doc.save());
}

test('lines are read top to bottom and pieces on one line are joined with a space where there is a gap', async () => {
  const [page] = await readText(await pdf());
  assert.deepEqual(page.lines.map((l) => l.text), ['Pay Alice 12% now', 'Pay Bob', 'Left Right']);
  assert.deepEqual([page.w, page.h], [612, 792]);
});

test('a phrase is found on one line, any case, once or everywhere, and its box lies inside that line', async () => {
  const pages = await readText(await pdf());
  const one = findIn(pages, 'PAY');
  assert.equal(one.length, 1); assert.equal(one[0].text, 'Pay');
  assert.equal(findIn(pages, 'pay', { all: true }).length, 2);
  assert.equal(findIn(pages, 'pay', { all: true, matchCase: true }).length, 0);
  const [hit] = findIn(pages, 'Alice');
  assert.ok(hit.rect[0] > 72 && hit.rect[2] < 150 && hit.rect[1] > 690 && hit.rect[3] < 716, JSON.stringify(hit.rect));
  assert.deepEqual(findIn(pages, 'nothing here'), []); assert.deepEqual(findIn(pages, '  '), []);
});

test('colours: names, hex and numbers; anything else is a plain sentence', () => {
  assert.deepEqual(colorOf('green'), [0.45, 0.9, 0.45]); assert.deepEqual(colorOf('#ff0000'), [1, 0, 0]); assert.deepEqual(colorOf(undefined), [1, 0.92, 0.2]);
  assert.throws(() => colorOf('mauve'), /not a colour I know/); assert.throws(() => colorOf([2, 0, 0]), /not a colour/);
});

test('marks go where asked: a highlight over each match, a note, text after a label; marks that cannot be placed say why', async () => {
  const buf = await pdf();
  const r = await addMarks(buf, [{ type: 'highlight', find: 'pay', all: true }, { type: 'text', near: 'Left', text: 'here' }, { type: 'highlight', find: 'Alice', page: 5 }, { type: 'text', text: 'nowhere' }, { type: 'sticker' }]);
  assert.equal(r.done.length, 3); assert.equal(r.ids.length, 3);
  assert.match(r.notes.join('|'), /There is no page 6/); assert.match(r.notes.join('|'), /needs a page and a place/); assert.match(r.notes.join('|'), /not a kind of mark/);
  const d = await describe(r.buf);
  assert.deepEqual(d.marks.map((m) => m.type).sort(), ['highlight', 'highlight', 'text']);
  const t = d.marks.find((m) => m.type === 'text'); assert.ok(t.rect[0] > 72 && t.rect[0] < 110, `the text starts just after "Left": ${t.rect}`);
});

test('filling a field that is not there, or a locked PDF, changes nothing and says so', async () => {
  const r = await fill(await pdf(), { nothing: 'x' });
  assert.equal(r.buf, null); assert.deepEqual(r.notes, ['There is no field called "nothing".']);
  await assert.rejects(describe(Buffer.from('%PDF-1.4 not really')), /could not be read/);
});
