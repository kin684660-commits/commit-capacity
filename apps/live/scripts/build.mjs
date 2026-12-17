import { build } from 'esbuild';
import { notices } from './notices.mjs';
const graphs = [];
async function bundle(config) {
  const { metafile } = await build({ ...config, metafile: true });
  graphs.push(metafile);
}
import { dirname, resolve, join, relative } from 'node:path';
import { readFileSync, mkdirSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const live = resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  out = join(live, '.build');
if (!process.argv.includes('--skip-contracts') || !existsSync(join(out, 'contracts.json')))
  await import('./compile.mjs');
mkdirSync(join(out, 'public'), { recursive: true });
const outputs = [
  'server.mjs',
  'worker.mjs',
  'agent.mjs',
  'verify.mjs',
  'offers.mjs',
  'contracts.json',
  'NOTICE.txt',
];
for (const [input, output] of [
  ['src/entry', 'server'],
  ['src/worker', 'worker'],
  ['scripts/agent', 'agent'],
  ['scripts/verify', 'verify'],
  ['scripts/offers', 'offers'],
]) {
  await bundle({
    entryPoints: [join(live, input + '.mjs')],
    outfile: join(out, output + '.mjs'),
    platform: 'node',
    bundle: true,
    format: 'esm',
    target: 'node22',
    banner: {
      js: "import {createRequire as __commitRequire} from 'node:module';import {fileURLToPath as __commitPath} from 'node:url';import {dirname as __commitDir} from 'node:path';const require=__commitRequire(import.meta.url),__filename=__commitPath(import.meta.url),__dirname=__commitDir(__filename);",
    },
    minify: true,
    legalComments: 'eof',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
}
if (!process.argv.includes('--api-only')) {
  await bundle({
    entryPoints: [join(live, 'public/desk.mjs')],
    outfile: join(out, 'public/desk.js'),
    platform: 'browser',
    bundle: true,
    format: 'esm',
    target: ['chrome108', 'safari16', 'firefox110'],
    legalComments: 'eof',
    minify: true,
  });
  outputs.push('public/desk.js');
  for (const key of ['desk.css', 'index.html', 'icon.svg', 'api/openapi.json']) {
    mkdirSync(dirname(join(out, 'public', key)), { recursive: true });
    copyFileSync(join(live, 'public', key), join(out, 'public', key));
    outputs.push('public/' + key);
  }
  copyFileSync(
    join(live, '../web/public/images/commit/07-hero-archive-box.jpg'),
    join(out, 'public/hero.jpg')
  );
  outputs.push('public/hero.jpg');
}
console.log('Bundled packages', notices(graphs, live, out));
const digest = (f) =>
  createHash('sha256')
    .update(readFileSync(join(out, f)))
    .digest('hex');
const fingerprints =
  outputs
    .sort()
    .map((name) => digest(name) + '  ' + name)
    .join('\n') + '\n';
const version = '0.2.0-' + createHash('sha256').update(fingerprints).digest('hex').slice(0, 12);
writeFileSync(join(out, 'VERSION'), version + '\n');
writeFileSync(join(out, 'SHA256SUMS'), fingerprints + digest('VERSION') + '  VERSION\n');
console.log('Release', version, '·', relative(process.cwd(), out));
