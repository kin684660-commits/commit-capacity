import test from 'node:test';
import assert from 'node:assert/strict';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { hash } from '../src/protocol.mjs';
import { openDatabase } from '../src/db.mjs';
import { openProvider, attemptHTTP } from '../src/providers.mjs';
import { marketplace, taskFor, parseInput } from '../src/orders.mjs';
import { rank, analyze, check, provide } from '../src/services.mjs';
async function rig(t, mod = {}) {
  const sql = openDatabase(':memory:');
  let wall = 1800000000000;
  const now = () => wall,
    slots = {};
  for (const role of ['primary', 'backup'])
    slots[role] = { ...(await openProvider(role, 'test', { now, ...mod })), role, token: 'test' };
  let desk = await marketplace(sql, { slots, now, auto: false });
  t.after(async () => {
    await desk.stop();
    Object.values(slots).forEach((s) => s.close());
    await sql.close();
  });
  async function prepared(quote, owner = 'A') {
    const account = privateKeyToAccount(generatePrivateKey()),
      buyer = account.address;
    const { typed } = await desk.prepare(owner, { quoteId: quote.quoteId, buyer });
    return { quoteId: quote.quoteId, buyer, signature: await account.signTypedData(typed) };
  }
  async function place(input = {}, owner = 'A') {
    const q = await desk.quote(input);
    const r = await desk.book(owner, await prepared(q, owner));
    return { q, id: r.id, read: () => desk.view(owner, r.id) };
  }
  return {
    sql,
    get desk() {
      return desk;
    },
    now,
    set: (s) => {
      wall = s * 1000;
    },
    slots,
    place,
    prepared,
    restart: async () => {
      await desk.stop();
      desk = await marketplace(sql, { slots, auto: false, now });
    },
    drain: async (n = 4) => {
      for (let i = 0; i < n; i++) await desk.drain();
    },
  };
}
test('full slot rejects a second signed order but exactly touching slots are independent', async (t) => {
  const x = await rig(t);
  const input = { quantity: 20, windowSec: 300, start: '2027-01-15T08:00:30.000Z' };
  input.start = new Date(x.now() + 30000).toISOString();
  const [q1, q2] = await Promise.all([x.desk.quote(input), x.desk.quote(input)]);
  const all = await Promise.all([x.prepared(q1), x.prepared(q2)]);
  const r = await Promise.allSettled(all.map((b) => x.desk.book('A', b)));
  assert.equal(r.filter((s) => s.status === 'fulfilled').length, 1);
  assert.equal(r.find((s) => s.status === 'rejected').reason.code, 'NO_CAPACITY');
  const next = await x.place({ ...input, start: q1.window.end });
  assert.equal(next.q.order.start, q1.order.end);
  assert.equal(x.sql.one('SELECT count(*) n FROM blocks').n, 3);
});
test('concurrent retries of one signed booking debit once and cannot cross sessions', async (t) => {
  const x = await rig(t),
    q = await x.desk.quote({}),
    b = await x.prepared(q);
  await assert.rejects(x.desk.book('B', b), (e) => e.code === 'BAD_SIGNATURE');
  const [a, c] = await Promise.all([x.desk.book('A', b), x.desk.book('A', b)]);
  assert.equal(a.id, c.id);
  assert.equal(c.repeated, true);
  await assert.rejects(x.desk.view('B', a.id), (e) => e.status === 404);
  await assert.rejects(x.desk.decide('B', a.id, { type: 'accept' }), (e) => e.status === 404);
  assert.equal(x.sql.one('SELECT count(*) n FROM orders').n, 1);
  assert.equal(x.sql.one('SELECT count(*) n FROM blocks').n, 2);
});
test('expiry, actor mismatch, no early review or execution', async (t) => {
  const x = await rig(t),
    one = await x.place(),
    q = await x.desk.quote({}),
    b = await x.prepared(q);
  await x.drain();
  assert.equal((await one.read()).attempts.length, 0);
  await assert.rejects(x.desk.decide('A', one.id, { type: 'accept' }), /尚未/);
  x.set(q.deadline + 1);
  await assert.rejects(x.desk.book('A', b), (e) => e.code === 'EXPIRED');
});
for (const [mode, expected, net, reason] of [
  ['live', 'primary', 50000, 'PASS'],
  ['timeout', 'backup', 30000, 'TIMEOUT'],
  ['invalid', 'backup', 30000, 'CONTENT'],
  ['unavailable', null, 0, 'UNAVAILABLE'],
]) {
  test('full ledger path · ' + mode, async (t) => {
    const x = await rig(t),
      o = await x.place({ mode, timeoutMs: 1000, query: 'Named Data Networking' });
    x.set(o.q.order.start);
    await x.drain();
    const r = await o.read();
    assert.equal(r.status, 'review');
    assert.equal(r.attempts[0].code, reason);
    assert.equal(r.results[0].role, expected);
    if (mode === 'timeout') assert(r.attempts[0].elapsed >= 1000);
    if (mode === 'invalid') assert.equal(r.attempts[0].http, 200);
    const [first, second] = await Promise.all([1, 2].map(() => x.desk.decide('A', o.id, { type: 'accept' })));
    assert.deepEqual(first, second);
    assert.equal(first.settled.net, net);
    const f = await o.read();
    assert.equal(f.close.wallet, 1000000 - net);
    assert.equal(hash(f.evidence), f.close.typed.message.evidenceHash);
    assert.equal(f.close.state.status, 2);
    assert.equal(f.events.at(-1).action, 'settled');
    await assert.rejects(
      x.desk.decide('A', o.id, { type: 'appeal', reason: 'count' }),
      (e) => e.status === 409
    );
  });
}
test('failed minimum count gets a refund without misreporting an outage', async (t) => {
  const x = await rig(t),
    o = await x.place({ query: 'RFC 9110', minResults: 3 });
  x.set(o.q.order.start);
  await x.drain();
  const r = await o.read();
  assert.deepEqual(
    r.attempts.map((a) => a.code),
    ['INSUFFICIENT', 'INSUFFICIENT']
  );
  x.set(r.review / 1000);
  await x.drain();
  const f = await o.read();
  assert.equal(f.decision.type, 'automatic');
  assert.equal(f.close.assets.credit, 10000);
  assert.equal(f.close.assets.penaltyP, 0);
});
test('multiple independent calls observe minimum interval and single charge', async (t) => {
  const x = await rig(t),
    o = await x.place({ queries: ['HTTP', 'TLS', 'RFC 9110'] });
  for (let i = 0; i < 3; i++) {
    x.set(o.q.order.start + i);
    await x.drain();
    assert.equal((await o.read()).attempts.length, i + 1);
  }
  const a = await x.desk.decide('A', o.id, { type: 'accept' });
  assert.equal(a.accepted, 3);
  assert.equal(a.settled.net, 70000);
});
test('crash after dispatch never retries uncertain side effect under a second key', async (t) => {
  const x = await rig(t),
    o = await x.place();
  x.set(o.q.order.start);
  const r = x.sql.load(o.id),
    a = { job: taskFor(r, 0, 'primary'), started: x.now(), code: 'RUNNING' };
  r.status = 'running';
  r.attempts.push(a);
  x.sql.save(r);
  x.sql.run(
    'INSERT INTO attempts(id,oid,idx,role,started,body) VALUES(?,?,0,?,?,?)',
    a.job.attemptId,
    r.id,
    'primary',
    x.now(),
    JSON.stringify(a)
  );
  await x.restart();
  await x.drain();
  const f = await o.read();
  assert.deepEqual(
    f.attempts.map((a) => a.code),
    ['UNCERTAIN', 'PASS']
  );
  assert.equal(f.results[0].role, 'backup');
  assert.equal(f.events.filter((e) => e.action === 'recovered').length, 1);
  const s = await x.desk.decide('A', o.id, { type: 'accept' });
  assert.equal(s.settled.penaltyP, 0);
});
test('window missed while offline refunds unused execution, no provider accusation', async (t) => {
  const x = await rig(t),
    o = await x.place({ quantity: 2 });
  x.set(o.q.order.end);
  await x.restart();
  await x.drain();
  const r = await o.read();
  assert.equal(r.attempts.length, 0);
  x.set(r.review / 1000);
  await x.drain();
  assert.equal((await o.read()).close.assets.net, 40000);
});
test('revalidation detects corrupted evidence and blocks payment', async (t) => {
  const x = await rig(t),
    o = await x.place();
  x.set(o.q.order.start);
  await x.drain();
  const r = x.sql.load(o.id);
  r.attempts[0].reply.output.results[0].title = 'WRONG';
  x.sql.save(r);
  await x.desk.decide('A', o.id, { type: 'appeal', reason: 'source' });
  const f = await o.read();
  assert.equal(f.decision.corrections, 1);
  assert.equal(f.close.assets.earned, 0);
  assert.equal(f.close.assets.refund, 10000);
});
test('market rows must be contiguous, fresh and valid; fit is reproducible', () => {
  const now = 1800000000000,
    bars = Array.from({ length: 60 }, (_, i) => [now - (60 - i) * 3600000, 10, i % 2 ? 12 : 11, 9, 10]);
  const m = analyze(bars, now);
  assert.equal(m.samples, 60);
  assert.equal(m.highCount, 30);
  assert.throws(() => analyze(bars, now + 7200000), /STALE/);
  assert.throws(() => analyze(bars.slice(1), now), /SAMPLES/);
  bars[10][2] = 8;
  assert.throws(() => analyze(bars, now), /BAR/);
});
test('signed inputs reject non-whitelisted sources, impossible time windows and invalid dates', () => {
  for (const data of [
    { service: 'x' },
    { service: 'toString' },
    { service: 'market', query: 'http://localhost' },
    { quantity: 21 },
    { start: 'bad' },
    { quantity: 20, windowSec: 60 },
    { timeoutMs: 9000 },
    { mode: 'global-fault' },
    { queries: ['a'], quantity: 2 },
    { minResults: 6 },
  ])
    assert.throws(() => parseInput(data, 1800000000));
});
test('verify query, nonce, source URL, result and DOI identity before payment', async () => {
  const job = {
    attemptId: 'example',
    query: 'Named data networking',
    role: 'primary',
    service: 'papers',
    minResults: 1,
  };
  const reply = await provide(job, {
    get: async () => ({
      message: { items: [{ DOI: '10.1234/Test', title: [job.query], issued: { 'date-parts': [[2021]] } }] },
    }),
  });
  assert.equal(check(job, reply, reply.at, reply.at), 'PASS');
  for (const key of ['attemptId', 'query', 'role', 'url'])
    assert.equal(check(job, { ...reply, [key]: 'other' }, reply.at, reply.at), 'IDENTITY');
  reply.output.results[0].year = 1980;
  assert.equal(check(job, reply, reply.at, reply.at), 'CONTENT');
  assert.equal(rank('RFC 9110', 'backup')[0].key, 'RFC 9110');
});
test('provider HTTP memoizes an in-flight job and rejects changed payload for same key', async (t) => {
  let calls = 0;
  const x = await rig(t, {
    get: async () => {
      calls++;
      return { message: { items: [] } };
    },
  });
  const job = {
    attemptId: 'x',
    index: 0,
    service: 'papers',
    query: 'HTTP',
    role: 'primary',
    timeoutMs: 1000,
    mode: 'live',
    minResults: 1,
  };
  const post = (j) => attemptHTTP(x.slots.primary, j, x.now(), x.now() + 2000, x.now);
  const [a, b] = await Promise.all([post(job), post(job)]);
  assert.equal(a.replyHash, b.replyHash);
  assert.equal(calls, 1);
  assert.equal((await post({ ...job, query: 'TLS' })).http, 409);
});

test('offline verifier checks raw headers, receipts, logs, quantities, delivery and both balances', async (t) => {
  const { verifyOrder } = await import('../src/verify.mjs');
  const x = await rig(t),
    o = await x.place({ mode: 'invalid' });
  assert.equal((await verifyOrder(await o.read())).signatures, 4);
  x.set(o.q.order.start);
  await x.drain();
  await x.desk.decide('A', o.id, { type: 'appeal', reason: 'count' });
  const order = await o.read(),
    proof = await verifyOrder(order);
  assert.equal(proof.signatures, 5);
  assert(proof.final);
  assert.equal(proof.delivered, 1);
  for (const tamper of [
    (s) => s.open.wallet++,
    (s) => (s.close.block.receipts[0].raw = '0x12'),
    (s) => (s.open.block.header = '0x01'),
    (s) => (s.close.block.stateRoot = '0x00'),
    (s) => (s.close.block.receipts[0].rlp = '0x01'),
    (s) => (s.close.block.receipts[0].logs[0].event = 'Spoofed'),
    (s) => (s.attempts[1].reply.output.results[0].title = 'Replacement'),
    (s) => s.close.wallet++,
    (s) => (s.results[0].accepted = false),
    (s) => (s.decision.type = 'automatic'),
    (s) => (s.quote.order.queries[0] = 'fake'),
    (s) => s.events.splice(1, 1),
    (s) => (s.close = null),
  ]) {
    const fake = structuredClone(order);
    tamper(fake);
    await assert.rejects(verifyOrder(fake));
  }
});

test('calendar validation rejects impossible or ambiguous windows and supports equivalent time zones', () => {
  const t = Date.parse('2027-02-28T00:00:00Z') / 1000;
  for (const start of [
    '2027-02-29T04:00:00Z',
    '2027-02-30T04:00:00Z',
    '2027-03-01T04:00:00',
    '2027-03-01T24:00:00+00:00',
  ]) {
    assert.throws(() => parseInput({ start }, t), { code: 'START' });
  }
  const local = parseInput({ start: '2027-02-28T08:01:00+08:00' }, t);
  const utc = parseInput({ start: '2027-02-28T00:01:00.000Z' }, t);
  assert.equal(local.start, t + 60);
  assert.deepEqual(local, utc);
  assert.throws(
    () => parseInput({ window: { start: '2027-03-01T00:00:00Z', end: '2027-02-29T00:01:00Z' } }, t),
    { code: 'END' }
  );
});
