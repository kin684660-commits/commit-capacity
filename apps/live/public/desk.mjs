import { $, $$, api, esc, fmt, clock, short, link, code, line, icon, tag, title, errorText } from './ui.mjs';
import { booking } from './booking.mjs';
import { handoff } from './handoff.mjs';
import { learn } from './learn.mjs';
import { detail, myOrders } from './records.mjs';

const path = location.pathname.replace(/\/$/, '') || '/';
const archive = path.startsWith('/evidence') || path === '/agent' || path === '/transfers';
const docs = path === '/docs' || path === '/adapter';
const history = path.startsWith('/orders') || path.startsWith('/commitments');
const lab = path === '/learn' || path === '/lab';
const page = lab ? 'learn' : history ? 'orders' : docs ? 'docs' : archive ? 'evidence' : 'reserve';
for (const a of $$('#nav a')) if (a.pathname.split('/')[1] === page) a.setAttribute('aria-current', 'page');
async function health() {
  let good = false;
  try {
    const h = await api('/api/health');
    good = h.ok && h.providers.primary.ok && h.providers.backup.ok;
  } catch {}
  const el = $('#health');
  el.className = 'badge ' + (good ? 'ok' : 'down');
  el.textContent = good ? '主备服务就绪' : '部分服务不可用';
  el.title = '检查调度器、本机数据库和两个执行进程。外部数据源在任务执行时才调用。';
}
function guide(c) {
  const host = esc(location.origin);
  $('#content').innerHTML =
    title(
      'DEVELOPER GUIDE',
      '把预约接入你的 Agent',
      '免费获取报价。确认预约需要一次 EIP-712 签名，执行和验收不依赖浏览器在线。'
    ) +
    `<div class="grid guide"><div>
 <section class="surface"><h2>01　询价</h2><p>原比赛的服务入口是 Commit Capacity Quote。既有 POST 路径可用。询价无需钱包、不会收款，也不会提前占用时段。Agent 可在到期前将 reservationUrl 交给需求方核对并签署。此链接能读到查询，请勿公开转发。</p>
 <pre>curl -X POST '${host}/api/capacity/quote' \\
  -H 'Content-Type: application/json' \\
  -d '{"service":"rfc","query":"HTTP","quantity":2,"timeoutMs":5000}'</pre>
 <p>也可从下方直接运行网络协议示例。窗口按 15 秒对齐。报价包含两家服务商、预付额、验收条件、截止时间与条款摘要。</p>
 <button class="outline" id="demoquote">实际请求一次报价 ${icon(
   'arrow',
   16
 )}</button><div id="demoreply"></div></section>
 <section class="surface"><h2>02　从签约到交付</h2>
 <ol class="paragraphs"><li><b>建立会话。</b> POST /api/live/session，保留 HttpOnly Cookie。客户端为本单生成一次性测试签名地址。不要提交私钥或助记词。</li>
 <li><b>检查签名请求。</b> POST /api/live/prepare，发送 quoteId 和 buyer。复算 termsHash 和 reservationId，核对域、价格和服务要求后签署 CreateCommitment。</li>
 <li><b>确认预约。</b> POST /api/reservations，传入 quoteId、buyer、signature。在相同会话中重试同一请求只会得到原订单。</li>
 <li><b>等待结果。</b> GET /api/live/orders/{id}。服务端到点发起调用，单次超时、错误输出或结果不足时最多切换一次。</li>
 <li><b>确认或复核。</b> POST /api/live/orders/{id}/decision。提交 accept 或 appeal。交付后 60 秒没有操作则自动核算。下载 JSON 后可独立验签。</li></ol>
 <p>在仓库根目录运行以下命令即可用一个独立 Agent 走完流程。该命令会在所选测试环境创建一笔真实的无价值测试订单。</p>
 <pre>node apps/live/.build/agent.mjs \\
  '${host}' rfc 'Named Data Networking'</pre>
 <div class="actions">${link('/api/openapi.json', 'OpenAPI 3.1')} ${link('/api/config', '读取配置')} ${link(
      '/api/live/registry',
      '主备登记交易'
    )} ${link('/api/health', '检查服务')}</div></section>
 <section class="surface"><h2>03　怎样验证一笔订单</h2>
 <p>订单中的“本机核验”会在浏览器重新计算签名、交易、交付摘要与金额。也可下载 JSON，在已构建的代码库根目录执行下方命令。</p>
 <pre>node apps/live/.build/verify.mjs 订单.json</pre>
 <p>复核证明文件内部的数据相符。签署声明的验证器与两家服务进程都由项目运营，未获得外部独立见证。私人查询会包含在下载文件中，请妥善保管。</p></section>
 </div><aside><section class="surface"><h2>服务目录</h2><p>主备分别提交价格与限额。每个时段最多 ${
   c.capacity
 } 次，最多 ${c.parallel} 笔并行订单。不同服务共享这组产能。</p>
 ${Object.entries(c.services)
   .map(
     ([key, d]) => `<div class="guide-service"><span class="minor">${esc(key)}</span><h3>${
       d.name
     }</h3><p>${fmt(d.unit)} tCOM / 次<br>${esc(d.method)}<br>${esc(d.policy)}。</p>
 <a href="/reserve?service=${key}">预约该服务 →</a></div>`
   )
   .join('')}</section>
 <section class="surface"><h2>结算边界</h2><p>现版使用持久化单机 EVM，合约真实执行，无公链共识，测试额度不可兑换。每单由买方和项目运营的主方、备用、验证方共四个地址签署。</p>
 ${line('网络', '31337 · tCOM')}${line('合约', short(c.registry))}${line('版本', esc(c.version))}
 <p>原参赛订单另存于 X Layer 测试网 1952。历史 ASP #13781 的审核记录不会自动证明今天的上架状态。直接 HTTP 报价也不能代替 OKX 市场内调用凭证。</p></section>
 <section class="surface"><h2>数据来源</h2><p>RFC 标题目录取自 ${link(
   'https://www.rfc-editor.org/rfc-index/',
   'RFC Editor'
 )}，快照日期 ${c.source.asOf}。两种排序算法共享索引。</p>
 <p>论文按英文关键词查询 ${link('https://www.crossref.org/', 'Crossref')} 与 ${link(
      'https://openalex.org/',
      'OpenAlex'
    )}。外部限流或匹配不足可能触发退款。</p>
 <p>市场分析查询 ${link(
   'https://www.okx.com/docs-v5/en/#order-book-trading-market-data-get-candlesticks',
   'OKX 公共行情'
 )} 的两个接口，可能出现共同故障。</p></section></aside></div>`;
  $('#demoquote').onclick = async () => {
    $('#demoquote').disabled = true;
    try {
      const q = await api('/api/capacity/quote', {
        service: 'rfc',
        query: 'HTTP',
        quantity: 2,
        timeoutMs: 5000,
      });
      const url = new URL(q.reservationUrl);
      if (url.origin !== location.origin || url.pathname !== '/reserve') throw Error('报价链接与本站不符');
      $('#demoreply').innerHTML =
        '<p><a href="' +
        esc(url.href) +
        '" class="primary" id="handoff">继续这笔报价 →</a></p><pre>' +
        esc(JSON.stringify(q, null, 2)) +
        '</pre>';
    } catch (e) {
      $('#demoreply').textContent = errorText(e);
    } finally {
      $('#demoquote').disabled = false;
    }
  };
}
async function historic() {
  const h = await api('/api/history');
  const selected6 = path === '/agent' || path.endsWith('429d2129ab1e');
  const tx = (id, label) => link('https://www.okx.com/web3/explorer/xlayer-test/tx/' + id, label);
  const a = h.order5,
    second = h.order6;
  $('#content').innerHTML =
    title(
      'OKX DEVELOPER COMPETITION &nbsp; / &nbsp; 2026.09',
      '原比赛的履约记录',
      '两笔独立订单，分别保留协议结算与检索交付的证据。这里展示公开测试网历史快照，不会产生新交易。'
    ) +
    `<div class="filters leads"><a class="pill ${
      selected6 ? '' : 'selected'
    }" href="/evidence/run_510deba24b1d">#5　履约与结算</a>
 <a class="pill ${selected6 ? 'selected' : ''}" href="/evidence/run_429d2129ab1e">#6　检索结果</a></div>
 <div class="grid guide"><div>
 ${
   selected6
     ? `<section class="surface"><div class="between"><span class="minor">run_429d2129ab1e</span>${tag(
         '已关闭 · 未结算',
         'orange'
       )}</div>
 <h2>三次独立检索</h2><p>原比赛版本使用固定的公开语料，保留以下首条命中记录。这些搜索正文不能用来填补 5 号订单缺失的交付内容。</p>
 <ol class="results"><li><span>01 · EIP-712</span>${link(
   'https://eips.ethereum.org/EIPS/eip-712',
   'EIP-712 Typed structured data hashing and signing'
 )}</li>
 <li><span>02 · RFC 2119</span>${link(
   'https://www.rfc-editor.org/rfc/rfc2119.html',
   'Key words for use in RFCs'
 )}</li>
 <li><span>03 · X Layer</span>${link(
   'https://web3.okx.com/onchainos/dev-docs/xlayer/developer/build-on-xlayer/network-information',
   'X Layer network information'
 )}</li></ol>
 <p>${tx('0x500431ba0d8821a52462e2dcb4ac7372220201fd519974582248237f094f1e0f', '查看创建交易')}</p>
 ${code('6 号订单的合约快照', second)}</section>`
     : `<section class="surface"><div class="between"><span class="minor">run_510deba24b1d</span>${tag(
         '已结算',
         'green'
       )}</div>
 <h2>预约 20 次，交付 3 次，退回 17 次额度</h2>
 <p>原持有人先完成一次检索，再在受控的主服务超时测试中由备用 Nova 接管。随后，剩余 18 次额度整体转让给新持有人。新持有人使用一次后，订单关闭并结算。</p>
 <div class="histmetrics"><div><strong>${a.successPrimary}</strong>主方成功</div><div><strong>${
         a.successBackup
       }</strong>备用成功</div><div><strong>${
         a.breachPrimary
       }</strong>主方违约</div><div><strong>17</strong>未用退回</div></div>
 ${h.transactions
   .map((t, i) =>
     line(['创建与托管', '上架转让', '购买余量', '结算退款'][i], tx(t.hash, '区块 ' + t.blockNumber))
   )
   .join('')}</section>
 <section class="surface"><h2>五张累计检查点</h2><p>同一订单按序号累计。点击区块可核对公开交易。四方创建签名和五张检查点反映了签署者的声明。五个证据哈希均为零，无法用它们单独证明检索质量。</p>
 <div class="tablewrap"><table><thead><tr><th>序号</th><th>持有人代次</th><th>主 / 备成功</th><th>主方违约</th><th>区块</th></tr></thead><tbody>
 ${h.checkpoints
   .map(
     ({ checkpoint: c, hash, block }) =>
       `<tr><td>${c.sequence}</td><td>${c.ownerEpoch}</td><td>${c.successPrimary} / ${
         c.successBackup
       }</td><td>${c.breachPrimary}</td><td>${tx(hash, block)}</td></tr>`
   )
   .join('')}</tbody></table></div>
 ${code('19 项条款与创建签名核对', h.creationProof)}${code('合约状态与收据', {
         order: a,
         transactions: h.transactions,
       })}</section>`
 }
 </div><aside>${
   !selected6
     ? `<section class="surface"><h2>资金拆解 · tCOM</h2>
 ${line('买方初始预付', '0.240')}${line('主备预约费', '0.040')}${line('执行托管', '0.200')}${line(
         '3 次执行',
         '0.030'
       )}${line('新持有人可领退款', '0.170', 'highlight')}
 <hr>${line('原持有人转让收入', '0.150')}${line('原持有人违约补偿', '0.020')}${line(
         '原持有人合计',
         '0.170',
         'highlight'
       )}
 <p class="assist">两笔 0.170 的来源和收款人不同。原版可领取余额与实际提款需要分别核实。</p></section>`
     : ''
 }
 <section class="surface"><h2>证据来源</h2>${line('X Layer 测试网', '1952')}${line(
      '读取时间',
      clock(Date.parse(h.readAt), true)
    )}
 <p>${link('https://www.okx.com/web3/explorer/xlayer-test/address/' + h.registry, '查看原合约')}</p><p>${link(
      'https://github.com/kin684660-commits/commit-capacity/tree/093e87477c75a6103793cfc5b1363d53ad599e7a',
      '比赛源码 093e874'
    )}</p>
 <p>新版自动调度、复核和三项服务在比赛后补充。新订单使用独立的本地测试 EVM。</p>
 <a class="primary full" href="/reserve">新建预约 ${icon('arrow', 16)}</a></section>
 </aside></div>`;
}
async function boot() {
  health();
  setInterval(() => {
    if (!document.hidden) health();
  }, 30000);
  const c = await api('/api/config');
  $('#version').textContent = c.version;
  if (archive) return historic();
  if (docs) return guide(c);
  const session = await api('/api/live/session', {});
  if (lab) return learn(c, session);
  if (path === '/orders' || path.startsWith('/commitments')) return myOrders();
  if (path.startsWith('/orders/')) return detail(path.split('/')[2]);
  if (location.hash.startsWith('#offer=')) return handoff(c, session);
  return booking(c, session);
}
boot().catch((e) => {
  $('#content').innerHTML = `<section class="surface empty"><h2>页面暂时未能载入</h2><p>${esc(
    errorText(e)
  )}</p>
 <div class="actions"><button id="retry" class="outline">重新载入</button><a class="primary" href="/orders">查看我的订单</a></div></section>`;
  $('#retry').onclick = () => location.reload();
});
