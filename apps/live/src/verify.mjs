import {
  keccak256,
  recoverTransactionAddress,
  parseTransaction,
  verifyTypedData,
  encodeFunctionData,
  fromRlp,
  toRlp,
  hexToBigInt,
  decodeEventLog,
  getAddress,
} from 'viem';
import { hash, canonical, verifyQuote, breakdown, domain, CREATE, CHECK, CHAIN, plain } from './protocol.mjs';
import artifacts from '../.build/contracts.json' with { type: 'json' };
const match = (a, b) => canonical(a) === canonical(b);
function ensure(ok, label) {
  if (!ok) throw Error('核验失败 · ' + label);
}
// Opening and closing each have their own one-transaction block. The trie
// leaf path is hex-prefix(8,0), derived from RLP(index 0) = 0x80.
const singleRoot = (value) => keccak256(toRlp(['0x2080', value]));
function checkReceipt(q, block, r) {
  const h = fromRlp(block.header);
  ensure(
    keccak256(block.header) === block.blockHash &&
      h[0] === block.previous &&
      h[3] === block.stateRoot &&
      h[4] === block.transactionsRoot &&
      h[5] === block.receiptsRoot &&
      Number(hexToBigInt(h[8])) === block.height &&
      Number(hexToBigInt(h[11])) === block.time &&
      String(hexToBigInt(h[10])) === r.gas,
    '区块头'
  );
  ensure(singleRoot(r.raw) === h[4] && singleRoot(r.rlp) === h[5], '交易树和收据树');
  const [status, gas, bloom, logs] = fromRlp(r.rlp);
  ensure(
    status === '0x01' &&
      String(hexToBigInt(gas)) === r.gas &&
      bloom === h[6] &&
      logs.length === r.logs.length,
    '交易收据'
  );
  for (const [i, [address, topics, data]] of logs.entries()) {
    const log = r.logs[i],
      contract = getAddress(address);
    ensure(
      [q.asset.address, q.registry].includes(contract) &&
        contract === log.address &&
        data === log.data &&
        match(topics, log.topics),
      '原始日志'
    );
    const abi = contract === q.asset.address ? artifacts.SandboxCredit.abi : artifacts.ScheduledRegistry.abi;
    const decoded = decodeEventLog({ abi, topics, data });
    ensure(decoded.eventName === log.event && match(plain(decoded.args), log.args), '事件解码');
  }
}
async function transaction(q, block, name, args) {
  const r = block.receipts[0];
  ensure(
    block.chainId === CHAIN &&
      block.scope === 'embedded' &&
      block.receipts.length === 1 &&
      r.status === 1 &&
      r.hash === keccak256(r.raw),
    '交易哈希'
  );
  const tx = parseTransaction(r.raw);
  ensure(
    tx.chainId === CHAIN &&
      tx.to?.toLowerCase() === q.registry.toLowerCase() &&
      r.to === q.registry &&
      r.from === q.judge &&
      (await recoverTransactionAddress({ serializedTransaction: r.raw })) === q.judge,
    '交易签发者'
  );
  const data = encodeFunctionData({ abi: artifacts.ScheduledRegistry.abi, functionName: name, args });
  ensure(tx.data === data, '合约调用参数');
  checkReceipt(q, block, r);
  return r.hash;
}
function stateMatches(q, buyer, st) {
  return (
    st.owner === buyer &&
    st.primary === q.p &&
    st.backup === q.b &&
    st.termsHash === q.termsHash &&
    st.ownerEpoch === '1' &&
    Number(st.unitPrice) === q.amounts.unitPrice &&
    Number(st.totalUnits) === q.quantity &&
    Number(st.start) === q.order.start &&
    Number(st.end) === q.order.end &&
    Number(st.penaltyPerAttempt) === q.amounts.penaltyPerAttempt
  );
}
export async function verifyOrder(o) {
  const q = o.quote,
    v = o.open.typed,
    m = v.message;
  ensure(
    verifyQuote(q) &&
      m.buyer === o.buyer &&
      o.open.cid === o.cid &&
      q.quantity === q.order.quantity &&
      m.nonce === '0' &&
      m.primary === q.p &&
      m.backup === q.b &&
      m.termsHash === q.termsHash &&
      String(q.deadline) === m.deadline,
    '预约条款'
  );
  ensure(
    match(v.domain, domain(q.registry)) && match(v.types, CREATE) && v.primaryType === 'CreateCommitment',
    '签名域'
  );
  for (const [key, address] of Object.entries({
    buyer: o.buyer,
    primary: q.p,
    backup: q.b,
    verifier: q.judge,
  }))
    ensure(await verifyTypedData({ ...v, address, signature: o.open.signatures[key] }), '四方签名 ' + key);
  const creation = await transaction(q, o.open.block, 'reserveFor', [
    m.buyer,
    m.reservationId,
    m.nonce,
    m.deadline,
    q.terms,
    o.open.signatures,
  ]);
  const initial = o.open.state,
    created = o.open.block.receipts[0].logs.find((l) => l.event === 'Created').args;
  ensure(
    created.owner === o.buyer &&
      Number(created.id) === o.cid &&
      created.termsHash === q.termsHash &&
      Number(created.escrow) === q.amounts.executionBudget &&
      stateMatches(q, o.buyer, initial) &&
      Number(initial.escrow) === q.amounts.executionBudget &&
      initial.status === 0 &&
      Number(initial.lockedBondP) === q.amounts.bondPerProvider &&
      Number(initial.lockedBondB) === q.amounts.bondPerProvider &&
      o.open.wallet === 1000000 - q.amounts.buyerTotal &&
      o.open.block.time === Math.floor(o.created / 1000) &&
      o.open.block.time <= q.deadline,
    '创建事件与入账'
  );
  let prev = q.termsHash;
  for (const e of o.events) {
    ensure(
      e.prev === prev && hash({ id: o.id, at: e.at, action: e.action, data: e.data, prev }) === e.digest,
      '时间线摘要'
    );
    prev = e.digest;
  }
  ensure(
    o.events[0]?.data.transaction === creation &&
      o.events[0].action === 'reserved' &&
      o.created === o.events[0].at,
    '创建记录'
  );
  const seen = new Set();
  for (const a of o.attempts) {
    if (a.reply) ensure(hash(a.reply) === a.replyHash, '返回正文');
    const j = a.job;
    ensure(
      !seen.has(j.attemptId) &&
        j.query === q.order.queries[j.index] &&
        j.attemptId === o.id + '-' + j.index + '-' + j.role &&
        j.service === q.order.service &&
        j.mode === q.order.mode &&
        j.timeoutMs === q.order.timeoutMs &&
        j.minResults === q.order.minResults &&
        (j.role === 'primary' || (j.role === 'backup' && seen.has(o.id + '-' + j.index + '-primary'))),
      '请求编号或条款'
    );
    seen.add(j.attemptId);
  }
  if (!o.close) {
    ensure(
      o.status !== 'settled' && !o.evidence && !o.decision && o.events.at(-1).action !== 'settled',
      '缺失结算交易'
    );
    return { creation, signatures: 4, final: false };
  }
  const { typed, signature, assets, wallet, state, block } = o.close,
    cp = typed.message;
  ensure(
    match(typed.domain, v.domain) &&
      match(typed.types, CHECK) &&
      typed.primaryType === 'Checkpoint' &&
      (await verifyTypedData({ ...typed, address: q.judge, signature })),
    '检查点签名'
  );
  const d = o.evidence;
  ensure(
    cp.commitmentId === String(o.cid) &&
      cp.purpose === 2 &&
      cp.sequence === 1 &&
      cp.ownerEpoch === 1 &&
      cp.evidenceHash === hash(d) &&
      d.termsHash === q.termsHash &&
      d.orderHash === hash(q.order) &&
      d.id === o.id &&
      d.cid === o.cid &&
      d.buyer === o.buyer &&
      d.created === o.created &&
      d.delivered === o.delivered &&
      d.review === o.review &&
      d.eventHead === o.events.at(-3).digest &&
      match(d.results, o.results) &&
      match(
        d.attempts,
        o.attempts.map(({ reply, ...rest }) => rest)
      ) &&
      match(o.decision, d.decision),
    '交付凭证'
  );
  const counts = d.counts;
  for (const k of ['successPrimary', 'successBackup', 'breachPrimary', 'breachBackup'])
    ensure(
      Number.isInteger(counts[k]) && counts[k] >= 0 && counts[k] === cp[k] && Number(state[k]) === cp[k],
      '计数 ' + k
    );
  ensure(
    o.results.length === q.quantity &&
      o.results.filter((r) => r.accepted).length === counts.successPrimary + counts.successBackup,
    '完成数'
  );
  for (const [i, r] of o.results.entries()) {
    ensure(r.index === i && r.query === q.order.queries[i], '交付序号');
    if (r.accepted)
      ensure(
        o.attempts.some(
          (a) =>
            a.job.index === i &&
            a.job.role === r.role &&
            a.code === 'PASS' &&
            a.reply &&
            a.replyHash === r.responseHash &&
            a.http === 200 &&
            a.started >= q.order.start * 1000 &&
            a.ended < q.order.end * 1000 &&
            a.ended >= a.started &&
            a.elapsed < q.order.timeoutMs &&
            a.ended - a.started < q.order.timeoutMs
        ),
        '可计费尝试'
      );
  }
  const closing = await transaction(q, block, 'finish', [cp, signature]);
  const end = block.receipts[0].logs.find((l) => l.event === 'DeliverySettled').args;
  ensure(
    Number(end.id) === o.cid &&
      end.evidenceHash === cp.evidenceHash &&
      Number(end.buyerPaid) === assets.prepaid &&
      Number(end.received) === assets.credit &&
      o.events.at(-1).data.transaction === closing &&
      o.events.at(-1).data.wallet === wallet &&
      o.status === 'settled' &&
      o.settled === o.decision.at &&
      o.events.at(-2).data.digest === cp.evidenceHash &&
      o.events.at(-2).action === o.decision.type &&
      block.time === Math.floor(o.settled / 1000) &&
      block.height > o.open.block.height &&
      block.time <= cp.deadline,
    '终态与结算事件'
  );
  ensure(
    match(assets, breakdown(q, counts)) &&
      wallet === 1000000 - assets.net &&
      stateMatches(q, o.buyer, state) &&
      state.status === 2 &&
      Number(state.escrow) === 0 &&
      Number(state.lockedBondP) === 0 &&
      Number(state.lockedBondB) === 0,
    '分账'
  );
  return {
    creation,
    closing,
    signatures: 5,
    final: true,
    delivered: o.results.filter((r) => r.accepted).length,
    wallet,
    scope: '单机 EVM 的签名、交易、收据、交付摘要及金额内部一致。不能证明独立共识或外部数据真实性。',
  };
}
