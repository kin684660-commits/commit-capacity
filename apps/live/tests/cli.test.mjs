import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const verify = fileURLToPath(new URL('../.build/verify.mjs', import.meta.url));
function run(args, input = '') {
  return spawnSync(process.execPath, [verify, ...args], {
    encoding: 'utf8',
    maxBuffer: 4096,
    input,
  });
}
test('standalone verifier returns bounded diagnostics for malformed stdin without echoing the payload', () => {
  for (const input of ['{ "sensitive":', '{"sensitive":"do-not-leak"}', 'null']) {
    const r = run(['-'], input);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /核验失败/);
    assert.doesNotMatch(r.stderr, /sensitive|do-not-leak|file:\/\/|node_modules/);
    assert(r.stderr.length < 150);
  }
});
test('standalone verifier distinguishes missing arguments, unreadable files, and malformed orders', () => {
  const noArgs = run([]);
  assert.equal(noArgs.status, 2);
  assert.match(noArgs.stderr, /用法/);
  const missing = run(['missing-secret-reference-1234.json', '-'], 'bad');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /第 1 份 .*无法读取/);
  assert.match(missing.stderr, /第 2 份 .*JSON/);
  assert.doesNotMatch(missing.stderr, /secret-reference/);
});
