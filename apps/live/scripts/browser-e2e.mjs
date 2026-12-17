// Browser work uses a fresh temporary profile. Only an explicit --online
// flag sends the public sample pair/terms to external data sources.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { verifyOrder } from '../src/verify.mjs';
import { resultsCSV } from '../src/export.mjs';
const { chromium } = createRequire(import.meta.url)(process.env.COMMIT_PLAYWRIGHT || 'playwright');
const url = process.argv[2] || 'http://127.0.0.1:4320',
  dir = resolve(process.argv[3] || '.local/browser');
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) throw Error('This test creates orders. Use a loopback server.');
const online = process.argv.includes('--online');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.COMMIT_CHROME || undefined,
  args: ['--disable-background-networking', '--disable-dev-shm-usage'],
});
const report = {
  started: new Date().toISOString(),
  browser: browser.version(),
  online,
  screens: [],
  orders: [],
  errors: [],
};
const save = () => writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
async function tab(ctx) {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => report.errors.push(e.message));
  p.on('console', (m) => {
    if (m.type() === 'error') report.errors.push(m.text());
  });
  return p;
}
async function capture(p, id) {
  const measure = await p.evaluate(() => ({
    width: innerWidth,
    contentWidth: document.documentElement.scrollWidth,
    pricesFit: [...document.querySelectorAll('.rate b')].every((e) => {
      const r = document.createRange();
      r.selectNodeContents(e);
      return r.getClientRects().length === 1;
    }),
  }));
  assert(measure.contentWidth <= measure.width + 1, 'Horizontal overflow: ' + id);
  assert(measure.pricesFit, 'Broken price: ' + id);
  // A single viewport avoids duplicate compositor tiles in long mobile captures.
  const size = p.viewportSize();
  try {
    const height = Math.ceil(await p.evaluate(() => document.documentElement.scrollHeight));
    if (height > size.height) await p.setViewportSize({ width: size.width, height: height + 2 });
    await p.screenshot({ path: join(dir, id + '.png') });
  } finally {
    await p.setViewportSize(size);
  }
  report.screens.push({ id, ...measure });
  save();
}
async function book(service, mode, width, decision, batch = false) {
  const label = service + '-' + mode;
  const ctx = await browser.newContext({
    viewport: { width, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    acceptDownloads: true,
  });
  const page = await tab(ctx);
  await page.goto(url + '/reserve?service=' + service);
  await page.waitForSelector('#proceed');
  assert.equal(await page.locator('.service.selected').getAttribute('data-service'), service);
  if (batch) {
    await page.click('#add');
    await page.check('#multi');
    await page.fill('#queries', 'RFC 9110\nEIP-712');
  }
  if (mode !== 'live') {
    await page.click('#advanced summary');
    await page.selectOption('#mode', mode);
    await page.selectOption('#timeout', service === 'rfc' ? '2000' : '8000');
  }
  await page.waitForSelector('#capacity:not(:empty)');
  await capture(page, label + '-form');
  await page.click('#proceed');
  await page.waitForSelector('#ttl', { timeout: 6000 });
  await capture(page, label + '-quote');
  await page.click('#proceed');
  await page.waitForURL('**/orders/rsv_*', { timeout: 10000 });
  await page.waitForSelector('#countbox strong');
  const path = new URL(page.url()).pathname,
    id = path.split('/').at(-1);
  const { order } = await (await ctx.request.get(url + '/api/live/orders/' + id)).json().then((o) => o.quote);
  const start = order.start * 1000;
  assert(start > Date.now());
  assert.equal(order.service, service);
  assert.equal(order.mode, mode);
  if (batch) assert.deepEqual(order.queries, ['RFC 9110', 'EIP-712']);
  await capture(page, label + '-reserved');
  await page.close();
  console.log('Reserved then closed', label, id, new Date(start).toISOString());
  // The only page is closed across the start boundary. The scheduled time
  // must therefore be observed by the server without browser polling.
  await pause(Math.max(0, start - Date.now() + 3500));
  const next = await tab(ctx);
  await next.goto(url + '/orders');
  await next.locator('a[href="' + path + '"]').click();
  await next.waitForSelector('#accept', { timeout: 55000 });
  await capture(next, label + '-review');
  if (decision === 'appeal') {
    await next.click('.appeal summary');
    await next.selectOption('#reason', 'source');
    await next.click('#appeal');
  } else await next.click('#accept');
  await next.waitForSelector('.complete');
  await next.click('#verify');
  await next.waitForFunction(
    () => document.querySelector('#verified')?.textContent.includes('核验通过'),
    null,
    { timeout: 7000 }
  );
  const [download] = await Promise.all([next.waitForEvent('download'), next.click('#export')]);
  const file = join(dir, label + '.json');
  await download.saveAs(file);
  const o = JSON.parse(readFileSync(file)),
    proof = await verifyOrder(o);
  assert.equal(o.id, id);
  assert.equal(o.decision.type, decision);
  assert.equal(proof.final, true);
  assert(o.attempts[0].started >= start && o.attempts[0].started - start < 3500);
  assert.equal(o.attempts[0].job.role, 'primary');
  if (mode === 'timeout') {
    assert.equal(o.attempts[0].code, 'TIMEOUT');
    assert.equal(o.results[0].role, 'backup');
  }
  if (mode === 'invalid') {
    assert.equal(o.attempts[0].code, 'CONTENT');
    assert.equal(o.results[0].role, 'backup');
  }
  if (mode === 'unavailable') {
    assert.equal(o.close.assets.refund, o.quote.amounts.executionBudget);
    assert.equal(o.close.assets.earned, 0);
  } else assert.equal(proof.delivered, batch ? 2 : 1);
  assert.equal(await next.locator('.attempt').count(), o.attempts.length);
  await capture(next, label + '-settled');
  if (proof.delivered) {
    const [table] = await Promise.all([next.waitForEvent('download'), next.click('#csv')]);
    const csvPath = join(dir, label + '.csv');
    await table.saveAs(csvPath);
    assert.equal(readFileSync(csvPath, 'utf8'), resultsCSV(o));
    if (service === 'market') assert.equal(resultsCSV(o).trim().split('\n').length, 61);
  }
  await next.goto(url + '/learn?order=' + id);
  await next.waitForFunction(() => document.querySelector('#learnstatus')?.textContent.includes('当前会话'));
  for (let i = 0; i < 8; i++) {
    await next.locator('[data-step="' + i + '"]').click();
    assert.equal(
      await next.locator('#walk h2').textContent(),
      [
        '服务注册',
        '时段与报价',
        '四方签约',
        '占位和托管',
        '定时派发',
        '接管与验证',
        '验收与复核',
        '结算与复算',
      ][i]
    );
    if (i === 4 || i === 7) await capture(next, label + '-step' + i);
  }
  await next.setInputFiles('#file', file);
  await next.waitForFunction(() => document.querySelector('#learnstatus')?.textContent.includes('本机复核'));
  assert((await next.locator('#walk').textContent()).includes((o.close.wallet / 1000000).toFixed(3)));
  await next.goto(url + path);
  await next.waitForSelector('.complete');
  await next.click('a.back');
  await next.click('[data-filter=settled]');
  await next.waitForSelector('a[href="' + path + '"]');
  await capture(next, label + '-list');
  report.orders.push({
    id,
    label,
    width,
    decision,
    proof,
    startLag: o.attempts[0].started - start,
    responses: o.attempts.map((a) => [a.job.role, a.code, a.http, a.elapsed]),
    amounts: o.close.assets,
  });
  console.log('Settled & verified', label, o.id, proof.delivered, o.close.wallet);
  await ctx.close();
  save();
}
try {
  const scenarios = [
    ['rfc', 'live', 1340, 'accept', true],
    ['rfc', 'timeout', 390, 'appeal'],
    ['rfc', 'invalid', 1024, 'accept'],
    ['rfc', 'unavailable', 360, 'appeal'],
  ];
  if (online) scenarios.push(['market', 'live', 1360, 'accept'], ['papers', 'timeout', 414, 'accept']);
  const out = await Promise.allSettled(scenarios.map((a) => book(...a)));
  for (const [i, s] of out.entries())
    if (s.status === 'rejected') report.errors.push([scenarios[i], s.reason.stack]);
  assert.deepEqual(report.errors, []);
  report.completed = new Date().toISOString();
} finally {
  save();
  await browser.close();
}
