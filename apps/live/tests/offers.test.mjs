import test from 'node:test';
import assert from 'node:assert/strict';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { keccak256, recoverTransactionAddress } from 'viem';
import { bootstrap, reserve } from '../src/evm.mjs';
import { openDatabase } from '../src/db.mjs';
import { marketplace, makeQuote, parseInput } from '../src/orders.mjs';
import { defaultOffers, validateOffers, activeCatalog } from '../src/offers.mjs';
import { intent, verifyQuote, hash } from '../src/protocol.mjs';

async function authorize(desk, q, owner) {
  const a = privateKeyToAccount(generatePrivateKey()),
    buyer = a.address;
  return { quoteId: q.quoteId, buyer, signature: await a.signTypedData(intent(q, buyer, owner)) };
}
test('both operator roles publish signed catalog transactions; price mismatch suspends a service', async (t) => {
  const sql = openDatabase(':memory:');
  t.after(() => sql.close());
  const offers = defaultOffers();
  offers.backup.prices.papers = 16000;
  offers.backup.units = 4;
  offers.primary.parallel = 2;
  const c = await bootstrap(sql, 1800000000, offers);
  const s = c.catalog;
  assert.equal(s.offerHash, hash(offers));
  assert.deepEqual(Object.keys(s.services), ['rfc', 'market']);
  assert.equal(s.capacity, 4);
  assert.equal(s.parallel, 2);
  for (const [i, receipt] of s.receipts.entries()) {
    assert.equal(receipt.hash, keccak256(receipt.raw));
    assert.equal(await recoverTransactionAddress({ serializedTransaction: receipt.raw }), i ? c.b : c.p);
    assert.equal(receipt.logs[0].event, 'Offered');
  }
  assert.throws(
    () => makeQuote(sql, c, { service: 'papers' }, 1800000001),
    (e) => e.code === 'UNLISTED'
  );
  assert.throws(
    () => makeQuote(sql, c, { quantity: 5 }, 1800000001),
    (e) => e.code === 'NO_CAPACITY'
  );
  const count = () => sql.one('SELECT count(*) n FROM blocks').n;
  await bootstrap(sql, 1800000001, offers);
  assert.equal(count(), 1);
  const changed = structuredClone(offers);
  changed.primary.prices.papers = 16000;
  const next = await bootstrap(sql, 1800000002, changed);
  assert.equal(count(), 2);
  const q = makeQuote(sql, next, { service: 'papers' }, 1800000003);
  assert.equal(q.amounts.unitPrice, 16000);
  assert.equal(q.amounts.buyerTotal, 56000);
  assert(verifyQuote(q));
  assert.deepEqual(await bootstrap(sql, 1800000004), next);
});
test('re-pricing cancels a stale unsigned slot, never modifies an already funded order', async (t) => {
  const sql = openDatabase(':memory:');
  let time = 1800000000000;
  const now = () => time;
  let desk = await marketplace(sql, { auto: false, now, slots: {} });
  t.after(async () => {
    await desk.stop();
    await sql.close();
  });
  const a = await desk.quote({}),
    b = await desk.quote({}),
    body = await authorize(desk, b, 'actor');
  const booked = await desk.book('actor', await authorize(desk, a, 'actor'));
  await desk.stop();
  time += 2000;
  const offers = defaultOffers();
  offers.primary.prices.rfc = 0;
  desk = await marketplace(sql, { now, offers, auto: false, slots: {} });
  await assert.rejects(desk.book('actor', body), (e) => e.code === 'OFFER_CHANGED');
  await assert.rejects(desk.quote({}), (e) => e.code === 'UNLISTED');
  assert.equal((await desk.view('actor', booked.id)).quote.termsHash, a.termsHash);
  time = a.order.end * 1000;
  await desk.drain();
  await desk.decide('actor', booked.id, { type: 'accept' });
  assert.equal((await desk.view('actor', booked.id)).close.assets.refund, 10000);
});
test('EVM blocks an overbooking even if a caller skips the SQL inventory check', async (t) => {
  const sql = openDatabase(':memory:');
  t.after(() => sql.close());
  const now = 1800000000,
    config = defaultOffers();
  config.backup.units = 3;
  const c = await bootstrap(sql, now, config);
  async function issue(n) {
    const q = makeQuote(sql, c, { quantity: n }, now),
      body = await authorize(null, q, 'actor');
    return sql.transaction(() => reserve(sql, q, intent(q, body.buyer, 'actor'), body.signature, now));
  }
  await issue(3);
  const head = sql.one('SELECT hash FROM blocks ORDER BY height DESC LIMIT 1').hash;
  await assert.rejects(issue(1), (e) => e.code === 'NO_CAPACITY');
  assert.equal(sql.one('SELECT hash FROM blocks ORDER BY height DESC LIMIT 1').hash, head);
});
test('offer parsing rejects unknown adapters, unsupported amounts and URL injection', () => {
  for (const action of [
    (v) => (v.primary.units = 21),
    (v) => (v.backup.parallel = 7),
    (v) => (v.backup.prices.rfc = 150),
    (v) => (v.primary.url = 'http://example.org'),
    (v) => (v.backup.prices.foreign = 1),
  ]) {
    const v = defaultOffers();
    action(v);
    assert.throws(() => validateOffers(v));
  }
  const off = defaultOffers();
  off.backup.prices.market = 0;
  assert.equal(activeCatalog(off).services.market, undefined);
  for (const v of [
    { unitPrice: 1 },
    { url: 'http://example.org' },
    { leadSeconds: 2, start: '2028-01-01Z' },
    { query: 'x', queries: ['x'] },
    { window: { end: 'x' } },
    { __unknown: false },
  ]) {
    assert.throws(() => parseInput(v, 1800000000));
  }
});
test('client rejects contradictory payment, identity, timing, SLA and provider fields', async (t) => {
  const sql = openDatabase(':memory:');
  t.after(() => sql.close());
  const now = 1800000000,
    c = await bootstrap(sql, now);
  const q = makeQuote(sql, c, { quantity: 1, query: 'HTTP' }, now);
  q.serverTime = now * 1000;
  const config = { ...c, ...c.catalog, source: { catalogHash: q.order.source }, testOnly: true };
  const input = {
    service: 'rfc',
    query: 'HTTP',
    timeoutMs: 5000,
    minResults: 1,
    mode: 'live',
    quantity: 1,
    leadSeconds: 20,
  };
  assert(verifyQuote(q, config, input));
  for (const f of [
    (a) => a.quantity++,
    (a) => (a.order.unitPrice = 1),
    (a) => (a.termsHash = '0x'),
    (a) => (a.amounts.buyerTotal = 1),
    (a) => (a.p = a.b),
    (a) => (a.providers.primary = 'not primary'),
    (a) => (a.window.start = a.window.end),
    (a) => (a.sla.maxAttempts = 9),
    (a) => (a.judge = a.p),
    (a) => (a.asset.testOnly = false),
  ]) {
    const changed = structuredClone(q);
    f(changed);
    assert(!verifyQuote(changed, config, input));
  }
  assert(!verifyQuote(q, config, { ...input, start: q.window.end }));
  assert(!verifyQuote(q, config, { ...input, query: 'TLS' }));
});
