// The pages of a PDF, and its properties: turn, delete, move or add pages, put pages of another PDF in, take some pages out into a new file, join PDFs,
// and set the title and author. Only the page tree changes; what is on each page (text, fonts, pictures, marks, form fields) is copied as it is.
// Pages are counted from 1 here, as in the tools. A list of operations runs one after another, so a page number means the page at that moment.
import { PDFDocument, degrees, PageSizes } from 'pdf-lib';
import { open } from './pdf.js';

const save = async (doc) => Buffer.from(await doc.save());

/** "1-3, 5, 8-" (or "all") as page indexes from 0; throws a plain sentence when a number is outside the PDF or the text is not a list of pages. */
export function pagesOf(spec, count) {
  if (spec === undefined || spec === null || spec === '' || spec === 'all') return [...Array(count).keys()];
  const parts = Number.isInteger(spec) ? [String(spec)] : String(spec).split(','), out = [];
  for (const raw of parts) {
    const t = raw.trim(), m = /^(\d+)(?:\s*-\s*(\d*))?$/.exec(t);
    if (!m) throw new Error(`"${t}" is not a page or a range like 2-4. Pages are a list such as "1-3, 5, 8-" or "all".`);
    const a = Number(m[1]), b = m[2] === undefined ? a : m[2] === '' ? count : Number(m[2]);
    if (a < 1 || b < a || b > count) throw new Error(`Pages ${t} are not all in the PDF: it has ${count} page${count === 1 ? '' : 's'}.`);
    for (let i = a; i <= b; i++) if (!out.includes(i - 1)) out.push(i - 1);
  }
  return out;
}

const SIZES = { a4: PageSizes.A4, letter: PageSizes.Letter, legal: PageSizes.Legal, a5: PageSizes.A5 };

/**
 * ops: [{ op: 'rotate', pages, degrees }, { op: 'delete', pages }, { op: 'move', page, to }, { op: 'blank', after, size? },
 *        { op: 'insert', after, from: <a PDF's bytes>, pages? }]. read(path) gives the bytes of another PDF. Returns { buf, done, notes }.
 */
export async function editPages(buf, ops, read) {
  const doc = await open(buf), done = [], notes = []; let changed = false;
  for (const e of Array.isArray(ops) ? ops : []) {
    try {
      const n = doc.getPageCount();
      if (e?.op === 'rotate') {
        const d = e.degrees; if (![90, 180, 270, -90, -180, -270].includes(d)) { notes.push('"degrees" must be 90, 180 or 270 (or -90): the turn is clockwise.'); continue; }
        const ix = pagesOf(e.pages, n); for (const i of ix) { const p = doc.getPage(i); p.setRotation(degrees((((p.getRotation().angle + d) % 360) + 360) % 360)); }
        done.push(`turned ${ix.length === 1 ? `page ${ix[0] + 1}` : `${ix.length} pages`} ${Math.abs(d)} degrees ${d > 0 ? 'clockwise' : 'anticlockwise'}`); changed = true;
      } else if (e?.op === 'delete') {
        const ix = pagesOf(e.pages, n); if (ix.length >= n) { notes.push('That would delete every page: a PDF keeps at least one.'); continue; }
        for (const i of ix.slice().sort((a, b) => b - a)) doc.removePage(i);
        done.push(`deleted ${ix.length === 1 ? `page ${ix[0] + 1}` : `${ix.length} pages`}`); changed = true;
      } else if (e?.op === 'move') {
        if (!Number.isInteger(e.page) || e.page < 1 || e.page > n || !Number.isInteger(e.to) || e.to < 1 || e.to > n) { notes.push(`"page" and "to" must be page numbers from 1 to ${n}.`); continue; }
        if (e.page === e.to) { notes.push(`Page ${e.page} is already there.`); continue; }
        const [copy] = await doc.copyPages(doc, [e.page - 1]); doc.removePage(e.page - 1); doc.insertPage(e.to - 1, copy);
        done.push(`moved page ${e.page} to place ${e.to}`); changed = true;
      } else if (e?.op === 'blank') {
        if (!Number.isInteger(e.after) || e.after < 0 || e.after > n) { notes.push(`"after" is a page number from 0 (the very start) to ${n}.`); continue; }
        const key = String(e.size ?? 'same').toLowerCase(); if (key !== 'same' && !SIZES[key]) { notes.push('"size" is same, a4, letter, legal or a5.'); continue; }
        const ref = doc.getPage(Math.max(0, Math.min(n - 1, e.after === 0 ? 0 : e.after - 1))).getSize(), [w, h] = key === 'same' ? [ref.width, ref.height] : SIZES[key];
        doc.insertPage(e.after, [w, h]); done.push(`blank page after page ${e.after}`); changed = true;
      } else if (e?.op === 'insert') {
        if (!Number.isInteger(e.after) || e.after < 0 || e.after > n) { notes.push(`"after" is a page number from 0 (the very start) to ${n}.`); continue; }
        if (typeof e.from !== 'string' || !e.from) { notes.push('"insert" needs "from": the full path of another PDF.'); continue; }
        const src = await open(read(e.from)), ix = pagesOf(e.pages, src.getPageCount()), copies = await doc.copyPages(src, ix);
        copies.forEach((p, k) => doc.insertPage(e.after + k, p)); done.push(`put ${ix.length} page${ix.length === 1 ? '' : 's'} of another PDF after page ${e.after}`); changed = true;
      } else notes.push(`Unknown page change ${JSON.stringify(e?.op)}: use rotate, delete, move, blank or insert.`);
    } catch (err) { notes.push(String(err?.message || err)); }
  }
  return { buf: changed ? await save(doc) : null, done, notes };
}

/** A new PDF of some pages of a PDF. */
export async function extract(buf, spec) {
  const src = await open(buf), ix = pagesOf(spec, src.getPageCount()), doc = await PDFDocument.create();
  for (const p of await doc.copyPages(src, ix)) doc.addPage(p);
  return { buf: await save(doc), count: ix.length };
}

/** A new PDF of several PDFs (their bytes) one after another. */
export async function merge(bufs) {
  const doc = await PDFDocument.create(); let count = 0;
  for (const b of bufs) { const src = await open(b); for (const p of await doc.copyPages(src, src.getPageIndices())) { doc.addPage(p); count++; } }
  return { buf: await save(doc), count };
}

/** The title, author, subject and keywords of a PDF, and how many pages and of what size. */
export async function infoOf(buf) {
  const doc = await open(buf);
  return { title: doc.getTitle() ?? '', author: doc.getAuthor() ?? '', subject: doc.getSubject() ?? '', keywords: doc.getKeywords() ?? '', creator: doc.getCreator() ?? '', producer: doc.getProducer() ?? '', created: doc.getCreationDate()?.toISOString() ?? '', modified: doc.getModificationDate()?.toISOString() ?? '', pages: doc.getPageCount(), rotations: doc.getPages().map((p) => p.getRotation().angle) };
}

/** The properties set: { title, author, subject, keywords } (a string each; "" takes one away). Returns { buf, done, notes }. */
export async function setInfo(buf, o) {
  const doc = await open(buf), done = [], notes = [];
  for (const [k, fn] of [['title', 'setTitle'], ['author', 'setAuthor'], ['subject', 'setSubject']]) { if (typeof o[k] !== 'string') continue; doc[fn](o[k]); done.push(`${k} ${o[k] ? 'set' : 'cleared'}`); }
  if (typeof o.keywords === 'string') { doc.setKeywords(o.keywords.split(',').map((x) => x.trim()).filter(Boolean)); done.push(o.keywords ? 'keywords set' : 'keywords cleared'); }
  if (!done.length) { notes.push('Give title, author, subject or keywords.'); return { buf: null, done, notes }; }
  return { buf: await save(doc), done, notes };
}
