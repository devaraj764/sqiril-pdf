// Reading a PDF's text and where it sits on the page, with pdf.js. The Copilot needs positions to say "this line" and to highlight a phrase.
// Positions are PDF points: the origin is the page's bottom left corner, y grows upwards.
//
// pdf.js is made for browsers. Here it runs in Sqiril's sandboxed Node, where there are no canvas classes, so three small stand-ins are given
// (text reading never draws) and its worker runs in the same thread.
import * as worker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';

class DOMMatrixStandIn {
  constructor(v) { Object.assign(this, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }); if (Array.isArray(v) && v.length === 6) [this.a, this.b, this.c, this.d, this.e, this.f] = v; }
  multiplySelf() { return this; } preMultiplySelf() { return this; } translate() { return this; } scale() { return this; } invertSelf() { return this; }
}
globalThis.DOMMatrix ??= DOMMatrixStandIn;
globalThis.ImageData ??= class ImageData {};
globalThis.Path2D ??= class Path2D {};
globalThis.pdfjsWorker ??= worker;
const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');

const GAP = 0.25; // a gap wider than this many text heights between two pieces of text on one line is a space

/** Open a PDF's bytes with pdf.js; a plain sentence when it cannot be read. */
async function load(buf) {
  try { return await getDocument({ data: new Uint8Array(buf), isEvalSupported: false, verbosity: 0, useWorkerFetch: false, disableFontFace: true, stopAtErrors: false }).promise; }
  catch (e) { throw new Error(/password/i.test(e?.name + ' ' + e?.message) ? 'This PDF is protected with a password, so it cannot be read.' : `This PDF could not be read (${String(e?.message || e).slice(0, 120)}).`); }
}

/** The lines of one page: [{ text, x, y, w, h, segs }] top to bottom. segs is where each piece of text starts in the line, for placing a phrase. */
function linesOf(items) {
  const pieces = [];
  for (const it of items) {
    if (!it.str || !it.str.trim() && !it.str.length) continue;
    const h = Math.abs(it.height) || Math.abs(it.transform[3]) || 10;
    pieces.push({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h });
  }
  const lines = [];
  for (const p of pieces) {
    const line = lines.find((l) => Math.abs(l.y - p.y) < Math.min(l.h, p.h) * 0.5);
    if (line) { line.pieces.push(p); line.h = Math.max(line.h, p.h); } else lines.push({ y: p.y, h: p.h, pieces: [p] });
  }
  const out = [];
  for (const l of lines) {
    l.pieces.sort((a, b) => a.x - b.x);
    let text = '', end = null; const segs = [];
    for (const p of l.pieces) {
      if (end !== null && p.x - end > GAP * l.h && !/\s$/.test(text) && !/^\s/.test(p.str)) { segs.push({ at: text.length, len: 1, x: end, w: p.x - end }); text += ' '; }
      segs.push({ at: text.length, len: p.str.length, x: p.x, w: p.w }); text += p.str; end = p.x + p.w;
    }
    if (!text.trim()) continue;
    const x = l.pieces[0].x; out.push({ text, x, y: l.y, w: Math.max(...l.pieces.map((p) => p.x + p.w)) - x, h: l.h, segs });
  }
  out.sort((a, b) => b.y - a.y || a.x - b.x);
  return out;
}

/** Every page's size, and the lines of the pages asked for (all when pages is empty). */
export async function readText(buf, pages) {
  const doc = await load(buf);
  try {
    const n = doc.numPages, out = [];
    for (let i = 1; i <= n; i++) {
      const page = await doc.getPage(i), vp = page.getViewport({ scale: 1 });
      const entry = { page: i - 1, w: Math.round(vp.width * 100) / 100, h: Math.round(vp.height * 100) / 100, rotate: page.rotate || 0 };
      if (!pages || !pages.length || pages.includes(i - 1)) entry.lines = linesOf((await page.getTextContent()).items);
      out.push(entry);
    }
    return out;
  } finally { await doc.destroy().catch(() => {}); }
}

/** Find a phrase on the pages (one line at a time). Returns [{ page, rect: [x1, y1, x2, y2], text }] in the order they appear. */
export function findIn(pagesWithLines, needle, { matchCase = false, page, all = false } = {}) {
  const found = []; const nd = matchCase ? needle : needle.toLowerCase();
  if (!nd.trim()) return found;
  for (const pg of pagesWithLines) {
    if (page !== undefined && pg.page !== page) continue;
    for (const l of pg.lines || []) {
      const hay = matchCase ? l.text : l.text.toLowerCase();
      for (let i = hay.indexOf(nd); i >= 0; i = hay.indexOf(nd, i + nd.length)) {
        const j = i + nd.length; let x0 = Infinity, x1 = -Infinity;
        for (const s of l.segs) {
          const a = Math.max(i, s.at), b = Math.min(j, s.at + s.len); if (b <= a) continue;
          x0 = Math.min(x0, s.x + s.w * (a - s.at) / s.len); x1 = Math.max(x1, s.x + s.w * (b - s.at) / s.len);
        }
        if (x1 > x0) found.push({ page: pg.page, rect: [x0, l.y - l.h * 0.22, x1, l.y + l.h * 0.82], text: l.text.slice(i, j) });
        if (!all) return found;
      }
    }
  }
  return found;
}
