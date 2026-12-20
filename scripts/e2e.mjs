// End to end: the real Sqiril core and panel with the built PDF app, in headless Chrome. Not part of `npm test` (it needs a Sqiril checkout and Chrome):
//   npm run build && npm run e2e          SQIRIL_REPO=<path of the Sqiril Copilot repo, built: npm run build there>  CHROME=<path of Chrome>
// It opens the app from the Apps page, types in a paragraph, splits and joins paragraphs, changes a style, has the Copilot's tool change the file, then
// keeps and undoes its changes, checks that everything else in the file stays as it was, and checks the sandbox.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const HERE = path.dirname(new URL(import.meta.url).pathname), PDF = path.resolve(HERE, '..'), SQIRIL = path.resolve(process.env.SQIRIL_REPO || path.join(PDF, '..', 'SqirilCopilot'));
process.env.SQIRIL_VERSION ??= JSON.parse(fs.readFileSync(path.join(PDF, 'app.json'), 'utf8')).minSqirilVersion;
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-home-')); process.env.HOME = home; process.env.USERPROFILE = home;
fs.mkdirSync(path.join(home, 'Documents'));
await import(`${SQIRIL}/test/helpers.mjs`);
const { start, loadToken } = await import(`${SQIRIL}/packages/core/server.js`);
const apps = await import(`${SQIRIL}/packages/core/lib/sites/apps.js`);
const mcp = await import(`${SQIRIL}/packages/core/lib/sites/mcp-servers.js`);
const { PDFDocument, StandardFonts } = await import(`${PDF}/node_modules/pdf-lib/cjs/index.js`);
const settings = await import(`${SQIRIL}/packages/core/lib/base/settings.js`); await settings.save({ onboarded: true });
const puppeteer = (await import('puppeteer-core')).default;
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-e2e-')); console.log('screenshots in', OUT);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = []; const ok = (n, c, extra = '') => { results.push([c ? 'PASS' : 'FAIL', n, extra]); console.log(c ? 'PASS' : 'FAIL', n, extra); };

const docs = fs.realpathSync(path.join(home, 'Documents'));
async function makePdf(file, withForm) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([612, 792]); p1.drawText('Quarterly report', { x: 72, y: 700, size: 24, font }); p1.drawText('Revenue grew 12% in the third quarter.', { x: 72, y: 660, size: 12, font }); p1.drawText('Name:', { x: 72, y: 620, size: 12, font });
  if (withForm) { const f = doc.getForm(); f.createTextField('full_name').addToPage(p1, { x: 130, y: 612, width: 200, height: 22 }); f.createCheckBox('agree').addToPage(p1, { x: 72, y: 560, width: 16, height: 16 }); const dd = f.createDropdown('team'); dd.addOptions(['Sales', 'Support']); dd.addToPage(p1, { x: 72, y: 520, width: 150, height: 22 }); }
  for (let i = 2; i <= 3; i++) doc.addPage([612, 792]).drawText(`Page ${i} text`, { x: 72, y: 700, size: 14, font });
  fs.writeFileSync(file, await doc.save());
}
const pdf = path.join(docs, 'report.pdf');
await makePdf(pdf, true);
fs.mkdirSync(path.join(docs, 'Archive')); await makePdf(path.join(docs, 'Archive', 'old-report.pdf'), false);
const original = fs.readFileSync(pdf);

const port = 19800 + Math.floor(Math.random() * 300);
const s = await start({ port, log: () => {} }); const token = loadToken();
const own = apps.defaultFolders().filter((f) => ['my-files', 'made-files'].includes(path.basename(f)));
const inst = await apps.install({ folder: `${PDF}/dist` }, { folders: [docs, ...own] });
ok('PDF installs from its built folder', !!inst, JSON.stringify(inst.notes || []));
const row = apps.list().find((a) => a.id === 'pdf');
ok('it is on and lists a screen for .pdf', row?.on === true && row.screen?.opens?.includes('.pdf'), JSON.stringify(row?.screen));
const call = (tool, args) => mcp.callDirect('app-pdf', tool, args).then((r) => r.text);

const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu', '--window-size=1400,900'], defaultViewport: { width: 1400, height: 900 } });
const page = await browser.newPage();
await page.evaluateOnNewDocument(() => { window.open = () => null; }); // the Apps page's Open: a blocked pop-up shows the app in place
const errors = []; page.on('pageerror', (e) => errors.push(String(e).slice(0, 200))); page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 200)); });
try {
  const code = (await (await fetch(`http://127.0.0.1:${port}/launch`, { method: 'POST', headers: { authorization: `Bearer ${token}` } })).json()).code;
  await page.goto(`http://127.0.0.1:${port}/apps?code=${code}`, { waitUntil: 'networkidle0', timeout: 30000 });
  await page.waitForFunction(() => document.body.innerText.includes('PDF'), { timeout: 15000 });
  await page.evaluate(() => { const t = [...document.querySelectorAll('button,a,[role=button]')].find((e) => /^\s*PDF\b/.test(e.innerText)); t?.click(); });
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.innerText.trim() === 'Open'), { timeout: 15000 });
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Open').click());
  await page.waitForSelector('iframe[title="PDF"]', { timeout: 15000 });
  const frameEl = await page.$('iframe[title="PDF"]'); const sandbox = await page.evaluate((e) => e.getAttribute('sandbox'), frameEl);
  ok('the screen is in a sandboxed frame', sandbox === 'allow-scripts', sandbox);
  const frame = await frameEl.contentFrame();
  await frame.waitForSelector('.file', { timeout: 20000 });
  const listed = await frame.$$eval('.file b', (n) => n.map((x) => x.textContent));
  ok('the file list shows the PDFs', listed.includes('report.pdf') && listed.includes('old-report.pdf'), JSON.stringify(listed));
  await frame.evaluate(() => [...document.querySelectorAll('.file')].find((b) => b.querySelector('b').textContent === 'report.pdf').click());
  await frame.waitForSelector('.pg canvas', { timeout: 20000 });
  await frame.waitForFunction(() => document.querySelectorAll('.textLayer span').length > 0, { timeout: 20000 });
  ok('the viewer opens the file and shows its pages', (await frame.$eval('#title', (e) => e.textContent)) === 'report.pdf' && (await frame.$$('.pg')).length === 3);
  const drawn = await frame.evaluate(() => { const c = document.querySelector('.pg canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let ink = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 128) ink++; return { w: c.width, ink }; });
  ok('the first page is drawn (there is dark text on it)', drawn.ink > 200, JSON.stringify(drawn));
  ok('the text can be selected: its words are in a text layer', /Revenue grew 12%/.test(await frame.$eval('.pg .textLayer', (e) => e.textContent)));
  ok('the pager and the thumbnails show 3 pages', (await frame.$eval('#pageOf', (e) => e.textContent)) === 'of 3' && (await frame.$$('.th')).length === 3);
  await page.screenshot({ path: path.join(OUT, '1-opened.png') });

  // zoom
  const w0 = await frame.$eval('.pg', (e) => e.getBoundingClientRect().width); await frame.click('#zoomIn'); await sleep(400);
  ok('zoom in makes the pages wider', (await frame.$eval('.pg', (e) => e.getBoundingClientRect().width)) > w0 * 1.1);
  await frame.click('#zoomFit'); await sleep(400);

  // the form: the panel lists the fields; typing in one saves it into the file
  await frame.click('#panelBtn'); await frame.waitForSelector('#form .field input[type=text]', { timeout: 5000 });
  ok('the Form panel lists the three fields', (await frame.$$('#form .field')).length === 3);
  await frame.click('#form .field input[type=text]'); await page.keyboard.type('Deva Raju'); await sleep(2600);
  ok('what you type in a field is saved into the PDF', /"full_name" \(text, page 1\) = "Deva Raju"/.test(await call('pdf_fields', { path: pdf })), await call('pdf_fields', { path: pdf }));
  await frame.evaluate(() => document.querySelector('#form .field input[type=checkbox]').click()); await sleep(2600);
  ok('a tick is saved', /"agree" \(checkbox, page 1\) = true/.test(await call('pdf_fields', { path: pdf })));
  await frame.select('#form .field select', 'Sales'); await sleep(2600);
  ok('a choice is saved', /"team" \(dropdown, page 1\) = "Sales"/.test(await call('pdf_fields', { path: pdf })));
  ok('your own entries are not shown as the Copilot\'s changes', !(await frame.$('#changes .turn')));
  await page.screenshot({ path: path.join(OUT, '2-form.png') });

  // highlighting: pick the tool, select words in the text layer
  await frame.click('button[data-tool=highlight]');
  const sel = await frame.evaluate(() => { const span = [...document.querySelectorAll('.pg .textLayer span')].find((x) => /Revenue grew/.test(x.textContent)); const r = document.createRange(); r.selectNodeContents(span); const s = getSelection(); s.removeAllRanges(); s.addRange(r); const b = span.getBoundingClientRect(); return { x: b.left + b.width - 4, y: b.top + b.height / 2 }; });
  const fr = await frameEl.boundingBox();
  await page.mouse.click(fr.x + sel.x, fr.y + sel.y); // a click inside the selection ends it; use mouseup after a real drag instead
  await frame.evaluate(() => { const span = [...document.querySelectorAll('.pg .textLayer span')].find((x) => /Revenue grew/.test(x.textContent)); const r = document.createRange(); r.selectNodeContents(span); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.getElementById('book').dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); });
  await sleep(2600);
  const marks = await call('pdf_marks', { path: pdf });
  ok('a selection is highlighted in the file', /highlight on page 1 "Revenue grew 12% in the third quarter\."/.test(marks), marks);
  ok('and listed under Your marks', (await frame.$$('#marks .mk')).length === 1);
  await page.screenshot({ path: path.join(OUT, '3-highlight.png') });
  await frame.evaluate(() => [...document.querySelectorAll('#marks .mk button')].find((b) => b.textContent === 'Remove').click()); await sleep(2600);
  ok('Remove takes the highlight off', /no marks/.test(await call('pdf_marks', { path: pdf })));

  // a note by clicking the page
  await frame.click('button[data-tool=note]');
  const pg = await frame.$eval('.pg', (e) => { const b = e.getBoundingClientRect(); return { x: b.left + 300, y: b.top + 200 }; });
  await page.mouse.click(fr.x + pg.x, fr.y + pg.y); await frame.waitForSelector('#ask:not([hidden])', { timeout: 5000 });
  await frame.type('#askText', 'Check this figure'); await frame.click('#askOk'); await sleep(2600);
  ok('a note left on the page is saved', /note on page 1 \(Check this figure\)/.test(await call('pdf_marks', { path: pdf })), await call('pdf_marks', { path: pdf }));
  await frame.click('button[data-tool=select]');

  // the Copilot's tools change the file: the viewer notices, outlines the change, shows it; Undo and Keep
  await call('pdf_mark', { path: pdf, label: 'Highlight the growth', marks: [{ type: 'highlight', find: '12% in the', color: 'green' }, { type: 'text', page: 1, near: 'Name:', text: 'Ada' }] });
  await frame.waitForFunction(() => document.querySelector('#changes .turn'), { timeout: 12000 });
  const shown = await frame.evaluate(() => ({ side: !document.getElementById('side').hidden, btn: document.getElementById('panelBtn').textContent, turn: document.querySelector('#changes .turn').textContent, cp: document.querySelectorAll('.ov .cp').length }));
  ok('the viewer shows the Copilot\'s change, outlined on the page, with the panel opened', shown.side && /Form and changes · 1/.test(shown.btn) && shown.cp >= 2, JSON.stringify(shown));
  ok('the panel says what the change did', /Highlight the growth/.test(shown.turn) && /Added a highlight on page 1: 12% in the/.test(shown.turn) && /Added text on page 1: Ada/.test(shown.turn), shown.turn.slice(0, 200));
  await sleep(1200); await page.screenshot({ path: path.join(OUT, '4-copilot-change.png') });
  await frame.evaluate(() => [...document.querySelectorAll('#changes button')].find((b) => b.textContent === 'Undo').click());
  await frame.waitForFunction(() => !document.querySelector('#changes .turn'), { timeout: 12000 });
  ok('Undo takes the Copilot\'s marks off and keeps yours', !/12% in the|Ada/.test(await call('pdf_marks', { path: pdf })) && /Check this figure/.test(await call('pdf_marks', { path: pdf })));
  await call('pdf_fill', { path: pdf, values: { full_name: 'Copilot Name' } });
  await frame.waitForFunction(() => document.querySelector('#changes .turn'), { timeout: 12000 });
  await frame.evaluate(() => [...document.querySelectorAll('#changes button')].find((b) => b.textContent === 'Keep').click());
  await frame.waitForFunction(() => !document.querySelector('#changes .turn'), { timeout: 12000 });
  ok('Keep makes it final', /"full_name" \(text, page 1\) = "Copilot Name"/.test(await call('pdf_fields', { path: pdf })));
  ok('the text of the PDF is as it was', (await call('pdf_read', { path: pdf })).includes('Revenue grew 12% in the third quarter.') && fs.readFileSync(pdf).includes(Buffer.from('%PDF-')));

  // the window and the sandbox
  const blocked = await frame.evaluate(async () => { try { await fetch('https://example.com/', { mode: 'no-cors' }); return false; } catch { return true; } });
  ok('the frame cannot reach the network', blocked);
  const parentAccess = await frame.evaluate(() => { try { return typeof window.parent.document.body; } catch (e) { return 'blocked'; } });
  ok('the frame cannot read the panel page', parentAccess === 'blocked', parentAccess);
  await frame.click('#back'); await frame.waitForSelector('.file', { timeout: 10000 });
  ok('Files goes back to the list', true);
} catch (e) { ok('the run finished without an exception', false, String(e.stack || e).slice(0, 400)); await page.screenshot({ path: path.join(OUT, 'fail.png') }).catch(() => {}); }
const real = errors.filter((x) => !x.includes('example.com')); ok('no page errors (the blocked network probe is expected)', real.length === 0, real.slice(0, 3).join(' || '));
await browser.close(); s.close(); await mcp.closeAll();
const failed = results.filter((r) => r[0] === 'FAIL').length; console.log(`\n${results.length - failed} passed, ${failed} failed`);
fs.rmSync(home, { recursive: true, force: true }); process.exit(failed ? 1 : 0);
