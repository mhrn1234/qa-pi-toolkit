// Phone-sized end-to-end check of the app in headless Chrome, with the workbook
// script running in memory behind a fake sync address.
// Run: node tests/e2e.js  (needs Playwright and Chrome)
const { chromium, devices } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { execFileSync } = require('child_process');
execFileSync('node', [path.join(__dirname, '../scripts/build_apps_script.js')]);
const { load } = require('./gas-mock.js');

const root = path.join(__dirname, '..');
const shots = process.env.SHOTS || '/tmp/qa-shots';
fs.mkdirSync(shots, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(root, p.replace('/qa-pi-toolkit', ''));
  if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

(async () => {
  await new Promise(r => server.listen(8765, r));
  const env = load(require('./fixtures/workbook.json'));
  env.props.SYNC_TOKEN = 'secret';
  env.ctx.drawRecheckQueue();
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
  const context = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => { errors.push(String(e)); console.log('PAGEERROR', String(e)); });
  page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text()); });
  page.on('response', r => { if (r.status() >= 400) console.log('HTTP', r.status(), r.url()); });
  await page.route('https://script.google.com/**', async route => {
    const out = env.ctx.doPost({ postData: { contents: route.request().postData() } });
    await route.fulfill({ status: 200, contentType: 'application/json', body: out.text, headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  const base = 'http://localhost:8765/qa-pi-toolkit/app/';
  await page.goto(base);
  await page.waitForSelector('#goScore');
  await page.screenshot({ path: `${shots}/1-home.png` });

  // Settings and first sync
  await page.click('#goSettings');
  await page.fill('#url', 'https://script.google.com/macros/s/TEST/exec');
  await page.fill('#token', 'secret');
  await page.click('#save');
  await page.waitForFunction(() => window.QAApp.state.lastSync !== '');
  const queueLen = await page.evaluate(() => window.QAApp.state.queue.length);
  assert.ok(queueLen > 0, 'queue pulled');

  // Score a voice call, counting taps
  let taps = 0;
  const tap = async sel => { taps++; await page.click(sel); };
  const t0 = Date.now();
  await tap('#goScore');
  await tap('#channel button[data-v="voice"]');
  await page.fill('#ref', 'CALL-20261208-0001'); taps++;
  await page.fill('#agent', 'A014'); taps++;
  await page.fill('#team', 'T2'); taps++;
  for (const type of ['compliance', 'customer', 'business']) await tap(`[data-allpass="${type}"]`);
  for (const id of ['S2', 'C1', 'P1', 'P3', 'E1', 'E2']) await tap(`button[data-item="${id}"][data-v="2"]`);
  await tap('button[data-item="C1"][data-v="1"]');
  await page.screenshot({ path: `${shots}/2-score.png`, fullPage: false });
  assert.strictEqual(await page.textContent('#footer .score'), '92.5'); // C1 at 1 of 2 loses half of its 15 weight
  // customer detail warning blocks saving
  await page.fill('#comment', 'customer asked to call 0812 3456 7890');
  assert.ok(await page.isDisabled('#saveEval'));
  await page.fill('#comment', 'Good empathy, wording on fees could be tighter.');
  await tap('#saveEval');
  await page.waitForSelector('#goScore');
  const scoreSeconds = (Date.now() - t0) / 1000;
  await page.waitForFunction(() => window.QAApp.state.evals.every(e => e._synced));
  const ev = env.sheets['Evaluations'];
  const H = ev.rows[0];
  const own = ev.rows.find(r => r[H.indexOf('interaction_ref')] === 'CALL-20261208-0001');
  assert.ok(own, 'own evaluation reached the workbook');
  assert.strictEqual(own[H.indexOf('mode')], 'Own');

  // Blind recheck that finds a missed critical error
  await page.click('#goRecheck');
  await page.screenshot({ path: `${shots}/3-queue.png` });
  const q = await page.evaluate(() => window.QAApp.state.queue.findIndex(x => ['G1', 'G2', 'G3', 'G4'].every(c => x[c] === 'Pass')));
  await page.click(`[data-i="${q}"]`);
  const html = await page.content();
  assert.ok(!html.includes('Analyst scores'), 'analyst scores hidden');
  for (const type of ['compliance', 'customer', 'business']) await page.click(`[data-allpass="${type}"]`);
  await page.click('button[data-item="G2"][data-v="Fail"]');
  const visible = await page.$$eval('.card[data-item]', els => els.map(e => e.dataset.item));
  for (const id of visible.filter(i => /^(S2|C1|P\d|E\d)$/.test(i))) await page.click(`button[data-item="${id}"][data-v="1"]`);
  await page.click('#saveEval');
  await page.waitForSelector('table.cmp');
  assert.ok(await page.isVisible('.alert'), 'missed critical banner');
  await page.screenshot({ path: `${shots}/4-compare.png`, fullPage: true });
  await page.waitForFunction(() => window.QAApp.state.evals.every(e => e._synced));
  const rc = ev.rows.find(r => r[H.indexOf('mode')] === 'Recheck' && String(r[0]).startsWith('EV-'));
  assert.strictEqual(rc[H.indexOf('status')], 'Correction');
  await page.click('#done');

  // Capacity matches the published Erlang C example
  await page.click('#goCap');
  await page.waitForSelector('.kpi.big b');
  assert.strictEqual(await page.textContent('.kpi.big b'), '20');
  await page.screenshot({ path: `${shots}/5-capacity.png` });
  await page.fill('#name', 'Published example');
  await page.click('#saveSc');

  // Offline: score, see it pending, come back online and sync
  await page.click('#back');
  await context.setOffline(true);
  await page.click('#goScore');
  await page.fill('#ref', 'CHAT-OFFLINE-1');
  await page.click('#channel button[data-v="chat"]');
  for (const type of ['compliance', 'customer', 'business']) await page.click(`[data-allpass="${type}"]`);
  const vis2 = await page.$$eval('.card[data-item]', els => els.map(e => e.dataset.item));
  for (const id of vis2.filter(i => /^(S2|C1|P\d|E\d)$/.test(i))) await page.click(`button[data-item="${id}"][data-v="2"]`);
  await page.click('#saveEval');
  await page.waitForSelector('#goScore');
  const pend = await page.textContent('#syncText');
  assert.ok(/not synced/i.test(pend), 'pending badge: ' + pend);
  await page.screenshot({ path: `${shots}/6-offline.png` });
  await context.setOffline(false);
  await page.evaluate(() => window.QAApp.sync(true));
  await page.waitForFunction(() => window.QAApp.state.evals.every(e => e._synced) && window.QAApp.state.scenarios.every(s => s._synced));
  assert.ok(ev.rows.some(r => r[H.indexOf('interaction_ref')] === 'CHAT-OFFLINE-1'));
  assert.ok(env.sheets['Capacity scenarios'].rows.some(r => r[2] === 'Published example'));

  // Reload with the network off: the app still opens from its cache
  await context.setOffline(true);
  await page.reload();
  await page.waitForSelector('#goScore');
  await context.setOffline(false);

  assert.deepStrictEqual(errors, []);
  console.log(JSON.stringify({ ok: true, taps, scoreSeconds, shots }));
  await browser.close();
  server.close();
})().catch(e => { console.error(e); process.exit(1); });
