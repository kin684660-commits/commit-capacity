import { readFileSync } from 'node:fs';
import { keccak256, toHex } from 'viem';
import { CAPACITY, LANES, SERVICES, hash, canonical } from './protocol.mjs';
export const adapters = ['rfc', 'papers', 'market'];
const roles = ['primary', 'backup'];
export function defaultOffers() {
  return Object.fromEntries(
    roles.map((role) => [
      role,
      {
        units: CAPACITY,
        parallel: LANES,
        prices: Object.fromEntries(adapters.map((k) => [k, SERVICES[k].unit])),
      },
    ])
  );
}
function exactly(v, names) {
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    canonical(Object.keys(v).sort()) !== canonical([...names].sort())
  )
    throw Error('Unexpected offer fields: ' + names.join(', '));
}
export function validateOffers(v) {
  exactly(v, roles);
  for (const role of roles) {
    const r = v[role];
    exactly(r, ['units', 'parallel', 'prices']);
    exactly(r.prices, adapters);
    if (
      !Number.isInteger(r.units) ||
      r.units < 1 ||
      r.units > CAPACITY ||
      !Number.isInteger(r.parallel) ||
      r.parallel < 1 ||
      r.parallel > LANES
    )
      throw Error('Invalid capacity');
    for (const c of adapters) {
      const rate = r.prices[c];
      if (!Number.isInteger(rate) || rate < 0 || rate > 30000 || rate % 1000 !== 0)
        throw Error('Price must be 0–30000 in steps of 1000');
    }
  }
  return v;
}
export const loadOffers = (file) =>
  file ? validateOffers(JSON.parse(readFileSync(file, 'utf8'))) : undefined;
export function activeCatalog(offers) {
  const { primary: p, backup: b } = validateOffers(offers);
  const services = {};
  for (const name of adapters) {
    const unit = p.prices[name];
    if (unit > 0 && unit === b.prices[name]) services[name] = { ...SERVICES[name], unit };
  }
  return {
    services,
    capacity: Math.min(p.units, b.units),
    parallel: Math.min(p.parallel, b.parallel),
    offerHash: hash(offers),
  };
}
// Both declared limits and the signed transactions are public. Actor secrets
// stay in the EVM host. This is one operator with two provider roles.
export async function publishOffers(offers, vm, registry, abi, encode) {
  const selected = activeCatalog(offers);
  const receipts = [];
  for (const role of roles) {
    const r = offers[role],
      address = vm.roles[role].address;
    const receipt = await vm.send(
      role,
      registry,
      encode(abi, 'offer', [r.units, r.parallel, adapters.map((id) => r.prices[id])]),
      'offer-' + role
    );
    const event = receipt.logs.find((x) => x.event === 'Offered');
    if (
      event?.args.provider !== address ||
      Number(event.args.units) !== r.units ||
      Number(await vm.read({ abi }, registry, 'parallel', [address])) !== r.parallel ||
      Number(await vm.read({ abi }, registry, 'capacity', [address])) !== r.units
    )
      throw Error('Offer event or limit mismatch');
    for (const id of adapters) {
      const key = keccak256(toHex(id === 'rfc' ? 'search' : id));
      if (Number(await vm.read({ abi }, registry, 'rates', [address, key])) !== r.prices[id])
        throw Error('Offered price mismatch');
    }
    receipts.push(receipt);
  }
  return { ...selected, offers, receipts };
}
