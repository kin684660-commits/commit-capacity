// Explicit opt-in. Creates real read-only tasks using public, non-personal queries.
// No keys or wallet accounts are imported. Save the result privately if needed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { startWorkers } from '../src/providers.mjs';
import { marketplace } from '../src/orders.mjs';
import { openDatabase } from '../src/db.mjs';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { setTimeout as delay } from 'node:timers/promises';
if (process.argv[2] !== '--public-read')
  throw Error('Run with --public-read to contact OKX, Crossref and OpenAlex.');
const dir = resolve(process.argv[3] || '.local/probe');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const sql = openDatabase(resolve(dir, 'probe.sqlite'));
const providers = await startWorkers(resolve('apps/live/.build/worker.mjs'));
const desk = await marketplace(sql, { slots: providers.slots });
try {
  const tracking = new Map(),
    owner = 'local-public-read';
  for (const [service, mode] of [
    ['market', 'live'],
    ['papers', 'live'],
    ['papers', 'timeout'],
    ['rfc', 'invalid'],
    ['rfc', 'live'],
  ]) {
    const acct = privateKeyToAccount(generatePrivateKey()),
      buyer = acct.address;
    const q = await desk.quote({
      service,
      mode,
      timeoutMs: service === 'rfc' ? 1000 : 8000,
      leadSeconds: 10,
      query: service === 'rfc' ? 'Named Data Networking' : undefined,
    });
    const { typed } = await desk.prepare(owner, { quoteId: q.quoteId, buyer });
    const r = await desk.book(owner, {
      quoteId: q.quoteId,
      buyer,
      signature: await acct.signTypedData(typed),
    });
    console.log('reserved', service, mode, r.id, q.window.start);
    tracking.set(r.id, service + '-' + mode);
  }
  const start = Date.now();
  while (tracking.size && Date.now() - start < 140000) {
    await delay(500);
    for (const [id, name] of tracking) {
      const o = await desk.view(owner, id);
      if (o.status === 'review' && name !== 'rfc-live') await desk.decide(owner, id, { type: 'accept' });
      if (o.status === 'settled') {
        writeFileSync(resolve(dir, name + '.json'), JSON.stringify(o, null, 2) + '\n');
        const output = o.attempts.find((a) => a.code === 'PASS')?.reply.output;
        console.log(
          name,
          JSON.stringify(o.attempts.map((a) => [a.job.role, a.code, a.elapsed, a.detail])),
          o.decision.type,
          o.close.block.receipts[0].hash,
          JSON.stringify(output?.results?.[0] || output?.metrics?.label || null)
        );
        tracking.delete(id);
        if (o.close.assets.earned === 0) process.exitCode = 2;
      }
    }
  }
  if (tracking.size) throw Error('Automatic delivery did not finish');
} finally {
  await desk.stop();
  await providers.close();
  await sql.close();
}
