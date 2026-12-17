import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { canonical, intent, verifyQuote } from '../src/protocol.mjs';
import {
  $,
  api,
  esc,
  fmt,
  left,
  clock,
  now,
  zone,
  modeNames,
  code,
  line,
  title,
  tag,
  errorText,
} from './ui.mjs';

// Quotes may travel from an external agent to the human buyer. Never create
// an order on navigation. Only accept the server-stored, hash-bound quote.
export async function handoff(c, session) {
  const fragment = location.hash;
  const match = /^#offer=(qte_[a-f0-9]{32})\.(0x[a-f0-9]{64})$/.exec(fragment);
  const main = $('#content');
  const fallback = (message) => {
    main.innerHTML = `<section class="surface empty"><h2>这份报价无法继续</h2><p>${esc(message)}</p>
      <div class="actions"><a class="primary" href="/reserve">重新询价</a><a class="outline" href="/orders">查看我的订单</a></div></section>`;
  };
  if (!match) return fallback('链接不完整。请重新向发起询价的 Agent 获取完整链接。');
  const [, quoteId, expected] = match;
  const account = privateKeyToAccount(generatePrivateKey());
  const buyer = account.address;
  try {
    const { quote: q, typed } = await api('/api/live/prepare', { quoteId, buyer });
    const request = intent(q, buyer, session.sessionHash);
    if (
      !verifyQuote(q, c) ||
      q.quoteId !== quoteId ||
      q.termsHash !== expected ||
      canonical(typed) !== canonical(request)
    )
      return fallback('签名域、条款摘要或服务商报价不一致。未签名，未占用产能。');
    const o = q.order,
      a = q.amounts;
    main.innerHTML =
      title(
        'AGENT QUOTE',
        '确认 Agent 带来的报价',
        '请逐项核对查询、时段和金额。打开链接不会预约。请勿向他人转发含查询内容的链接。'
      ) +
      `<div class="grid offer-mode"><div class="formcol">
      <section class="surface">
      <div class="step-title"><span>01</span><h2>${esc(c.services[o.service].name)}</h2>
       ${tag(modeNames[o.mode], o.mode === 'live' ? 'green' : 'orange')}</div>
      <ol class="offer-tasks">${o.queries.map((x) => '<li>' + esc(x) + '</li>').join('')}</ol>
      <p>${
        o.service === 'papers'
          ? '确认后，关键词会发送到 Crossref 或 OpenAlex。'
          : o.service === 'market'
          ? '仅向 OKX 公共行情请求所选币对，不发起交易。'
          : '在本站的 RFC 目录快照和项目语料内检索。'
      }</p>
      ${o.mode !== 'live' ? '<p class="warn">这份报价包含故障演练，模拟故障会影响交付与赔付。</p>' : ''}
      ${
        q.preview !== null && q.preview < o.minResults
          ? '<p class="warn">预检条数不足，请考虑更换查询。</p>'
          : ''
      }
      </section>
      <section class="surface"><h2>履约与验收</h2>
      ${line('开始', clock(o.start * 1000, true))}${line('交付截止', clock(o.end * 1000, true))}
      ${line('本机时区', esc(zone()))}${line('主服务', esc(q.providers.primary))}${line(
        '备用',
        esc(q.providers.backup)
      )}
      ${line('单次时限', o.timeoutMs + ' 毫秒，至多两次尝试')}
      ${line('最低交付', o.minResults + (o.service === 'market' ? ' 份分析 / 次' : ' 条结果 / 次'))}
      <p>${esc(o.acceptance)}。交付后有 60 秒确认或复核，到期按规则自动处理。验证器由项目方运营。</p>
      ${code('查看所有条款、买方地址及签名内容', { quoteId, order: o, terms: q.terms, typed: request })}
      </section></div>
      <aside><section class="surface ticket">
      <div class="ticket-top"><span class="eyebrow">COMMIT &nbsp; / &nbsp; QUOTE</span>${tag(
        '待签名',
        'green'
      )}</div>
      <h3>测试额度明细</h3>
      ${line('执行托管 · ' + fmt(a.unitPrice) + ' × ' + o.quantity, fmt(a.executionBudget))}
      ${line('主备预约费', fmt(a.primaryReservationFee + a.backupReservationFee))}
      <div class="tear"></div><div class="total"><span>确认预付</span><strong>${fmt(
        a.buyerTotal
      )} <small>tCOM</small></strong></div>
      <p class="fine">单机 EVM 31337。测试额度不可兑换。主备各锁定 0.100，每次可归责违约赔付 0.020，赔付以保证金为限。未交付退执行费，预约费不退。</p>
      <div class="quote-note" id="offer-time"></div>
      <p class="warn" id="offer-problem" role="alert" hidden></p>
      <button class="primary full" id="offer-sign">确认签名并预约</button>
      <p class="fine center"><a href="/reserve">放弃本次报价，重新选择</a></p>
      </section></aside></div>`;
    const sign = $('#offer-sign');
    let sending = false,
      body;
    const countdown = () => {
      const remaining = q.deadline * 1000 - now();
      $('#offer-time').textContent =
        remaining > 0 ? '报价还剩 ' + left(remaining) : '报价已过期。请重新询价。';
      sign.disabled = remaining <= 0 || sending;
    };
    countdown();
    const timer = setInterval(countdown, 250);
    // A different fragment cannot cause the old content to be signed.
    addEventListener(
      'hashchange',
      () => {
        clearInterval(timer);
        location.reload();
      },
      { once: true }
    );
    sign.onclick = async () => {
      if (sending || now() >= q.deadline * 1000 || location.hash !== fragment) return;
      sending = true;
      sign.disabled = true;
      sign.textContent = '正在预约…';
      try {
        body ??= { quoteId, buyer, signature: await account.signTypedData(request) };
        const order = await api('/api/reservations', body);
        location.replace('/orders/' + order.id);
      } catch (e) {
        if (['EXPIRED', 'NO_CAPACITY', 'USED', 'OFFER_CHANGED'].includes(e.code)) {
          clearInterval(timer);
          return fallback(errorText(e));
        }
        $('#offer-problem').textContent = errorText(e);
        $('#offer-problem').hidden = false;
        sending = false;
        sign.textContent = '重试同一笔预约';
        countdown();
      }
    };
  } catch (e) {
    return fallback(errorText(e));
  }
}
