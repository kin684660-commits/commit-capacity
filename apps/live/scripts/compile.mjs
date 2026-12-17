import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import solc from 'solc';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = resolve(root, '../../packages/contracts');
const require = createRequire(join(src, 'package.json'));
const names = ['CommitmentRegistry.sol', 'ScheduledRegistry.sol'];
if (!solc.version().startsWith('0.8.24+')) throw Error('Expected solc 0.8.24');
const sources = Object.fromEntries(
  names.map((n) => [n, { content: readFileSync(join(src, 'contracts', n), 'utf8') }])
);
const input = {
  language: 'Solidity',
  sources,
  settings: {
    evmVersion: 'cancun',
    viaIR: true,
    optimizer: { enabled: true, runs: 200 },
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
  },
};
const output = JSON.parse(
  solc.compile(JSON.stringify(input), {
    import: (name) => {
      if (!name.startsWith('@openzeppelin/contracts/') || name.includes('..'))
        return { error: 'unexpected import' };
      return { contents: readFileSync(require.resolve(name), 'utf8') };
    },
  })
);
for (const msg of output.errors || []) if (msg.severity === 'error') throw Error(msg.formattedMessage);
const result = {
  solc: solc.version(),
  sourceSHA256: Object.fromEntries(
    names.map((n) => [n, createHash('sha256').update(sources[n].content).digest('hex')])
  ),
};
for (const key of ['SandboxCredit', 'ScheduledRegistry']) {
  const c = output.contracts['ScheduledRegistry.sol'][key];
  result[key] = { abi: c.abi, bytecode: '0x' + c.evm.bytecode.object };
}
mkdirSync(join(root, '.build'), { recursive: true });
writeFileSync(join(root, '.build/contracts.json'), JSON.stringify(result));
console.log('Compiled', result.solc, result.sourceSHA256);
