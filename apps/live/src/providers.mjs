import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { uid } from './db.mjs';
import { provide, check } from './services.mjs';
import { hash, canonical, json } from './protocol.mjs';

// Each input is read-only. Failure injection is explicitly signed and scoped
// to one order. It cannot change the next person's request.
export async function openProvider(role, token, options = {}) {
  const cache = new Map();
  async function serve(job, cancel) {
    if (job.mode === 'unavailable') return [503, { code: 'DRILL_UNAVAILABLE' }];
    const signal = AbortSignal.any([cancel, AbortSignal.timeout(job.timeoutMs + 1000)]);
    try {
      if (job.mode === 'timeout' && role === 'primary' && job.index === 0) {
        // A timed-out drill never starts a late upstream request.
        await delay(job.timeoutMs + 150, undefined, { signal });
        return [504, { code: 'DRILL_LATE' }];
      }
      const reply = await provide(job, { ...options, signal });
      if (job.mode === 'invalid' && role === 'primary' && job.index === 0)
        reply.output = { results: [{ title: 'Drill — invalid output' }] };
      return [200, reply];
    } catch (e) {
      const code =
        e.name === 'TimeoutError'
          ? 'UPSTREAM_TIMEOUT'
          : /^(UPSTREAM_\d+|UPSTREAM_FORMAT|NOT_NUMERIC|STALE|SAMPLES|BAR|RESPONSE_SIZE)$/.test(e.message)
          ? e.message
          : 'UPSTREAM_ERROR';
      return [503, { code }];
    }
  }
  const host = createServer(async (req, res) => {
    const reply = (code, b) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(json(b));
    };
    try {
      if (req.headers.authorization !== 'Bearer ' + token) return reply(403, { code: 'LOCAL_ONLY' });
      if (req.method === 'GET' && req.url === '/health') return reply(200, { role, ok: true });
      if (req.method !== 'POST' || req.url !== '/execute') return reply(404, { code: 'ROUTE' });
      const chunks = [];
      let bytes = 0;
      for await (const c of req) {
        bytes += c.length;
        if (bytes > 4096) return reply(413, { code: 'SIZE' });
        chunks.push(c);
      }
      const job = JSON.parse(Buffer.concat(chunks).toString());
      if (
        job.role !== role ||
        !job.attemptId ||
        !Number.isInteger(job.timeoutMs) ||
        job.timeoutMs < 1000 ||
        job.timeoutMs > 8000
      )
        return reply(400, { code: 'BAD_JOB' });
      const key = job.attemptId,
        digest = hash(job),
        old = cache.get(key);
      if (old && old.digest !== digest) return reply(409, { code: 'CONFLICT' });
      if (!old) {
        if (cache.size >= 512) {
          const idle = [...cache.keys()].find((k) => cache.get(k).done);
          if (!idle) return reply(503, { code: 'BUSY' });
          cache.delete(idle);
        }
        const abort = new AbortController(),
          entry = { digest, abort, clients: 0, done: false };
        entry.result = serve(job, abort.signal).finally(() => {
          entry.done = true;
        });
        cache.set(key, entry);
      }
      const submitted = cache.get(key);
      submitted.clients++;
      res.once('close', () => {
        submitted.clients--;
        if (!submitted.done && submitted.clients === 0) submitted.abort.abort();
      });
      const [status, ret] = await submitted.result;
      if (!res.destroyed) reply(status, ret);
    } catch {
      if (!res.headersSent) reply(400, { code: 'INPUT' });
    }
  });
  host.requestTimeout = 10000;
  host.headersTimeout = 8000;
  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  return {
    port: host.address().port,
    close: () => {
      host.close();
      host.closeAllConnections();
    },
  };
}
export async function startWorkers(file) {
  const slots = {};
  let stopped = false;
  async function boot(role) {
    if (stopped) return;
    const token = uid() + uid();
    const worker = new Worker(file, { workerData: { role, token } });
    const slot = { worker, role, token, port: 0 };
    slots[role] = slot;
    worker.on('error', (e) => console.error('provider', role, e.name));
    worker.once('exit', () => {
      slot.port = 0;
      if (!stopped) setTimeout(() => boot(role).catch(() => {}), 2000).unref();
    });
    const [ready] = await once(worker, 'message');
    slot.port = ready.port;
  }
  const close = async () => {
    stopped = true;
    await Promise.all(Object.values(slots).map((s) => s.worker.terminate()));
  };
  try {
    await Promise.all(['primary', 'backup'].map(boot));
    return { slots, close };
  } catch (e) {
    await close();
    throw e;
  }
}
export async function probe(s) {
  if (!s?.port) return false;
  try {
    const r = await fetch('http://127.0.0.1:' + s.port + '/health', {
      headers: { authorization: 'Bearer ' + s.token },
      signal: AbortSignal.timeout(1200),
    });
    return r.ok && (await r.json()).role === s.role;
  } catch {
    return false;
  }
}
export async function attemptHTTP(slot, job, start, end, now = Date.now) {
  let code = 'UNAVAILABLE',
    reply = null,
    http = 0,
    detail = null;
  const remaining = Math.min(job.timeoutMs, end - start);
  const t0 = performance.now();
  const signal = AbortSignal.timeout(Math.max(1, remaining));
  try {
    if (!slot?.port) throw Error('DOWN');
    const response = await fetch('http://127.0.0.1:' + slot.port + '/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + slot.token },
      signal,
      redirect: 'error',
      body: canonical(job),
    });
    http = response.status;
    const value = await response.json();
    if (response.ok) {
      reply = value;
      code = check(job, value, start, now());
    } else if (typeof value.code === 'string' && /^[A-Z0-9_]+$/.test(value.code)) detail = value.code;
  } catch {
    code = signal.aborted ? 'TIMEOUT' : 'UNAVAILABLE';
  }
  const ended = now(),
    elapsed = Math.max(ended - start, Math.ceil(performance.now() - t0));
  if (ended >= end || ended < start) code = 'WINDOW';
  else if (elapsed >= job.timeoutMs || signal.aborted) code = 'TIMEOUT';
  return { code, detail, http, ended, elapsed, reply, replyHash: reply ? hash(reply) : null };
}
