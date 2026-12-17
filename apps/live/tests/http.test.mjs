import { listen } from '../src/server.mjs';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { intent, verifyQuote } from '../src/protocol.mjs';
import { resolve, join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyOrder } from '../src/verify.mjs';
const root = fileURLToPath(new URL('../.build/', import.meta.url));
const json = (data = {}, headers = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(data),
});
async function rig(t, options = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'commit-http-'));
  const settings = { root, dbFile: resolve(folder, 'runtime.sqlite'), version: 'spec-0.2', ...options };
  let instance = await listen(settings);
  t.after(async () => {
    await instance.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const request = (path, init) => fetch(instance.origin + path, init);
  async function session() {
    const r = await request('/api/live/session', json());
    const cookie = r.headers.get('set-cookie').split(';')[0],
      { sessionHash } = await r.json();
    return {
      cookie,
      sessionHash,
      post: (p, data) => request(p, json(data, { cookie })),
      get: (p) => request(p, { headers: { cookie } }),
    };
  }
  return {
    request,
    session,
    get server() {
      return instance;
    },
    restart: async () => {
      await instance.close();
      instance = await listen(settings);
    },
  };
}
test('HTTP health and inventory, legacy quotation, cache validators and sealed admin surface', async (t) => {
  const { request } = await rig(t);
  const health = await request('/api/health'),
    h = await health.json();
  assert.equal(health.status, 200);
  assert(h.ok && h.testOnly && h.block === 1 && h.scheduler.active && h.providers.backup.ok);
  assert.equal(health.headers.get('x-commit-version'), 'spec-0.2');
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.match(health.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const cfg = await (await request('/api/config')).json(),
    doc = await (await request('/api/openapi.json')).json();
  assert.equal(cfg.chainId, 31337);
  assert.equal(cfg.contestChainId, 1952);
  assert.equal(cfg.rpc, undefined);
  assert(doc.paths['/api/reservations'].post && doc.paths['/api/live/registry'].get);
  const registry = await (await request('/api/live/registry')).json();
  assert.equal(registry.offerHash, cfg.offerHash);
  assert.equal(registry.receipts.length, 2);
  const slots = () =>
    request('/api/live/slots')
      .then((r) => r.json())
      .then((x) => x.slots[0].units);
  const before = await slots();
  const q = await request(
    '/api/capacity/quote',
    json({ query: 'okx x layer', quantity: 3 }, { origin: 'https://external.invalid' })
  );
  assert.equal(q.headers.get('access-control-allow-origin'), '*');
  assert.equal(q.headers.get('set-cookie'), null);
  assert(verifyQuote(await q.json(), cfg));
  assert.equal((await (await request('/api/capacity/quote?quantity=3&query=HTTP')).json()).quantity, 3);
  assert.equal(await slots(), before);
  assert.equal((await request('/api/capacity/quote', { method: 'OPTIONS' })).status, 204);
  const page = await request('/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Commit/);
  assert.equal((await request('/', { headers: { 'if-none-match': page.headers.get('etag') } })).status, 304);
  assert.equal((await request('/orders', { method: 'HEAD' })).status, 200);
  assert.equal((await request('/evidence/run_510deba24b1d')).status, 200);
  const history = await (await request('/api/history')).json();
  assert.equal(history.checkpoints.length, 5);
  for (const path of [
    '/api/admin/outbox',
    '/api/auth/dev-session',
    '/api/admin/recover',
    '/.env',
    '/server.mjs',
    '/agent.mjs',
    '/contracts.json',
    '/live.sqlite',
    '/src/evm.mjs',
    '/api/private',
  ]) {
    assert.equal((await request(path)).status, 404);
  }
  assert.equal((await request('/api/admin/warp', json())).status, 404);
});
test('HTTP rejects invalid fields, overlong body, cross-origin session creation, cookie forgery and replay', async (t) => {
  const { request, session } = await rig(t);
  const q = '/api/capacity/quote';
  assert.equal((await request(q, { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await request(q, json({ query: 'x'.repeat(12500) }))).status, 413);
  assert.equal((await request(q, json([]))).status, 400);
  assert.equal((await request(q, json({ price: '0' }))).status, 400);
  assert.equal(
    (await request('/api/live/session', json({}, { origin: 'https://external.invalid' }))).status,
    403
  );
  assert.equal((await request('/api/live/orders')).status, 401);
  const s = await session(),
    other = await session();
  assert.equal((await request('/api/live/orders', { headers: { cookie: s.cookie + '.extra' } })).status, 401);
  const quote = await (await request(q, json({ query: 'RFC 9110' }))).json();
  const actor = privateKeyToAccount(generatePrivateKey()),
    buyer = actor.address,
    quoteId = quote.quoteId;
  const { typed } = await (await s.post('/api/live/prepare', { buyer, quoteId })).json();
  assert.deepEqual(typed, intent(quote, buyer, s.sessionHash));
  const body = { buyer, quoteId, signature: await actor.signTypedData(typed) };
  assert.equal((await other.post('/api/reservations', body)).status, 403);
  const [a, b] = await Promise.all([s.post('/api/reservations', body), s.post('/api/reservations', body)]);
  assert(a.ok && b.ok);
  const [oa, ob] = await Promise.all([a.json(), b.json()]);
  assert.equal(oa.id, ob.id);
  assert(oa.repeated || ob.repeated);
  const route = '/api/live/orders/' + oa.id;
  assert.equal((await other.get(route)).status, 404);
  assert.equal((await other.post(route + '/decision', { type: 'accept' })).status, 404);
  assert.equal((await s.post(route + '/decision', { type: 'accept' })).status, 409);
  assert.equal((await s.post(route + '/decision', { type: 'automatic' })).status, 400);
  assert.equal((await other.post('/api/reservations', body)).status, 409);
  assert.equal((await (await s.get('/api/live/orders')).json()).orders.length, 1);
  const read = await (await s.get(route)).json();
  assert.equal(read.owner, undefined);
  assert.equal((await verifyOrder(read)).signatures, 4);
  assert(!JSON.stringify(read).includes(s.cookie));
  assert(!JSON.stringify(read).includes(s.sessionHash));
});
test('the web engine restarts on disk, restores the signed session, dispatches and settles once', async (t) => {
  // Reserve against an earlier wall clock. On reboot the real provider
  // workers and the scheduler both use actual UTC within the open window.
  let at = Date.now() - 37000;
  const rigging = await rig(t, { now: () => at ?? Date.now(), auto: false });
  const s = await rigging.session();
  const q = await (
    await rigging.request('/api/capacity/quote', json({ query: 'HTTP', mode: 'invalid' }))
  ).json();
  const actor = privateKeyToAccount(generatePrivateKey()),
    buyer = actor.address;
  const body = {
    buyer,
    quoteId: q.quoteId,
    signature: await actor.signTypedData(intent(q, buyer, s.sessionHash)),
  };
  const r = await (await s.post('/api/reservations', body)).json();
  const route = '/api/live/orders/' + r.id;
  at = null;
  await rigging.restart();
  for (let i = 0; i < 3; i++) await rigging.server.desk.drain();
  const ready = await (await s.get(route)).json();
  assert.equal(ready.status, 'review');
  assert.deepEqual(
    ready.attempts.map((a) => a.code),
    ['CONTENT', 'PASS']
  );
  await rigging.restart();
  const decide = () => s.post(route + '/decision', { type: 'appeal', reason: 'source' });
  assert((await decide()).ok);
  assert((await decide()).ok);
  assert.equal((await s.post(route + '/decision', { type: 'accept' })).status, 409);
  await rigging.restart();
  const final = await (await s.get(route)).json();
  assert.equal(final.status, 'settled');
  assert.equal(final.events.filter((e) => e.action === 'settled').length, 1);
  assert.equal((await verifyOrder(final)).wallet, 970000);
});
test('quota limits live quote volume and resets with the clock', async (t) => {
  let now = 1800000000000;
  const { request } = await rig(t, { now: () => now });
  for (let i = 0; i < 60; i++)
    assert.equal((await request('/api/capacity/quote?service=market')).status, 200);
  assert.equal((await request('/api/capacity/quote?service=market')).status, 429);
  now += 60001;
  assert.equal((await request('/api/capacity/quote?service=market')).status, 200);
});
