import { keccak256, toHex, zeroAddress } from 'viem';
import { demoTerms, termsHash } from '@commit/domain';

export const CHAIN = 31337,
  TICK = 15,
  CAPACITY = 20,
  LANES = 6,
  REVIEW_SECONDS = 60;
export const SERVICES = {
  rfc: {
    name: '网络协议检索',
    method: 'RFC Editor · 标题索引',
    primary: 'SearchNode · BM25',
    backup: 'Nova · TF-IDF',
    unit: 10000,
    example: 'HTTP',
    policy: '检索 RFC 目录与项目协议资料，返回匹配的编号或记录标识、标题和来源，按约定条数验收',
  },
  papers: {
    name: '学术文献检索',
    method: 'Crossref / OpenAlex · 实时',
    primary: 'SearchNode · Crossref',
    backup: 'Nova · OpenAlex',
    unit: 15000,
    example: 'Named Data Networking',
    policy: '不同 DOI、有效年份、可定位的标题与检索词匹配',
  },
  market: {
    name: '市场波动分析',
    method: 'OKX · 60 根已收盘小时线',
    primary: 'SearchNode · OKX Candles',
    backup: 'Nova · OKX History',
    unit: 20000,
    example: 'BTC-USDT',
    policy: '60 根连续且新鲜的收盘记录，独立复算收益、振幅与 K-means 分组',
  },
};
export const PAIRS = ['BTC-USDT', 'ETH-USDT', 'SOL-USDT', 'OKB-USDT'];
export const SCENARIOS = ['live', 'timeout', 'invalid', 'unavailable'];
export const DEFAULTS = { quantity: 1, windowSec: 60, timeoutMs: 5000, minResults: 1, mode: 'live' };
export const CREATE = {
  CreateCommitment: [
    ['buyer', 'address'],
    ['reservationId', 'uint256'],
    ['termsHash', 'bytes32'],
    ['primary', 'address'],
    ['backup', 'address'],
    ['nonce', 'uint256'],
    ['deadline', 'uint256'],
  ].map(([name, type]) => ({ name, type })),
};
export const CHECK = {
  Checkpoint: [
    ['commitmentId', 'uint256'],
    ['ownerEpoch', 'uint64'],
    ['sequence', 'uint64'],
    ['successPrimary', 'uint256'],
    ['successBackup', 'uint256'],
    ['breachPrimary', 'uint256'],
    ['breachBackup', 'uint256'],
    ['evidenceHash', 'bytes32'],
    ['purpose', 'uint8'],
    ['deadline', 'uint256'],
    ['listingPrice', 'uint256'],
    ['designatedBuyer', 'address'],
    ['listingExpiry', 'uint256'],
  ].map(([name, type]) => ({ name, type })),
};
export const json = (value) => JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
export const plain = (value) => JSON.parse(json(value));
export const canonical = (v) =>
  v == null || typeof v !== 'object'
    ? json(v)
    : Array.isArray(v)
    ? '[' + v.map(canonical).join(',') + ']'
    : '{' +
      Object.keys(v)
        .sort()
        .filter((k) => v[k] !== undefined)
        .map((k) => JSON.stringify(k) + ':' + canonical(v[k]))
        .join(',') +
      '}';
export const hash = (v) => keccak256(toHex(canonical(v)));
export const domain = (addr) => ({
  name: 'CommitProtocol',
  version: '1',
  chainId: CHAIN,
  verifyingContract: addr,
});
export const bookingHash = (t) =>
  termsHash(
    Object.fromEntries(
      Object.entries(t).map(([k, v]) => [
        k,
        ['schemaVersion', 'serviceClass', 'primaryName', 'backupName', 'asset', 'termsVersion'].includes(k)
          ? v
          : BigInt(v),
      ])
    )
  );
export function protocolTerms(o, token) {
  const s = SERVICES[o.service];
  return plain(
    demoTerms({
      schemaVersion: 'search.v2',
      serviceClass: o.service === 'rfc' ? 'search' : o.service,
      quantity: BigInt(o.quantity),
      start: BigInt(o.start),
      end: BigInt(o.end),
      attemptTimeoutMs: BigInt(o.timeoutMs),
      primaryName: s.primary,
      backupName: s.backup,
      chainId: BigInt(CHAIN),
      asset: token,
      unitPrice: BigInt(o.unitPrice ?? s.unit),
      termsVersion: 'scheduled.v2/' + hash(o),
    })
  );
}
export const intent = (q, buyer, sessionHash) => ({
  domain: domain(q.registry),
  types: CREATE,
  primaryType: 'CreateCommitment',
  message: {
    buyer,
    reservationId: BigInt(hash([q.quoteId, sessionHash])).toString(),
    termsHash: q.termsHash,
    primary: q.p,
    backup: q.b,
    nonce: '0',
    deadline: String(q.deadline),
  },
});
export const attestation = (registry, id, counts, evidenceHash, now) => ({
  domain: domain(registry),
  types: CHECK,
  primaryType: 'Checkpoint',
  message: {
    commitmentId: String(id),
    ownerEpoch: 1,
    sequence: 1,
    ...counts,
    evidenceHash,
    purpose: 2,
    deadline: now + 120,
    listingPrice: 0,
    designatedBuyer: zeroAddress,
    listingExpiry: 0,
  },
});
export function amounts(order) {
  const unitPrice = order.unitPrice ?? SERVICES[order.service].unit,
    executionBudget = order.quantity * unitPrice;
  return {
    unitPrice,
    executionBudget,
    primaryReservationFee: 20000,
    backupReservationFee: 20000,
    buyerTotal: 40000 + executionBudget,
    bondPerProvider: 100000,
    penaltyPerAttempt: 20000,
  };
}
export function breakdown(q, counts) {
  const a = amounts(q.order),
    earned = (counts.successPrimary + counts.successBackup) * a.unitPrice;
  const penaltyP = Math.min(counts.breachPrimary * a.penaltyPerAttempt, a.bondPerProvider);
  const penaltyB = Math.min(counts.breachBackup * a.penaltyPerAttempt, a.bondPerProvider);
  const refund = a.executionBudget - earned,
    credit = refund + penaltyP + penaltyB;
  return {
    prepaid: a.buyerTotal,
    reservationFees: 40000,
    earned,
    refund,
    penaltyP,
    penaltyB,
    credit,
    net: a.buyerTotal - credit,
    primaryIncome: 20000 + counts.successPrimary * a.unitPrice,
    backupIncome: 20000 + counts.successBackup * a.unitPrice,
    releasedP: a.bondPerProvider - penaltyP,
    releasedB: a.bondPerProvider - penaltyB,
  };
}
export function verifyQuote(q, config, input) {
  try {
    const o = q.order,
      s = SERVICES[o.service],
      a = q.asset;
    // Retain offline verification for signed receipts from the initial 0.2 build.
    const prior = !config && o.version === '2026-12-17.2';
    const policy =
      prior && o.service === 'rfc' ? '可定位的 RFC 编号与标题，关键词匹配，按约定条数验收' : s.policy;
    const is = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
    if (
      !Object.hasOwn(SERVICES, o.service) ||
      !/^qte_[a-f0-9]{32}$/.test(q.quoteId) ||
      (!prior && o.version !== '2026-12-17.3') ||
      q.schemaVersion !== 'search.v2' ||
      a.chainId !== CHAIN ||
      a.testOnly !== true ||
      a.symbol !== 'tCOM' ||
      a.decimals !== 6 ||
      !/^0x[\da-f]{64}$/.test(o.offerHash)
    )
      return false;
    const t = protocolTerms(o, a.address);
    if (
      config &&
      (!config.testOnly ||
        config.chainId !== CHAIN ||
        config.registry !== q.registry ||
        config.token !== a.address ||
        config.p !== q.p ||
        config.b !== q.b ||
        config.judge !== q.judge ||
        config.services[o.service]?.unit !== o.unitPrice ||
        config.offerHash !== o.offerHash ||
        o.source !== (o.service === 'rfc' ? config.source.catalogHash : s.method))
    )
      return false;
    if (
      !is(o.quantity, 1, 20) ||
      o.quantity !== q.quantity ||
      !Array.isArray(o.queries) ||
      o.queries.length !== o.quantity ||
      o.queries.some(
        (x) =>
          typeof x !== 'string' ||
          !x.length ||
          x.length > 140 ||
          (o.service === 'market' && !PAIRS.includes(x))
      ) ||
      !is(o.minResults, 1, o.service === 'market' ? 1 : 5) ||
      !is(o.timeoutMs, 1000, 8000) ||
      o.maxAttempts !== 2 ||
      o.minIntervalMs !== 1000 ||
      o.reviewSeconds !== REVIEW_SECONDS ||
      o.expiry !== 'unused-execution-refund' ||
      !SCENARIOS.includes(o.mode) ||
      o.acceptance !== policy ||
      !is(o.unitPrice, 1000, 30000) ||
      o.unitPrice % 1000 ||
      !Number.isSafeInteger(q.deadline) ||
      !Number.isSafeInteger(o.start) ||
      !Number.isSafeInteger(o.end) ||
      o.start <= q.deadline ||
      o.start % TICK ||
      o.end % TICK ||
      o.end - o.start < 30 ||
      o.end - o.start > 900 ||
      (o.end - o.start) * 1000 < o.quantity * (o.timeoutMs * 2 + 1000) + 2000
    )
      return false;
    if (input) {
      const wanted = input.queries ?? Array(input.quantity).fill(input.query);
      const canonicalStart = Math.ceil(Date.parse(input.start) / 1000 / TICK) * TICK;
      const initial = Math.ceil((Math.floor(q.serverTime / 1000) + (input.leadSeconds ?? 20)) / TICK) * TICK;
      const requestedWidth =
        input.windowSec ??
        Math.max(60, TICK * Math.ceil(((o.quantity * (o.timeoutMs * 2 + 1000)) / 1000 + 5) / TICK));
      if (
        o.service !== input.service ||
        o.minResults !== input.minResults ||
        o.quantity !== input.quantity ||
        o.mode !== input.mode ||
        o.timeoutMs !== input.timeoutMs ||
        canonical(o.queries) !== canonical(wanted.map((x) => x.trim().normalize('NFC'))) ||
        o.end - o.start !== requestedWidth ||
        !Number.isSafeInteger(q.serverTime) ||
        (input.start ? o.start !== canonicalStart : o.start < initial - TICK || o.start > initial + 900)
      )
        return false;
    }
    return (
      canonical(q.terms) === canonical(t) &&
      q.termsHash === bookingHash(t) &&
      q.serviceClass === t.serviceClass &&
      canonical(q.amounts) === canonical(amounts(o)) &&
      q.providers.primary === s.primary &&
      q.providers.backup === s.backup &&
      q.sla.attemptTimeoutMs === o.timeoutMs &&
      q.sla.maxAttempts === 2 &&
      q.limits.maxConcurrency === 1 &&
      q.limits.minIntervalMs === 1000 &&
      q.window.start === new Date(o.start * 1000).toISOString() &&
      q.window.end === new Date(o.end * 1000).toISOString() &&
      q.expiresAt === new Date(q.deadline * 1000).toISOString() &&
      q.reservationRequired === true
    );
  } catch {
    return false;
  }
}
