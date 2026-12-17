export const $ = (s) => document.querySelector(s);
export const $$ = (s) => [...document.querySelectorAll(s)];
export const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
export const fmt = (n) => (Number(n) / 1000000).toFixed(3);
export const short = (str, n = 9) => (str ? str.slice(0, n) + '…' + str.slice(-5) : '—');
export const pad = (value) => String(value).padStart(2, '0');
export const clock = (ms, withDate = false) => {
  const d = new Date(ms);
  return (
    (withDate ? pad(d.getMonth() + 1) + ' 月 ' + pad(d.getDate()) + ' 日  ' : '') +
    [d.getHours(), d.getMinutes(), d.getSeconds()].map(pad).join(':')
  );
};
export const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export const left = (ms) => {
  const t = Math.max(0, Math.ceil(ms / 1000));
  if (t >= 86400) return Math.floor(t / 86400) + ' 天 ' + Math.floor((t % 86400) / 3600) + ' 小时';
  return (
    (t >= 3600 ? pad(Math.floor(t / 3600)) + ':' : '') + pad(Math.floor(t / 60) % 60) + ':' + pad(t % 60)
  );
};
export const modeNames = {
  live: '正常执行',
  timeout: '主方超时演练',
  invalid: '错误交付演练',
  unavailable: '双侧故障演练',
};
export const statuses = { reserved: '已预约', running: '执行中', review: '待验收', settled: '已结算' };
export const labels = {
  PASS: '验收通过',
  RUNNING: '正在请求',
  UNAVAILABLE: '暂不可用',
  CONTENT: '内容校验失败',
  INSUFFICIENT: '条数不足',
  TIMEOUT: '应答超时',
  WINDOW: '超出时段',
  IDENTITY: '请求不符',
  TIME: '时间不符',
  SOURCE: '来源不符',
  NOT_RUN: '未执行',
  UNCERTAIN: '执行结果未知',
};
export const icon = (name, size = 20) => {
  const paths = {
    rfc: '<path d="M4 4h9a4 4 0 0 1 4 4v4M4 4v16h10m-7-12h6M7 12h3m-3 4h2"/><circle cx="16" cy="16" r="3.5"/><path d="m19 19 3 3"/>',
    papers:
      '<path d="M12 6c-3-2-6-2-10-2v14c4 0 7 0 10 2 3-2 6-2 10-2V4c-4 0-7 0-10 2Zm0 0v14M5 8l4 1m-4 3 4 1m6-4 4-1m-4 5 4-1"/>',
    market: '<path d="M3 3v17h18M6 15l5-6 4 3 6-9m-5 0h5v5M7 18v-1m4 1v-5m4 5v-2m4 2v-7"/>',
    arrow: '<path d="M3 12h17m-6-7 7 7-7 7"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    time: '<circle cx="12" cy="12" r="9"/><path d="M12 7v6l4 2"/>',
    box: '<path d="m3 7 9-5 9 5v10l-9 5-9-5Zm0 0 9 5 9-5m-9 5v10m-4-18 9 5"/>',
    shield: '<path d="m12 2 8 3v6c0 6-4 9-8 11-4-2-8-5-8-11V5Zm-4 10 3 3 5-6"/>',
    down: '<path d="M12 3v13m-5-5 5 5 5-5M4 17v4h16v-4"/>',
    file: '<path d="M5 2h10l4 4v16H5Zm9 0v6h5M9 12h6m-6 4h5"/>',
    chev: '<path d="m9 5 7 7-7 7"/>',
    plus: '<path d="M4 12h16M12 4v16"/>',
    minus: '<path d="M4 12h16"/>',
    open: '<path d="M6 18 18 6m-9 0h9v9"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v.5"/>',
    pulse: '<path d="M2 12h5l3-8 4 16 3-8h5"/>',
    repeat: '<path d="M4 6h16l-4-4m4 16H4l4 4M4 6v6m16 6v-6"/>',
    print: '<path d="M6 9V3h12v6M6 18H3V9h18v9h-3M6 14h12v7H6zm10-2h1"/>',
    list: '<path d="M8 5h13M8 12h13M8 19h13M3 5h1m-1 7h1m-1 7h1"/>',
    lock: '<rect x="4" y="10" width="16" height="12" rx="3"/><path d="M7 10V7a5 5 0 0 1 10 0v3m-5 5v2"/>',
  };
  return `<svg aria-hidden="true" class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${
    paths[name] || ''
  }</svg>`;
};
export const line = (k, v, cls = '') =>
  `<div class="line ${cls}"><span>${k}</span><strong>${v}</strong></div>`;
export const code = (k, v) =>
  `<details class="code"><summary>${esc(k)}</summary><pre>${esc(JSON.stringify(v, null, 2))}</pre></details>`;
export const link = (url, label) =>
  `<a href="${esc(url)}" target="_blank" rel="noreferrer" class="external">${esc(label)} ${icon(
    'open',
    15
  )}</a>`;
export const tag = (label, style = '') => `<span class="tag ${style}">${esc(label)}</span>`;
export function safeURL(raw) {
  try {
    const u = new URL(raw);
    if (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      [
        'www.rfc-editor.org',
        'doi.org',
        'eips.ethereum.org',
        'web3.okx.com',
        'www.okx.com',
        'api.crossref.org',
        'api.openalex.org',
      ].includes(u.hostname)
    )
      return u.href;
  } catch {}
  return '';
}
export let skew = 0;
export const now = () => Date.now() + skew;
export async function api(path, body) {
  const t = Date.now();
  const r = await fetch(path, {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    credentials: 'same-origin',
    signal: AbortSignal.timeout(16000),
    ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  let v;
  try {
    v = await r.json();
  } catch {
    throw Error('服务未返回可用数据，请稍后刷新。');
  }
  if (!r.ok)
    throw Object.assign(Error(v.error?.message || '请求失败 · ' + r.status), {
      code: v.error?.code,
      status: r.status,
    });
  if (v.serverTime) skew = Math.round(v.serverTime - (Date.now() + t) / 2);
  return v;
}
let toastTimer;
export function note(text) {
  clearTimeout(toastTimer);
  $('#toast').textContent = text;
  $('#toast').hidden = false;
  toastTimer = setTimeout(() => {
    $('#toast').hidden = true;
  }, 4500);
}
export function download(name, o) {
  const csv = name.endsWith('.csv');
  const url = URL.createObjectURL(
    new Blob([csv ? o : JSON.stringify(o, null, 2) + '\n'], {
      type: csv ? 'text/csv;charset=utf-8' : 'application/json',
    })
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
export const errorText = (e) =>
  e.name === 'TimeoutError' || e.name === 'TypeError'
    ? '网络请求未完成。请查看我的订单，确认是否已预约。'
    : e.message;
export const title = (kicker, hint, description) =>
  `<section class="page-heading"><span class="eyebrow">${kicker}</span><h1>${hint}</h1><p>${description}</p></section>`;
