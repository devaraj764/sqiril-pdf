// The PDF tools. The Copilot uses pdf_read, pdf_fields, pdf_marks, pdf_fill, pdf_mark, pdf_remove_marks, pdf_changes, pdf_undo and pdf_keep; the screen uses
// pdfs_list, pdf_open, pdf_version and pdf_save (what the person did by hand) and the same changes/undo/keep. Pages are counted from 1 and y from the top of
// the page, as a person sees it. Every change goes through the SDK's saveFile, so it can be undone or kept; the old file is kept in "Sqiril undo".
import fs from 'node:fs';
import path from 'node:path';
import { allowed, changes, input, resolveInside } from '../sdk/index.js';
import { addMarks, describe, diff, fill, removeMarks } from '../pdf/pdf.js';
import { readText } from '../pdf/text.js';

const PDF = /\.pdf$/i;
const SKIP = new Set(['node_modules', '.git', 'Sqiril undo', 'Deleted by Sqiril']);
const LIST_MAX = 200, WALK_MAX = 20000, DEPTH = 5, OPEN_MAX = 24 * 1024 * 1024, READ_MAX = 18_000, MARKS_MAX = 100, TURNS_SHOWN = 5, SHOWN_CHANGES = 120;
const prop = { type: 'string', description: 'The full path of the .pdf file.' };

const file = (p) => { const f = input(p, PDF, 'PDF (.pdf) file'); return { f, buf: fs.readFileSync(f) }; };
const pageNo = (n, count) => { if (n === undefined) return undefined; if (!Number.isInteger(n) || n < 1 || n > count) throw new Error(`There is no page ${n}: the PDF has ${count} page${count === 1 ? '' : 's'}.`); return n - 1; };

/** The PDFs in the allowed folders, newest first. */
function list() {
  const out = []; let seen = 0;
  const walk = (dir, depth) => {
    let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (++seen > WALK_MAX) return;
      if (e.name.startsWith('.') || SKIP.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < DEPTH) walk(full, depth + 1); } else if (e.isFile() && PDF.test(e.name)) { try { const st = fs.statSync(full); out.push({ path: full, name: e.name, modified: st.mtimeMs, size: st.size }); } catch { /* gone */ } }
    }
  };
  for (const root of allowed()) walk(root, 0);
  out.sort((x, y) => y.modified - x.modified);
  return { files: out.slice(0, LIST_MAX), more: out.length > LIST_MAX };
}

/** Marks and field values changed in a PDF, saved as one undoable change. */
async function change(p, op, source, label) {
  const { f, buf } = file(p), d = await describe(buf);
  const r = await op(buf, d);
  const notes = r.notes.length ? ` Not done: ${r.notes.join(' ')}` : '';
  if (!r.buf) return `Nothing was changed.${notes}`;
  const saved = changes.saveFile(f, r.buf, { source, label });
  return `Done in ${path.basename(f)}: ${r.done.join('; ')}.${notes} This is change ${saved.turn}: say so if the person wants it undone.`;
}

/** Marks from the tools' own words (page from 1, y from the top) to the library's (page from 0, top from the bottom). */
function toMarks(list, d) {
  if (!Array.isArray(list) || !list.length) throw new Error('Give the marks as a list, like { "type": "highlight", "find": "the words" }.');
  if (list.length > MARKS_MAX) throw new Error(`At most ${MARKS_MAX} marks in one go.`);
  return list.map((m) => {
    const page = pageNo(m.page, d.pages), o = { type: m.type, page, color: m.color, note: m.note, matchCase: m.matchCase, all: m.all, find: m.find, near: m.near, text: m.text, size: m.size, width: m.width, x: m.x, shown: m.shown };
    if (Array.isArray(m.rects)) o.rects = m.rects.map((r) => (Array.isArray(r) && r.length === 4 && page !== undefined ? [r[0], d.sizes[page].h - r[3], r[2], d.sizes[page].h - r[1]] : r)); // [x1, top, x2, bottom] from the top
    if (m.y !== undefined && page !== undefined) o.top = d.sizes[page].h - m.y;
    return o;
  });
}

const where = (m) => `page ${m.page + 1}`;
const markLine = (m, size) => `${m.id}: ${m.type} on ${where(m)}${m.text ? ` "${m.text.slice(0, 80)}"` : ''}${m.contents && m.contents !== m.text ? ` (${m.contents.slice(0, 80)})` : ''}`;

export default [
  {
    name: 'pdfs_list', readOnly: true,
    description: 'List the PDF files in the folders you allowed, newest first, as JSON: path, name, modified, size. It is what the PDF screen shows when it opens.',
    inputSchema: { type: 'object', properties: {} },
    run: async () => JSON.stringify(list()),
  },
  {
    name: 'pdf_open', readOnly: true,
    description: 'For the PDF screen: a whole PDF as JSON (its bytes in base64, page sizes, form fields and marks). It is large: the Copilot should use pdf_read and pdf_fields instead.',
    inputSchema: { type: 'object', properties: { path: prop }, required: ['path'] },
    run: async ({ path: p }) => {
      const { f, buf } = file(p), st = fs.statSync(f);
      if (buf.length > OPEN_MAX) throw new Error(`This PDF is ${(buf.length / 1048576).toFixed(0)} MB; the editor opens PDFs up to ${OPEN_MAX / 1048576} MB.`);
      const d = await describe(buf);
      return JSON.stringify({ path: f, name: path.basename(f), mtimeMs: st.mtimeMs, size: st.size, pages: d.pages, sizes: d.sizes, fields: d.fields, marks: d.marks, data: buf.toString('base64') });
    },
  },
  {
    name: 'pdf_version', readOnly: true,
    description: 'When a file last changed (and its size), as JSON. The PDF screen asks every few seconds to notice that the Copilot changed the file.',
    inputSchema: { type: 'object', properties: { path: prop }, required: ['path'] },
    run: async ({ path: p }) => { const st = fs.statSync(input(p, PDF, 'PDF (.pdf) file')); return JSON.stringify({ mtimeMs: st.mtimeMs, size: st.size }); },
  },
  {
    name: 'pdf_read', readOnly: true,
    description: 'Read the text of a PDF, page by page, one line of text per row: "[y 88] text", where y is how far down the page the line is, in points (a page is about 612 x 792). Give from and to (page numbers, from 1) to read a part. A scanned PDF has no text: its pages say so.',
    inputSchema: { type: 'object', properties: { path: prop, from: { type: 'integer', description: 'The first page to read, counting from 1 (default 1).' }, to: { type: 'integer', description: 'The last page to read (default: as many as fit).' } }, required: ['path'] },
    run: async ({ path: p, from = 1, to }) => {
      const { f, buf } = file(p), pages = await readText(buf), n = pages.length;
      const lo = Math.max(1, Number.isInteger(from) ? from : 1), hi = Math.min(n, Number.isInteger(to) ? to : n);
      const out = []; let size = 0, stopped = 0;
      for (let i = lo; i <= hi; i++) {
        const pg = pages[i - 1], rows = pg.lines.length ? pg.lines.map((l) => `[y ${Math.round(pg.h - l.y)}] ${l.text}`).join('\n') : '(no text on this page: it may be a scan or only pictures)';
        const block = `--- page ${i} of ${n} (${Math.round(pg.w)} x ${Math.round(pg.h)}) ---\n${rows}`;
        if (size + block.length > READ_MAX && out.length) { stopped = i; break; }
        out.push(block); size += block.length + 1;
      }
      return `${path.basename(f)}: ${n} page${n === 1 ? '' : 's'}\n${out.join('\n') || 'No pages in that range.'}${stopped ? `\n[cut at page ${stopped}: ask for from: ${stopped} to read on.]` : ''}`;
    },
  },
  {
    name: 'pdf_fields', readOnly: true,
    description: 'The form fields of a PDF (the boxes, ticks and drop-downs to fill in), one per line: its name, kind, page, value now, and the choices of a drop-down or option group. pdf_fill uses these names. A PDF with no form has none: use pdf_mark with text to type on it.',
    inputSchema: { type: 'object', properties: { path: prop }, required: ['path'] },
    run: async ({ path: p }) => {
      const { f, buf } = file(p), d = await describe(buf);
      if (!d.fields.length) return `${path.basename(f)} has no form fields. To write on it, use pdf_mark with type "text".`;
      return `${path.basename(f)}: ${d.fields.length} field${d.fields.length === 1 ? '' : 's'}\n` + d.fields.map((x) => `"${x.name}" (${x.type}${x.readOnly ? ', read-only' : ''}${x.page >= 0 ? `, page ${x.page + 1}` : ''}) = ${JSON.stringify(x.value)}${x.options ? ` choices: ${x.options.map((o) => JSON.stringify(o)).join(', ')}` : ''}`).join('\n');
    },
  },
  {
    name: 'pdf_marks', readOnly: true,
    description: 'The highlights, notes and typed text that Sqiril put on a PDF, one per line with its id (pdf_remove_marks uses the id). Marks that were in the PDF before are not listed.',
    inputSchema: { type: 'object', properties: { path: prop }, required: ['path'] },
    run: async ({ path: p }) => { const { f, buf } = file(p), d = await describe(buf); return d.marks.length ? `${path.basename(f)}:\n${d.marks.map((m) => markLine(m)).join('\n')}` : `${path.basename(f)} has no marks from Sqiril.`; },
  },
  {
    name: 'pdf_fill', destructive: true,
    description: 'Fill in form fields of a PDF you may edit, in place; the rest of the file stays as it is, and the change can be undone. values maps a field name from pdf_fields to its value: text for a box, true or false for a tick, one of the choices for a drop-down or option group.',
    inputSchema: { type: 'object', properties: { path: prop, values: { type: 'object', description: 'Field name → value, like { "full_name": "Deva Raju", "agree": true }.' }, label: { type: 'string', description: 'A few words on what this change does.' } }, required: ['path', 'values'] },
    run: async ({ path: p, values, label }) => {
      if (!values || typeof values !== 'object' || Array.isArray(values) || !Object.keys(values).length) throw new Error('Give values like { "full_name": "Deva Raju" }; pdf_fields lists the names.');
      return change(p, (buf) => fill(buf, values), 'copilot', label);
    },
  },
  {
    name: 'pdf_mark', destructive: true,
    description: 'Mark up a PDF you may edit, in place; the text of the PDF is not changed, and the change can be undone. marks is a list. Each is one of: { "type": "highlight", "find": "words on one line", "page": 2 (optional), "all": true (every place), "color": "yellow", "note": "a comment" }; { "type": "note", "page": 1, "x": 300, "y": 100, "text": "..." } (a sticky note; x and y are points from the left and the top); { "type": "text", "page": 1, "near": "Name:", "text": "Deva" } or with x and y, to type on the page (for a PDF with no form), with size (default 11) and color. near puts the text right after those words on the page. Pages count from 1. Typed text is Latin letters only.',
    inputSchema: {
      type: 'object',
      properties: { path: prop, marks: { type: 'array', items: { type: 'object', properties: { type: { type: 'string', enum: ['highlight', 'note', 'text'] }, page: { type: 'integer' }, find: { type: 'string' }, near: { type: 'string' }, text: { type: 'string' }, note: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, size: { type: 'number' }, width: { type: 'number' }, color: { type: 'string' }, all: { type: 'boolean' }, matchCase: { type: 'boolean' } }, required: ['type'] } }, label: { type: 'string', description: 'A few words on what this change does.' } },
      required: ['path', 'marks'],
    },
    run: async ({ path: p, marks, label }) => change(p, (buf, d) => addMarks(buf, toMarks(marks, d)), 'copilot', label),
  },
  {
    name: 'pdf_remove_marks', destructive: true,
    description: 'Remove marks that Sqiril put on a PDF (ids from pdf_marks); the change can be undone.',
    inputSchema: { type: 'object', properties: { path: prop, ids: { type: 'array', items: { type: 'string' } }, label: { type: 'string' } }, required: ['path', 'ids'] },
    run: async ({ path: p, ids, label }) => change(p, (buf) => removeMarks(buf, ids), 'copilot', label),
  },
  {
    name: 'pdf_save', destructive: true,
    description: 'For the PDF screen: save what the person did in the editor, in one change: fill (field values), marks (as pdf_mark, but pages from 1 and positions as the screen has them) and remove (ids of marks). The Copilot should use pdf_fill, pdf_mark and pdf_remove_marks.',
    inputSchema: { type: 'object', properties: { path: prop, fill: { type: 'object' }, marks: { type: 'array', items: { type: 'object' } }, remove: { type: 'array', items: { type: 'string' } }, label: { type: 'string' } }, required: ['path'] },
    run: async ({ path: p, fill: values, marks, remove, label }) => change(p, async (buf, d) => {
      let cur = buf; const done = [], notes = []; let any = false;
      for (const step of [
        remove?.length && (() => removeMarks(cur, remove)),
        values && Object.keys(values).length && (() => fill(cur, values)),
        marks?.length && (async () => addMarks(cur, toMarks(marks, d))),
      ]) { if (!step) continue; const r = await step(); done.push(...r.done); notes.push(...r.notes); if (r.buf) { cur = r.buf; any = true; } }
      return { buf: any ? cur : null, done, notes };
    }, 'you', label || 'your edits'),
  },
  {
    name: 'pdf_changes', readOnly: true,
    description: 'The Copilot\'s changes to this PDF that are neither undone nor kept yet, newest first, as JSON: for each, its id, when, what it said it did, and what changed (field values, marks added or removed).',
    inputSchema: { type: 'object', properties: { path: prop }, required: ['path'] },
    run: async ({ path: p }) => {
      const { f, buf } = file(p), now = await describe(buf), out = [];
      for (const t of changes.turns(f)) {
        if (t.source !== 'copilot' || t.kept || !t.files.some((x) => x.path === f)) continue;
        if (out.length >= TURNS_SHOWN) break;
        let before = null, created = false;
        try { const b = changes.beforeOf(f, t.id, f); if (b) before = await describe(b); else created = true; } catch { continue; }
        const d = created ? [] : diff(before, now);
        out.push({ id: t.id, at: t.at, label: t.label, files: t.files.length, created, changes: d.slice(0, SHOWN_CHANGES), more: Math.max(0, d.length - SHOWN_CHANGES) });
      }
      return JSON.stringify({ turns: out });
    },
  },
  {
    name: 'pdf_undo', destructive: true,
    description: 'Undo one of the Copilot\'s changes (an id from pdf_changes): the file goes back as it was before. It refuses if the file was changed after that, unless force is true.',
    inputSchema: { type: 'object', properties: { path: prop, change: { type: 'string', description: 'The id of the change.' }, force: { type: 'boolean' } }, required: ['path', 'change'] },
    run: async ({ path: p, change: id, force }) => { const f = resolveInside(p); const r = changes.undo(f, String(id), { force: force === true }); return `Undone: ${r.restored.map((x) => path.basename(x)).join(', ')} is back as it was.`; },
  },
  {
    name: 'pdf_keep', destructive: true,
    description: 'Accept one of the Copilot\'s changes (an id from pdf_changes): it stays, and can no longer be undone.',
    inputSchema: { type: 'object', properties: { path: prop, change: { type: 'string', description: 'The id of the change.' } }, required: ['path', 'change'] },
    run: async ({ path: p, change: id }) => { changes.keep(resolveInside(p), String(id)); return 'Kept.'; },
  },
];
