import { readFileSync } from 'node:fs';
import { verifyOrder } from '../src/verify.mjs';
if (!process.argv[2]) throw Error('请传入从订单下载的 JSON 文件');
for (const file of process.argv.slice(2)) {
  const result = await verifyOrder(JSON.parse(readFileSync(file, 'utf8')));
  console.log(JSON.stringify(result));
}
