import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-pages-')));
process.env.SQIRIL_APP_FOLDERS = root;
const { PDFDocument, StandardFonts } = await import('pdf-lib');
const tools = Object.fromEntries((await import('../src/tools/pdf.js')).default.map((t) => [t.name, t]));
const { pagesOf } = await import('../src/pdf/pages.js');
const { readText } = await import('../src/pdf/text.js');
after(() => fs.rmSync(root, { recursive: true, force: true }));
const run = (n, a) => tools[n].run(a);
const file = (n) => path.join(root, n);
async function make(n, words) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  for (const w of words) doc.addPage([612, 792]).drawText(w, { x: 72, y: 700, size: 18, font });
  fs.writeFileSync(file(n), await doc.save()); return file(n);
}
const words = async (f) => (await readText(fs.readFileSync(f))).map((p) => p.lines.map((l) => l.text).join(' '));

test('page lists', () => {
  assert.deepEqual(pagesOf('1-3, 5', 6), [0, 1, 2, 4]); assert.deepEqual(pagesOf('4-', 6), [3, 4, 5]); assert.deepEqual(pagesOf(2, 3), [1]); assert.deepEqual(pagesOf('all', 3), [0, 1, 2]);
  assert.throws(() => pagesOf('7', 6), /not all in the PDF/); assert.throws(() => pagesOf('x', 6), /not a page/); assert.throws(() => pagesOf('3-2', 6), /not all/);
});
test('rotate, move, delete and blank change the pages and keep the content', async () => {
  const f = await make('a.pdf', ['one', 'two', 'three', 'four']);
  assert.match(await run('pdf_pages', { path: f, ops: [{ op: 'rotate', pages: '2-3', degrees: 90 }] }), /turned 2 pages 90 degrees clockwise/);
  assert.match(await run('pdf_info', { path: f }), /turned 90/);
  await run('pdf_pages', { path: f, ops: [{ op: 'move', page: 4, to: 1 }, { op: 'delete', pages: 3 }] });
  assert.deepEqual(await words(f), ['four', 'one', 'three']);
  await run('pdf_pages', { path: f, ops: [{ op: 'blank', after: 1, size: 'a4' }] }); assert.deepEqual(await words(f), ['four', '', 'one', 'three']);
  const bad = await run('pdf_pages', { path: f, ops: [{ op: 'delete', pages: 'all' }, { op: 'rotate', pages: 1, degrees: 45 }, { op: 'move', page: 9, to: 1 }, { op: 'wobble' }] });
  assert.match(bad, /Nothing was changed/); assert.match(bad, /keeps at least one/); assert.match(bad, /90, 180 or 270/); assert.match(bad, /page numbers from 1 to 4/); assert.match(bad, /Unknown page change/);
  assert.equal((await words(f)).length, 4);
});
test('insert pages of another pdf, extract and merge', async () => {
  const a = await make('b.pdf', ['A1', 'A2']), c = await make('c.pdf', ['C1', 'C2', 'C3']);
  await run('pdf_pages', { path: a, ops: [{ op: 'insert', after: 1, from: c, pages: '2-3' }] }); assert.deepEqual(await words(a), ['A1', 'C2', 'C3', 'A2']);
  assert.match(await run('pdf_extract', { path: a, pages: '2-3', to: file('ex.pdf') }), /ex\.pdf \(2 pages\)/); assert.deepEqual(await words(file('ex.pdf')), ['C2', 'C3']);
  await assert.rejects(() => run('pdf_extract', { path: a, pages: '1', to: file('ex.pdf') }), /already exists/);
  assert.match(await run('pdf_merge', { paths: [c, file('ex.pdf')], to: file('m.pdf') }), /2 PDFs, 5 pages/); assert.deepEqual(await words(file('m.pdf')), ['C1', 'C2', 'C3', 'C2', 'C3']);
  await assert.rejects(() => run('pdf_merge', { paths: [c], to: file('m2.pdf') }), /at least two/);
  await assert.rejects(() => run('pdf_pages', { path: a, ops: [{ op: 'insert', after: 0, from: '/etc/hostname' }] }).then((r) => { if (/Not done/.test(r)) throw new Error(r); }), /./);
});
test('properties and finding text', async () => {
  const f = await make('d.pdf', ['Hello world', 'Another Hello']);
  assert.match(await run('pdf_set_info', { path: f, title: 'My title', author: 'Deva', keywords: 'a, b' }), /title set; author set; keywords set/);
  const info = await run('pdf_info', { path: f }); assert.match(info, /title: My title/); assert.match(info, /author: Deva/); assert.match(info, /keywords: a b|keywords: a, b/);
  assert.match(await run('pdf_set_info', { path: f }), /Give title/);
  const hit = await run('pdf_find', { path: f, text: 'hello' }); assert.match(hit, /2 places/); assert.match(hit, /page 1, y \d+/); assert.match(hit, /page 2/);
  assert.match(await run('pdf_find', { path: f, text: 'hello', matchCase: true }), /is not in the text/); assert.match(await run('pdf_find', { path: f, text: 'Another', matchCase: true }), /1 place/); assert.match(await run('pdf_find', { path: f, text: 'hello', page: 2 }), /1 place/); assert.match(await run('pdf_find', { path: f, text: 'nothing here' }), /is not in the text/);
});
test('page changes show in the Copilot changes', async () => {
  const f = await make('e.pdf', ['x', 'y', 'z']); await run('pdf_pages', { path: f, ops: [{ op: 'delete', pages: 2 }, { op: 'rotate', pages: 1, degrees: 180 }] });
  const turns = JSON.parse(await run('pdf_changes', { path: f })).turns; assert.equal(turns.length, 1); assert.ok(turns[0].changes.some((c) => c.kind === 'pages' && /3 → 2|Pages: 3/.test(c.summary)));
});
