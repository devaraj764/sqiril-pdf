// The PDF screen: a PDF in Sqiril's window, to read, mark up and fill in, plus the Copilot's changes. It runs in a sandboxed frame and talks to this app's
// tools only, through src/sdk/screen.js. It never writes a file itself: what you do goes to pdf_save, the Copilot's changes arrive through pdf_mark and pdf_fill.
import * as pdfjsWorker from 'pdfjs-dist/build/pdf.worker.mjs';
import { getDocument, TextLayer } from 'pdfjs-dist/build/pdf.mjs';
import { connect } from '../src/sdk/screen.js';
import { ago, cleanName, dirOf, folders as foldersOf, select, sizeLabel } from './explorer.js';

globalThis.pdfjsWorker = pdfjsWorker; // pdf.js runs in this frame's own thread: the frame may not start workers of its own

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); for (const k of kids) e.append(k); return e; };
const POLL_MS = 2000, FIELD_MS = 700, AHEAD = 700;
const COLORS = { yellow: '#ffeb33', green: '#73e673', pink: '#ff99cc', blue: '#8cc7ff', orange: '#ffb84d' };
const state = { sqiril: null, file: null, mtime: 0, doc: null, info: null, pages: [], scale: 1, fit: true, tool: 'select', color: 'yellow', turns: [], busy: false, lastTurns: -1, sideOpen: false, dirty: new Map(), saving: false, current: 0 };
let poll = null, fieldTimer, frame = 0;

const say = (text, bad = false) => { const s = $('status'); s.textContent = text; s.className = bad ? 'status bad' : 'status'; };
const call = (tool, args) => state.sqiril.call(tool, args);
const callJson = (tool, args) => state.sqiril.callJson(tool, args);
const bytesOf = (b64) => { const bin = atob(b64), out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; };

// ---- the file list: a small explorer (search, folders, sort) over what the app was given ------------------------------------------------------
const ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
const ex = { files: [], more: false, q: '', dir: '', sort: 'recent' };

function paintList() {
  const box = $('files'), shown = select(ex.files, ex), groups = foldersOf(ex.files);
  $('searchTools').hidden = !ex.files.length;
  $('count').textContent = ex.files.length ? `${shown.length === ex.files.length ? shown.length : `${shown.length} of ${ex.files.length}`} file${ex.files.length === 1 ? '' : 's'}${ex.more ? ' (the newest are shown)' : ''}` : '';
  $('folders').replaceChildren(...(groups.length > 1 ? [{ dir: '', label: 'All', count: ex.files.length }, ...groups] : []).map((g, gi) => {
    const chip = el('button', { type: 'button', className: 'chip' }, g.label, el('i', { textContent: String(g.count) }));
    chip.title = g.dir || 'Every folder'; chip.dataset.testid = `pdf-folder-${gi}`; chip.setAttribute('aria-pressed', String(ex.dir === g.dir));
    chip.onclick = () => { ex.dir = g.dir; paintList(); }; return chip;
  }));
  if (!ex.files.length) { box.replaceChildren(el('p', { className: 'muted empty', textContent: 'No PDF files in the folders you chose for this app. Add a folder on the Apps page.' })); return; }
  if (!shown.length) { box.replaceChildren(el('p', { className: 'muted empty', textContent: ex.q.trim() ? `No PDF matches "${ex.q.trim()}".` : 'No PDF in this folder.' })); return; }
  box.replaceChildren(...shown.map((f, fi) => {
    const b = el('button', { type: 'button', className: 'file' }); b.dataset.testid = `pdf-file-${fi}`;
    const ico = el('span', { className: 'ico' }); ico.innerHTML = ICON; ico.style.cssText = 'background: color-mix(in srgb, #dc2626 16%, transparent); color: #dc2626';
    const where = foldersOf([f])[0].label;
    b.append(ico, el('span', { className: 'txt' }, el('b', { textContent: cleanName(f) }), el('span', { className: 'muted', textContent: `${where} · ${ago(f.modified)} · ${sizeLabel(f.size)}` })));
    b.title = f.path; b.onclick = () => openFile(f.path, cleanName(f)); return b;
  }));
}

async function showList() {
  state.sqiril?.setFile?.(null); // the window's address goes back to the file list
  state.file = null; stopWatching(); closeDoc();
  for (const id of ['book', 'side', 'thumbs', 'tools', 'panelBtn']) $(id).hidden = true;
  $('picker').hidden = false; $('title').textContent = 'PDF'; say(''); $('back').hidden = true;
  $('files').replaceChildren(el('p', { className: 'muted empty', textContent: 'Looking for PDFs…' }));
  try {
    const { files, more } = await callJson('pdfs_list', {});
    ex.files = files; ex.more = more;
    if (ex.dir && !files.some((f) => dirOf(f.path) === ex.dir)) ex.dir = '';
    paintList(); $('search').focus();
  } catch (e) { $('files').replaceChildren(el('p', { className: 'bad empty', textContent: String(e.message || e) })); }
}

// ---- the pages ----------------------------------------------------------------------------------------------------------------------------------
const closeDoc = () => { for (const p of state.pages) p.task?.cancel?.(); state.pages = []; state.doc?.destroy?.().catch?.(() => {}); state.doc = null; $('pages').replaceChildren(); $('thumbs').replaceChildren(); };
const size = (i) => state.info.sizes[i];

/** Where a rectangle of the PDF (points, origin at the bottom left) sits on its page element, as a box. */
function box(i, [x1, y1, x2, y2], cls) {
  const H = size(i).h, s = state.scale, d = el('div', { className: cls });
  d.style.cssText = `left:${x1 * s}px;top:${(H - y2) * s}px;width:${(x2 - x1) * s}px;height:${(y2 - y1) * s}px`; return d;
}

/** The Copilot's marks and fields that are waiting for a decision, to outline on the page. */
const copilotMarks = () => new Set(state.turns.flatMap((t) => t.changes.filter((c) => c.kind === 'mark' && c.op === 'added').map((c) => c.id)));
const copilotFields = () => new Set(state.turns.flatMap((t) => t.changes.filter((c) => c.kind === 'field').map((c) => c.name)));

function paintOverlay(i) {
  const p = state.pages[i], ov = p.ov, mine = copilotMarks(), fields = copilotFields(), out = [];
  for (const m of state.info.marks) if (m.page === i && mine.has(m.id) && m.rect.length === 4) out.push(box(i, m.rect, 'cp'));
  for (const f of state.info.fields) {
    if (f.page !== i || !f.rect || f.type === 'signature') continue;
    const w = box(i, f.rect, `fw${fields.has(f.name) ? ' cp' : ''}`); w.title = f.name; w.dataset.name = f.name; w.onclick = (e) => { e.stopPropagation(); focusField(f.name); }; out.push(w);
  }
  ov.replaceChildren(...out);
}

async function renderPage(i) {
  const p = state.pages[i], scale = state.scale; if (!state.doc || p.done === scale || p.busy) return;
  p.busy = true;
  try {
    const page = await state.doc.getPage(i + 1), vp = page.getViewport({ scale }), dpr = Math.min(2, window.devicePixelRatio || 1);
    if (!state.pages[i] || state.pages[i] !== p || state.scale !== scale) return;
    p.canvas.width = Math.floor(vp.width * dpr); p.canvas.height = Math.floor(vp.height * dpr);
    p.task = page.render({ canvas: p.canvas, viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined });
    await p.task.promise;
    p.text.replaceChildren(); p.text.style.setProperty('--total-scale-factor', String(scale));
    await new TextLayer({ textContentSource: page.streamTextContent(), container: p.text, viewport: vp }).render();
    p.done = scale; paintOverlay(i);
  } catch (e) { if (e?.name !== 'RenderingCancelledException') say(`Page ${i + 1}: ${String(e?.message || e).slice(0, 120)}`, true); }
  finally { p.busy = false; if (state.pages[i] === p && p.done !== state.scale) schedule(); }
}

/** Draw the pages near the window, and empty the far ones (a long PDF would not fit in memory as pictures). */
function renderVisible() {
  frame = 0; const book = $('book'), view = book.getBoundingClientRect(); let mid = state.current, best = Infinity;
  state.pages.forEach((p, i) => {
    const r = p.el.getBoundingClientRect(), near = r.bottom > view.top - AHEAD && r.top < view.bottom + AHEAD;
    if (near) renderPage(i); else if (p.done) { p.canvas.width = p.canvas.height = 0; p.text.replaceChildren(); p.done = 0; }
    const d = Math.abs((r.top + r.bottom) / 2 - (view.top + view.bottom) / 2); if (d < best) { best = d; mid = i; }
  });
  if (mid !== state.current) { state.current = mid; markCurrent(); }
}
const schedule = () => { if (!frame) frame = requestAnimationFrame(renderVisible); };

function markCurrent() {
  $('pageNo').value = String(state.current + 1);
  for (const t of document.querySelectorAll('.th')) t.setAttribute('aria-current', String(Number(t.dataset.i) === state.current));
  document.querySelector(`.th[data-i="${state.current}"]`)?.scrollIntoView({ block: 'nearest' });
}

function layout() {
  state.info.sizes.forEach((s, i) => { const p = state.pages[i]; p.el.style.width = `${s.w * state.scale}px`; p.el.style.height = `${s.h * state.scale}px`; });
  $('zoomPct').textContent = `${Math.round(state.scale * 100)}%`;
}
const fitScale = () => { const w = Math.max(...state.info.sizes.map((s) => s.w)); return Math.min(2.5, Math.max(0.4, ($('book').clientWidth - 40) / w)); };
function setScale(s, fit = false) {
  const book = $('book'), at = book.scrollTop / Math.max(1, book.scrollHeight), was = state.scale;
  state.fit = fit; state.scale = Math.min(4, Math.max(0.3, s)); if (state.scale === was && !fit) return;
  for (const p of state.pages) p.task?.cancel?.();
  for (const p of state.pages) { p.done = 0; p.busy = false; }
  layout(); book.scrollTop = at * book.scrollHeight; schedule();
}

function buildPages(first) {
  const pages = $('pages'); closeDoc(); const els = [];
  state.info.sizes.forEach((s, i) => {
    const canvas = el('canvas'), text = el('div', { className: 'textLayer' }), ov = el('div', { className: 'ov' }), pg = el('div', { className: 'pg' }, canvas, text, ov);
    pg.dataset.i = String(i); pg.dataset.testid = `pdf-page-${i + 1}`; pg.onclick = (e) => onPageClick(e, i); els.push(pg); state.pages.push({ el: pg, canvas, text, ov, done: 0, busy: false, task: null });
  });
  pages.replaceChildren(...els);
  if (first || state.fit) state.scale = fitScale();
  layout(); buildThumbs();
}

/** The small pictures of the pages in the strip on the left, each drawn when it comes into view. */
let thumbObserver;
function buildThumbs() {
  thumbObserver?.disconnect(); const strip = $('thumbs');
  thumbObserver = new IntersectionObserver((entries) => { for (const e of entries) if (e.isIntersecting) { thumbObserver.unobserve(e.target); drawThumb(e.target); } }, { root: strip, rootMargin: '300px' });
  strip.replaceChildren(...state.info.sizes.map((s, i) => {
    const w = 96, h = Math.round(w * s.h / s.w), c = el('canvas'); c.width = w; c.height = h; c.style.width = `${w}px`; c.style.height = `${h}px`;
    const b = el('button', { type: 'button', className: 'th' }, c, el('span', { textContent: String(i + 1) })); b.dataset.i = String(i); b.dataset.testid = `pdf-thumb-${i + 1}`; b.setAttribute('aria-label', `Page ${i + 1}`);
    b.onclick = () => goTo(i); thumbObserver.observe(b); return b;
  }));
}
async function drawThumb(b) {
  const doc = state.doc, i = Number(b.dataset.i), c = b.querySelector('canvas'); if (!doc) return;
  try { const page = await doc.getPage(i + 1), vp = page.getViewport({ scale: c.width / page.getViewport({ scale: 1 }).width }); await page.render({ canvas: c, viewport: vp }).promise; } catch { /* a page that will not draw leaves its blank thumbnail */ }
}
const goTo = (i) => { const p = state.pages[Math.max(0, Math.min(state.pages.length - 1, i))]; p?.el.scrollIntoView({ block: 'start' }); schedule(); };

async function load(path, { first = false } = {}) {
  const o = await callJson('pdf_open', { path });
  const { turns } = await callJson('pdf_changes', { path });
  const book = $('book'), top = book.scrollTop, left = book.scrollLeft;
  const doc = await getDocument({ data: bytesOf(o.data), isEvalSupported: false, useWorkerFetch: false, disableFontFace: true, verbosity: 0 }).promise;
  state.info = { pages: o.pages, sizes: o.sizes, fields: o.fields, marks: o.marks }; state.turns = turns; state.mtime = o.mtimeMs; state.file = { path: o.path, name: o.name };
  buildPages(first); state.doc = doc;
  book.scrollTop = top; book.scrollLeft = left;
  $('pageOf').textContent = `of ${o.pages}`; $('pageNo').max = String(o.pages);
  paintPanel(); renderVisible();
}

async function openFile(path, shownName) {
  state.sqiril?.setFile?.(path); // the window's address follows the file, so a reload comes back to it
  $('picker').hidden = true; for (const id of ['book', 'thumbs', 'tools', 'panelBtn']) $(id).hidden = false; $('back').hidden = false; say('Opening…'); state.lastTurns = -1; state.sideOpen = false; state.dirty.clear();
  try { await load(path, { first: true }); $('title').textContent = shownName || state.file.name; say(''); startWatching(); goTo(0); }
  catch (e) { say(String(e.message || e), true); showList(); }
}

// ---- what you do: highlight a selection, leave a note, type on the page, fill a field, remove a mark ------------------------------------------------
async function saveEdit(payload, done = 'Saved') {
  if (!state.file || state.saving) return false;
  state.saving = true; state.busy = true; say('Saving…');
  try { await call('pdf_save', { path: state.file.path, ...payload }); await load(state.file.path); say(done); return true; }
  catch (e) { say(String(e.message || e), true); return false; }
  finally { state.saving = false; state.busy = false; }
}

/** The rectangles of the selected text on each page, one per line of text, as the tools want them: points from the top left of the page. */
function selectionMarks() {
  const sel = getSelection(); if (!sel || sel.isCollapsed || !sel.rangeCount) return [];
  const range = sel.getRangeAt(0), rects = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1), shown = sel.toString().replace(/\s+/g, ' ').trim(), marks = [];
  state.pages.forEach((p, i) => {
    const pr = p.el.getBoundingClientRect(), mine = rects.filter((r) => (r.top + r.bottom) / 2 > pr.top && (r.top + r.bottom) / 2 < pr.bottom && r.left < pr.right && r.right > pr.left);
    const lines = [];
    for (const r of mine.sort((a, b) => a.top - b.top || a.left - b.left)) {
      const line = lines.find((l) => Math.abs((l.top + l.bottom) / 2 - (r.top + r.bottom) / 2) < Math.min(l.bottom - l.top, r.bottom - r.top) * 0.5);
      if (line) { line.left = Math.min(line.left, r.left); line.right = Math.max(line.right, r.right); line.top = Math.min(line.top, r.top); line.bottom = Math.max(line.bottom, r.bottom); } else lines.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    }
    if (lines.length) marks.push({ type: 'highlight', page: i + 1, color: state.color, shown: marks.length ? '' : shown, rects: lines.map((l) => [(l.left - pr.left) / state.scale, (l.top - pr.top) / state.scale, (l.right - pr.left) / state.scale, (l.bottom - pr.top) / state.scale]) });
  });
  return marks;
}

async function onHighlight() {
  if (state.tool !== 'highlight' || !state.file) return;
  const marks = selectionMarks(); if (!marks.length) return;
  getSelection().removeAllRanges(); await saveEdit({ marks, label: 'your highlight' }, 'Highlighted');
}

let asking = null;
function ask(e, i, kind) {
  const pr = state.pages[i].el.getBoundingClientRect(), a = $('ask');
  asking = { i, kind, x: (e.clientX - pr.left) / state.scale, y: (e.clientY - pr.top) / state.scale };
  $('askSizeBox').hidden = kind !== 'text'; $('askText').value = ''; $('askText').placeholder = kind === 'note' ? 'Your note' : 'The text to type on the page'; a.hidden = false;
  a.style.left = `${Math.min(e.clientX, innerWidth - 280)}px`; a.style.top = `${Math.min(e.clientY + 8, innerHeight - 170)}px`; $('askText').focus();
}
const closeAsk = () => { $('ask').hidden = true; asking = null; };
async function submitAsk() {
  const t = $('askText').value.trim(); if (!asking || !t) return closeAsk();
  const { i, kind, x, y } = asking; closeAsk();
  await saveEdit({ marks: [{ type: kind, page: i + 1, x, y, text: t, color: kind === 'text' ? 'black' : undefined, size: kind === 'text' ? Number($('askSize').value) || 12 : undefined }], label: kind === 'note' ? 'your note' : 'your text' }, kind === 'note' ? 'Note added' : 'Text added');
}
function onPageClick(e, i) { if ((state.tool === 'note' || state.tool === 'text') && !e.target.closest('.fw')) ask(e, i, state.tool); }

function setTool(t) {
  state.tool = t; $('book').dataset.tool = t; closeAsk();
  for (const b of document.querySelectorAll('[data-tool]')) if (b.tagName === 'BUTTON') b.setAttribute('aria-pressed', String(b.dataset.tool === t));
}

// ---- the side panel: the form, your marks, the Copilot's changes -------------------------------------------------------------------------------------
function syncSide() {
  const n = state.turns.length, b = $('panelBtn'), has = state.info.fields.length || state.info.marks.length || n;
  $('side').hidden = !(state.file && state.sideOpen); b.hidden = !state.file;
  b.textContent = n ? `Form and changes · ${n}` : state.info.fields.length ? 'Form and changes' : 'Marks and changes'; b.setAttribute('aria-expanded', String(!$('side').hidden)); void has;
  $('formBox').hidden = !state.info.fields.length; $('marksBox').hidden = !state.info.marks.length;
}

function fieldRow(f) {
  const row = el('div', { className: 'field' }), id = `f-${state.info.fields.indexOf(f)}`, label = el('label', { htmlFor: id }, f.name, el('span', { className: 'kind', textContent: ` · ${f.type}${f.page >= 0 ? `, page ${f.page + 1}` : ''}` }));
  row.dataset.name = f.name; row.dataset.testid = `pdf-field-${f.name}`; row.append(label);
  let input;
  if (f.readOnly || f.type === 'signature' || f.type === 'button') { input = el('span', { className: 'muted', textContent: f.readOnly ? 'Read-only' : 'Cannot be filled in here' }); }
  else if (f.type === 'checkbox') { input = el('input', { type: 'checkbox', id, checked: f.value === true }); input.onchange = () => queueField(f.name, input.checked); label.prepend(input, ' '); return row; }
  else if (f.options) {
    input = el('select', { id }, ...(f.type === 'dropdown' || f.type === 'radio' ? [el('option', { value: '', textContent: '—' })] : []), ...f.options.map((o) => el('option', { value: o, textContent: o, selected: Array.isArray(f.value) ? f.value.includes(o) : f.value === o })));
    input.onchange = () => queueField(f.name, f.type === 'list' ? [input.value] : input.value);
  } else { input = el('input', { type: 'text', id, value: String(f.value ?? '') }); input.oninput = () => queueField(f.name, input.value); input.onkeydown = (e) => { if (e.key === 'Enter') flushFields(); }; input.onblur = flushFields; }
  row.append(input); return row;
}
const queueField = (name, value) => { state.dirty.set(name, value); clearTimeout(fieldTimer); fieldTimer = setTimeout(flushFields, FIELD_MS); };
async function flushFields() {
  clearTimeout(fieldTimer); if (!state.dirty.size || state.saving) return;
  const fill = Object.fromEntries(state.dirty); state.dirty.clear();
  const active = document.activeElement?.closest?.('.field')?.dataset.name;
  if (await saveEdit({ fill, label: 'your form entries' }, 'Saved') && active) focusField(active, false);
}
function focusField(name, scroll = true) {
  state.sideOpen = true; syncSide();
  const row = document.querySelector(`.field[data-name="${CSS.escape(name)}"]`); if (!row) return;
  for (const r of document.querySelectorAll('.field.on, .fw.on')) r.classList.remove('on');
  row.classList.add('on'); row.querySelector('input,select')?.focus(); for (const w of document.querySelectorAll(`.fw[data-name="${CSS.escape(name)}"]`)) w.classList.add('on');
  const f = state.info.fields.find((x) => x.name === name); if (scroll && f && f.page >= 0) state.pages[f.page].el.scrollIntoView({ block: 'center' });
}

const short = (s, n = 90) => (s.length > n ? `${s.slice(0, n)}…` : s) || '(empty)';
const KIND = { highlight: 'Highlight', note: 'Note', text: 'Text' };

function paintPanel() {
  if (state.turns.length !== state.lastTurns) { state.sideOpen = state.turns.length > 0; state.lastTurns = state.turns.length; }
  syncSide();
  $('form').replaceChildren(...state.info.fields.map(fieldRow));
  $('marks').replaceChildren(...state.info.marks.map((m) => {
    const row = el('div', { className: 'mk' }), what = el('span', { className: 'what', textContent: `${KIND[m.type]} · page ${m.page + 1}${m.text || m.contents ? ` · ${short(m.text || m.contents, 40)}` : ''}` });
    what.onclick = () => goTo(m.page); what.title = m.text || m.contents || '';
    const rm = el('button', { type: 'button', className: 'quiet', textContent: 'Remove' }); rm.dataset.testid = `pdf-mark-remove-${m.id}`; rm.onclick = () => saveEdit({ remove: [m.id], label: 'removed a mark' }, 'Removed');
    row.append(what, rm); return row;
  }));
  paintChanges();
  state.pages.forEach((_, i) => { if (state.pages[i].done) paintOverlay(i); });
}

function paintChanges() {
  const box = $('changes');
  if (!state.turns.length) { box.replaceChildren(el('p', { className: 'muted', textContent: 'No changes from the Copilot waiting for you. When it fills in or marks up this PDF they appear here, outlined on the page, and you keep or undo each one.' })); return; }
  box.replaceChildren(...state.turns.map((t) => {
    const card = el('section', { className: 'turn' }), n = t.changes.length + t.more;
    card.append(el('h3', { textContent: t.label || 'A change by the Copilot' }), el('p', { className: 'muted', textContent: `${new Date(t.at).toLocaleTimeString()} · ${n} ${n === 1 ? 'change' : 'changes'}` }));
    const ul = el('ul');
    for (const c of t.changes.slice(0, 8)) {
      const li = el('li', { className: c.op === 'added' ? 'add' : c.op === 'removed' ? 'rem' : '' }); li.textContent = c.summary;
      if (c.page >= 0) { li.style.cursor = 'pointer'; li.onclick = () => goTo(c.page); }
      ul.append(li);
    }
    if (t.changes.length > 8 || t.more) ul.append(el('li', { className: 'muted', textContent: `and ${t.changes.length - 8 + t.more} more` }));
    const msg = el('p', { className: 'bad' }); msg.hidden = true;
    const act = async (tool, force) => {
      state.busy = true; msg.hidden = true;
      try { await call(tool, { path: state.file.path, change: t.id, ...(force ? { force: true } : {}) }); await load(state.file.path); say(tool === 'pdf_keep' ? 'Kept' : 'Undone'); }
      catch (e) {
        const text = String(e.message || e); msg.hidden = false;
        if (/changed after/.test(text)) { msg.textContent = 'You changed the file after this, so undoing it would lose those edits. '; const b = el('button', { type: 'button', textContent: 'Undo anyway' }); b.onclick = () => act('pdf_undo', true); msg.append(b); }
        else msg.textContent = text;
      } finally { state.busy = false; }
    };
    const keep = el('button', { type: 'button', textContent: 'Keep' }), undo = el('button', { type: 'button', className: 'quiet', textContent: 'Undo' }); keep.dataset.testid = 'pdf-keep'; undo.dataset.testid = 'pdf-undo';
    keep.onclick = () => act('pdf_keep'); undo.onclick = () => act('pdf_undo');
    card.append(ul, el('div', { className: 'row' }, keep, undo), msg); return card;
  }));
}

// ---- the Copilot changing the file while it is open ----------------------------------------------------------------------------------------------
const stopWatching = () => { clearInterval(poll); poll = null; };
function startWatching() {
  stopWatching();
  poll = setInterval(async () => {
    if (document.hidden || !state.file || state.saving || state.dirty.size || state.busy) return;
    try {
      const v = await callJson('pdf_version', { path: state.file.path });
      if (v.mtimeMs === state.mtime) return;
      state.busy = true; say('The Copilot changed this file…');
      await load(state.file.path); say('Updated');
    } catch (e) { say(String(e.message || e), true); } finally { state.busy = false; }
  }, POLL_MS);
}

// ---- start ---------------------------------------------------------------------------------------------------------------------------------------
async function main() {
  try { state.sqiril = await connect(); } catch (e) { document.body.textContent = String(e.message || e); return; }
  document.documentElement.classList.toggle('dark', state.sqiril.dark);
  $('swatches').replaceChildren(...Object.entries(COLORS).map(([name, hex]) => {
    const b = el('button', { type: 'button', title: name }); b.style.background = hex; b.setAttribute('aria-label', name); b.setAttribute('aria-pressed', String(name === state.color));
    b.onclick = () => { state.color = name; for (const x of $('swatches').children) x.setAttribute('aria-pressed', String(x === b)); }; return b;
  }));
  for (const b of document.querySelectorAll('button[data-tool]')) b.onclick = () => setTool(b.dataset.tool);
  $('zoomIn').onclick = () => setScale(state.scale * 1.2); $('zoomOut').onclick = () => setScale(state.scale / 1.2); $('zoomFit').onclick = () => setScale(fitScale(), true);
  $('pageNo').onchange = (e) => goTo((Number(e.target.value) || 1) - 1);
  $('book').addEventListener('scroll', schedule, { passive: true }); $('book').addEventListener('mouseup', () => setTimeout(onHighlight, 0));
  window.addEventListener('resize', () => { if (state.file && state.fit) setScale(fitScale(), true); else schedule(); });
  $('book').addEventListener('wheel', (e) => { if (e.ctrlKey && state.file) { e.preventDefault(); setScale(state.scale * (e.deltaY < 0 ? 1.1 : 1 / 1.1)); } }, { passive: false });
  $('askOk').onclick = submitAsk; $('askNo').onclick = closeAsk;
  $('askText').onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submitAsk(); else if (e.key === 'Escape') closeAsk(); };
  $('back').onclick = async () => { await flushFields(); showList(); };
  $('panelBtn').onclick = () => { state.sideOpen = !state.sideOpen; syncSide(); };
  $('search').oninput = (e) => { ex.q = e.target.value; paintList(); };
  $('search').onkeydown = (e) => { if (e.key === 'Enter') { const first = select(ex.files, ex)[0]; if (first) openFile(first.path, cleanName(first)); } else if (e.key === 'Escape' && ex.q) { ex.q = ''; e.target.value = ''; paintList(); } };
  $('sort').onchange = (e) => { ex.sort = e.target.value; paintList(); };
  window.addEventListener('beforeunload', () => { if (state.dirty.size) flushFields(); });
  if (new URLSearchParams(location.search).has('test')) window.__pdf = { state, load, openFile, setScale, goTo, saveEdit };
  // Opened from Sqiril's Files page with a file: open that one straight away; otherwise show the list.
  if (state.sqiril.file) { await openFile(state.sqiril.file.path, state.sqiril.file.name); return; }
  showList();
}
main();
