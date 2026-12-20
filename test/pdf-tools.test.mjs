import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-')));
process.env.SQIRIL_APP_FOLDERS = root;
const { PDFDocument, StandardFonts } = await import('pdf-lib');
const tools = Object.fromEntries((await import('../src/tools/pdf.js')).default.map((t) => [t.name, t]));
const app = JSON.parse(fs.readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const run = (name, args) => tools[name].run(args);
const json = async (name, args) => JSON.parse(await run(name, args));
const file = (n) => path.join(root, n);
/** A two-page PDF with a form on page 1 and text on both; `plain` has no form. */
async function makePdf(n, { plain = false } = {}) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([612, 792]); p1.drawText('Quarterly report', { x: 72, y: 700, size: 24, font }); p1.drawText('Revenue grew 12% in the third quarter.', { x: 72, y: 660, size: 12, font });
  p1.drawText('Name:', { x: 72, y: 620, size: 12, font });
  if (!plain) {
    const form = doc.getForm();
    form.createTextField('full_name').addToPage(p1, { x: 130, y: 612, width: 200, height: 22 });
    form.createCheckBox('agree').addToPage(p1, { x: 72, y: 560, width: 16, height: 16 });
    const dd = form.createDropdown('team'); dd.addOptions(['Sales', 'Support']); dd.addToPage(p1, { x: 72, y: 520, width: 150, height: 22 });
  }
  doc.addPage([612, 792]).drawText('Second page: totals', { x: 72, y: 700, size: 14, font });
  fs.writeFileSync(file(n), await doc.save()); return file(n);
}

test('app.json lists exactly the tools the program offers, with the right changes flag, and names a screen', () => {
  const offered = new Map(Object.values(tools).map((t) => [t.name, t]));
  assert.deepEqual([...offered.keys()].sort(), app.tools.map((t) => t.name).sort());
  for (const t of app.tools) assert.equal(t.changes, !offered.get(t.name).readOnly, t.name);
  assert.deepEqual(app.screen, { dir: 'ui', entry: 'index.html', opens: ['.pdf'] }); assert.equal(app.folders, true);
});

test('pdfs_list finds PDFs in the allowed folders, newest first, and skips hidden and Sqiril folders', async () => {
  const a = await makePdf('old.pdf'), b = await makePdf('new.pdf'); const t = Date.now() / 1000; fs.utimesSync(a, t - 1000, t - 1000); fs.utimesSync(b, t, t);
  for (const bad of ['.hidden.pdf', 'Sqiril undo/x.pdf', 'node_modules/z.pdf']) { fs.mkdirSync(path.dirname(file(bad)), { recursive: true }); fs.writeFileSync(file(bad), fs.readFileSync(a)); }
  fs.writeFileSync(file('notes.txt'), 'x');
  assert.deepEqual((await json('pdfs_list', {})).files.map((f) => f.name), ['new.pdf', 'old.pdf']);
});

test('pdf_read gives the text of each page with how far down each line is', async () => {
  const f = await makePdf('read.pdf');
  const r = await run('pdf_read', { path: f });
  assert.match(r, /read\.pdf: 2 pages/); assert.match(r, /--- page 1 of 2 \(612 x 792\) ---/);
  assert.match(r, /\[y 92\] Quarterly report/); assert.match(r, /\[y 132\] Revenue grew 12% in the third quarter\./); assert.match(r, /--- page 2 of 2/); assert.match(r, /Second page: totals/);
  assert.match(await run('pdf_read', { path: f, from: 2, to: 2 }), /^read\.pdf: 2 pages\n--- page 2/);
  await assert.rejects(run('pdf_open', { path: path.join(os.tmpdir(), 'nope.pdf') }), /./, 'a path outside the allowed folders is refused');
});

test('pdf_fields lists the form, and pdf_fill fills it in place as one undoable change', async () => {
  const f = await makePdf('form.pdf'); const before = fs.readFileSync(f);
  const list = await run('pdf_fields', { path: f });
  assert.match(list, /3 fields/); assert.match(list, /"full_name" \(text, page 1\) = ""/); assert.match(list, /"team" \(dropdown, page 1\) = "" choices: "Sales", "Support"/);
  const r = await run('pdf_fill', { path: f, values: { full_name: 'Deva Raju', agree: true, team: 'support', nope: 'x' }, label: 'fill the form' });
  assert.match(r, /full_name = "Deva Raju"; agree ticked; team = "Support"/); assert.match(r, /There is no field called "nope"/); assert.match(r, /change \S+/);
  assert.match(await run('pdf_fields', { path: f }), /"full_name" \(text, page 1\) = "Deva Raju"/);
  const c = await json('pdf_changes', { path: f }); assert.equal(c.turns.length, 1); assert.equal(c.turns[0].label, 'fill the form');
  assert.deepEqual(c.turns[0].changes.map((x) => x.summary), ['full_name: empty → Deva Raju', 'agree: not ticked → ticked', 'team: empty → Support']);
  await run('pdf_undo', { path: f, change: c.turns[0].id });
  assert.deepEqual(fs.readFileSync(f), before, 'undo puts back the very same bytes');
  await assert.rejects(run('pdf_fill', { path: f, values: {} }), /Give values/);
  assert.match(await run('pdf_fill', { path: f, values: { team: 'Marketing' } }), /Nothing was changed\. Not done: "team" has no choice "Marketing": choose one of "Sales", "Support"/);
});

test('pdf_mark highlights words, types next to a label and adds a note; pdf_remove_marks takes them off', async () => {
  const f = await makePdf('mark.pdf', { plain: true });
  const r = await run('pdf_mark', { path: f, marks: [{ type: 'highlight', find: '12% in the', color: 'green', note: 'check' }, { type: 'text', page: 1, near: 'Name:', text: 'Deva Raju' }, { type: 'note', page: 2, x: 300, y: 100, text: 'Verify totals' }, { type: 'highlight', find: 'zzz' }] });
  assert.match(r, /highlighted "12% in the" on page 1; text "Deva Raju" on page 1; note on page 2/); assert.match(r, /Could not find "zzz"/);
  const marks = await run('pdf_marks', { path: f });
  assert.match(marks, /highlight on page 1 "12% in the" \(check\)/); assert.match(marks, /text on page 1 "Deva Raju"/); assert.match(marks, /note on page 2 \(Verify totals\)/);
  const ids = [...marks.matchAll(/(sq-[0-9a-f]{8}):/g)].map((m) => m[1]); assert.equal(ids.length, 3);
  assert.match(await run('pdf_read', { path: f }), /Quarterly report/, 'the text that was in the PDF is still there');
  const c = await json('pdf_changes', { path: f }); assert.deepEqual(c.turns[0].changes.map((x) => [x.op, x.type, x.page]), [['added', 'highlight', 0], ['added', 'text', 0], ['added', 'note', 1]]);
  assert.match(await run('pdf_remove_marks', { path: f, ids: [ids[0]] }), /removed 1 mark/);
  assert.equal((await run('pdf_marks', { path: f })).split('\n').length, 3);
  await assert.rejects(run('pdf_mark', { path: f, marks: [] }), /Give the marks as a list/);
  await assert.rejects(run('pdf_mark', { path: f, marks: [{ type: 'note', page: 9, x: 1, y: 1, text: 'x' }] }), /There is no page 9: the PDF has 2 pages\./);
});

test('what the person does in the screen is saved by pdf_save as one change of theirs, not shown as the Copilot\'s', async () => {
  const f = await makePdf('screen.pdf');
  assert.match(await run('pdf_save', { path: f, fill: { full_name: 'Me' }, marks: [{ type: 'highlight', page: 1, rects: [[72, 100, 200, 120]], shown: 'a line' }] }), /full_name = "Me"; highlighted "a line" on page 1/);
  assert.deepEqual((await json('pdf_changes', { path: f })).turns, [], 'changes of the person are not listed for Keep or Undo');
  const o = await json('pdf_open', { path: f });
  assert.equal(o.pages, 2); assert.deepEqual(o.sizes[0], { w: 612, h: 792 }); assert.equal(o.fields.find((x) => x.name === 'full_name').value, 'Me');
  assert.equal(o.marks.length, 1); assert.deepEqual(o.marks[0].rect.map(Math.round), [72, 672, 200, 692], 'a mark placed from the top lands at the right height');
  assert.equal(Buffer.from(o.data, 'base64').subarray(0, 5).toString(), '%PDF-');
  const v = await json('pdf_version', { path: f }); assert.equal(v.size, fs.statSync(f).size);
});

test('a PDF that is locked, damaged or not a PDF gets a plain sentence', async () => {
  fs.writeFileSync(file('bad.pdf'), 'this is not a pdf');
  await assert.rejects(run('pdf_fields', { path: file('bad.pdf') }), /could not be read/);
  await assert.rejects(run('pdf_read', { path: file('bad.pdf') }), /could not be read/);
  fs.writeFileSync(file('plain.txt'), 'x');
  await assert.rejects(run('pdf_fields', { path: file('plain.txt') }), /PDF/);
});
