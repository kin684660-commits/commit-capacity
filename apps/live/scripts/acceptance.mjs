// Two independent buyers, one slot, one query. No login or external upstream requests.
// Public test orders require an explicit opt-in. Never retry a reservation or a decision.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { verifyOrder } from '../src/verify.mjs';
import { resultsCSV } from '../src/export.mjs';

const [target = 'http://127.0.0.1:4320', parent = '.local/acceptance'] = process.argv.slice(2);
const online = target === '--public-test';
if (!online && !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(target)) {
  throw Error('Use a loopback URL or --public-test for the Commit test site only.');
}
const url = online ? 'https://commit.jibai.site' : new URL(target).origin;
const { chromium } = createRequire(import.meta.url)(process.env.COMMIT_PLAYWRIGHT || 'playwright');
const modes = ['live', 'timeout'];
const query = 'RFC 9110';
const quotePath = '/api/capacity/quote';
async function api(path, data) {
  const r = await fetch(url + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(14000),
    ...(data
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }
      : {}),
  });
  assert(r.ok, path + ' HTTP ' + r.status);
  return r.json();
}
const h = await api('/api/health');
assert(h.ok && h.testOnly === true && h.asset === 'tCOM' && h.network === 'embedded' && h.chainId === 31337);
assert(
  h.db && h.providers.primary.ok && h.providers.backup.ok && h.scheduler.active && !h.scheduler.lastError
);
mkdirSync(resolve(parent), { recursive: true, mode: 0o700 });
const dir = mkdtempSync(join(resolve(parent), online ? 'public-' : 'local-'));
const save = (name, obj) =>
  writeFileSync(join(dir, name + '.json'), JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 });
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.COMMIT_CHROME || undefined,
  args: ['--disable-background-networking', '--disable-sync', '--no-first-run'],
});
const report = {
  url,
  version: h.version,
  chainId: h.chainId,
  started: h.serverTime,
  stock: [],
  orders: {},
  browser: browser.version(),
  errors: [],
  pass: false,
};
function log(text) {
  save('report', report);
  console.log(text);
}
log('Evidence ' + dir);
async function readOrder(run) {
  const r = await run.ctx.request.get(url + '/api/live/orders/' + run.row.id, {
    maxRedirects: 0,
    timeout: 12000,
  });
  assert(r.ok(), 'order HTTP ' + r.status());
  const order = await r.json();
  assert.equal(order.id, run.row.id);
  return order;
}
function events(o, action) {
  return o.events.filter((e) => e.action === action).length;
}
function checkOpen(o) {
  assert.equal(o.open.state.status, 0);
  assert.equal(o.open.wallet, 950000);
  assert.equal(Number(o.open.state.escrow), 10000);
  assert.equal(Number(o.open.state.lockedBondP), 100000);
  assert.equal(Number(o.open.state.lockedBondB), 100000);
  assert.equal(events(o, 'reserved'), 1);
  const locks = o.open.block.receipts[0].logs.filter((l) => l.event === 'CapacityReserved');
  assert.deepEqual(
    locks.map(({ args }) => [Number(args.start), Number(args.end), Number(args.units)]),
    [[report.start, report.start + 60, 1]]
  );
}
function checkWork(o, mode, start) {
  const backup = mode === 'timeout';
  const a = o.attempts;
  assert.deepEqual(
    a.map((t) => [t.job.index, t.job.role, t.code]),
    backup
      ? [
          [0, 'primary', 'TIMEOUT'],
          [0, 'backup', 'PASS'],
        ]
      : [[0, 'primary', 'PASS']]
  );
  assert(a[0].started >= start * 1000 && a.at(-1).ended < (start + 60) * 1000);
  assert(
    a[0].started > report.pagesClosed && a.at(-1).ended <= o.delivered && o.delivered <= report.reopened,
    'Expected dispatch and delivery while all order tabs were closed'
  );
  if (backup) {
    assert(a[0].elapsed >= 2000 && a[1].started >= a[0].ended);
    assert.notEqual(a[0].job.attemptId, a[1].job.attemptId);
  }
  assert.equal(o.results.length, 1);
  assert.equal(o.results[0].role, backup ? 'backup' : 'primary');
  assert.equal(o.results[0].accepted, true);
  const doc = a.at(-1).reply.output.results[0];
  assert.equal(doc.key, query);
  assert.equal(doc.title, 'HTTP Semantics');
  assert.equal(events(o, 'attempt'), a.length);
}
async function finish(run) {
  const { mode, ctx, row } = run;
  const page = await ctx.newPage();
  await page.goto(url + '/orders/' + row.id);
  await page.waitForSelector('#accept', { timeout: 23500 });
  const review = await readOrder(run);
  assert.equal(review.status, 'review');
  assert.equal((await verifyOrder(review)).signatures, 4);
  assert(!review.close && !review.decision && events(review, 'settled') === 0);
  checkOpen(review);
  checkWork(review, mode, report.start);
  row.reviewObserved = review.serverTime;
  row.delivered = review.delivered;
  save(mode + '-review', review);
  await page.screenshot({ path: join(dir, mode + '-review.png'), fullPage: true });
  await page.click('#accept');
  await page.waitForSelector('.complete');
  await page.click('#verify');
  await page.waitForFunction(
    () => document.querySelector('#verified')?.textContent.includes('核验通过'),
    null,
    { timeout: 10000 }
  );
  const download = async (button, ext) => {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click(button)]);
    const file = join(dir, mode + ext);
    await dl.saveAs(file);
    return readFileSync(file, 'utf8');
  };
  const o = JSON.parse(await download('#export', '.json'));
  assert.equal(o.id, row.id);
  assert.equal(o.quote.termsHash, run.q.termsHash);
  checkOpen(o);
  checkWork(o, mode, report.start);
  assert.equal(o.decision.type, 'accept');
  assert.equal(o.decision.rechecked, true);
  assert(o.decision.at >= row.reviewObserved && o.decision.at < o.review);
  assert.equal(events(o, 'accept'), 1);
  assert.equal(events(o, 'settled'), 1);
  assert.equal(o.close.state.status, 2);
  for (const key of ['escrow', 'lockedBondP', 'lockedBondB']) assert.equal(Number(o.close.state[key]), 0);
  const penalty = mode === 'timeout' ? 20000 : 0;
  const a = o.close.assets;
  assert.deepEqual(
    [a.reservationFees, a.earned, a.refund, a.penaltyP, a.penaltyB, a.net],
    [40000, 10000, 0, penalty, 0, 50000 - penalty]
  );
  assert.equal(a.primaryIncome + a.backupIncome, a.reservationFees + a.earned);
  assert.equal(o.close.wallet, 950000 + penalty);
  const proof = await verifyOrder(o);
  assert(proof.final && proof.delivered === 1 && proof.signatures === 5);
  assert.equal(await download('#csv', '.csv'), resultsCSV(o));
  assert.equal(run.submits, 1);
  Object.assign(row, {
    proof,
    assets: a,
    attempts: o.attempts.map((t) => [t.job.role, t.code, t.elapsed]),
    blocks: [o.open.block.height, o.close.block.height],
    settled: o.settled,
  });
  await page.screenshot({ path: join(dir, mode + '-settled.png'), fullPage: true });
  log(mode + ' ' + row.id + ' ' + JSON.stringify(row.attempts) + ' net ' + a.net);
  await page.close();
}
try {
  const runs = await Promise.all(
    modes.map(async (mode) => {
      const ctx = await browser.newContext({
        locale: 'zh-CN',
        timezoneId: 'Asia/Shanghai',
        viewport: { width: 1360, height: 920 },
        acceptDownloads: true,
        serviceWorkers: 'block',
      });
      const row = (report.orders[mode] = {});
      const run = { ctx, row, mode, submits: 0 };
      ctx.on('page', (page) => page.on('pageerror', (e) => report.errors.push(e.message)));
      ctx.on('request', (r) => {
        if (r.url() === url + '/api/reservations' && r.method() === 'POST') run.submits++;
      });
      run.page = await ctx.newPage();
      await run.page.goto(url + '/reserve?service=rfc');
      await run.page.waitForSelector('#capacity:not(:empty)');
      await run.page.goto('about:blank');
      return run;
    })
  );
  const list = await api('/api/live/slots?quantity=1&windowSec=60');
  const slot = list.slots.find(
    (s) => s.start * 1000 >= list.serverTime + 53000 && s.units >= 2 && s.lanes >= 2
  );
  assert(slot, 'No slot for both test buyers');
  report.start = slot.start;
  const input = {
    service: 'rfc',
    query,
    start: new Date(slot.start * 1000).toISOString(),
    windowSec: 60,
    quantity: 1,
    minResults: 1,
    timeoutMs: 2000,
  };
  function sample(label, s, time, n) {
    report.stock.push({ label, units: s.units, lanes: s.lanes, at: time });
    log(label + ' stock ' + s.units + ' lanes ' + s.lanes);
    assert.deepEqual(
      [s.units, s.lanes],
      [slot.units - n, slot.lanes - n],
      'Slot changed unexpectedly, possibly due to concurrent demand'
    );
  }
  sample('before', slot, list.serverTime, 0);
  // Slot listings roll every 15 s. Use a non-binding quote to probe the *same* exact window.
  async function stock(label, n) {
    const snap = await api(quotePath, input);
    assert.equal(snap.order.start, slot.start);
    assert.equal(snap.order.end, slot.end);
    sample(label, snap.stock, snap.serverTime, n);
  }
  await Promise.all(
    runs.map(async (run) => {
      const { mode, page } = run;
      const q = (run.q = await api(quotePath, { ...input, mode }));
      assert.equal(q.reservationUrl, url + '/reserve#offer=' + q.quoteId + '.' + q.termsHash);
      assert(q.asset.testOnly && q.asset.chainId === 31337 && q.asset.symbol === 'tCOM');
      assert.deepEqual(
        [
          q.order.start,
          q.order.end,
          q.order.mode,
          q.order.queries,
          q.amounts.buyerTotal,
          q.sla.attemptTimeoutMs,
        ],
        [slot.start, slot.end, mode, [query], 50000, 2000]
      );
      save(mode + '-quote', q);
      await page.goto(q.reservationUrl);
      await page.waitForSelector('#offer-sign');
      assert.deepEqual(await page.locator('.offer-tasks li').allTextContents(), [query]);
      await page.screenshot({ path: join(dir, mode + '-quote.png'), fullPage: true });
    })
  );
  await stock('quoted', 0);
  for (const [i, run] of runs.entries()) {
    const { page, row, mode } = run;
    assert.equal(run.submits, 0);
    await page.click('#offer-sign');
    await page.waitForURL('**/orders/rsv_*', { timeout: 20000 });
    row.id = new URL(page.url()).pathname.split('/').at(-1);
    log(mode + ' submitted ' + row.id);
    await page.waitForSelector('#countbox strong');
    const reserved = await readOrder(run);
    assert.equal(reserved.quote.quoteId, run.q.quoteId);
    assert.equal(reserved.status, 'reserved');
    assert.equal(reserved.attempts.length, 0);
    assert.equal((await verifyOrder(reserved)).signatures, 4);
    checkOpen(reserved);
    row.buyer = reserved.buyer;
    row.created = reserved.created;
    save(mode + '-reserved', reserved);
    await page.screenshot({ path: join(dir, mode + '-reserved.png'), fullPage: true });
    await page.close();
    await stock(mode + '-reserved', i + 1);
  }
  assert.notEqual(runs[0].row.buyer, runs[1].row.buyer);
  assert(runs.every((r) => r.ctx.pages().length === 0));
  report.pagesClosed = (await api('/api/health')).serverTime;
  assert(report.pagesClosed < slot.start * 1000);
  log('Both tabs closed, server start ' + input.start);
  await wait(slot.start * 1000 - report.pagesClosed + 4500);
  report.reopened = (await api('/api/health')).serverTime;
  const completed = await Promise.allSettled(runs.map(finish));
  for (const item of completed) if (item.status === 'rejected') throw item.reason;
  const rows = Object.values(report.orders);
  assert(rows.every((r) => r.created < report.pagesClosed && report.reopened <= r.reviewObserved));
  assert.equal(new Set(rows.flatMap((r) => [r.proof.creation, r.proof.closing])).size, 4);
  assert.deepEqual(report.errors, []);
  report.pass = true;
  log('PASS: quotes, reservation, unattended execution, failover, manual acceptance and settlement.');
} finally {
  save('report', report);
  await browser.close();
}
