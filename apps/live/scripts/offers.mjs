// Prepare a declarative catalog offline. No RPC, DB access or private key.
import { writeFileSync, renameSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { defaultOffers, validateOffers, activeCatalog, adapters } from '../src/offers.mjs';
const [target, role, field, raw] = process.argv.slice(2);
if (!target || !target.endsWith('.json'))
  throw Error(
    'Usage: node apps/live/scripts/offers.mjs .local/offers.json [primary|backup|both units|parallel|rfc|papers|market integer]'
  );
const file = resolve(target);
const current = existsSync(file) ? validateOffers(JSON.parse(readFileSync(file, 'utf8'))) : defaultOffers();
if (role) {
  if (
    !['both', 'primary', 'backup'].includes(role) ||
    !['units', 'parallel', ...adapters].includes(field) ||
    !/^\d+$/.test(raw)
  )
    throw Error('Invalid arguments');
  for (const key of role === 'both' ? ['primary', 'backup'] : [role]) {
    if (adapters.includes(field)) current[key].prices[field] = Number(raw);
    else current[key][field] = Number(raw);
  }
}
const res = activeCatalog(current);
if (role || !existsSync(file)) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.' + process.pid + '.new';
  writeFileSync(tmp, JSON.stringify(current, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(tmp, file);
}
console.log(
  JSON.stringify(
    {
      offers: current,
      admitted: Object.keys(res.services),
      capacity: res.capacity,
      parallel: res.parallel,
      offerHash: res.offerHash,
    },
    null,
    2
  )
);
console.error('Re-register at the next controlled startup with COMMIT_LIVE_OFFERS=' + file);
