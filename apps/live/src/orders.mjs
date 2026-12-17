import { getAddress, isAddress } from 'viem';
import {
  CHAIN,
  TICK,
  REVIEW_SECONDS,
  SERVICES,
  PAIRS,
  SCENARIOS,
  DEFAULTS,
  hash,
  json,
  plain,
  canonical,
  protocolTerms,
  bookingHash,
  intent,
  amounts,
} from './protocol.mjs';
import { bootstrap, reserve, settle } from './evm.mjs';
import { fail, uid } from './db.mjs';
import { attemptHTTP } from './providers.mjs';
import { check, rank, INDEX } from './services.mjs';

const integer = (value, low, high, name) => {
  const v = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  fail(Number.isSafeInteger(v) && v >= low && v <= high, 'INPUT', name + ' 超出范围');
  return v;
};
const iso = (s) => new Date(s * 1000).toISOString(),
  sec = (ms) => Math.floor(ms / 1000),
  bucket = (t) => Math.ceil(t / TICK) * TICK;
// Date.parse normalizes invalid calendar days such as 30 February. Validate
// the written day first, then parse the explicitly offset timestamp.
function validTime(value) {
  if (typeof value !== 'string') return false;
  const m =
    /^(\d{4})-(\d\d)-(\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(
      value
    );
  if (!m || !Number.isFinite(Date.parse(value))) return false;
  return (
    new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toISOString().slice(0, 10) ===
    value.slice(0, 10)
  );
}
export function parseInput(input, now) {
  const keys = [
    'service',
    'serviceClass',
    'quantity',
    'timeoutMs',
    'queries',
    'query',
    'mode',
    'minResults',
    'leadSeconds',
    'window',
    'windowSec',
    'start',
  ];
  fail(
    input &&
      typeof input === 'object' &&
      !Array.isArray(input) &&
      Object.keys(input).every((k) => keys.includes(k)),
    'INPUT',
    '报价请求含不支持的字段'
  );
  if (input.window !== undefined) {
    const w = input.window;
    fail(
      w &&
        typeof w === 'object' &&
        typeof w.start === 'string' &&
        Object.keys(w).every((k) => k === 'start' || k === 'end') &&
        input.start === undefined &&
        (w.end === undefined || input.windowSec === undefined),
      'WINDOW',
      '窗口字段冲突'
    );
  }
  fail(
    !(input.queries !== undefined && input.query !== undefined) &&
      !(input.service && input.serviceClass) &&
      !((input.window || input.start !== undefined) && input.leadSeconds !== undefined),
    'INPUT',
    '请勿同时指定两种查询、服务或时间格式。'
  );
  const service =
    input.service ?? (input.serviceClass === 'search' || !input.serviceClass ? 'rfc' : input.serviceClass);
  fail(typeof service === 'string' && Object.hasOwn(SERVICES, service), 'SERVICE', '请选择已接入的服务');
  for (const k of Object.keys(input)) fail(input[k] !== null, 'INPUT', '请去掉空值参数');
  const s = SERVICES[service],
    mode = input.mode ?? DEFAULTS.mode;
  fail(SCENARIOS.includes(mode), 'MODE');
  const quantity = integer(input.quantity ?? input.queries?.length ?? 1, 1, 20, '调用次数');
  const timeoutMs = integer(input.timeoutMs ?? DEFAULTS.timeoutMs, 1000, 8000, '单次时限');
  const minResults = integer(input.minResults ?? 1, 1, service === 'market' ? 1 : 5, '最低条数');
  const queries = input.queries ?? Array(quantity).fill(input.query ?? s.example);
  fail(
    Array.isArray(queries) && queries.length === quantity,
    'INPUT',
    '每次调用需要一条查询，也可以用同一条查询采样多次'
  );
  const tasks = queries.map((value) => {
    fail(
      typeof value === 'string' &&
        value.trim() &&
        value.length <= 140 &&
        !/[\u0000-\u001f\u007f]/.test(value),
      'QUERY',
      '每条查询应为 1–140 个可见字符'
    );
    const query = value.trim().normalize('NFC');
    if (service === 'market') fail(PAIRS.includes(query), 'PAIR', '请选择列表中的现货币对');
    return query;
  });
  const lead = integer(input.leadSeconds ?? 20, 10, 86400 * 7, '提前量');
  const explicit = input.window?.start ?? input.start;
  if (explicit !== undefined) fail(validTime(explicit), 'START', '提交带时区的 ISO 时间');
  const raw = explicit === undefined ? now + lead : Date.parse(explicit) / 1000;
  fail(
    Number.isFinite(raw) && raw >= now + 8 && raw <= now + 86400 * 7,
    'START',
    '开始时间应在 8 秒后至未来 7 天内'
  );
  const start = bucket(raw);
  const minDuration = (quantity * (timeoutMs * 2 + 1000)) / 1000;
  let width = integer(input.windowSec ?? Math.max(60, bucket(minDuration + 5)), 30, 900, '交付窗口');
  if (input.window?.end !== undefined) {
    const end = input.window.end;
    fail(validTime(end), 'END');
    width = Math.floor((Date.parse(end) / 1000 - start) / TICK) * TICK;
  }
  width = bucket(width);
  fail(
    width >= Math.max(30, minDuration + 2) && width <= 900,
    'WINDOW',
    '每次调用需要为两次尝试和排队时间留出余量。请增加交付窗口或减少次数。'
  );
  return {
    version: '2026-12-17.3',
    service,
    quantity,
    queries: tasks,
    mode,
    minResults,
    timeoutMs,
    start,
    end: start + width,
    minIntervalMs: 1000,
    maxAttempts: 2,
    reviewSeconds: REVIEW_SECONDS,
    expiry: 'unused-execution-refund',
    acceptance: s.policy,
    source: service === 'rfc' ? INDEX.catalogHash : s.method,
  };
}
export function availability(sql, order, catalog = sql.get('chain').catalog) {
  const { capacity, parallel } = catalog;
  const occupied = sql.all(
    'SELECT start,end,units FROM orders WHERE start<? AND end>?',
    order.end,
    order.start
  );
  let units = capacity,
    lanes = parallel;
  for (let time = order.start; time < order.end; time += TICK) {
    const rows = occupied.filter((r) => r.start <= time && r.end > time);
    units = Math.max(0, Math.min(units, capacity - rows.reduce((n, r) => n + r.units, 0)));
    lanes = Math.max(0, Math.min(lanes, parallel - rows.length));
  }
  return { available: units >= order.quantity && lanes >= 1, units, lanes, capacity, parallel };
}
export function makeQuote(sql, chain, input, now) {
  let order = parseInput(input, now);
  const config = chain.catalog,
    adapter = config.services[order.service];
  fail(adapter, 'UNLISTED', '这项服务暂未取得双方一致报价', 409);
  fail(order.quantity <= config.capacity, 'NO_CAPACITY', '单笔次数超过当前可预约上限', 409);
  order = { ...order, unitPrice: adapter.unit, offerHash: config.offerHash };
  const fixed = input.window?.start !== undefined || input.start !== undefined;
  let stock = availability(sql, order, config);
  for (let i = 0; !stock.available && !fixed && i < 60; i++) {
    order = { ...order, start: order.start + TICK, end: order.end + TICK };
    stock = availability(sql, order, config);
  }
  fail(order.start <= now + 7 * 86400 + TICK, 'START');
  fail(stock.available, 'NO_CAPACITY', '所选时段主备名额不足。请另选时间或减少调用次数。', 409);
  const terms = protocolTerms(order, chain.token);
  const deadline = Math.min(now + 60, order.start - 2);
  const quote = {
    quoteId: uid('qte_'),
    schemaVersion: 'search.v2',
    serviceClass: terms.serviceClass,
    quantity: order.quantity,
    order,
    terms,
    termsHash: bookingHash(terms),
    deadline,
    expiresAt: iso(deadline),
    asset: { chainId: CHAIN, address: chain.token, symbol: 'tCOM', decimals: 6, testOnly: true },
    registry: chain.registry,
    p: chain.p,
    b: chain.b,
    judge: chain.judge,
    providers: { primary: terms.primaryName, backup: terms.backupName },
    amounts: amounts(order),
    window: { start: iso(order.start), end: iso(order.end) },
    sla: { attemptTimeoutMs: order.timeoutMs, maxAttempts: 2 },
    limits: { maxConcurrency: 1, minIntervalMs: 1000 },
    reservationRequired: true,
    stock,
    available: true,
    notice: 'Free quotation only. No inventory is locked. Isolated EVM 31337, valueless test credit.',
    preview:
      order.service === 'rfc'
        ? Math.min(...[...new Set(order.queries)].map((query) => rank(query, 'primary').length))
        : null,
  };
  sql.run('DELETE FROM quotes WHERE expires<?', now - 60);
  sql.run('INSERT INTO quotes(id,body,expires) VALUES(?,?,?)', quote.quoteId, json(quote), deadline);
  return quote;
}
function findQuote(sql, qid, now) {
  fail(typeof qid === 'string' && /^qte_[0-9a-f]{32}$/.test(qid), 'QUOTE', '报价编号不正确');
  const row = sql.one('SELECT body,expires FROM quotes WHERE id=?', qid);
  fail(row && row.expires >= now, 'EXPIRED', '报价已过期，请重新询价。', 409);
  return JSON.parse(row.body);
}
const short = (o) => ({
  id: o.id,
  cid: o.cid,
  created: o.created,
  status: o.status,
  order: o.quote.order,
  asset: o.quote.asset,
  amounts: o.quote.amounts,
  accepted: o.results.filter((r) => r.accepted).length,
  review: o.review ?? null,
  settled: o.close?.assets ?? null,
});
function ownerOrder(sql, owner, id) {
  const r = sql.one('SELECT body FROM orders WHERE id=? AND owner=?', id, owner);
  fail(r, 'NOT_FOUND', '未找到属于当前会话的订单。', 404);
  return JSON.parse(r.body);
}
export function taskFor(o, index, role) {
  const q = o.quote.order;
  return {
    attemptId: o.id + '-' + index + '-' + role,
    index,
    role,
    query: q.queries[index],
    service: q.service,
    mode: q.mode,
    minResults: q.minResults,
    timeoutMs: q.timeoutMs,
  };
}
const attributable = (c) => ['TIMEOUT', 'IDENTITY', 'CONTENT', 'SOURCE', 'TIME', 'UNAVAILABLE'].includes(c);
export function auditUnits(o) {
  const counts = { successPrimary: 0, successBackup: 0, breachPrimary: 0, breachBackup: 0 };
  const results = [],
    problems = [];
  for (let i = 0; i < o.quote.quantity; i++) {
    const attempts = o.attempts.filter((a) => a.job.index === i);
    let accepted = null,
      lastCode = 'NOT_RUN';
    for (const a of attempts) {
      if (accepted) throw Error('Unexpected second payable result');
      const job = taskFor(o, i, a.job.role);
      let code = a.code;
      if (canonical(job) !== canonical(a.job)) code = 'IDENTITY';
      else if (a.reply && a.replyHash !== hash(a.reply)) code = 'CONTENT';
      else if (code === 'PASS') {
        if (a.http !== 200 || !a.reply) code = 'CONTENT';
        else if (
          a.started < o.quote.order.start * 1000 ||
          a.ended >= o.quote.order.end * 1000 ||
          a.ended < a.started
        )
          code = 'WINDOW';
        else if (a.elapsed >= job.timeoutMs || a.ended - a.started >= job.timeoutMs) code = 'TIMEOUT';
        else code = check(job, a.reply, a.started, a.ended);
      }
      lastCode = code;
      if (code !== a.code) problems.push({ id: job.attemptId, recorded: a.code, review: code });
      const role = job.role === 'primary' ? 'Primary' : 'Backup';
      if (code === 'PASS') {
        accepted = a;
        counts['success' + role]++;
      } else if (attributable(code)) counts['breach' + role]++;
    }
    results.push({
      index: i,
      query: o.quote.order.queries[i],
      accepted: !!accepted,
      role: accepted?.job.role ?? null,
      responseHash: accepted?.replyHash ?? null,
      reason: accepted ? 'PASS' : lastCode,
    });
  }
  return { counts, results, problems };
}
export function deliveryEvidence(o, audit, head) {
  return {
    version: 'commit.delivery.v2',
    id: o.id,
    cid: o.cid,
    buyer: o.buyer,
    created: o.created,
    delivered: o.delivered,
    review: o.review,
    eventHead: head,
    termsHash: o.quote.termsHash,
    orderHash: hash(o.quote.order),
    policy: o.quote.order.acceptance,
    counts: audit.counts,
    results: audit.results,
    problems: audit.problems,
    decision: o.decision,
    attempts: o.attempts.map(({ reply, ...a }) => a),
  };
}
export async function marketplace(sql, { slots, now = Date.now, interval = 350, auto = true, offers } = {}) {
  const chain = await bootstrap(sql, sec(now()), offers);
  const running = new Set(),
    pending = new Set();
  let isStopping = false,
    ticking = false,
    lastTick = now(),
    lastError = null;
  // Persisted in-flight attempts are uncertain. Never repeat the same vendor call.
  // This service only accepts side-effect-free read operations.
  await sql.transaction(() => {
    for (const { id } of sql.all("SELECT id FROM orders WHERE status='running'")) {
      const o = sql.load(id);
      for (const a of o.attempts.filter((a) => a.code === 'RUNNING')) {
        Object.assign(a, { code: 'UNCERTAIN', ended: now(), elapsed: Math.max(0, now() - a.started) });
        sql.run('UPDATE attempts SET ended=?,body=? WHERE id=?', a.ended, json(a), a.job.attemptId);
        sql.event(o, now(), 'recovered', { id: a.job.attemptId, code: a.code });
      }
      o.status = 'reserved';
      sql.save(o);
    }
  });
  function list(owner) {
    return sql.exclusive(() =>
      sql
        .all('SELECT body FROM orders WHERE owner=? ORDER BY created DESC LIMIT 50', owner)
        .map((r) => short(JSON.parse(r.body)))
    );
  }
  function view(owner, id) {
    return sql.exclusive(() => {
      const { owner: _, ...o } = ownerOrder(sql, owner, id);
      return { ...o, events: sql.events(o.id) };
    });
  }
  function prepare(owner, body) {
    return sql.exclusive(() => {
      const q = findQuote(sql, body.quoteId, sec(now()));
      fail(!sql.one('SELECT 1 FROM orders WHERE qid=?', body.quoteId), 'USED', '这笔报价已经使用。', 409);
      fail(
        q.order.offerHash === chain.catalog.offerHash,
        'OFFER_CHANGED',
        '服务商已调整报价，请重新询价。',
        409
      );
      fail(typeof body.buyer === 'string' && isAddress(body.buyer), 'BUYER');
      return { quote: q, typed: intent(q, getAddress(body.buyer), owner) };
    });
  }
  function book(owner, body) {
    return sql.transaction(async () => {
      const { quoteId, buyer, signature } = body;
      fail(
        typeof quoteId === 'string' &&
          typeof buyer === 'string' &&
          isAddress(buyer) &&
          typeof signature === 'string' &&
          /^0x[0-9a-fA-F]{130}$/.test(signature),
        'INPUT'
      );
      const previous = sql.one('SELECT owner,body FROM orders WHERE qid=?', quoteId);
      if (previous) {
        const o = JSON.parse(previous.body);
        fail(
          previous.owner === owner && o.open.signatures.buyer === signature && getAddress(buyer) === o.buyer,
          'USED',
          '本报价已被使用。',
          409
        );
        return { ...short(o), repeated: true };
      }
      const at = now(),
        q = findQuote(sql, quoteId, sec(at));
      fail(
        sql.one("SELECT count(*) n FROM orders WHERE owner=? AND status!='settled'", owner).n < 5,
        'QUOTA',
        '请先完成当前预约。',
        429
      );
      fail(
        !sql.one('SELECT id FROM orders WHERE buyer=?', buyer),
        'BUYER_USED',
        '测试签名地址只能用于一笔订单。',
        409
      );
      fail(
        q.order.offerHash === chain.catalog.offerHash,
        'OFFER_CHANGED',
        '服务商更新了报价，请重新获取。',
        409
      );
      fail(
        availability(sql, q.order, chain.catalog).available,
        'NO_CAPACITY',
        '有其他订单先占用了当前时段，请重新报价。',
        409
      );
      const typed = intent(q, getAddress(buyer), owner);
      const open = await reserve(sql, q, typed, signature, sec(at));
      const o = {
        id: uid('rsv_'),
        status: 'reserved',
        created: at,
        buyer: getAddress(buyer),
        cid: open.cid,
        quote: q,
        open,
        attempts: [],
        results: [],
      };
      sql.run(
        'INSERT INTO orders(id,qid,owner,buyer,cid,start,end,units,status,created,body) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        o.id,
        quoteId,
        owner,
        o.buyer,
        o.cid,
        q.order.start,
        q.order.end,
        q.quantity,
        o.status,
        at,
        json(o)
      );
      sql.event(o, at, 'reserved', {
        transaction: open.block.receipts[0].hash,
        cid: o.cid,
        escrow: open.state.escrow,
      });
      return short(o);
    });
  }
  function quote(input) {
    return sql.transaction(() => makeQuote(sql, chain, input, sec(now())));
  }
  function slotsFor(quantity = 1, windowSec = 60) {
    return sql.exclusive(() => {
      const start = bucket(sec(now()) + 20);
      return Array.from({ length: 8 }, (_, i) => {
        const s = start + i * 30;
        return {
          start: s,
          end: s + windowSec,
          ...availability(sql, { start: s, end: s + windowSec, quantity }, chain.catalog),
        };
      });
    });
  }
  async function dispatch(id) {
    let unit;
    await sql.transaction(() => {
      const at = now(),
        o = sql.load(id);
      if (!o || o.status !== 'reserved' || o.quote.order.start * 1000 > at) return;
      const def = o.quote.order,
        limit = def.end * 1000;
      let index = 0,
        role = 'primary';
      for (; index < def.quantity; index++) {
        const tries = o.attempts.filter((a) => a.job.index === index);
        if (tries.some((a) => a.code === 'PASS') || tries.length >= 2) continue;
        if (tries.length === 1) role = 'backup';
        break;
      }
      if (index === def.quantity || at >= limit) {
        const audit = auditUnits(o);
        o.results = audit.results;
        o.status = 'review';
        o.review = at + def.reviewSeconds * 1000;
        o.delivered = at;
        sql.event(o, at, 'review', { valid: o.results.filter((r) => r.accepted).length, deadline: o.review });
        sql.save(o);
        return;
      }
      const last = o.attempts.at(-1);
      if (last && index !== last.job.index && at < last.started + def.minIntervalMs) return;
      const job = taskFor(o, index, role);
      unit = { job, started: at, limit };
      o.status = 'running';
      const attempt = { job, started: at, code: 'RUNNING' };
      o.attempts.push(attempt);
      sql.run(
        'INSERT INTO attempts(id,oid,idx,role,started,body) VALUES(?,?,?,?,?,?)',
        job.attemptId,
        id,
        index,
        role,
        at,
        json(attempt)
      );
      sql.event(o, at, 'dispatch', { index, role, id: job.attemptId });
      sql.save(o);
    });
    if (!unit) return;
    const { job, started, limit } = unit;
    const completed = await attemptHTTP(slots[job.role], job, started, limit, now);
    await sql.transaction(() => {
      const o = sql.load(id),
        a = o.attempts.find((x) => x.job.attemptId === job.attemptId);
      if (!a || a.code !== 'RUNNING') return;
      Object.assign(a, completed);
      sql.run('UPDATE attempts SET ended=?,body=? WHERE id=?', a.ended, json(a), job.attemptId);
      o.status = 'reserved';
      o.results = auditUnits(o).results.filter((_, i) => i <= job.index);
      sql.event(o, now(), 'attempt', {
        index: job.index,
        role: job.role,
        code: a.code,
        elapsed: a.elapsed,
        replyHash: a.replyHash,
      });
      sql.save(o);
    });
  }
  function finish(id, decision, owner) {
    return sql.transaction(async () => {
      const o = owner ? ownerOrder(sql, owner, id) : sql.load(id);
      if (o.status === 'settled') {
        if (owner) fail(o.decision.type === decision.type, 'FINAL', '订单已按另一决定结算。', 409);
        return short(o);
      }
      fail(o.status === 'review', 'NOT_READY', '任务尚未进入验收阶段。', 409);
      const at = now();
      if (decision.type === 'automatic') {
        if (at < o.review) return;
      } else fail(at < o.review, 'CLOSED', '验收窗口已结束。', 409);
      const audit = auditUnits(o);
      o.decision = { ...decision, at, rechecked: true, corrections: audit.problems.length };
      o.results = audit.results;
      const evidence = deliveryEvidence(o, audit, sql.events(o.id).at(-1).digest);
      o.close = await settle(sql, o, audit.counts, hash(evidence), sec(at));
      o.evidence = evidence;
      o.status = 'settled';
      o.settled = at;
      sql.event(o, at, decision.type, {
        changes: audit.problems.length,
        digest: o.close.typed.message.evidenceHash,
      });
      sql.event(o, now(), 'settled', { transaction: o.close.block.receipts[0].hash, wallet: o.close.wallet });
      sql.save(o);
      return short(o);
    });
  }
  function decide(owner, id, body) {
    fail(['accept', 'appeal'].includes(body.type), 'DECISION');
    if (body.type === 'appeal')
      fail(['source', 'timing', 'count', 'calculation'].includes(body.reason), 'REASON', '请选择复核理由。');
    return finish(id, { type: body.type, ...(body.type === 'appeal' ? { reason: body.reason } : {}) }, owner);
  }
  async function tick() {
    if (ticking || isStopping) return;
    ticking = true;
    try {
      const due = await sql.exclusive(() =>
        sql.all(
          `SELECT id,status FROM orders WHERE
    (status='reserved' AND start<=?) OR (status='review' AND review<=?) ORDER BY start LIMIT 40`,
          sec(now()),
          now()
        )
      );
      for (const { id, status } of due) {
        if (running.has(id) || isStopping) continue;
        running.add(id);
        const task = (status === 'review' ? finish(id, { type: 'automatic' }) : dispatch(id))
          .catch((err) => {
            lastError = now();
            console.error('scheduler', id, err.code || err.name);
          })
          .finally(() => {
            running.delete(id);
            pending.delete(task);
          });
        pending.add(task);
      }
      lastTick = now();
    } finally {
      ticking = false;
    }
  }
  const timer = auto
    ? setInterval(
        () =>
          tick().catch((e) => {
            lastError = now();
            console.error('tick', e.name);
          }),
        interval
      )
    : null;
  timer?.unref();
  async function drain() {
    await tick();
    await Promise.allSettled([...pending]);
  }
  return {
    chain,
    quote,
    prepare,
    book,
    view,
    list,
    decide,
    slotsFor,
    drain,
    health: () => ({ running: running.size, lastTick, lastError, active: auto && !isStopping }),
    stop: async () => {
      isStopping = true;
      if (timer) clearInterval(timer);
      await Promise.allSettled([...pending]);
    },
  };
}
