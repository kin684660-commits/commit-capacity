// A minimal autonomous buyer. No wallet software or API secret is required.
// For automated smoke tests use the bundled .build/agent.mjs on Node 22.13+.
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { setTimeout as pause } from 'node:timers/promises';
import { writeFileSync } from 'node:fs';
import { intent, canonical, verifyQuote, SERVICES, SCENARIOS } from '../src/protocol.mjs';
import { verifyOrder } from '../src/verify.mjs';
const [
  base = 'http://127.0.0.1:4320',
  service = 'rfc',
  query = SERVICES[service]?.example,
  mode = 'live',
  decision = 'accept',
  file,
] = process.argv.slice(2);
function ensure(test, description) {
  if (!test) throw Error(description);
}
ensure(
  /^http:\/\/127\.0\.0\.1:\d+$/.test(base) || base === 'https://commit.jibai.site',
  'Use the Commit site or a loopback server'
);
ensure(Object.hasOwn(SERVICES, service) && SCENARIOS.includes(mode), 'Invalid service or mode');
ensure(['accept', 'appeal', 'automatic'].includes(decision), 'Choose accept, appeal or automatic');
let cookie = '';
async function api(path, body) {
  const r = await fetch(base + '/api/' + path, {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(16000),
    headers: { ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await r.json();
  if (!r.ok) throw Error('HTTP ' + r.status + ' ' + (data.error?.code || path));
  if (path === 'live/session') cookie = r.headers.get('set-cookie')?.split(';')[0] || '';
  return data;
}
const [cfg, session] = await Promise.all([api('config'), api('live/session', {})]);
ensure(
  cookie && session.sessionHash && cfg.testOnly && cfg.chainId === 31337 && cfg.network === 'embedded',
  'This client only signs for the isolated EVM'
);
const timeoutMs = service === 'rfc' ? 2000 : 8000;
const q = await api('capacity/quote', {
  service,
  query,
  mode,
  timeoutMs,
  quantity: 1,
  minResults: 1,
  leadSeconds: 10,
});
const o = q.order;
ensure(
  verifyQuote(q, cfg) &&
    cfg.registry === q.registry &&
    cfg.token === q.asset.address &&
    cfg.p === q.p &&
    cfg.b === q.b &&
    cfg.judge === q.judge &&
    cfg.services[service].unit === q.amounts.unitPrice &&
    q.amounts.buyerTotal <= 70000 &&
    o.mode === mode &&
    o.service === service &&
    o.timeoutMs === timeoutMs &&
    o.quantity === 1 &&
    o.minResults === 1 &&
    canonical(o.queries) === canonical([query.trim().normalize('NFC')]) &&
    o.start * 1000 > q.serverTime &&
    o.start * 1000 <= q.serverTime + 120000 &&
    o.end === o.start + 60,
  'Refusing an unexpected quote'
);
const account = privateKeyToAccount(generatePrivateKey()),
  buyer = account.address;
const request = { buyer, quoteId: q.quoteId };
const { typed } = await api('live/prepare', request);
ensure(
  canonical(typed) === canonical(intent(q, buyer, session.sessionHash)),
  'Signing content differs from the quote'
);
const signed = { ...request, signature: await account.signTypedData(typed) };
// A lost response may be retried only with the exact same signed body.
const order = await api('reservations', signed).catch(async (e) => {
  if (e.name !== 'TypeError' && e.name !== 'TimeoutError') throw e;
  return api('reservations', signed);
});
const path = 'live/orders/' + order.id;
console.error(
  JSON.stringify({
    id: order.id,
    version: cfg.version,
    service,
    mode,
    window: q.window,
    prepaid: q.amounts.buyerTotal,
  })
);
const deadline = Date.now() + 220000;
let prior = '',
  done = false;
while (Date.now() < deadline) {
  const state = await api(path);
  if (prior !== state.status) {
    console.error('•', state.status);
    prior = state.status;
  }
  if (state.status === 'review' && decision !== 'automatic')
    await api(
      path + '/decision',
      decision === 'appeal' ? { type: decision, reason: 'source' } : { type: decision }
    );
  if (state.status === 'settled') {
    ensure(
      state.buyer === buyer &&
        state.quote.termsHash === q.termsHash &&
        state.open.typed.message.reservationId === typed.message.reservationId,
      'Unexpected order identity'
    );
    const proof = await verifyOrder(state);
    ensure(proof.final, 'No final transaction');
    if (file) writeFileSync(file, JSON.stringify(state, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    console.log(
      JSON.stringify({
        version: cfg.version,
        id: state.id,
        proof,
        attempts: state.attempts.map((a) => ({
          role: a.job.role,
          code: a.code,
          http: a.http,
          ms: a.elapsed,
        })),
        decision: state.decision.type,
        assets: state.close.assets,
        output: state.attempts.find((a) => a.code === 'PASS')?.reply?.output ?? null,
      })
    );
    if (proof.delivered !== (mode === 'unavailable' ? 0 : 1)) process.exitCode = 2;
    done = true;
    break;
  }
  await pause(state.status === 'reserved' ? 900 : 500);
}
ensure(done, 'Client timed out. The scheduler still owns the order.');
