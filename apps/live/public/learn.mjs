import {
  $,
  $$,
  api,
  esc,
  fmt,
  clock,
  short,
  modeNames,
  statuses,
  labels,
  tag,
  line,
  icon,
  code,
  now,
  link,
  note,
  errorText,
  title,
} from './ui.mjs';
import { SERVICES } from '../src/protocol.mjs';
import { verifyOrder } from '../src/verify.mjs';
const repo = 'https://github.com/kin684660-commits/commit-capacity/blob/upgrade/okx-scheduled-delivery/';
const nodes = [
  ['服务注册', '主备两方', 'offers.mjs', 'publishOffers'],
  ['时段与报价', '订单服务', 'orders.mjs', 'makeQuote'],
  ['四方签约', '浏览器与签名器', 'protocol.mjs', 'intent'],
  ['占位和托管', '合约', 'ScheduledRegistry.sol', '_admit'],
  ['定时派发', '调度器', 'orders.mjs', 'dispatch'],
  ['接管与验证', '两个执行端', 'providers.mjs', 'attemptHTTP'],
  ['验收与复核', '验证器', 'orders.mjs', 'auditUnits'],
  ['结算与复算', '合约与浏览器', 'verify.mjs', 'verifyOrder'],
];
const source = (file, fn) =>
  link(
    repo + (file.endsWith('.sol') ? 'packages/contracts/contracts/' : 'apps/live/src/') + file,
    file + ' · ' + fn
  );
const codes = { reserved: 3, running: 4, review: 6, settled: 7 };
function lesson(i, o, q, registry) {
  const t = q?.order,
    a = q?.amounts,
    c = o?.close,
    paid = c?.assets;
  const rows = (...values) => values.map(([key, val]) => line(key, esc(val))).join('');
  const text = (what, why, body = '', more = '') =>
    `<p>${what}</p><div class="explanation">${why}</div>${body}${more}`;
  const wait = `<p class="assist">选择当前会话中的预约，或导入已结算的回执，便能查看这一步的真实数据。</p>`;
  switch (i) {
    case 0:
      return text(
        '主服务和备用服务分别向合约登记单价、可承担的次数和并行订单上限。目录只开放双方都报了相同非零价格的服务。',
        '同一个时段里，协议检索、论文检索与行情分析共用主备资源。如果各卖一整份库存，真正发生故障时，备用服务就可能接不住。',
        rows(
          ['当前登记区块', registry.height],
          ['每时段可售', registry.capacity + ' 次'],
          ['并行上限', registry.parallel + ' 笔'],
          ['登记摘要', short(registry.offerHash)]
        ) +
          (t && registry.offerHash !== t.offerHash
            ? ' <p class="warn">本单签约时的登记与当前目录不同，结算使用签约时的单价。</p>'
            : ''),
        code('当前主备报价和登记交易', registry)
      );
    case 1:
      return text(
        '服务端将开始时间向上对齐到 15 秒，用每一格的已售量求整个时段的最小余量。询价阶段不占位。',
        '例如 11 点整结束和 11 点整开始的两单可以相接。报价仍可能被别人先订，签约时需要再查一次。费用使用整数，1 tCOM 等于 1,000,000 个最小单位。',
        q
          ? rows(
              ['开始', clock(t.start * 1000, true)],
              ['截止', clock(t.end * 1000, true)],
              ['调用次数', t.quantity],
              ['执行费', fmt(a.unitPrice) + ' × ' + t.quantity],
              ['两家预约费', '0.040 tCOM'],
              ['预付', fmt(a.buyerTotal) + ' tCOM']
            ) + code('报价快照与 SLA', q)
          : '<p class="assist">点击上方免费询价，可在这里读到实际接口返回。</p>'
      );
    case 2:
      return text(
        '把查询、门槛和演练模式等任务字段按固定顺序编码并求哈希，写入条款版本。19 个条款字段再经 ABI 编码得到 termsHash。四方对同一个 EIP-712 创建消息签名。',
        '域包括 31337 和当前合约地址。订单编号绑定报价与会话，nonce 防止同一地址的旧授权再次消费。一次性买方地址保留在签约端，服务方和验证方由项目运营。',
        q
          ? rows(
              ['任务承诺', short(q.terms.termsVersion, 20)],
              ['条款摘要', short(q.termsHash, 14)],
              ['合约', short(q.registry, 14)]
            )
          : '',
        o
          ? code('实际签署的域、字段与四个签名', { typed: o.open.typed, signatures: o.open.signatures })
          : wait
      );
    case 3:
      return text(
        '合约逐格增加已售次数和并行订单，主备各锁定 0.100 保证金。预约费记入服务商待领取余额，执行费暂留在托管中。',
        '同一 SQL 事务保存 EVM 新状态根、交易块和订单。合约若拒绝超卖，整次事务回滚，买方额度也不会被扣走。当前链只有一个执行节点。',
        o
          ? rows(
              ['区块高度', o.open.block.height],
              ['买方余额', fmt(o.open.wallet)],
              ['执行托管', fmt(o.open.state.escrow)],
              ['主 / 备保证金', fmt(o.open.state.lockedBondP) + ' / ' + fmt(o.open.state.lockedBondB)]
            ) + code('创建收据、事件与状态快照', o.open)
          : wait
      );
    case 4:
      return text(
        '后台每 350 毫秒检查到期订单，先记录唯一尝试，再发出 HTTP 请求。浏览器退出后，进程仍能调度。',
        '请求记录使用订单、调用序号和服务角色组成唯一键。中途重启时，无法确认结果的主调用不会重发。恢复时只允许切到备用。这是只读服务，外部副作用仍需额外协议。',
        o?.attempts.length
          ? rows(
              ['首发时间', clock(o.attempts[0].started, true)],
              ['相对预约时刻', o.attempts[0].started - t.start * 1000 + ' 毫秒'],
              ['尝试数', o.attempts.length]
            ) +
              code(
                '请求和调度事件',
                o.events.filter((e) => ['dispatch', 'recovered', 'attempt'].includes(e.action))
              )
          : wait
      );
    case 5:
      return text(
        '每次调用先请求主服务。超过应答时限、HTTP 错误、内容不匹配或有效结果不足时，在总截止时间内最多再请求一次备用服务。',
        'HTTP 200 只说明服务器返回了响应。检索需要逐条对照目录或 DOI，行情用 60 根已收盘小时线重新计算。对时延和内容的判定来自单一运营方。',
        o?.attempts.length
          ? o.attempts
              .map(
                (r) =>
                  rows([
                    '第 ' + (r.job.index + 1) + ' 次 · ' + (r.job.role === 'primary' ? '主' : '备'),
                    (labels[r.code] || r.code) + ' · ' + (r.elapsed ?? '—') + ' ms',
                  ]) + code('请求与响应 · ' + r.job.attemptId, r)
              )
              .join('')
          : wait,
        '<p class="assist">' + source('services.mjs', 'check') + '</p>'
      );
    case 6:
      return text(
        '验收阶段持续 60 秒。用户可以确认或提出复核。计费前验证器重读原始响应，检查调用身份、摘要、时间和验收规则。无人操作也适用相同规则。',
        '一项任务的主备尝试最多计费一次。匹配不足时退回执行费，但没有直接认定服务商违约。复核依赖同一个验证器，无法裁定所有关于主观质量的争议。',
        o
          ? rows(
              ['通过次数', o.results.filter((r) => r.accepted).length + ' / ' + q.quantity],
              ['验收截止', o.review ? clock(o.review, true) : '尚未交付'],
              [
                '决定',
                { automatic: '到期自动', accept: '用户确认', appeal: '重新复算' }[o.decision?.type] ||
                  '等待中',
              ]
            ) + code('逐次结果与决定', { results: o.results, decision: o.decision })
          : wait
      );
    case 7:
      return text(
        '验证方把累计成功、违约次数和交付证据摘要签进 Checkpoint。合约依据签名划出服务收入，释放保证金，并把退款和赔付划回买方。',
        '买方最终余额等于 1.000 减预付，加未用执行费退款，再加两方赔付。离线可以重新核对签名、原始交易、收据、事件和分账，不能凭内部一致性证明外部数据一定真实。',
        c
          ? rows(
              ['预付', fmt(paid.prepaid)],
              ['未用额度退款', fmt(paid.refund)],
              ['违约赔付', fmt(paid.penaltyP + paid.penaltyB)],
              ['买方最终余额', fmt(c.wallet)],
              ['结算后托管', fmt(c.state.escrow)]
            ) +
              code('检查点、结算回执和分账', c) +
              '<p class="assist">' +
              source('ScheduledRegistry.sol', 'finish') +
              '</p>'
          : wait
      );
  }
}
export async function learn(config) {
  let step = 0,
    current = null,
    quote = null,
    isImport = false;
  const [registry, list] = await Promise.all([api('/api/live/registry'), api('/api/live/orders')]);
  const id = new URLSearchParams(location.search).get('order');
  const options = list.orders
    .map(
      (r) =>
        `<option value="${esc(r.id)}">#${r.cid} · ${esc(SERVICES[r.order.service].name)} · ${esc(
          statuses[r.status]
        )} · ${esc(modeNames[r.order.mode])}</option>`
    )
    .join('');
  const local = ['127.0.0.1', 'localhost'].includes(location.hostname);
  $('#content').innerHTML =
    title(
      'INTERACTIVE TRACE',
      '逐步读懂一笔预约',
      '选择订单，点选任一步，查看当时的请求、签名、时间与分账。导入的回执只在当前浏览器中读取。'
    ) +
    `<section class="surface labtools"><div class="labselect"><label for="pick">我的订单</label><select id="pick"><option value="">从服务目录开始</option>${options}</select></div>
 <button class="outline" id="inspect">免费询价</button><button class="outline" id="loadfile">读取回执 JSON</button><input hidden type="file" accept=".json,application/json" id="file"></section>
 <div id="learnstatus" role="status" class="assist"></div>
 <div class="labgrid"><section class="surface pathlist"><h2>履约路径</h2><div id="stages"></div></section>
 <section class="surface lesson" id="walk"></section></div>
 <section class="surface trials"><h2>亲自做一次对照实验</h2><p>以下入口只预选实验条件。核对条款，获取报价并签名后，系统才会预约和执行。使用同一查询，比较尝试数、计费次数、退款与赔偿。</p>
 <div class="actions">${Object.entries(modeNames)
   .map(
     ([v, s]) =>
       `<a class="outline" href="/reserve?service=rfc&amp;scenario=${v}">${s} ${icon('arrow', 16)}</a>`
   )
   .join('')}</div>
 ${
   local
     ? '<a href="http://127.0.0.1:4319/learn">打开独立教学站的交互图与模拟实验 ↗</a><p class="assist">需在本机另行启动 Commit Lab。课堂订单使用独立的教学账户和 Mock 服务。</p>'
     : ''
 }</section>`;
  function draw() {
    const at = current ? codes[current.status] : quote ? 1 : 0;
    $('#stages').innerHTML = nodes
      .map(
        ([name, role], n) =>
          `<button class="stage" data-step="${n}" aria-pressed="${step === n}"><i>${
            n < at ? icon('check', 16) : '0' + (n + 1)
          }</i><span>${name}<small>${role}</small></span>${n === step ? icon('chev', 18) : ''}</button>`
      )
      .join('');
    const [label, role, file, fn] = nodes[step];
    $('#walk').innerHTML = `<div class="between"><span class="eyebrow">STEP 0${step + 1}　/　08</span>${tag(
      step <= at ? '可查看记录' : '原理讲解',
      step <= at ? 'green' : ''
    )}</div><h2>${label}</h2>
  ${lesson(step, current, quote, registry)}<p class="assist">${source(file, fn)}</p>
  <div class="between controls"><button class="outline" id="prior" ${
    step ? '' : 'disabled'
  }>上一步</button><button class="primary" id="next">${step === 7 ? '回到起点' : '下一步'} ${icon(
      'arrow',
      17
    )}</button></div>`;
    $('#prior').onclick = () => go(step - 1);
    $('#next').onclick = () => go((step + 1) % 8);
    $('#learnstatus').textContent = current
      ? (isImport ? '已在本机复核导入文件 · ' : '当前会话 · ') +
        '订单 #' +
        current.cid +
        ' · ' +
        modeNames[quote.order.mode] +
        ' · ' +
        statuses[current.status]
      : quote
      ? '已收到免费报价，尚未签约。'
      : '尚未选择订单。可先免费询价，或从下面的实验入口开始。';
  }
  function go(n) {
    step = n;
    draw();
    if (innerWidth < 800) $('#walk').scrollIntoView({ block: 'start' });
  }
  async function load(value) {
    try {
      const order = value ? await api('/api/live/orders/' + value) : null;
      current = order;
      quote = order?.quote ?? null;
      isImport = false;
      step = 0;
      draw();
    } catch (e) {
      note(errorText(e));
    }
  }
  $('#stages').onclick = (e) => {
    const b = e.target.closest('button');
    if (b) go(Number(b.dataset.step));
  };
  $('#pick').onchange = (e) => load(e.target.value);
  $('#inspect').onclick = async () => {
    try {
      const service = Object.keys(config.services)[0];
      const q = await api('/api/capacity/quote', { service, quantity: 1 });
      current = null;
      quote = q;
      isImport = false;
      $('#pick').value = '';
      go(1);
    } catch (e) {
      note(errorText(e));
    }
  };
  $('#loadfile').onclick = () => $('#file').click();
  $('#file').onchange = async (e) => {
    try {
      const f = e.target.files[0];
      if (!f) return;
      if (f.size > 3000000) throw Error('请使用 3 MB 以内的已结算回执。');
      const o = JSON.parse(await f.text());
      if (!(await verifyOrder(o)).final) throw Error('请导入已经完成结算的订单。');
      current = o;
      quote = o.quote;
      isImport = true;
      $('#pick').value = '';
      go(7);
    } catch {
      note('文件未通过核验。请选择本版导出的已结算订单 JSON。');
    } finally {
      e.target.value = '';
    }
  };
  draw();
  if (id && list.orders.some((o) => o.id === id)) {
    $('#pick').value = id;
    await load(id);
  }
}
