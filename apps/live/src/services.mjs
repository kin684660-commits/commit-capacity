import index from '../data/rfc-index.json' with { type: 'json' };
import archive from '../../providers/corpus.json' with { type: 'json' };
import { hash, canonical, PAIRS } from './protocol.mjs';

export const INDEX = {
  source: index.source,
  asOf: index.asOf,
  sha256: index.xmlSha256,
  catalogHash: hash([index.xmlSha256, index.items, archive]),
  count: index.items.length,
};
const unique = (a) => [...new Set(a)];
const tokens = (s) =>
  unique(
    s
      .toLowerCase()
      .normalize('NFKC')
      .match(/[a-z0-9]+|[\u3400-\u9fff]+/g) || []
  );
const aliases = {
  命名数据网络: 'named data networking',
  信息中心网络: 'information centric networking',
  内容中心网络: 'content centric networking',
  拥塞控制: 'congestion control',
  隐私: 'privacy',
  智能体: 'agent',
  区块链: 'blockchain',
  以太坊: 'ethereum',
  数字签名: 'digital signature',
  域名系统: 'dns',
  互联网协议: 'internet protocol',
  路由: 'routing',
  加密: 'encryption',
  网络: 'network',
  人工智能: 'artificial intelligence',
};
export const expand = (q) =>
  Object.entries(aliases)
    .reduce((s, [a, b]) => s.replaceAll(a, ' ' + b + ' '), q.normalize('NFKC'))
    .trim();
const searchTokens = (q) =>
  tokens(expand(q)).filter((s) => !['the', 'of', 'for', 'and', 'on', 'in', 'a'].includes(s));
const rounded = (n, p = 4) => Number(n.toFixed(p));
let catalog;
function indexCatalog() {
  if (catalog) return catalog;
  const rows = index.items.map(([id, title, year]) => ({
    key: 'RFC ' + id,
    title,
    year,
    url: 'https://www.rfc-editor.org/rfc/rfc' + id + '.html',
  }));
  const ids = new Set(rows.map((row) => row.url));
  for (const d of archive)
    if (!ids.has(d.sourceUrl) && !d.sourceUrl.includes('rfc-editor.org')) {
      ids.add(d.sourceUrl);
      rows.push({ key: d.recordId, title: d.title, year: null, url: d.sourceUrl });
    }
  const postings = new Map();
  let total = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i],
      words = tokens(r.title + ' ' + r.key + (r.key.startsWith('RFC ') ? ' ' + r.key.replace(' ', '') : ''));
    total += words.length;
    r.size = words.length;
    for (const w of words) {
      if (!postings.has(w)) postings.set(w, []);
      postings.get(w).push(i);
    }
  }
  return (catalog = { rows, postings, avg: total / rows.length });
}
export function rank(query, role) {
  const { rows, postings, avg } = indexCatalog();
  const requested = searchTokens(query),
    scores = new Map();
  const rfcNumber = /^\s*(?:rfc[\s-]*)?(\d{3,5})\s*$/i.exec(query)?.[1];
  for (const word of requested) {
    const hits = postings.get(word) || [];
    const idf = Math.log(1 + (rows.length - hits.length + 0.5) / (hits.length + 0.5));
    for (const i of hits) {
      const row = rows[i];
      if (rfcNumber && row.key !== 'RFC ' + Number(rfcNumber)) continue;
      const score =
        role === 'primary'
          ? (idf * 2.2) / (1 + 1.2 * (0.25 + (0.75 * row.size) / avg))
          : idf / Math.sqrt(row.size);
      scores.set(i, (scores.get(i) ?? 0) + score);
    }
  }
  return [...scores]
    .sort(([a, x], [b, y]) => y - x || (rows[b].year || 0) - (rows[a].year || 0) || a - b)
    .slice(0, 5)
    .map(([i, v]) => {
      const { size, ...paper } = rows[i];
      return { ...paper, score: rounded(v) };
    });
}

const clean = (s) =>
  String(s ?? '')
    .replace(/<[^>]+>/g, '')
    .replace(/[\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 350);
function papersFrom(data, role) {
  const raw = role === 'primary' ? data?.message?.items : data?.results;
  if (!Array.isArray(raw)) throw Error('UPSTREAM_FORMAT');
  return raw.slice(0, 10).map((v) => ({
    key: clean(v.DOI ?? v.doi)
      .replace(/^https:\/\/doi\.org\//i, '')
      .toLowerCase(),
    title: clean(Array.isArray(v.title) ? v.title[0] : v.title),
    year: Number(v.issued?.['date-parts']?.[0]?.[0] ?? v.publication_year) || 0,
  }));
}
function matchingPapers(list, query, now) {
  const keywords = searchTokens(query),
    seen = new Set(),
    rows = [];
  for (const p of list) {
    if (
      typeof p.title !== 'string' ||
      !Number.isInteger(p.year) ||
      p.year < 1500 ||
      p.year > new Date(now).getUTCFullYear() + 1 ||
      typeof p.key !== 'string' ||
      !/^10\.\d{4,9}\/[^\s<>"\\]+$/.test(p.key) ||
      seen.has(p.key)
    )
      continue;
    const words = tokens(p.title);
    const matches = keywords.filter((k) => words.includes(k));
    if (!matches.length) continue;
    seen.add(p.key);
    rows.push({
      key: p.key,
      title: p.title,
      year: p.year,
      url: 'https://doi.org/' + p.key.split('/').map(encodeURIComponent).join('/'),
      matches,
    });
  }
  return rows.sort((a, b) => b.matches.length - a.matches.length).slice(0, 5);
}

// One-dimensional, two-centroid K-means over 60 high/low ranges. Fixed
// initialization makes every report independently reproducible; no prediction.
export function analyze(bars, at) {
  if (!Array.isArray(bars) || bars.length !== 60) throw Error('SAMPLES');
  const hour = 3600000;
  for (const [i, row] of bars.entries()) {
    if (!Array.isArray(row) || row.length !== 5 || !row.every(Number.isFinite)) throw Error('NOT_NUMERIC');
    const [t, o, h, l, c] = row;
    if (
      !Number.isSafeInteger(t) ||
      t % hour !== 0 ||
      !(l > 0 && l <= o && l <= c && h >= o && h >= c && h / l < 100) ||
      (i > 0 && t - bars[i - 1][0] !== hour)
    )
      throw Error('BAR');
  }
  const last = bars.at(-1),
    age = at - last[0] - hour;
  if (age < 0 || age > hour + 180000) throw Error('STALE');
  const ranges = bars.map(([, o, h, l]) => ((h - l) * 100) / o);
  let low = Math.min(...ranges),
    high = Math.max(...ranges),
    rounds = 0;
  for (let i = 0; i < 30 && low !== high; i++) {
    const mid = (low + high) / 2,
      left = ranges.filter((x) => x <= mid),
      right = ranges.filter((x) => x > mid);
    if (!left.length || !right.length) break;
    const avg = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
    const a = avg(left),
      b = avg(right);
    rounds++;
    if (a === low && b === high) break;
    low = a;
    high = b;
  }
  const mid = (low + high) / 2;
  return {
    method: 'K-means · k=2',
    samples: 60,
    closedAt: last[0] + hour,
    close: last[4],
    change24h: rounded(100 * (last[4] / bars.at(-25)[4] - 1)),
    latestRange: rounded(ranges.at(-1)),
    low: rounded(low),
    high: rounded(high),
    highCount: ranges.filter((x) => x > mid).length,
    label: low === high ? 'flat' : ranges.at(-1) > mid ? 'high' : 'low',
    rounds,
    closes: bars.map((r) => r[4]),
  };
}
export function sourceURL(service, query, role) {
  if (service === 'rfc') return INDEX.source;
  if (service === 'market') {
    if (!PAIRS.includes(query)) throw Error('PAIR');
    return (
      'https://www.okx.com/api/v5/market/' +
      (role === 'primary' ? 'candles' : 'history-candles') +
      '?instId=' +
      encodeURIComponent(query) +
      '&bar=1H&limit=100'
    );
  }
  if (service !== 'papers') throw Error('SERVICE');
  const q = encodeURIComponent(expand(query));
  return role === 'primary'
    ? 'https://api.crossref.org/works?query.title=' + q + '&rows=10&select=DOI,title,URL,issued'
    : 'https://api.openalex.org/works?search=' + q + '&per_page=10&select=title,doi,publication_year';
}
export async function publicJSON(url, signal) {
  const response = await fetch(url, {
    signal,
    redirect: 'error',
    headers: { accept: 'application/json', 'user-agent': 'CommitResearch/0.2 (https://commit.jibai.site/)' },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error('UPSTREAM_' + response.status);
  }
  const chunks = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    if (size > 256000) throw Error('RESPONSE_SIZE');
    chunks.push(part);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export function payload(job, evidence, at) {
  const { service, query, role } = job;
  if (service === 'rfc') return { results: rank(query, role) };
  if (service === 'papers') return { results: matchingPapers(evidence, query, at) };
  if (service === 'market') return { metrics: analyze(evidence, at) };
  throw Error('SERVICE');
}
export async function provide(job, { get = publicJSON, now = Date.now, signal } = {}) {
  const { service, query, role, attemptId } = job,
    url = sourceURL(service, query, role);
  let evidence;
  if (service === 'rfc') evidence = INDEX;
  else {
    const source = await get(url, signal);
    if (service === 'papers') evidence = papersFrom(source, role);
    else {
      if (source.code !== '0' || !Array.isArray(source.data)) throw Error('UPSTREAM_FORMAT');
      evidence = source.data
        .filter((x) => x[8] === '1')
        .slice(0, 60)
        .map((x) => x.slice(0, 5).map(Number))
        .reverse();
    }
  }
  const at = now();
  return {
    version: 'search.v2',
    attemptId,
    role,
    query,
    service,
    at,
    url,
    evidence,
    output: payload(job, evidence, at),
  };
}
export function check(job, reply, started, ended) {
  try {
    if (
      !reply ||
      reply.version !== 'search.v2' ||
      reply.role !== job.role ||
      reply.query !== job.query ||
      reply.attemptId !== job.attemptId ||
      reply.service !== job.service ||
      reply.url !== sourceURL(job.service, job.query, job.role)
    )
      return 'IDENTITY';
    if (!Number.isSafeInteger(reply.at) || reply.at < started - 1000 || reply.at > ended + 1000)
      return 'TIME';
    if (job.service === 'rfc' && hash(reply.evidence) !== hash(INDEX)) return 'SOURCE';
    if (job.service === 'papers' && (!Array.isArray(reply.evidence) || reply.evidence.length > 10))
      return 'SOURCE';
    const out = payload(job, reply.evidence, reply.at);
    if (canonical(out) !== canonical(reply.output)) return 'CONTENT';
    if (job.service !== 'market' && out.results.length < job.minResults) return 'INSUFFICIENT';
    return 'PASS';
  } catch {
    return 'CONTENT';
  }
}
