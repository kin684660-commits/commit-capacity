import test from 'node:test';
import assert from 'node:assert/strict';
import { cell, resultsCSV } from '../src/export.mjs';
test('CSV preserves identifiers and literal text in spreadsheet readers', () => {
  for (const name of ['=1+2', '+name', ' -note', '@a', '\t=123', '＝a']) assert(cell(name).startsWith('"\''));
  assert.equal(cell('Title, "2026"'), '"Title, ""2026"""');
  assert.throws(() => resultsCSV({ status: 'reserved' }), /结算/);
});
test('one execution fee per invocation, regardless of result row count', () => {
  const row = { key: 'RFC', title: 'Title', year: 2026, url: 'https://example.org' };
  const attempt = {
    job: { index: 0, role: 'backup' },
    elapsed: 7,
    replyHash: 'valid',
    reply: { output: { results: [row, row, row] } },
  };
  const order = {
    status: 'settled',
    id: 'test',
    quote: { order: { service: 'rfc' }, amounts: { unitPrice: 10000 } },
    attempts: [attempt],
    results: [
      { index: 0, accepted: true, role: 'backup', query: 'RFC', reason: 'PASS', responseHash: 'valid' },
    ],
  };
  const table = resultsCSV(order);
  assert.equal(table.charCodeAt(0), 0xfeff);
  assert.equal(table.split('\r\n').length, 5);
  assert.equal(table.split('0.010').length, 2);
});
