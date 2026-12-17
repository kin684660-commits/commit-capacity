import { readFileSync } from 'node:fs';
import { verifyOrder } from '../src/verify.mjs';

// '-' reads one JSON order from stdin. Do not print file paths, input data,
// or a stack trace from the minified bundle when a proof is malformed.
const files = process.argv.slice(2);
if (!files.length) {
  console.error('用法 | node verify.mjs 订单.json [其他订单.json]，或用 - 接收标准输入');
  process.exitCode = 2;
}
for (const [i, file] of files.entries()) {
  try {
    const input = readFileSync(file === '-' ? 0 : file, 'utf8');
    const order = JSON.parse(input);
    const result = await verifyOrder(order);
    console.log(JSON.stringify(result));
  } catch (error) {
    const detail =
      typeof error?.message === 'string' && /^核验失败 · [^\r\n]{1,100}$/u.test(error.message)
        ? error.message
        : error instanceof SyntaxError
        ? '核验失败 · 文件不是有效 JSON'
        : ['ENOENT', 'EACCES', 'EISDIR'].includes(error?.code)
        ? '核验失败 · 无法读取指定文件'
        : '核验失败 · 凭证结构、编码或签名不完整';
    console.error('第 ' + (i + 1) + ' 份 | ' + detail);
    process.exitCode = 1;
  }
}
