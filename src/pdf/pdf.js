// Reading and changing a PDF with pdf-lib: its form fields, and the marks Sqiril puts on a page (highlights, notes, typed text). Nothing else in the
// file is rewritten: the page content, fonts and pictures stay as they were. Pages are 0-based here (the tools count from 1); positions are PDF points
// with the origin at the bottom left, as in the file (the tools say y from the top, and convert).
import crypto from 'node:crypto';
import {
  PDFArray, PDFBool, PDFCheckBox, PDFDict, PDFDocument, PDFDropdown, PDFHexString, PDFName, PDFOptionList, PDFRadioGroup, PDFSignature, PDFString, PDFTextField, StandardFonts,
} from 'pdf-lib';
import { findIn, readText } from './text.js';

export const COLORS = { yellow: [1, 0.92, 0.2], green: [0.45, 0.9, 0.45], pink: [1, 0.6, 0.8], blue: [0.55, 0.78, 1], orange: [1, 0.72, 0.3], red: [0.9, 0.2, 0.2], black: [0, 0, 0] };
const ID = /^sq-[0-9a-f]{8}$/;
const MARK_TYPES = { Highlight: 'highlight', Text: 'note', FreeText: 'text' };
const name = (s) => PDFName.of(s);

/** A PDF opened for changing, or a plain sentence. */
export async function open(buf) {
  try { const doc = await PDFDocument.load(buf, { updateMetadata: false }); doc.getPageCount(); return doc; } // a damaged file can load and fail on first use
  catch (e) { throw new Error(/encrypt/i.test(String(e?.message)) ? 'This PDF is protected with a password or a lock, so it cannot be changed.' : `This PDF could not be read (${String(e?.message || e).slice(0, 120)}).`); }
}

/** "yellow", "#ffcc00" or [r, g, b] as three numbers from 0 to 1; undefined when it is none of those. */
export function colorOf(c, fallback = COLORS.yellow) {
  if (c === undefined || c === null || c === '') return fallback;
  if (typeof c === 'string' && COLORS[c.toLowerCase()]) return COLORS[c.toLowerCase()];
  const m = typeof c === 'string' && /^#?([0-9a-f]{6})$/i.exec(c.trim());
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
  if (Array.isArray(c) && c.length === 3 && c.every((n) => typeof n === 'number' && n >= 0 && n <= 1)) return c;
  throw new Error(`"${c}" is not a colour I know: use ${Object.keys(COLORS).join(', ')} or a hex colour like #ffcc00.`);
}

const text = (v) => { try { return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : ''; } catch { return ''; } };
const annotsOf = (page) => { const a = page.node.Annots(); return a instanceof PDFArray ? a : null; };

/** The marks Sqiril made: [{ id, type, page, text, contents, rect, parts }] (a highlight over two lines is one mark). */
function marksOf(doc) {
  const byId = new Map();
  doc.getPages().forEach((page, pi) => {
    const arr = annotsOf(page); if (!arr) return;
    for (let i = 0; i < arr.size(); i++) {
      const d = arr.lookup(i, PDFDict); if (!(d instanceof PDFDict)) continue;
      const sub = d.lookup(name('Subtype'))?.toString().slice(1), nm = text(d.lookup(name('NM')));
      if (!MARK_TYPES[sub] || !/^sq-[0-9a-f]{8}(\.\d+)?$/.test(nm)) continue;
      const id = nm.split('.')[0]; let m = byId.get(id);
      const rect = d.lookup(name('Rect'), PDFArray)?.asArray().map((n) => Number(n.toString())) ?? [];
      if (!m) { m = { id, type: MARK_TYPES[sub], page: pi, text: text(d.lookup(name('SqText'))), contents: text(d.lookup(name('Contents'))), rect, parts: 0 }; byId.set(id, m); }
      m.parts++;
    }
  });
  return [...byId.values()];
}

const KIND = (f) => (f instanceof PDFTextField ? 'text' : f instanceof PDFCheckBox ? 'checkbox' : f instanceof PDFRadioGroup ? 'radio' : f instanceof PDFDropdown ? 'dropdown' : f instanceof PDFOptionList ? 'list' : f instanceof PDFSignature ? 'signature' : 'button');
function valueOf(f) {
  try {
    if (f instanceof PDFTextField) return f.getText() ?? '';
    if (f instanceof PDFCheckBox) return f.isChecked();
    if (f instanceof PDFRadioGroup) return f.getSelected() ?? '';
    if (f instanceof PDFDropdown || f instanceof PDFOptionList) { const s = f.getSelected(); return f instanceof PDFDropdown ? (s[0] ?? '') : s; }
  } catch { /* an odd field: shown as empty */ }
  return '';
}

/** The form fields: [{ name, type, value, options?, readOnly, page, rect }]. */
function fieldsOf(doc) {
  const where = new Map();
  doc.getPages().forEach((p, pi) => { const arr = annotsOf(p); if (arr) for (let i = 0; i < arr.size(); i++) { const r = arr.get(i); if (r) where.set(r.toString(), pi); } });
  let form; try { form = doc.getForm(); } catch { return []; }
  return form.getFields().map((f) => {
    const type = KIND(f), w = f.acroField.getWidgets()[0];
    let page = -1, rect = null;
    if (w) { try { page = where.get(doc.context.getObjectRef(w.dict)?.toString()) ?? -1; const r = w.getRectangle(); rect = [r.x, r.y, r.x + r.width, r.y + r.height]; } catch { /* no place */ } }
    let options; try { if (f instanceof PDFRadioGroup || f instanceof PDFDropdown || f instanceof PDFOptionList) options = f.getOptions(); } catch { /* none */ }
    return { name: f.getName(), type, value: valueOf(f), ...(options ? { options } : {}), readOnly: f.isReadOnly(), page, rect };
  });
}

/** What a PDF holds that matters here: page count, form fields and Sqiril's marks. */
export async function describe(buf) {
  const doc = await open(buf);
  return { pages: doc.getPageCount(), sizes: doc.getPages().map((p) => { const { width, height } = p.getSize(); return { w: Math.round(width * 100) / 100, h: Math.round(height * 100) / 100 }; }), fields: fieldsOf(doc), marks: marksOf(doc), rotations: doc.getPages().map((p) => p.getRotation().angle) };
}

const save = async (doc) => { try { return Buffer.from(await doc.save()); } catch (e) { throw new Error(`The PDF could not be saved with that (${String(e?.message || e).slice(0, 140)}). A character the form's font does not have is the usual cause.`); } };
const truthy = (v) => v === true || /^(true|yes|y|on|1|x|checked)$/i.test(String(v).trim());

/** Fill form fields: values is { fieldName: value }. Returns { buf, done, notes } (buf is null when nothing changed). */
export async function fill(buf, values) {
  const doc = await open(buf), form = doc.getForm(), done = [], notes = [];
  for (const [fname, raw] of Object.entries(values || {})) {
    let f; try { f = form.getField(fname); } catch { notes.push(`There is no field called "${fname}".`); continue; }
    if (f.isReadOnly()) { notes.push(`"${fname}" is read-only.`); continue; }
    try {
      if (f instanceof PDFTextField) { f.setText(String(raw ?? '')); done.push(`${fname} = "${String(raw ?? '')}"`); }
      else if (f instanceof PDFCheckBox) { if (truthy(raw)) f.check(); else f.uncheck(); done.push(`${fname} ${truthy(raw) ? 'ticked' : 'cleared'}`); }
      else if (f instanceof PDFRadioGroup || f instanceof PDFDropdown) {
        const o = f.getOptions(), pick = o.find((x) => x === String(raw)) ?? o.find((x) => x.toLowerCase() === String(raw).toLowerCase());
        if (pick === undefined) { notes.push(`"${fname}" has no choice "${raw}": choose one of ${o.map((x) => `"${x}"`).join(', ')}.`); continue; }
        f.select(pick); done.push(`${fname} = "${pick}"`);
      } else if (f instanceof PDFOptionList) {
        const want = [].concat(raw).map(String), o = f.getOptions(), bad = want.filter((x) => !o.includes(x));
        if (bad.length) { notes.push(`"${fname}" has no choice ${bad.map((x) => `"${x}"`).join(', ')}: choose from ${o.map((x) => `"${x}"`).join(', ')}.`); continue; }
        f.select(want); done.push(`${fname} = ${want.map((x) => `"${x}"`).join(', ')}`);
      } else notes.push(`"${fname}" is a ${KIND(f)} field, which cannot be filled in here.`);
    } catch (e) { notes.push(`"${fname}" could not be filled: ${String(e?.message || e).slice(0, 120)}`); }
  }
  return { buf: done.length ? await save(doc) : null, done, notes };
}

// ---- marks

const num = (n) => Number(n.toFixed(3));
const id8 = () => `sq-${crypto.randomBytes(4).toString('hex')}`;
/** Text the standard Helvetica font can show: Latin-1; anything else becomes "?" (said in the note). */
function latin(s) { let bad = false; const out = [...String(s)].map((c) => { const n = c.codePointAt(0); if ((n >= 32 && n <= 126) || (n >= 160 && n <= 255) || c === '\n') return c; bad = true; return c === '\t' ? ' ' : '?'; }).join(''); return { out, bad }; }
const esc = (s) => s.replace(/[\\()]/g, (c) => `\\${c}`);

function addAnnot(doc, page, dict, apDict, apContent, bbox, extra = {}) {
  const ctx = doc.context;
  const ap = ctx.register(ctx.stream(apContent, { Type: 'XObject', Subtype: 'Form', BBox: bbox, ...apDict }));
  const ref = ctx.register(ctx.obj({ Type: 'Annot', ...dict, F: extra.flags ?? 4, T: PDFString.of('Sqiril'), M: PDFString.fromDate(new Date()), AP: ctx.obj({ N: ap }) }));
  page.node.addAnnot(ref);
}

function highlight(doc, page, rect, color, id, k, shown, note) {
  const ctx = doc.context, [x1, y1, x2, y2] = rect.map(num);
  const gs = ctx.obj({ Type: 'ExtGState', BM: 'Multiply', ca: 1, CA: 1 });
  addAnnot(doc, page, {
    Subtype: 'Highlight', Rect: [x1, y1, x2, y2], QuadPoints: [x1, y2, x2, y2, x1, y1, x2, y1], C: color.map(num), NM: PDFString.of(`${id}.${k}`),
    Contents: PDFHexString.fromText(note || ''), SqText: PDFHexString.fromText(shown || ''),
  }, { Resources: ctx.obj({ ExtGState: ctx.obj({ GS: gs }) }) }, `/GS gs ${color.map(num).join(' ')} rg ${x1} ${y1} ${num(x2 - x1)} ${num(y2 - y1)} re f`, [x1, y1, x2, y2]);
}

function stickyNote(doc, page, x, y, contents, id) {
  addAnnot(doc, page, { Subtype: 'Text', Name: 'Comment', Rect: [num(x), num(y), num(x + 18), num(y + 18)], C: [1, 0.9, 0.2], NM: PDFString.of(`${id}.0`), Contents: PDFHexString.fromText(contents) }, {},
    '1 0.9 0.2 rg 0 0 18 18 re f 0.5 0.4 0 RG 0.6 w 0.3 0.3 17.4 17.4 re S 0.4 0.3 0 RG 4 13 m 14 13 l S 4 9 m 14 9 l S 4 5 m 10 5 l S', [0, 0, 18, 18], { flags: 28 });
}

async function typedText(doc, page, left, top, shown, size, color, id, width) {
  const ctx = doc.context, font = await doc.embedFont(StandardFonts.Helvetica), { out } = latin(shown);
  let lines = out.split('\n');
  if (width) { // wrap at the given width
    const wrapped = [];
    for (const ln of lines) { let cur = ''; for (const w of ln.split(' ')) { const t = cur ? `${cur} ${w}` : w; if (cur && font.widthOfTextAtSize(t, size) > width - 4) { wrapped.push(cur); cur = w; } else cur = t; } wrapped.push(cur); }
    lines = wrapped;
  }
  const w = width || Math.max(...lines.map((l) => font.widthOfTextAtSize(l, size))) + 4, lead = size * 1.2, h = lines.length * lead + 2;
  const body = `BT /F1 ${num(size)} Tf ${color.map(num).join(' ')} rg 2 ${num(h - size - 1)} Td ${num(lead)} TL ${lines.map((l) => `(${esc(l)}) Tj`).join(' T* ')} ET`;
  const bottom = top - h;
  addAnnot(doc, page, {
    Subtype: 'FreeText', Rect: [num(left), num(bottom), num(left + w), num(top)], NM: PDFString.of(`${id}.0`), Contents: PDFHexString.fromText(shown), SqText: PDFHexString.fromText(shown),
    DA: PDFString.of(`/Helv ${num(size)} Tf ${color.map(num).join(' ')} rg`),
  }, { Resources: ctx.obj({ Font: ctx.obj({ F1: font.ref }) }) }, body, [0, 0, num(w), num(h)]);
}

/** Add marks. Each is { type: 'highlight' | 'note' | 'text', page (0-based), ... }; see the tools for the fields. Returns { buf, done, notes, ids }. */
export async function addMarks(buf, marks) {
  const doc = await open(buf), pages = doc.getPages(), done = [], notes = [], ids = [];
  let layout = null; const lines = async () => (layout ??= await readText(buf));
  for (const m of marks) {
    try {
      const color = colorOf(m.color, m.type === 'text' ? COLORS.black : COLORS.yellow);
      const at = m.page; if (at !== undefined && !(Number.isInteger(at) && at >= 0 && at < pages.length)) { notes.push(`There is no page ${at + 1}: the PDF has ${pages.length}.`); continue; }
      if (m.type === 'highlight') {
        let rects = Array.isArray(m.rects) ? m.rects.filter((r) => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite)) : [], page = at, shown = m.shown ?? '';
        if (!rects.length) {
          if (!m.find) { notes.push('A highlight needs find (the words to highlight) or rects.'); continue; }
          const hits = findIn(await lines(), String(m.find), { matchCase: m.matchCase === true, page: at, all: m.all === true });
          if (!hits.length) { notes.push(`Could not find "${m.find}"${at !== undefined ? ` on page ${at + 1}` : ''}. It must be on one line of text; a scanned page has no text to find.`); continue; }
          for (const h of hits) { const id = id8(); highlight(doc, pages[h.page], h.rect, color, id, 0, h.text, m.note); ids.push(id); done.push(`highlighted "${h.text}" on page ${h.page + 1}`); }
          continue;
        }
        if (page === undefined) { notes.push('A highlight with rects needs its page.'); continue; }
        const id = id8(); rects.forEach((r, k) => highlight(doc, pages[page], r, color, id, k, shown, m.note)); ids.push(id); done.push(`highlighted ${shown ? `"${shown}" ` : ''}on page ${page + 1}`);
      } else if (m.type === 'note' || m.type === 'text') {
        const t = String(m.text ?? '').trim(); if (!t) { notes.push(`A ${m.type} needs its text.`); continue; }
        let page = at, x = m.x, top = m.top; // top: the point where the box's top edge goes, from the bottom of the page
        if (m.near) {
          const hit = findIn(await lines(), String(m.near), { page: at })[0];
          if (!hit) { notes.push(`Could not find "${m.near}"${at !== undefined ? ` on page ${at + 1}` : ''} to place the ${m.type} next to it.`); continue; }
          page = hit.page; x = hit.rect[2] + 6; top = m.type === 'text' ? hit.rect[1] + (hit.rect[3] - hit.rect[1]) * 0.22 + (m.size || 11) + 1 : hit.rect[3];
        }
        if (page === undefined || !Number.isFinite(x) || !Number.isFinite(top)) { notes.push(`A ${m.type} needs a page and a place (x and y, or near).`); continue; }
        const id = id8();
        if (m.type === 'note') { stickyNote(doc, pages[page], x, top - 18, t, id); done.push(`note on page ${page + 1}`); }
        else {
          const size = Math.min(72, Math.max(5, Number(m.size) || 11)); const { bad } = latin(t);
          await typedText(doc, pages[page], x, top, t, size, color, id, Number(m.width) > 20 ? Number(m.width) : 0);
          done.push(`text "${t.length > 40 ? `${t.slice(0, 40)}…` : t}" on page ${page + 1}`); if (bad) notes.push('Some characters are not in the PDF font (it has Latin letters only) and were shown as "?".');
        }
        ids.push(id);
      } else notes.push(`"${m.type}" is not a kind of mark: use highlight, note or text.`);
    } catch (e) { notes.push(String(e?.message || e).slice(0, 200)); }
  }
  return { buf: ids.length ? await save(doc) : null, done, notes, ids };
}

/** Remove marks Sqiril made, by id. Returns { buf, done, notes }. */
export async function removeMarks(buf, ids) {
  const doc = await open(buf), want = new Set((ids || []).map(String)), done = [], notes = []; let n = 0;
  for (const id of want) if (!ID.test(id)) notes.push(`"${id}" is not the id of a mark.`);
  for (const page of doc.getPages()) {
    const arr = annotsOf(page); if (!arr) continue;
    for (let i = arr.size() - 1; i >= 0; i--) {
      const d = arr.lookup(i, PDFDict); if (!(d instanceof PDFDict)) continue;
      const nm = text(d.lookup(name('NM'))); if (want.has(nm.split('.')[0]) && /^sq-/.test(nm)) { arr.remove(i); n++; }
    }
  }
  const found = new Set(marksOf(await open(Buffer.from(await doc.save()))).map((m) => m.id));
  for (const id of want) if (ID.test(id) && found.has(id)) notes.push(`"${id}" could not be removed.`);
  if (n) done.push(`removed ${want.size} mark${want.size === 1 ? '' : 's'}`);
  return { buf: n ? Buffer.from(await doc.save()) : null, done, notes };
}

const fmt = (v) => (Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'ticked' : 'not ticked') : String(v));
/** What changed between two descriptions: field values and marks. [{ kind: 'field'|'mark', ... , summary }] */
export function diff(before, after) {
  const out = [], was = new Map(before.fields.map((f) => [f.name, f]));
  for (const f of after.fields) { const b = was.get(f.name); if (b && fmt(b.value) !== fmt(f.value)) out.push({ kind: 'field', name: f.name, page: f.page, before: fmt(b.value), after: fmt(f.value), summary: `${f.name}: ${fmt(b.value) || 'empty'} → ${fmt(f.value) || 'empty'}` }); }
  const had = new Map(before.marks.map((m) => [m.id, m])), has = new Map(after.marks.map((m) => [m.id, m]));
  for (const m of after.marks) if (!had.has(m.id)) out.push({ kind: 'mark', op: 'added', id: m.id, type: m.type, page: m.page, text: m.text || m.contents, summary: `Added ${m.type === 'highlight' ? 'a highlight' : m.type === 'note' ? 'a note' : 'text'} on page ${m.page + 1}${m.text || m.contents ? `: ${(m.text || m.contents).slice(0, 80)}` : ''}` });
  for (const m of before.marks) if (!has.has(m.id)) out.push({ kind: 'mark', op: 'removed', id: m.id, type: m.type, page: m.page, text: m.text || m.contents, summary: `Removed ${m.type === 'highlight' ? 'a highlight' : m.type === 'note' ? 'a note' : 'text'} on page ${m.page + 1}${m.text || m.contents ? `: ${(m.text || m.contents).slice(0, 80)}` : ''}` });
  if (before.pages !== after.pages) out.push({ kind: 'pages', summary: `Pages: ${before.pages} → ${after.pages}` });
  else (after.rotations || []).forEach((r, k) => { if (before.rotations && before.rotations[k] !== undefined && before.rotations[k] !== r) out.push({ kind: 'pages', page: k, summary: `Page ${k + 1} turned to ${r} degrees` }); });
  return out;
}
