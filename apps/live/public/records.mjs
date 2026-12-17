import {
  $,
  $$,
  api,
  esc,
  fmt,
  clock,
  short,
  left,
  modeNames,
  statuses,
  labels,
  tag,
  line,
  icon,
  code,
  now,
  zone,
  link,
  safeURL,
  note,
  download,
  errorText,
  title,
} from './ui.mjs';
import { SERVICES } from '../src/protocol.mjs';
import { verifyOrder } from '../src/verify.mjs';
import { resultsCSV } from '../src/export.mjs';
const surface = (heading, body, cls = '') =>
  `<section class="surface ${cls}"><h2>${heading}</h2>${body}</section>`;
const reasons = {
  accept: '用户确认',
  automatic: '验收期到期，按规则自动结算',
  appeal: '用户申请复核，系统重新验算',
};
const why = { source: '检索来源', count: '结果数量', timing: '交付时限', calculation: '指标计算' };
function description(o) {
  return o.status === 'settled'
    ? o.close.assets.earned === 0
      ? '本单没有合格交付，已退回全部执行费。'
      : '交付和资金已核对。你可以下载回执，复查签名与分账。'
    : o.status === 'review'
    ? '检查交付结果。可直接确认，也可申请复核。到期后系统会自动结算。'
    : o.status === 'running'
    ? '请求已发往服务商，系统会按约定时限检查响应。'
    : o.attempts.length
    ? '系统正在调度下一次请求。'
    : '任务已保存。关闭页面后，服务端仍会到点执行。';
}
function resultPanel(a) {
  const r = a.reply;
  if (a.code !== 'PASS' || !r) return '';
  const out = r.output;
  if (out.metrics) {
    const v = out.metrics,
      min = Math.min(...v.closes),
      spread = Math.max(...v.closes) - min || 1;
    const points = v.closes
      .map((val, i) => `${((i * 560) / 59).toFixed(1)},${(99 - (87 * (val - min)) / spread).toFixed(1)}`)
      .join(' ');
    return `<div class="marketreport"><div class="metric-top"><div><small>最新已收盘价格 · USDT</small><h3>${v.close.toLocaleString(
      'en-US',
      { maximumFractionDigits: 8 }
    )}</h3></div>
  <div><small>24 小时涨跌</small><h3 class="${v.change24h >= 0 ? 'positive' : 'negative'}">${
      v.change24h >= 0 ? '+' : ''
    }${v.change24h.toFixed(2)}%</h3></div></div>
  <svg class="chart" viewBox="0 0 560 112" aria-label="60 小时收盘价曲线" role="img"><defs><linearGradient id="fill${
    a.job.index
  }" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#245ad6" stop-opacity=".16"/><stop offset="100%" stop-color="#245ad6" stop-opacity=".01"/></linearGradient></defs><path stroke="#d8dfec" stroke-dasharray="4 4" fill="none" d="M0 12H560M0 56H560M0 100H560"/><polygon points="0,110 ${points} 560,110" fill="url(#fill${
      a.job.index
    })"/><polyline points="${points}" fill="none" stroke="#2054c8" stroke-width="2.5" stroke-linejoin="round"/></svg>
  <div class="between fine"><span>60 根已收盘小时线</span><span>截至 ${clock(v.closedAt, true)}</span></div>
  <p>当前振幅 <b>${v.latestRange.toFixed(3)}%</b>，处于样本内<b>${
      { low: '较低波动组', high: '较高波动组', flat: '无可区分组' }[v.label]
    }</b>。</p>
  <p class="assist">K-means 分为两组，中心为 ${v.low.toFixed(3)}% 和 ${v.high.toFixed(3)}%。高波动组共 ${
      v.highCount
    } 小时。该结果描述历史行情，不预测价格。</p>
  ${link(safeURL(r.url), '核对 OKX 公开接口')}</div>`;
  }
  return `<ol class="results">${out.results
    .map(
      (d) => `<li><span>${esc(d.key)} ${d.year ? ' · ' + esc(d.year) : ''}</span>
   ${safeURL(d.url) ? link(safeURL(d.url), d.title) : esc(d.title)}</li>`
    )
    .join('')}</ol>`;
}
function attempts(o) {
  if (!o.attempts.length)
    return `<p class="muted">${
      o.status === 'reserved'
        ? '到达预约时间后，这里会显示请求时延、验收和交付结果。'
        : '没有发出服务请求，未使用的执行费按规则退回。'
    }</p>`;
  return o.attempts
    .map((raw) => {
      const changed = o.evidence?.problems?.find((v) => v.id === raw.job.attemptId);
      const a = changed ? { ...raw, code: changed.review } : raw;
      const j = a.job,
        pass = a.code === 'PASS',
        working = a.code === 'RUNNING';
      return `<article class="attempt"><div class="between"><span class="minor">调用 ${j.index + 1} / ${
        o.quote.quantity
      } · ${j.role === 'primary' ? '主服务' : '备用接管'}</span>
   ${tag(labels[a.code] || a.code, pass ? 'green' : working ? '' : 'orange')}</div>
   <h3>${esc(j.query)}</h3>
   <div class="fine">${esc(o.quote.providers[j.role])} · ${clock(a.started)} · ${
        working ? '等待响应' : a.elapsed.toLocaleString() + ' ms'
      }${a.http ? ' · HTTP ' + a.http : ''}</div>
   ${
     j.role === 'backup'
       ? '<p class="assist">上一次尝试未通过，本次接管同一项任务。两次尝试合计最多扣一次执行费。</p>'
       : ''
   }
   ${
     a.code === 'INSUFFICIENT'
       ? '<p class="assist">匹配结果不足约定条数。此次不计执行费，也不推定服务商违约。</p>'
       : ''
   }
   ${a.code === 'TIMEOUT' ? '<p class="assist">已超过约定的单次应答时限。迟到结果不参与本单结算。</p>' : ''}
   ${a.detail ? `<p class="assist">上游状态 · ${esc(a.detail)}</p>` : ''}
   ${changed ? '<p class="warn">复核修正了初审结论，按本次复核结果核算。</p>' : ''}
   ${resultPanel(a)}
   ${code('请求与响应 · ' + short(j.attemptId, 10), a)}</article>`;
    })
    .join('');
}
function balance(o) {
  const a = o.quote.amounts,
    close = o.close;
  if (!close)
    return `${line('买方测试额度', '1.000')}${line('预约费 · 两家合计', '−0.040')}
  ${line('执行费托管', '−' + fmt(a.executionBudget))}<hr>${line(
      '买方当前余额',
      fmt(o.open.wallet),
      'highlight'
    )}
  ${line('主方保证金', '0.100')}${line('备用保证金', '0.100')}
  <p class="assist">保证金由服务商另行锁定。验收完成后按实际通过次数分账，退回未使用的执行费。</p>`;
  const b = close.assets;
  return `<div class="wallet"><small>买方最终余额 · tCOM</small><strong>${fmt(close.wallet)}</strong>
 <span>${b.net < 0 ? '净获得 ' + fmt(-b.net) : '净支出 ' + fmt(b.net)}</span></div>
 ${line('买方初始额度', '1.000')}${line('预约预付', '−' + fmt(b.prepaid))}
 ${line('未用执行费退回', '+' + fmt(b.refund))}${line(
    '违约补偿',
    '+' + fmt(b.penaltyP + b.penaltyB),
    'positive'
  )}
 <hr>${line('已付预约费', fmt(b.reservationFees))}${line('已付执行费', fmt(b.earned))}${line(
    '订单托管余额',
    fmt(close.state.escrow)
  )}
 <details class="code"><summary>服务商收入与保证金</summary>
  ${line('主方可领收入', fmt(b.primaryIncome))}${line('主方扣罚', fmt(b.penaltyP))}${line(
    '主方退押',
    fmt(b.releasedP)
  )}
  ${line('备用可领收入', fmt(b.backupIncome))}${line('备用扣罚', fmt(b.penaltyB))}${line(
    '备用退押',
    fmt(b.releasedB)
  )}
  <p class="assist">收入含预约费。已退押金额回到服务商的可用保证金账户。</p>
 </details>`;
}
function timeline(o) {
  const names = {
    reserved: '预约入账，主备产能已锁定',
    dispatch: '发送服务请求',
    attempt: '收到尝试记录',
    review: '进入验收期',
    recovered: '恢复上次中断的请求',
    accept: '用户确认验收',
    automatic: '验收期满，自动决算',
    appeal: '按已签署条款复核',
    settled: '合约完成结算',
  };
  return `<ol class="events">${o.events
    .map(
      (e) => `<li><time>${clock(e.at)}</time><div><b>${names[e.action] || esc(e.action)}</b>
  ${e.data.role ? ' · ' + (e.data.role === 'primary' ? '主方' : '备用') : ''}
  ${e.data.code ? ' · ' + esc(labels[e.data.code] || e.data.code) : ''}
  ${e.data.elapsed != null ? ' · ' + e.data.elapsed + ' ms' : ''}
  ${e.data.transaction ? `<span class="hash">${esc(short(e.data.transaction, 15))}</span>` : ''}
 </div></li>`
    )
    .join('')}</ol>`;
}
function reviewBox(o) {
  if (o.status === 'review')
    return `<div class="reviewbox"><b>通过 ${o.results.filter((r) => r.accepted).length} / ${
      o.quote.quantity
    } 次</b>
  <p>${esc(o.quote.order.acceptance)}。复核将用原始记录重新执行同一套规则，并直接按复核结果结算。</p>
  <button class="primary" id="accept">确认验收并结算 ${icon('arrow', 17)}</button>
  <details class="appeal"><summary>对结果有异议</summary><p>由 Commit 验证器复算，不涉及独立第三方裁决。</p>
   <select aria-label="复核理由" id="reason">${Object.entries(why)
     .map(([k, v]) => `<option value="${k}">核对${v}</option>`)
     .join('')}</select>
   <button id="appeal" class="outline">按复核结果结算</button></details></div>`;
  if (o.status === 'settled')
    return `<div class="complete">${icon('shield', 19)} <div>${reasons[o.decision.type]} · 通过 ${
      o.results.filter((r) => r.accepted).length
    } / ${o.quote.quantity} 次。
 ${
   o.decision.type === 'appeal'
     ? '复核项为' + why[o.decision.reason] + '，修正 ' + o.decision.corrections + ' 条。'
     : ''
 }
 </div></div>`;
  return '';
}
function progress(o) {
  const step =
    o.status === 'settled'
      ? 3
      : o.status === 'review'
      ? 2
      : o.status === 'running' || o.attempts.length
      ? 1
      : 0;
  const phase = ['已预约', '任务执行', '结果验收', '合约结算'];
  return `<ol class="progress">${phase
    .map(
      (v, i) =>
        `<li class="${i < step || step === 3 ? 'done' : i === step ? 'active' : ''}"><i>${
          i < step || step === 3 ? icon('check', 16) : i + 1
        }</i><span>${v}</span></li>`
    )
    .join('')}</ol>`;
}
export async function detail(id) {
  let last = '',
    current = null,
    busy = false,
    reading = false,
    errors = 0;
  function draw(o) {
    const q = o.quote,
      d = q.order;
    $('#content').innerHTML = `<a class="back" href="/orders">← 我的订单</a>
  <section class="order-heading"><div><div class="minor">预约单 #${o.cid} &nbsp; · &nbsp; ${esc(o.id)}</div>
  <h1>${SERVICES[d.service].name} ${tag(statuses[o.status], o.status === 'settled' ? 'green' : '')} ${
      d.mode !== 'live' ? tag(modeNames[d.mode], 'orange') : ''
    }</h1>
  <p>${description(o)}</p></div>
  <div id="countbox" class="countbox"></div></section>
  ${progress(o)}
  <div id="sync" class="warn" role="status" hidden></div>
  <div class="grid ordergrid"><div>
   ${surface(
     '交付结果',
     reviewBox(o) +
       (o.status === 'settled' && o.results.some((x) => x.accepted)
         ? '<div class="actions"><button id="csv" class="outline">' +
           icon('down', 18) +
           ' 导出交付表 CSV</button><a href="/learn?order=' +
           o.id +
           '">逐步解读这笔订单 →</a></div>'
         : '') +
       attempts(o),
     'deliveries'
   )}
   ${surface('履约时间线', timeline(o))}
   ${surface(
     '签名与履约凭证',
     `<p class="assist">本单在独立测试 EVM 31337 执行。可核验签名、交易输入和金额。无法单凭哈希证明外部数据的真实性。</p>
   <div class="actions"><button id="verify" class="outline">${icon(
     'shield',
     18
   )} 本机核验</button><button id="export" class="outline">${icon('down', 18)} 下载 JSON</button>
   <button id="print" class="plain">${icon('print', 18)} 打印</button></div>
   <p id="verified" role="status" class="assist"></p>
   ${code('预约条款 · ' + short(q.termsHash), q)}
   ${code('四方 EIP-712 签名与托管交易', o.open)}
   ${
     o.close
       ? code('验收依据 · ' + short(o.close.typed.message.evidenceHash), o.evidence) +
         code('结算交易 · ' + short(o.close.block.receipts[0].hash), o.close)
       : ''
   }
   ${code('完整事件链', o.events)}`
   )}
  </div><aside>
   ${surface('资金明细 · tCOM', balance(o), 'bill')}
   ${surface(
     '已约定的条款',
     `${line('开始', clock(d.start * 1000, true))}${line('截止', clock(d.end * 1000, true))}
    ${line('调用次数', d.quantity + ' 次')}${line('执行单价', fmt(q.amounts.unitPrice))}
    ${line('单次时限', d.timeoutMs / 1000 + ' 秒')}${line(
       '验收要求',
       d.service === 'market' ? '60 根有效行情' : '至少 ' + d.minResults + ' 条'
     )}
    ${line('验收期', '60 秒')}${line('主服务', esc(q.providers.primary))}${line(
       '备用',
       esc(q.providers.backup)
     )}
    <p class="assist">${esc(d.acceptance)}。时间按 ${esc(zone())} 显示。</p>
    <p class="query-preview">${d.queries.map(esc).join(' · ')}</p>`
   )}
    <a class="outline full" href="/reserve?service=${d.service}">${icon('repeat', 17)} 再约一笔</a>
   </aside></div>`;
    $('#export').onclick = () => download('commit-' + id + '.json', current);
    $('#print').onclick = () => window.print();
    if ($('#csv'))
      $('#csv').onclick = async () => {
        try {
          await verifyOrder(current);
          download('commit-' + id + '.csv', resultsCSV(current));
        } catch (e) {
          note(errorText(e));
        }
      };
    $('#verify').onclick = async () => {
      const panel = $('#verified');
      panel.textContent = '正在恢复签名并核对交易…';
      try {
        const proof = await verifyOrder(current);
        panel.textContent =
          '核验通过 · ' +
          proof.signatures +
          ' 个签名，' +
          (proof.final ? '创建与结算交易、交付摘要和分账均一致。' : '预约与托管交易一致，尚未完成结算。');
        panel.classList.add('positive');
      } catch (e) {
        panel.textContent = errorText(e);
        panel.classList.add('negative');
      }
    };
    for (const type of ['accept', 'appeal'])
      if ($('#' + type))
        $('#' + type).onclick = async () => {
          if (busy) return;
          busy = true;
          $('#accept').disabled = $('#appeal').disabled = true;
          try {
            await api('/api/live/orders/' + id + '/decision', { type, reason: $('#reason').value });
          } catch (e) {
            note(errorText(e));
          } finally {
            busy = false;
            last = '';
            await refresh();
          }
        };
  }
  function countdown() {
    if (!current || !$('#countbox')) return;
    const o = current,
      d = o.quote.order;
    const [text, value] =
      o.status === 'settled'
        ? ['完成于', clock(o.settled)]
        : o.status === 'review'
        ? ['自动结算倒计时', left(o.review - now())]
        : d.start * 1000 > now()
        ? ['距离执行', left(d.start * 1000 - now())]
        : ['距离交付截止', left(d.end * 1000 - now())];
    $('#countbox').innerHTML = `<small>${text}</small><strong>${value}</strong>`;
  }
  async function refresh() {
    if (reading || busy) return;
    reading = true;
    try {
      const o = await api('/api/live/orders/' + id);
      errors = 0;
      current = o;
      const k = o.status + o.events.at(-1).digest;
      if (k !== last) {
        draw(o);
        last = k;
        countdown();
      }
      if ($('#sync')) $('#sync').hidden = true;
    } catch (e) {
      errors++;
      if (!current) throw e;
      if ($('#sync')) {
        $('#sync').hidden = false;
        $('#sync').textContent = '同步暂时中断。已保留上次读取的内容，稍后自动重试。';
      }
    } finally {
      reading = false;
    }
  }
  await refresh();
  setInterval(countdown, 250);
  async function poll() {
    if (current.status === 'settled') return;
    if (!document.hidden) await refresh();
    const slow = current.status === 'reserved' && current.quote.order.start * 1000 - now() > 60000;
    setTimeout(poll, errors ? 5000 : slow ? 8000 : current.status === 'review' ? 2800 : 1050);
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });
  setTimeout(poll, 1100);
}
export async function myOrders() {
  let filter = 'all',
    last = '';
  $('#content').innerHTML =
    title(
      'MY ORDERS',
      '我的订单',
      '这里显示本浏览器最近的 50 笔预约。关闭页面不会取消执行，清除站点数据会失去本机查询权限。'
    ) +
    `<div id="filters" class="leads filters"><button class="pill selected" data-filter="all">全部</button><button class="pill" data-filter="active">进行中</button><button class="pill" data-filter="settled">已结算</button></div>
 <div id="rows" class="rows"></div><div class="actions"><a class="primary" href="/reserve">新建预约 ${icon(
   'plus',
   17
 )}</a></div>`;
  async function load() {
    const { orders } = await api('/api/live/orders');
    const key = filter + JSON.stringify(orders);
    if (key === last) return;
    last = key;
    const shown = orders.filter(
      (r) => filter === 'all' || (r.status === 'settled') === (filter === 'settled')
    );
    $('#rows').innerHTML = shown.length
      ? shown
          .map(
            (o) => `<a class="orderrow" href="/orders/${o.id}"><span class="service-icon">${icon(
              o.order.service,
              23
            )}</span>
   <div><b>${esc(o.order.queries[0])}</b><span>${esc(SERVICES[o.order.service].name)} · #${o.cid} · ${
              o.order.quantity
            } 次 ${o.order.mode === 'live' ? '' : ' · 演练'}</span></div>
   <div><b>${clock(o.order.start * 1000, true)}</b><span>预约时间</span></div>
   <div><b>${fmt(o.settled ? o.settled.net : o.amounts.buyerTotal)} tCOM</b><span>${
              o.settled ? '净支出' : '预付'
            }</span></div>
   ${tag(statuses[o.status], o.status === 'settled' ? 'green' : '')}${icon('chev', 18)}</a>`
          )
          .join('')
      : '<div class="surface empty">当前筛选下没有订单。</div>';
  }
  $('#filters').onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    filter = b.dataset.filter;
    $$('#filters button').forEach((x) => x.classList.toggle('selected', b === x));
    await load();
  };
  await load();
  setInterval(() => {
    if (!document.hidden) load().catch(() => {});
  }, 5000);
}
