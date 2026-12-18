// A real wall-clock test. No scenario switch, fake time or external upstream.
// Only the test's own loopback primary connection is delayed. The underlying
// provider produces a valid answer, but the HTTP client receives it too late.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { openDatabase } from '../src/db.mjs';
import { openProvider } from '../src/providers.mjs';
import { marketplace } from '../src/orders.mjs';
import { verifyOrder } from '../src/verify.mjs';

test(
  'live mode: a valid primary response held past the SLA cannot undo takeover or earn twice',
  { timeout: 35000 },
  async (t) => {
    const sql = openDatabase(':memory:');
    const release = Promise.withResolvers();
    let desk, relay, primary, backup;
    const responses = [];
    const jobs = [];
    const token = 'local-fixture';
    t.after(async () => {
      release.resolve();
      relay?.close();
      relay?.closeAllConnections();
      await desk?.stop();
      primary?.close();
      backup?.close();
      await sql.close();
    });
    primary = await openProvider('primary', token);
    backup = await openProvider('backup', token);
    relay = createServer((req, res) => {
      const response = (async () => {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = Buffer.concat(chunks);
        const job = JSON.parse(body.toString());
        jobs.push(job);
        const original = await fetch('http://127.0.0.1:' + primary.port + '/execute', {
          method: 'POST',
          body,
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          redirect: 'error',
          signal: AbortSignal.timeout(4000),
        });
        const text = await original.text();
        const produced = Date.now();
        await release.promise;
        // Do not release the genuine response until after the backup has been paid.
        const disconnected = res.destroyed;
        if (!disconnected) {
          res.writeHead(original.status, { 'content-type': 'application/json' });
          res.end(text);
        }
        return { status: original.status, answer: JSON.parse(text), produced, disconnected };
      })().catch((err) => {
        res.destroy();
        return { error: err.message };
      });
      responses.push(response);
    });
    relay.listen(0, '127.0.0.1');
    await once(relay, 'listening');
    desk = await marketplace(sql, {
      slots: {
        primary: { role: 'primary', port: relay.address().port, token },
        backup: { role: 'backup', port: backup.port, token },
      },
      auto: true,
    });
    const account = privateKeyToAccount(generatePrivateKey());
    const owner = 'test-buyer';
    const q = await desk.quote({ query: 'RFC 9110', mode: 'live', timeoutMs: 1500, leadSeconds: 10 });
    const intent = { quoteId: q.quoteId, buyer: account.address };
    const { typed } = await desk.prepare(owner, intent);
    const { id } = await desk.book(owner, { ...intent, signature: await account.signTypedData(typed) });
    const read = () => desk.view(owner, id);
    await pause(Math.max(0, q.order.start * 1000 - Date.now()));
    let o = await read();
    const end = Date.now() + 6000;
    while (o.status !== 'review' && Date.now() < end) {
      await pause(120);
      o = await read();
    }
    assert.equal(o.status, 'review');
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].mode, 'live');
    assert.deepEqual(
      o.attempts.map((a) => [a.job.role, a.job.mode, a.code]),
      [
        ['primary', 'live', 'TIMEOUT'],
        ['backup', 'live', 'PASS'],
      ]
    );
    const [first, last] = o.attempts;
    assert(first.elapsed >= 1500 && last.started >= first.ended);
    assert.equal(first.reply, null);
    assert.equal(last.reply.output.results[0].title, 'HTTP Semantics');
    const accept = () => desk.decide(owner, id, { type: 'accept' });
    const [a, b] = await Promise.all([accept(), accept()]);
    assert.deepEqual(a, b);
    const settled = await read();
    release.resolve();
    const [late] = await Promise.all(responses);
    assert(!late.error, late.error);
    assert.equal(late.status, 200);
    assert.equal(late.answer.output.results[0].title, 'HTTP Semantics');
    assert(late.produced < first.started + 1500, 'expected timely computation and late transmission');
    assert(late.disconnected, 'the client should have stopped waiting for the primary');
    await pause(750);
    const final = await read();
    assert.equal(final.status, 'settled');
    assert.equal(final.attempts.length, 2);
    assert.deepEqual(final.close, settled.close);
    assert.deepEqual(final.events, settled.events);
    assert.equal(final.events.filter((e) => e.action === 'settled').length, 1);
    assert.equal(final.results.length, 1);
    assert.equal(final.results[0].role, 'backup');
    assert.deepEqual(
      [final.close.assets.earned, final.close.assets.penaltyP, final.close.assets.net],
      [10000, 20000, 30000]
    );
    const proof = await verifyOrder(final);
    assert(proof.final && proof.delivered === 1 && proof.wallet === 970000);
    t.diagnostic(
      JSON.stringify({
        mode: 'live',
        slaMs: 1500,
        primaryComputedMs: late.produced - first.started,
        waitedMs: first.elapsed,
        backupMs: last.elapsed,
        delivered: proof.delivered,
        earnings: final.close.assets.earned,
        net: final.close.assets.net,
        settlements: 1,
      })
    );
  }
);
