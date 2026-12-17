import { dirname, join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { listen } from './server.mjs';
import { loadOffers } from './offers.mjs';
const root = dirname(resolve(process.argv[1]));
const env = process.env;
const file = env.COMMIT_LIVE_DB || join(process.cwd(), '.local', 'commit-scheduled.sqlite');
if (!file.endsWith('.sqlite')) throw Error('Choose an independent .sqlite path');
if (
  env.COMMIT_ALLOW_XLAYER === '1' ||
  env.COMMIT_ALLOW_HARDHAT_KEYS === '1' ||
  env.COMMIT_ALLOW_DEV_SESSION === '1'
)
  throw Error('Legacy signer and development flags are not supported');
const version = readFileSync(join(root, 'VERSION'), 'utf8').trim();
listen({
  root,
  dbFile: file,
  version,
  offers: loadOffers(env.COMMIT_LIVE_OFFERS),
  port: Number(env.COMMIT_LIVE_PORT || 4320),
  apiPort: Number(env.COMMIT_LIVE_API_PORT || 0),
  bind: env.COMMIT_LIVE_BIND || '127.0.0.1',
  origin: env.COMMIT_LIVE_ORIGIN,
  proxy: env.COMMIT_LIVE_PROXY_PREFIX,
})
  .then((service) => {
    console.log('Commit', version, service.origin, '· isolated EVM 31337 · no external wallet');
    let closing = false;
    const shutdown = async () => {
      if (closing) return;
      closing = true;
      await service.close();
      process.exit(0);
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  })
  .catch((e) => {
    console.error('Commit did not start', e.code || '', e.message);
    process.exit(1);
  });
