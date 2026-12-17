import { createServer } from 'node:http';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import { gzipSync } from 'node:zlib';
import { openDatabase, fail, uid } from './db.mjs';
import { marketplace } from './orders.mjs';
import { startWorkers, probe } from './providers.mjs';
import { CHAIN, PAIRS, REVIEW_SECONDS, SCENARIOS, json } from './protocol.mjs';
import { INDEX } from './services.mjs';
import history from '../data/xlayer-1952.json' with { type: 'json' };
const bytes = (str) => Buffer.byteLength(str, 'utf8');
async function body(req) {
  fail(
    req.headers['content-type']?.split(';')[0]?.trim() === 'application/json',
    'JSON',
    '请提交 JSON 格式',
    415
  );
  const parts = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    fail(length <= 12288, 'SIZE', '请求超过 12 KB', 413);
    parts.push(chunk);
  }
  try {
    const v = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error();
    return v;
  } catch {
    fail(false, 'JSON', 'JSON 请求格式错误');
  }
}
const safePage =
  /^\/(reserve|orders|docs|adapter|agent|lab|learn|transfers|evidence(?:\/run_[a-z0-9_]+)?|orders\/rsv_[a-f0-9]{32}|commitments\/[a-z0-9_]+)?\/?$/;
const hex = (value) => createHash('sha256').update(value).digest('hex');
function assets(root) {
  const files = new Map();
  for (const [path, type] of [
    ['/index.html', 'text/html; charset=utf-8'],
    ['/desk.js', 'text/javascript; charset=utf-8'],
    ['/desk.css', 'text/css; charset=utf-8'],
    ['/hero.jpg', 'image/jpeg'],
    ['/icon.svg', 'image/svg+xml'],
    ['/api/openapi.json', 'application/json'],
  ]) {
    const data = readFileSync(join(root, 'public', path));
    files.set(path, {
      type,
      data,
      gz: data.length > 2500 && !type.includes('image') ? gzipSync(data) : null,
      etag: '"' + hex(data) + '"',
    });
  }
  return files;
}
export async function listen({
  root,
  dbFile,
  bind = '127.0.0.1',
  port = 0,
  apiPort = 0,
  origin,
  version = 'dev',
  workerGroup,
  offers,
  auto = true,
  now = Date.now,
  proxy,
} = {}) {
  const files = assets(root);
  if (bind !== '127.0.0.1') {
    fail(
      origin === 'https://commit.jibai.site' && /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.1$/.test(bind),
      'BIND'
    );
  }
  const secure = origin?.startsWith('https:'),
    name = secure ? '__Host-commit_live' : 'commit_live';
  const sql = openDatabase(dbFile);
  let seed = sql.get('session-seed');
  if (!seed) {
    seed = uid() + uid();
    sql.put('session-seed', seed);
  }
  const mac = (v) => createHmac('sha256', seed).update(v).digest('hex');
  const sign = (v) => v + '.' + mac(v);
  const group = workerGroup ?? (await startWorkers(join(root, 'worker.mjs')));
  let desk;
  try {
    desk = await marketplace(sql, { slots: group.slots, auto, now, offers });
  } catch (e) {
    await group.close();
    await sql.close();
    throw e;
  }
  const { catalog, ...network } = desk.chain;
  const { services, capacity, parallel, offerHash } = catalog;
  let primaryURL = origin;
  const health = async () => {
    const [primary, backup] = await Promise.all(['primary', 'backup'].map((r) => probe(group.slots[r])));
    const scheduler = desk.health();
    const database = await sql.exclusive(() => sql.one('SELECT max(height) tip FROM blocks').tip);
    return {
      ok:
        primary &&
        backup &&
        !!database &&
        scheduler.active &&
        now() - scheduler.lastTick < 10000 &&
        (!scheduler.lastError || now() - scheduler.lastError > 30000),
      service: 'commit-api',
      version,
      chainId: CHAIN,
      network: 'embedded',
      asset: 'tCOM',
      testOnly: true,
      db: database > 0,
      block: database,
      providers: { primary: { name: 'SearchNode', ok: primary }, backup: { name: 'Nova', ok: backup } },
      scheduler,
      serverTime: now(),
    };
  };
  function owner(req, res, make = false) {
    const raw =
      (req.headers.cookie || '')
        .split(/;\s*/)
        .find((v) => v.startsWith(name + '='))
        ?.slice(name.length + 1) || '';
    const [id, signature] = raw.split('.');
    if (
      raw.length === 129 &&
      /^[a-f0-9]{64}$/.test(id) &&
      /^[a-f0-9]{64}$/.test(signature) &&
      timingSafeEqual(Buffer.from(signature), Buffer.from(mac(id)))
    )
      return hex(id);
    fail(make, 'SESSION', '请在创建预约的浏览器中打开。', 401);
    const fresh = uid() + uid();
    res.setHeader(
      'set-cookie',
      name +
        '=' +
        sign(fresh) +
        '; Path=/; Max-Age=2592000; SameSite=Strict; HttpOnly' +
        (secure ? '; Secure' : '')
    );
    return hex(fresh);
  }
  const quotas = new Map();
  function limit(req, action, n, period = 60000) {
    const remote = req.socket.remoteAddress || 'unknown';
    const client =
      proxy && remote.startsWith(proxy)
        ? String(req.headers['x-forwarded-for'] || remote)
            .split(',')
            .at(-1)
            .trim()
        : remote;
    const k = mac(client + ':' + action),
      t = now(),
      old = quotas.get(k);
    if (!old || old.end <= t) {
      if (quotas.size > 4096) {
        for (const [key, v] of quotas) if (v.end <= t) quotas.delete(key);
        fail(quotas.size < 8192, 'RATE', '请稍后再试。', 429);
      }
      quotas.set(k, { n: 1, end: t + period });
      return;
    }
    fail(++old.n <= n, 'RATE', '请求过于频繁，请稍后再试。', 429);
  }
  async function handler(req, res) {
    const requestId = uid('t_').slice(0, 16);
    res.setHeader('x-commit-version', version);
    res.setHeader('x-request-id', requestId);
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader(
      'content-security-policy',
      "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'"
    );
    const send = (status, value) => {
      if (res.destroyed || res.headersSent) return;
      const content = json(value);
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': bytes(content),
      });
      res.end(content);
    };
    try {
      const url = new URL(req.url || '/', 'http://localhost'),
        path = url.pathname,
        read = req.method === 'GET' || req.method === 'HEAD',
        post = req.method === 'POST';
      const quote = path === '/api/capacity/quote';
      if (!secure) {
        const host = req.headers.host || '';
        fail(/^(?:127\.0\.0\.1|localhost)(?::[0-9]{1,5})?$/.test(host), 'HOST', '不允许的本机请求', 403);
      } else
        fail(
          req.headers.host === 'commit.jibai.site' ||
            req.headers.host === bind + ':' + port ||
            req.headers.host === bind + ':' + apiPort,
          'HOST',
          'Host mismatch',
          403
        );
      if (quote) {
        res.setHeader('access-control-allow-origin', '*');
        res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
        res.setHeader('access-control-allow-headers', 'content-type');
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }
      }
      if (read) {
        const f = files.get(safePage.test(path) ? '/index.html' : path);
        if (f) {
          const gz = f.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
          res.setHeader('etag', f.etag);
          res.setHeader('vary', 'accept-encoding');
          if (f.type.startsWith('image/')) res.setHeader('cache-control', 'public, max-age=86400');
          else res.setHeader('cache-control', 'no-cache');
          if (req.headers['if-none-match'] === f.etag) {
            res.writeHead(304);
            res.end();
            return;
          }
          if (gz) res.setHeader('content-encoding', 'gzip');
          const data = gz ? f.gz : f.data;
          res.writeHead(200, { 'content-type': f.type, 'content-length': data.length });
          res.end(data);
          return;
        }
        if (path === '/robots.txt') {
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.end('User-agent: *\nDisallow: /orders\nDisallow: /api/\n');
          return;
        }
        if (path === '/api/health' || path === '/healthz' || path === '/api/ready') {
          const h = await health();
          return send(h.ok ? 200 : 503, h);
        }
        if (path === '/api/config')
          return send(200, {
            ...network,
            version,
            chainId: CHAIN,
            localHardhat: false,
            network: 'embedded',
            testOnly: true,
            assetDecimals: 6,
            services,
            capacity,
            parallel,
            offerHash,
            pairs: PAIRS,
            modes: SCENARIOS,
            reviewSeconds: REVIEW_SECONDS,
            source: INDEX,
            serverTime: now(),
            contestChainId: 1952,
            contestRegistry: history.registry,
          });
        if (path === '/api/live/registry')
          return send(200, { chainId: CHAIN, registry: network.registry, ...catalog });
        if (path === '/api/services')
          return send(200, {
            services,
            capacity,
            parallel,
            offerHash,
            registry: '/api/live/registry',
            quote: '/api/capacity/quote',
            api: '/api/openapi.json',
            serverTime: now(),
          });
        if (
          path === '/api/demo/latest' ||
          path === '/api/evidence/run_510deba24b1d' ||
          path === '/api/evidence/run_429d2129ab1e' ||
          path === '/api/history'
        ) {
          return send(200, {
            ...history,
            sourceKind: 'archived-public-rpc',
            runId: path.endsWith('429d2129ab1e') ? 'run_429d2129ab1e' : 'run_510deba24b1d',
          });
        }
        if (path === '/api/live/slots') {
          limit(req, 'availability', 100);
          const n = Number(url.searchParams.get('quantity') || 1),
            width = Number(url.searchParams.get('windowSec') || 60);
          fail(
            Number.isInteger(n) &&
              n >= 1 &&
              n <= 20 &&
              Number.isInteger(width) &&
              width >= 30 &&
              width <= 900 &&
              width % 15 === 0,
            'INPUT'
          );
          return send(200, { slots: await desk.slotsFor(n, width), serverTime: now() });
        }
      }
      if (quote && (read || post)) {
        limit(req, 'quote', 60);
        const input = read ? Object.fromEntries(url.searchParams) : await body(req);
        const value = await desk.quote(input);
        // A short-lived handoff for external Agents. The fragment stays off HTTP access logs.
        const reservationUrl = primaryURL + '/reserve#offer=' + value.quoteId + '.' + value.termsHash;
        return send(200, { ...value, reservationUrl, traceId: requestId, serverTime: now() });
      }
      if (post) {
        fail(
          !req.headers.origin || req.headers.origin === (secure ? primaryURL : 'http://' + req.headers.host),
          'ORIGIN',
          '跨站请求已拒绝',
          403
        );
        fail(
          !req.headers['sec-fetch-site'] || ['same-origin', 'none'].includes(req.headers['sec-fetch-site']),
          'ORIGIN',
          '跨站请求已拒绝',
          403
        );
        limit(req, 'write', 100);
        const data = await body(req);
        if (path === '/api/live/session') {
          const tag = owner(req, res, true);
          return send(200, { sessionHash: tag, serverTime: now() });
        }
        if (path === '/api/live/prepare') return send(200, await desk.prepare(owner(req, res), data));
        if (path === '/api/reservations') {
          limit(req, 'book', 20);
          return send(200, await desk.book(owner(req, res), data));
        }
        const action = /^\/api\/live\/orders\/(rsv_[a-f0-9]{32})\/decision$/.exec(path);
        if (action) return send(200, await desk.decide(owner(req, res), action[1], data));
      }
      if (read && path === '/api/live/orders')
        return send(200, { orders: await desk.list(owner(req, res)), serverTime: now() });
      const order = /^\/api\/live\/orders\/(rsv_[a-f0-9]{32})$/.exec(path);
      if (order && read) {
        limit(req, 'poll', 550);
        const result = await desk.view(owner(req, res), order[1]);
        return send(200, { ...result, serverTime: now() });
      }
      send(404, { error: { code: 'NOT_FOUND', message: '接口不存在。', requestId } });
    } catch (e) {
      if (!e.public) console.error('API error', requestId, e.name, e.code || '');
      send(e.public ? e.status : 500, {
        error: {
          code: e.public ? e.code : 'INTERNAL',
          message: e.public ? e.message : '服务未完成操作，请先检查订单记录。',
          requestId,
        },
      });
    }
  }
  const hosts = [];
  async function start(p) {
    const s = createServer(
      { requestTimeout: 12000, headersTimeout: 8000, keepAliveTimeout: 4000, maxHeaderSize: 16384 },
      handler
    );
    hosts.push(s);
    s.listen(p, bind);
    await once(s, 'listening');
    return s.address().port;
  }
  const close = async () => {
    await Promise.all(
      hosts.map(
        (s) =>
          new Promise((resolve) => {
            s.close(resolve);
            s.closeAllConnections();
          })
      )
    );
    await desk.stop();
    await group.close();
    await sql.close();
  };
  try {
    const mainPort = await start(port);
    if (apiPort && apiPort !== mainPort) await start(apiPort);
    primaryURL = origin || 'http://' + bind + ':' + mainPort;
    return { origin: primaryURL, port: mainPort, desk, health, close };
  } catch (e) {
    await close();
    throw e;
  }
}
