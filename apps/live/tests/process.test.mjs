// Exercise an actual process termination while one provider is in flight.
// Use an exclusively owned test directory and an ephemeral loopback port.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { intent } from '../src/protocol.mjs';
import { verifyOrder } from '../src/verify.mjs';
const entry = fileURLToPath(new URL('../.build/server.mjs', import.meta.url));
test(
  'process loss during a primary attempt: restore wallet/session, accept one backup and settle only once',
  { timeout: 65000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'commit-restart-'));
    let child,
      url,
      cookie = '';
    async function stop(signal) {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      const exit = once(child, 'exit');
      child.kill(signal);
      await exit;
    }
    t.after(async () => {
      await stop('SIGTERM');
      rmSync(dir, { recursive: true, force: true });
    });
    async function boot() {
      child = spawn(process.execPath, ['--experimental-sqlite', entry], {
        cwd: dir,
        env: { PATH: process.env.PATH, COMMIT_LIVE_PORT: '0', COMMIT_LIVE_DB: join(dir, 'process.sqlite') },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let error = '',
        stdout = '';
      child.stderr.on('data', (d) => (error += d.toString().slice(0, 500)));
      child.stdout.on('data', (d) => (stdout += d.toString().slice(0, 500)));
      for (let i = 0; i < 140; i++) {
        const found = stdout.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (found) {
          url = found[0];
          return;
        }
        if (child.exitCode !== null) break;
        await pause(50);
      }
      throw Error('server startup failed ' + error.slice(-450));
    }
    async function request(path, body) {
      const r = await fetch(url + '/api/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { cookie, 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(5000),
      });
      if (path === 'live/session') cookie = r.headers.get('set-cookie').split(';')[0];
      const ret = await r.json();
      assert.equal(r.status, 200, ret.error?.message);
      return ret;
    }
    await boot();
    const session = await request('live/session', {});
    const q = await request('capacity/quote', {
      query: 'RFC 9110',
      leadSeconds: 10,
      timeoutMs: 6000,
      mode: 'timeout',
    });
    const actor = privateKeyToAccount(generatePrivateKey()),
      buyer = actor.address;
    const signed = {
      buyer,
      quoteId: q.quoteId,
      signature: await actor.signTypedData(intent(q, buyer, session.sessionHash)),
    };
    const r = await request('reservations', signed),
      route = 'live/orders/' + r.id;
    await pause(Math.max(0, q.order.start * 1000 - Date.now() - 200));
    async function until(status) {
      for (let i = 0; i < 90; i++) {
        const o = await request(route);
        if (o.status === status) return o;
        await pause(100);
      }
      throw Error('did not observe ' + status);
    }
    const before = await until('running');
    assert.equal(before.attempts[0].job.role, 'primary');
    await stop('SIGKILL');
    await boot();
    const restored = await until('review');
    assert.deepEqual(
      restored.attempts.map((a) => a.code),
      ['UNCERTAIN', 'PASS']
    );
    assert.equal(restored.results[0].role, 'backup');
    const decision = await request(route + '/decision', { type: 'accept' });
    assert.equal(decision.settled.net, 50000);
    assert.equal(decision.settled.penaltyP, 0);
    await stop('SIGTERM');
    await boot();
    assert.equal((await request('reservations', signed)).repeated, true);
    const end = await request(route);
    assert.equal(end.attempts.length, 2);
    assert.equal(end.events.filter((e) => e.action === 'recovered').length, 1);
    assert.equal(end.events.filter((e) => e.action === 'settled').length, 1);
    assert.equal((await verifyOrder(end)).delivered, 1);
  }
);
