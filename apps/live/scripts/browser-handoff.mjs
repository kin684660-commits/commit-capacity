// Reproduce the documented *HTTP* input to the September quote entry.
// Never attribute this direct request to a marketplace or paid wallet.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { verifyOrder } from '../src/verify.mjs';
const { chromium } = createRequire(import.meta.url)(process.env.COMMIT_PLAYWRIGHT || 'playwright');
const [url = 'http://127.0.0.1:4320', output = '.local/handoff'] = process.argv.slice(2);
assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
const dir = resolve(output);
mkdirSync(dir, { recursive: true, mode: 0o700 });
const chrome = await chromium.launch({
  executablePath: process.env.COMMIT_CHROME || undefined,
  headless: true,
  args: ['--disable-background-networking'],
});
const report = { started: new Date(), channel: 'direct HTTP only', screens: [], errors: [] };
try {
  const input = { quantity: 3, query: 'okx x layer' };
  const quote = await fetch(url + '/api/capacity/quote', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  }).then((r) => r.json());
  assert.equal(quote.reservationUrl, url + '/reserve#offer=' + quote.quoteId + '.' + quote.termsHash);
  const ctx = await chrome.newContext({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  const page = await ctx.newPage();
  let attempts = 0;
  page.on('request', (r) => {
    if (r.url().endsWith('/api/reservations')) attempts++;
  });
  page.on('pageerror', (e) => report.errors.push(e.message));
  const broken = quote.reservationUrl.slice(0, -1) + (quote.reservationUrl.endsWith('a') ? 'b' : 'a');
  await page.goto(broken);
  await page.getByText('这份报价无法继续').waitFor();
  assert.equal(await page.locator('#offer-sign').count(), 0);
  // Start a new document, as a real handoff from the API consumer would.
  await page.goto('about:blank');
  await page.goto(quote.reservationUrl);
  await page.waitForSelector('#offer-sign');
  assert.deepEqual(await page.locator('.offer-tasks li').allTextContents(), Array(3).fill(input.query));
  for (const w of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width: w, height: 890 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: w, height: height + 2 });
    await page.screenshot({ path: join(dir, 'handoff-' + w + '.png') });
    report.screens.push(w);
  }
  assert.equal(attempts, 0);
  const list = await ctx.request.get(url + '/api/live/orders').then((r) => r.json());
  assert.equal(list.orders.length, 0);
  await page.click('#offer-sign');
  await page.waitForURL('**/orders/rsv_*');
  assert.equal(attempts, 1);
  const path = new URL(page.url()).pathname;
  const dup = await ctx.newPage();
  await dup.goto(quote.reservationUrl);
  await dup.getByText('这份报价无法继续').waitFor();
  assert.equal(await dup.locator('#offer-sign').count(), 0);
  await dup.close();
  await page.waitForSelector('#accept', { timeout: 145000 });
  await page.click('#accept');
  await page.waitForSelector('.complete');
  const order = await ctx.request.get(url + '/api/live' + path).then((r) => r.json());
  assert.equal(order.quote.quoteId, quote.quoteId);
  assert.equal(order.quote.termsHash, quote.termsHash);
  assert.equal(order.quote.order.quantity, 3);
  const proof = await verifyOrder(order);
  assert.equal(proof.final, true);
  assert.equal(proof.delivered, 3);
  assert.deepEqual(report.errors, []);
  writeFileSync(join(dir, 'http-handoff.json'), JSON.stringify(order, null, 2) + '\n', { mode: 0o600 });
  Object.assign(report, {
    id: order.id,
    completed: new Date(),
    input,
    proof,
    prepaid: order.quote.amounts.buyerTotal,
    requests: attempts,
    changedLink: 'blocked',
    reusedLink: 'blocked',
  });
  console.log(JSON.stringify(report));
} finally {
  writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await chrome.close();
}
