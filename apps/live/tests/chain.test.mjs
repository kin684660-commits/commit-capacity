import test from 'node:test';
import assert from 'node:assert/strict';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { keccak256 } from 'viem';
import { openDatabase } from '../src/db.mjs';
import { bootstrap, reserve, settle } from '../src/evm.mjs';
import { intent, hash } from '../src/protocol.mjs';
import { makeQuote } from '../src/orders.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('EVM persists the actual receipt and locked funds across reboot, then pays the backup', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'commit-evm-'));
  const file = join(dir, 'test.sqlite');
  let sql = openDatabase(file);
  t.after(async () => {
    await sql.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const now = 1800000000,
    c = await bootstrap(sql, now);
  const acct = privateKeyToAccount(generatePrivateKey());
  const q = makeQuote(sql, c, { quantity: 3, leadSeconds: 30 }, now);
  const typed = intent(q, acct.address, 'local');
  const sig = await acct.signTypedData(typed);
  const issue = () => sql.transaction(() => reserve(sql, q, typed, sig, now + 1));
  const proof = await issue();
  assert.equal(proof.cid, 1);
  assert.equal(proof.wallet, 930000);
  assert.equal(keccak256(proof.block.receipts[0].raw), proof.block.receipts[0].hash);
  await assert.rejects(issue(), /UsedReservation/);
  await sql.close();
  sql = openDatabase(file);
  assert.deepEqual(await bootstrap(sql, now + 2), c);
  const o = { quote: q, cid: 1, buyer: acct.address };
  const close = () =>
    sql.transaction(() =>
      settle(
        sql,
        o,
        { successPrimary: 1, successBackup: 1, breachPrimary: 1, breachBackup: 0 },
        hash('observed'),
        now + 40
      )
    );
  const result = await close();
  assert.equal(result.wallet, 960000);
  assert.equal(result.assets.refund, 10000);
  assert.equal(result.assets.penaltyP, 20000);
  assert.equal(result.block.previous, proof.block.blockHash);
  assert.equal(result.state.status, 2);
  assert.equal(result.reconciled, true);
  await assert.rejects(close(), /AlreadySettled/);
  assert.equal(sql.one('SELECT count(*) n FROM blocks').n, 3);
});

test('a second service cannot recover the first process’s in-flight orders while it still owns the DB', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'commit-one-owner-'));
  const file = join(dir, 'owner.sqlite');
  const active = openDatabase(file);
  try {
    active.put('marker', 'saved');
    assert.throws(() => openDatabase(file), /locked|busy/i);
  } finally {
    await active.close();
  }
  const other = openDatabase(file);
  try {
    assert.equal(other.get('marker'), 'saved');
  } finally {
    await other.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
