import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { intent, verifyQuote, amounts, PAIRS } from '../src/protocol.mjs';
import {
  $,
  $$,
  api,
  esc,
  fmt,
  left,
  clock,
  short,
  modeNames,
  icon,
  tag,
  code,
  line,
  now,
  zone,
  errorText,
  note,
} from './ui.mjs';
const language = {
  rfc: {
    sub: '查询 RFC、EIP 与 X Layer',
    name: '检索内容',
    examples: ['Named Data Networking', 'HTTP', 'EIP-712', 'RFC 9110'],
  },
  papers: {
    sub: '查找论文、年份和 DOI',
    name: '论文关键词',
    examples: ['Named Data Networking', 'Agent Internet', 'Semantic Web', 'EIP-712'],
  },
  market: { sub: '用收盘行情分析市场波动', name: 'OKX 现货币对' },
};
const serviceCard = (id, s, chosen) => `<button type="button" class="service ${
  chosen ? 'selected' : ''
}" data-service="${id}" aria-pressed="${chosen}">
 <span class="service-top"><span class="service-icon">${icon(id, 24)}</span><span class="radio">${icon(
  'check',
  13
)}</span></span>
 <span class="service-name">${s.name}</span><span class="muted sub">${language[id].sub}</span>
 <span class="rate"><b>${fmt(s.unit)}</b> tCOM / 次</span></button>`;
const pill = (label, value, chosen) =>
  `<button type="button" data-lead="${value}" class="pill ${
    chosen ? 'selected' : ''
  }" aria-pressed="${chosen}">${label}</button>`;
const opts = (values, selected) =>
  values
    .map(
      ([key, label]) =>
        `<option value="${key}" ${String(selected) === String(key) ? 'selected' : ''}>${label}</option>`
    )
    .join('');
const atLocal = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
function queryForm(service) {
  const s = language[service];
  if (service === 'market')
    return `<label for="query">${s.name}</label><select id="query">${opts(
      PAIRS.map((x) => [x, x]),
      'BTC-USDT'
    )}</select>
  <p class="assist">读取最近 60 根已收盘小时线，通过 K-means 把历史振幅分成两组。主备都使用 OKX 数据，不提供交易建议。</p>`;
  return `<label for="query">${
    s.name
  }</label><input type="text" id="query" autocomplete="off" maxlength="140" value="${
    s.examples[0]
  }" placeholder="输入关键词" required>
 <div class="examples"><span>试一试</span>${s.examples
   .map((v) => `<button type="button" data-example="${v}">${v}</button>`)
   .join('')}</div>
 <p class="assist">${
   service === 'papers'
     ? '预约后将把关键词发送至 Crossref，失败时使用 OpenAlex。建议使用英文，请勿输入个人或敏感资料。'
     : '本地检索 9,884 条 RFC 目录及原项目协议资料。支持英文和常用网络术语。'
 }</p>`;
}
export async function booking(config, session) {
  const qs = new URLSearchParams(location.search);
  const SERVICES = config.services;
  if (!Object.keys(SERVICES).length) {
    $('#content').innerHTML =
      '<section class="surface empty"><h2>暂无可预约服务</h2><p>主备尚未发布一致的价格，已签订的订单仍会按原条款执行。</p><p><a href="/orders">查看我的订单 →</a></p></section>';
    return;
  }
  let service = Object.hasOwn(SERVICES, qs.get('service')) ? qs.get('service') : Object.keys(SERVICES)[0];
  let quantity = 1,
    lead = 20,
    quote = null,
    submitting = false,
    revision = 0,
    slotsTimer,
    currentOffer = null;
  $('#content').innerHTML = `<section class="hero">
 <div><span class="eyebrow"><i></i> COMMIT &nbsp; / &nbsp; SERVICE RESERVATION</span>
 <h1>为 Agent 预约服务产能</h1><p>现在约定价格和交付标准。到点自动执行，主服务超时由备用接管。</p></div>
 <div class="cover" aria-hidden="true"><img src="/hero.jpg" alt="" width="1536" height="1024"></div>
 </section>
 <div class="grid"><section class="formcol">
 <div class="step-title"><span>01</span><h2>选择服务</h2><span class="aside muted">验收通过才计执行费</span></div>
 <div class="services">${Object.entries(SERVICES)
   .map(([id, s]) => serviceCard(id, s, id === service))
   .join('')}</div>
 <div class="step-title"><span>02</span><h2>设置任务</h2></div>
 <form class="surface" id="form">
 <div id="query-form">${queryForm(service)}</div>
 <div class="split"><div><label for="qty">调用次数</label><div class="counter">
 <button type="button" id="subtract" aria-label="减少一次">${icon('minus', 18)}</button>
 <input id="qty" inputmode="numeric" type="number" min="1" max="${config.capacity}" value="1" required>
 <button type="button" id="add" aria-label="增加一次">${icon('plus', 18)}</button></div></div>
 <div><label for="timeout">单次应答时限</label><select id="timeout">${opts(
   [
     [2000, '2 秒'],
     [5000, '5 秒'],
     [8000, '8 秒'],
   ],
   5000
 )}</select></div>
 <div><label for="minimum">最低验收标准</label><select id="minimum"></select></div></div>
 <p id="repeat" class="assist" hidden></p>
 <div id="batch" hidden><label for="multi"><input id="multi" type="checkbox"> 为每次调用分别设置查询</label>
 <div id="multifield" hidden><textarea id="queries" rows="4" maxlength="2880" placeholder="每行一条查询，按行顺序执行"></textarea></div></div>
 <hr><div class="labelrow"><span>预约时间</span><small>${esc(zone())}</small></div>
 <div class="leads">${pill('最近可用', 20, true)}${pill('1 分钟后', 60, false)}${pill(
    '5 分钟后',
    300,
    false
  )}${pill('指定时间', -1, false)}</div>
 <div id="custom" hidden><label for="start">开始时间</label><input type="datetime-local" id="start" value="${atLocal(
   now() + 180000
 )}" min="${atLocal(now())}" max="${atLocal(now() + 7 * 86400000)}"></div>
 <div class="labelrow mt"><span>交付窗口</span><small id="durationTip"></small></div>
 <select aria-label="交付窗口" id="duration"><option value="0">自动匹配任务所需时长</option><option value="60">1 分钟</option><option value="120">2 分钟</option><option value="300">5 分钟</option><option value="600">10 分钟</option><option value="900">15 分钟</option></select>
 <div id="capacity" class="availability" aria-live="polite"></div>
 <details id="advanced" class="drill"><summary>${icon(
   'pulse',
   18
 )} 故障演练 <span class="muted" id="drillstate">默认关闭</span></summary>
 <label for="mode" class="assist">只对本次预约生效。正式查询请选择正常执行。</label>
 <select id="mode">${opts(Object.entries(modeNames), 'live')}</select>
 <p id="modeinfo" class="assist"></p></details>
 </form></section>
 <aside class="receiptcol"><div class="step-title"><span>03</span><h2>确认预约</h2></div>
 <div id="ticket" class="ticket surface"></div>
 <p class="fine trust">${icon('lock', 15)} <span>测试额度无实际价值。签名限本单，无需充值。</span></p>
 <a class="minimal" href="/evidence/run_510deba24b1d">查看原比赛 X Layer 结算记录 ${icon(
   'arrow',
   16
 )}</a></aside></div>
 <details class="explainer"><summary>如何计费和处理违约？</summary>
 <p>主备各收取 0.020 tCOM 预约费，各锁定 0.100 tCOM 保证金。每个任务最多计费一次，不达标的调用退回执行费。可归责的超时、错误正文或服务中断每次赔付 0.020 tCOM，各自累计以所锁保证金为限。没有足够匹配项时，切换备用并按验收结果退款，不推定违约。</p>
 <p>服务端保存请求记录，交付后有 60 秒接受或要求复核。超时自动按约定规则核算。复核由项目方运行的验证器重新计算，未提供独立仲裁。本页的结算运行于单机 EVM 31337，原比赛历史来自 X Layer 测试网 1952。</p></details>`;
  function updateService() {
    $$('.service').forEach((b) => {
      b.classList.toggle('selected', b.dataset.service === service);
      b.setAttribute('aria-pressed', String(b.dataset.service === service));
    });
    $('#query-form').innerHTML = queryForm(service);
    $('#minimum').innerHTML =
      service === 'market'
        ? opts([[1, '60 根有效行情']], 1)
        : opts(
            [
              [1, '至少 1 条结果'],
              [2, '至少 2 条结果'],
              [3, '至少 3 条结果'],
              [5, '至少 5 条结果'],
            ],
            1
          );
    $('#minimum').disabled = service === 'market';
    $('#timeout').value = service === 'papers' ? '8000' : '5000';
    $('#queries').value = '';
    $('#multi').checked = false;
  }
  function count() {
    return Math.max(1, Math.min(config.capacity, Number($('#qty').value) || 1));
  }
  function getInput() {
    const input = {
      service,
      query: $('#query').value.trim(),
      quantity: count(),
      timeoutMs: Number($('#timeout').value),
      mode: $('#mode').value,
      minResults: Number($('#minimum').value),
    };
    const w = Number($('#duration').value);
    if (w) input.windowSec = w;
    if (lead > 0) input.leadSeconds = lead;
    else {
      if (!$('#start').value) throw Error('请选择开始时间');
      input.start = new Date($('#start').value).toISOString();
    }
    if (input.quantity > 1 && $('#multi').checked) {
      input.queries = $('#queries')
        .value.trim()
        .split('\n')
        .map((v) => v.trim());
      if (input.queries.length !== input.quantity || input.queries.some((v) => !v))
        throw Error('请按调用次数每行填写一条查询。');
      delete input.query;
    }
    return input;
  }
  function update() {
    if (submitting) return;
    quote = null;
    revision++;
    quantity = count();
    $('#subtract').disabled = quantity <= 1;
    $('#add').disabled = quantity >= config.capacity;
    $('#batch').hidden = quantity === 1;
    $('#repeat').hidden = quantity === 1;
    $('#repeat').textContent = $('#multi').checked
      ? '按下方顺序提交，每行独立验收。'
      : '同一内容将顺序执行 ' + quantity + ' 次，逐次记录。';
    $('#multifield').hidden = !$('#multi').checked;
    $('#custom').hidden = lead !== -1;
    $$('.leads button').forEach((b) => {
      const selected = Number(b.dataset.lead) === lead;
      b.classList.toggle('selected', selected);
      b.setAttribute('aria-pressed', String(selected));
    });
    const mode = $('#mode').value;
    $('#drillstate').textContent = mode === 'live' ? '默认关闭' : modeNames[mode];
    $('#modeinfo').textContent = {
      live: '正常使用主、备服务，不注入故障。',
      timeout: '首个主请求将被刻意延迟，超过约定时限后改走真实备用服务。',
      invalid: '首个主请求故意返回不合格正文，观察系统能否识别并接管。',
      unavailable: '主备均受控返回 HTTP 503，演练退款和赔付。',
    }[mode];
    const min = Math.max(
      30,
      Math.ceil(((quantity * (Number($('#timeout').value) * 2 + 1000)) / 1000 + 2) / 15) * 15
    );
    $('#durationTip').textContent = '至少 ' + min + ' 秒';
    for (const option of $('#duration').options)
      option.disabled = Number(option.value) > 0 && Number(option.value) < min;
    if ($('#duration').selectedOptions[0]?.disabled) $('#duration').value = '0';
    renderTicket();
    clearTimeout(slotsTimer);
    slotsTimer = setTimeout(refreshSlots, 180);
  }
  async function refreshSlots() {
    const r = revision;
    const width =
      Number($('#duration').value) ||
      Math.max(60, Math.ceil(((quantity * (Number($('#timeout').value) * 2 + 1000)) / 1000 + 5) / 15) * 15);
    try {
      const v = await api('/api/live/slots?quantity=' + quantity + '&windowSec=' + width);
      if (r !== revision) return;
      const a = v.slots.find((s) => s.available);
      $('#capacity').innerHTML =
        icon('time', 17) +
        (a
          ? `最近可用 ${clock(a.start * 1000)} · 主备可约 ${a.units} / ${a.capacity} 次 · 余 ${
              a.lanes
            } 个并行名额`
          : '近期时段较满，请尝试指定其他时间');
    } catch {
      $('#capacity').textContent = '暂时无法读取可用量，请以实时报价为准。';
    }
  }
  function renderTicket() {
    const q = quote,
      s = SERVICES[service],
      a = q?.amounts || amounts({ service, quantity, unitPrice: s.unit });
    const mode = $('#mode').value;
    if (!q) currentOffer = null;
    const when = q
      ? clock(q.order.start * 1000, true)
      : lead === -1
      ? '指定时段'
      : lead === 20
      ? '最近可用'
      : lead / 60 + ' 分钟后';
    $('#ticket').innerHTML = `<div class="ticket-top"><span class="eyebrow">COMMIT &nbsp; / &nbsp; ${
      q ? 'QUOTE' : 'ESTIMATE'
    }</span>${q ? tag('已报价', 'green') : tag('费用估算')}</div>
  <h3>${s.name}</h3>${mode !== 'live' ? tag(modeNames[mode], 'orange') : ''}
  ${
    q
      ? `<p class="query-preview">${esc(q.order.queries[0])} ${
          quantity > 1 ? '等 ' + quantity + ' 次调用' : ''
        }</p>`
      : ''
  }
  <div class="breakdown">${line('开始时间', when)}
  ${line(
    '交付截止',
    q
      ? clock(q.order.end * 1000, true)
      : $('#duration').value === '0'
      ? '按次数和时限匹配'
      : Number($('#duration').value) + ' 秒后'
  )}
  ${line('应答时限', $('#timeout').value / 1000 + ' 秒 / 次尝试')}
  ${line('最低标准', esc($('#minimum').selectedOptions[0]?.textContent))}</div>
  <div class="pair"><span><i></i><small>主服务</small>${s.primary}</span><span><i></i><small>备用</small>${
      s.backup
    }</span></div>
  <hr>${line('执行托管 · ' + fmt(a.unitPrice) + ' × ' + quantity, fmt(a.executionBudget))}
  ${line('预约费 · 主备各 0.020', fmt(40000))}
  <div class="tear"></div><div class="total"><span>${q ? '确认预付' : '预计预付'}</span><strong>${fmt(
      a.buyerTotal
    )} <small>tCOM</small></strong></div>
  <p class="fine">未通过验收的执行费退回，预约费不退。主备各锁定 0.100 保证金，每次可归责违约赔付 0.020，赔付以保证金为限。</p>
  ${
    q
      ? `<div class="quote-note">${icon('time', 17)}<span id="ttl"></span></div>
  <p class="fine">按验收规则交付，60 秒内可复核，到期自动结算。${q.stock.units} 次可用，签署后才锁定。</p>
  ${
    q.preview !== null && q.preview < q.order.minResults
      ? '<p class="warn">目录预检低于最低条数，这笔预约可能无法通过验收。建议先修改关键词。</p>'
      : ''
  }
  ${code('查看将签署的条款与摘要', {
    quoteId: q.quoteId,
    termsHash: q.termsHash,
    terms: q.terms,
    task: q.order,
  })}`
      : ''
  }
  <p class="warn" id="problem" role="alert" hidden></p>
  <button id="proceed" class="primary full">${q ? '确认签名并预约' : '获取实时报价'} ${icon(
      'arrow',
      19
    )}</button>
  ${
    q
      ? '<button id="reprice" class="plain full">重新获取报价</button>'
      : '<p class="fine center">免费询价 · 暂不锁定产能</p>'
  }`;
    $('#proceed').onclick = proceed;
    if (q)
      $('#reprice').onclick = () => {
        quote = null;
        renderTicket();
        proceed();
      };
    refreshTime();
  }
  function refreshTime() {
    if (quote && $('#ttl')) {
      const ms = quote.deadline * 1000 - now();
      $('#ttl').textContent = ms > 0 ? '报价还剩 ' + left(ms) : '报价已过期，请重新询价';
      if (ms <= 0 && !submitting) {
        $('#proceed').disabled = true;
      }
    }
  }
  async function proceed() {
    if (submitting) return;
    const previous = quote,
      rev = revision;
    if (!$('#form').reportValidity()) return;
    try {
      const input = getInput();
      submitting = true;
      $('.formcol').inert = true;
      $('#ticket').setAttribute('aria-busy', 'true');
      $('#proceed').disabled = true;
      if ($('#reprice')) $('#reprice').disabled = true;
      $('#proceed').textContent = previous ? '签署中…' : '核对库存…';
      if (!previous) {
        const offer = await api('/api/capacity/quote', input);
        if (rev !== revision) return;
        if (!verifyQuote(offer, config, input))
          throw Error('报价与当前选择或服务目录不符。已停止签署，请刷新后重新询价。');
        quote = offer;
        currentOffer = null;
        renderTicket();
        if (innerWidth < 900) $('#ticket').scrollIntoView({ block: 'start', behavior: 'smooth' });
        return;
      }
      if (!currentOffer) {
        const acct = privateKeyToAccount(generatePrivateKey());
        const typed = intent(previous, acct.address, session.sessionHash);
        const signature = await acct.signTypedData(typed);
        currentOffer = { quoteId: previous.quoteId, buyer: acct.address, signature };
      }
      const order = await api('/api/reservations', currentOffer);
      location.assign('/orders/' + order.id);
    } catch (e) {
      renderTicket();
      $('#problem').hidden = false;
      $('#problem').textContent = errorText(e);
      if (e.code === 'EXPIRED' || e.code === 'NO_CAPACITY' || e.code === 'OFFER_CHANGED')
        $('#proceed').disabled = true;
    } finally {
      submitting = false;
      $('.formcol').inert = false;
      $('#ticket').removeAttribute('aria-busy');
      refreshTime();
    }
  }
  updateService();
  if (Object.hasOwn(modeNames, qs.get('scenario')) && qs.get('scenario') !== 'live') {
    $('#mode').value = qs.get('scenario');
    $('#advanced').open = true;
    if (service === 'rfc') $('#timeout').value = '2000';
  }
  update();
  $('.formcol').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || submitting) return;
    if (b.dataset.service) {
      if (service === b.dataset.service) return;
      service = b.dataset.service;
      updateService();
    }
    if (b.dataset.example) $('#query').value = b.dataset.example;
    if (b.dataset.lead) lead = Number(b.dataset.lead);
    if (b.id === 'add' || b.id === 'subtract') $('#qty').value = count() + (b.id === 'add' ? 1 : -1);
    update();
  });
  $('#form').oninput = update;
  $('#form').onsubmit = (e) => {
    e.preventDefault();
    proceed();
  };
  $('#qty').onblur = () => {
    $('#qty').value = count();
  };
  setInterval(refreshTime, 250);
  setInterval(refreshSlots, 15000);
}
