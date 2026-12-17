// Private local EthereumJS execution. There is no externally callable RPC.
// A new VM starts at the last committed trie root for each SQL transaction.
// Failure discards the candidate root, transaction, block and order together.
import { VM, encodeReceipt } from '@ethereumjs/vm';
import { Common, Hardfork } from '@ethereumjs/common';
import { Block } from '@ethereumjs/block';
import { Address, Account, ValueEncoding } from '@ethereumjs/util';
import { Trie } from '@ethereumjs/trie';
import { DefaultStateManager } from '@ethereumjs/statemanager';
import { LegacyTransaction } from '@ethereumjs/tx';
import {
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  encodeDeployData,
  hexToBytes,
  bytesToHex,
  decodeErrorResult,
  getAddress,
  verifyTypedData,
  keccak256,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import builds from '../.build/contracts.json' with { type: 'json' };
import { CHAIN, plain, attestation, breakdown, verifyQuote, hash } from './protocol.mjs';
import { fail } from './db.mjs';
import { defaultOffers, publishOffers, validateOffers } from './offers.mjs';
const credit = builds.SandboxCredit,
  registry = builds.ScheduledRegistry;
const hex = (b) => bytesToHex(b);
const addr = (a) => Address.fromString(a);
const contracts = hash([credit.bytecode, registry.bytecode]);
const ethereumData = (abi, name, args) => encodeFunctionData({ abi, functionName: name, args });
function trieDB(sql) {
  const read = sql.db.prepare('SELECT v FROM trie WHERE k=?');
  const add = sql.db.prepare('INSERT OR REPLACE INTO trie(k,v) VALUES(?,?)');
  const del = sql.db.prepare('DELETE FROM trie WHERE k=?');
  return {
    open: async () => {},
    get: async (k) => read.get(k)?.v,
    put: async (k, v) => {
      add.run(k, v);
    },
    del: async (k) => {
      del.run(k);
    },
    shallowCopy() {
      return this;
    },
    batch: async (ops) => {
      for (const { type, key, value } of ops)
        if (type === 'put') add.run(key, value);
        else del.run(key);
    },
  };
}
function decodeLogs(logs) {
  return logs.map(([address, keys, body]) => {
    const log = { address: getAddress(hex(address)), topics: keys.map(hex), data: hex(body) };
    const decoded = decodeEventLog({ abi: [...credit.abi, ...registry.abi], ...log });
    return plain({ ...log, event: decoded.eventName, args: decoded.args });
  });
}
async function machine(sql, now) {
  const common = Common.custom(
    { name: 'commit-isolated', chainId: CHAIN, networkId: CHAIN },
    { hardfork: Hardfork.Cancun }
  );
  const tip = sql.one('SELECT * FROM blocks ORDER BY height DESC LIMIT 1');
  const trie = new Trie({
    db: trieDB(sql),
    useKeyHashing: true,
    common,
    valueEncoding: ValueEncoding.Bytes,
    ...(tip ? { root: hexToBytes(tip.root) } : {}),
  });
  const state = new DefaultStateManager({ trie, common });
  const vm = await VM.create({ stateManager: state, common });
  if (tip && !(await state.hasStateRoot(hexToBytes(tip.root)))) throw Error('Missing persisted EVM root');
  const roles = {};
  for (const role of ['issuer', 'primary', 'backup', 'verifier']) {
    // Generated only inside this fresh sandbox. No host wallet, keystore or env key is used.
    let key = sql.get('sandbox-' + role);
    if (!key) {
      if (tip) throw Error('Missing sandbox actor');
      key = generatePrivateKey();
      sql.put('sandbox-' + role, key);
    }
    const account = privateKeyToAccount(key);
    roles[role] = { account, bytes: hexToBytes(key), address: account.address };
    if (!tip) await state.putAccount(addr(account.address), Account.fromAccountData({ balance: 10n ** 25n }));
  }
  const parent = tip
    ? Block.fromRLPSerializedBlock(tip.raw, { common })
    : Block.fromBlockData(
        {
          header: {
            number: 0n,
            timestamp: BigInt(now - 1),
            baseFeePerGas: 1n,
            gasLimit: 40000000n,
            stateRoot: await state.getStateRoot(),
          },
        },
        { common }
      );
  if (tip && (hex(parent.hash()) !== tip.hash || hex(parent.header.stateRoot) !== tip.root))
    throw Error('Broken EVM head');
  if (BigInt(now) < parent.header.timestamp) throw Error('Server clock is behind the EVM head');
  const builder = await vm.buildBlock({
    parentBlock: parent,
    headerData: { timestamp: BigInt(now), gasLimit: 40000000n },
    blockOpts: { putBlockIntoBlockchain: false, calcDifficultyFromHeader: undefined },
  });
  const receipts = [];
  async function send(actor, to, data, action) {
    const signer = roles[actor];
    const nonce = (await state.getAccount(addr(signer.address))).nonce;
    const tx = LegacyTransaction.fromTxData(
      { to, nonce, data, gasPrice: 2000000000n, gasLimit: 9500000n },
      { common }
    ).sign(signer.bytes);
    const out = await builder.addTransaction(tx);
    if (out.execResult.exceptionError || !out.receipt.status) {
      let reason = 'REVERT';
      try {
        const decoded = decodeErrorResult({ abi: registry.abi, data: hex(out.execResult.returnValue) });
        reason = decoded.errorName === 'Error' ? String(decoded.args[0]) : decoded.errorName;
      } catch {}
      fail(false, reason, '合约拒绝操作 · ' + reason, 409);
    }
    const receipt = plain({
      action,
      from: signer.address,
      to: to ?? null,
      hash: hex(tx.hash()),
      raw: hex(tx.serialize()),
      created: out.createdAddress ? getAddress(out.createdAddress.toString()) : null,
      gas: out.totalGasSpent,
      status: 1,
      rlp: hex(encodeReceipt(out.receipt, tx.type)),
      logs: decodeLogs(out.execResult.logs || []),
    });
    receipts.push(receipt);
    return receipt;
  }
  async function read(contract, to, name, args = []) {
    const data = ethereumData(contract.abi, name, args);
    await state.checkpoint();
    try {
      const result = await vm.evm.runCall({
        to: addr(to),
        data: hexToBytes(data),
        isStatic: true,
        gasLimit: 5000000n,
      });
      if (result.execResult.exceptionError) throw Error('EVM read failed: ' + name);
      return decodeFunctionResult({
        abi: contract.abi,
        functionName: name,
        data: hex(result.execResult.returnValue),
      });
    } finally {
      await state.revert();
    }
  }
  async function finish() {
    const block = await builder.build(),
      height = Number(block.header.number),
      stateRoot = hex(block.header.stateRoot),
      blockHash = hex(block.hash());
    if (stateRoot !== hex(await state.getStateRoot())) throw Error('EVM state root mismatch');
    sql.run(
      'INSERT INTO blocks(height,raw,root,hash) VALUES(?,?,?,?)',
      height,
      block.serialize(),
      stateRoot,
      blockHash
    );
    return {
      chainId: CHAIN,
      scope: 'embedded',
      height,
      time: now,
      blockHash,
      header: hex(block.header.serialize()),
      previous: hex(parent.hash()),
      stateRoot,
      transactionsRoot: hex(block.header.transactionsTrie),
      receiptsRoot: hex(block.header.receiptTrie),
      receipts,
    };
  }
  return { send, read, finish, roles };
}
export async function bootstrap(sql, now, requested) {
  if (requested) validateOffers(requested);
  return sql.transaction(async () => {
    const chain = sql.get('chain');
    if (chain) {
      if (chain.contracts !== contracts)
        throw Error('Deployed bytecode changed. Keep this database and use a reviewed migration.');
      const vm = await machine(sql, now),
        { read, roles } = vm;
      if (getAddress(await read(registry, chain.registry, 'verifier')) !== roles.verifier.address)
        throw Error('Invalid verifier');
      if (getAddress(await read(registry, chain.registry, 'token')) !== chain.token)
        throw Error('Invalid token');
      if (requested && hash(requested) !== chain.catalog.offerHash) {
        const next = await publishOffers(requested, vm, chain.registry, registry.abi, ethereumData);
        const block = await vm.finish();
        chain.catalog = { ...next, height: block.height, blockHash: block.blockHash, time: now };
        sql.put('chain', chain);
      }
      return chain;
    }
    if (sql.one('SELECT height FROM blocks LIMIT 1')) throw Error('Incomplete chain metadata');
    const vm = await machine(sql, now),
      { roles: r, send, finish } = vm;
    const token = (await send('issuer', undefined, encodeDeployData(credit), 'deploy-credit')).created;
    const p = r.primary.address,
      b = r.backup.address,
      judge = r.verifier.address;
    const reg = (
      await send(
        'issuer',
        undefined,
        encodeDeployData({ ...registry, args: [token, judge, p, b] }),
        'deploy-registry'
      )
    ).created;
    await send('issuer', token, ethereumData(credit.abi, 'initialize', [reg, p, b]), 'initialize');
    for (const role of ['primary', 'backup']) {
      const bond = 10000n * 1000000n;
      await send(role, token, ethereumData(credit.abi, 'approve', [reg, bond]), 'approve-' + role);
      await send(role, reg, ethereumData(registry.abi, 'depositBond', [bond]), 'bond-' + role);
    }
    const initial = await publishOffers(requested ?? defaultOffers(), vm, reg, registry.abi, ethereumData);
    const origin = await finish();
    const catalog = { ...initial, height: origin.height, blockHash: origin.blockHash, time: now };
    const info = {
      chainId: CHAIN,
      scope: 'embedded',
      catalog,
      registry: reg,
      token,
      p,
      b,
      judge,
      contracts,
      genesis: origin.blockHash,
      solc: builds.solc,
      sources: builds.sourceSHA256,
    };
    sql.put('chain', info);
    sql.put('genesis', origin);
    return info;
  });
}
export async function reserve(sql, q, typed, signature, now) {
  const chain = sql.get('chain');
  fail(verifyQuote(q) && q.registry === chain.registry && q.asset.address === chain.token, 'BAD_TERMS');
  fail(
    await verifyTypedData({ ...typed, address: typed.message.buyer, signature }).catch(() => false),
    'BAD_SIGNATURE',
    '签名没有对应这份报价。',
    403
  );
  const { roles, send, finish, read } = await machine(sql, now);
  const sigs = { buyer: signature };
  for (const role of ['primary', 'backup', 'verifier'])
    sigs[role] = await roles[role].account.signTypedData(typed);
  const v = typed.message;
  const included = await send(
    'verifier',
    q.registry,
    ethereumData(registry.abi, 'reserveFor', [v.buyer, v.reservationId, v.nonce, v.deadline, q.terms, sigs]),
    'reserve'
  );
  const created = included.logs.find((x) => x.event === 'Created')?.args;
  if (!created || created.termsHash !== q.termsHash || Number(created.escrow) !== q.amounts.executionBudget)
    throw Error('Invalid create event');
  const cid = Number(created.id);
  const state = plain(await read(registry, q.registry, 'readOrder', [cid]));
  const wallet = Number(await read(credit, chain.token, 'balanceOf', [v.buyer]));
  if (
    Number(state.escrow) !== q.amounts.executionBudget ||
    wallet !== 1000000 - q.amounts.buyerTotal ||
    state.status !== 0 ||
    Number(state.lockedBondP) !== 100000 ||
    Number(state.lockedBondB) !== 100000
  )
    throw Error('Reserve balance mismatch');
  return { cid, typed, signatures: sigs, block: await finish(), wallet, state };
}
export async function settle(sql, o, counts, digest, now) {
  const q = o.quote,
    chain = sql.get('chain');
  const { roles, send, read, finish } = await machine(sql, now);
  const typed = attestation(q.registry, o.cid, counts, digest, now);
  const signature = await roles.verifier.account.signTypedData(typed);
  const before = Number(await read(credit, chain.token, 'balanceOf', [q.registry]));
  const info = await send(
    'verifier',
    q.registry,
    ethereumData(registry.abi, 'finish', [typed.message, signature]),
    'finish'
  );
  const logs = info.logs,
    closing = logs.find((x) => x.event === 'DeliverySettled')?.args;
  const assets = breakdown(q, counts);
  const state = plain(await read(registry, q.registry, 'readOrder', [o.cid]));
  const wallet = Number(await read(credit, chain.token, 'balanceOf', [o.buyer]));
  const vault = Number(await read(credit, chain.token, 'balanceOf', [q.registry]));
  const payouts = logs.filter((l) => l.event === 'PenaltyAccrued');
  const totals =
    assets.primaryIncome + assets.backupIncome + assets.credit + assets.releasedP + assets.releasedB;
  if (
    state.status !== 2 ||
    Number(state.escrow) !== 0 ||
    Number(state.lockedBondP) !== 0 ||
    Number(state.lockedBondB) !== 0 ||
    closing?.evidenceHash !== digest ||
    Number(closing.id) !== o.cid ||
    Number(closing.received) !== assets.credit ||
    payouts.some((l) => Number(l.args.id) !== o.cid) ||
    payouts.reduce((n, l) => n + Number(l.args.amount), 0) !== assets.penaltyP + assets.penaltyB ||
    totals !== assets.prepaid + 200000 ||
    wallet !== 1000000 - assets.net ||
    before - vault !== assets.credit
  )
    throw Error('Settlement reconciliation failed');
  return { typed, signature, block: await finish(), wallet, state, assets, reconciled: true };
}
