# Commit · Schedule Agent services

[简体中文](README.zh-CN.md) · [Technical guide](docs/live/README.md) · [API](apps/live/public/api/openapi.json) · [Competition source](https://github.com/kin684660-commits/commit-capacity/tree/093e87477c75a6103793cfc5b1363d53ad599e7a)

**Try the public test service** · [Book](https://commit.jibai.site/reserve) · [Orders](https://commit.jibai.site/orders) · [Walkthrough](https://commit.jibai.site/learn) · [Agent API](https://commit.jibai.site/docs) · [Historical evidence](https://commit.jibai.site/evidence/run_510deba24b1d)

Try `RFC 9110` first. Repeat with a simulated primary timeout. Close the page after signing, then return in the same browser to review and export your receipt. Each order uses a separate test balance. Use public sample queries only. The HTTPS service runs its own embedded test EVM.

A buyer reserves future capacity at an agreed price and service level. Commit tracks each attempt, switches once when necessary, checks the delivered output and settles the order. A quoted slot is available until another buyer books it. Only a signed, admitted reservation consumes capacity.

**This branch is the post-competition version.** It runs Solidity in a persistent, single-operator Ethereum VM on chain ID 31337. tCOM has no monetary value. There is no external wallet, public RPC, payment, exchange account or mainnet transaction. The original X Layer 1952 records remain separate.

![Current booking UI showing the market analysis adapter and estimated reservation price](docs/live/reserve.png)

## Run a complete order

Use Node.js 22.13 or later, preferably Node 24. The portable build needs no installed npm packages. From the repository root on macOS or Linux run the following in a clean directory.

```sh
(cd deploy/tokyo/live && shasum -a 256 -c commit-runtime.sha256)
mkdir -p .local/runtime
tar -xzf deploy/tokyo/live/commit-runtime.tgz -C .local/runtime
(cd .local/runtime && shasum -a 256 -c SHA256SUMS)
node --experimental-sqlite .local/runtime/server.mjs
```

Visit [the booking desk](http://127.0.0.1:4320/). Select protocol retrieval, enter `RFC 9110`, request a quote and confirm. Close the tab if desired. Return in the same browser to [orders](http://127.0.0.1:4320/orders) to accept or request a rule-based review. The scheduler remains active while the server is up. After delivery, a 60-second review window ends in automatic revalidation and settlement. Download the JSON and open [the walkthrough](http://127.0.0.1:4320/learn).

For a headless order with an explicitly injected primary timeout, run this from a second terminal at the repository root.

```sh
node .local/runtime/agent.mjs http://127.0.0.1:4320 rfc 'RFC 9110' timeout appeal .local/proof.json
node .local/runtime/verify.mjs .local/proof.json
```

The normal mode `live` performs real work. `timeout`, `invalid` and `unavailable` are opt-in drills bound to the signed request. Protocol retrieval uses a pinned RFC index and project corpus offline. Paper retrieval contacts Crossref or OpenAlex. Market analysis fetches 60 closed hourly bars from the OKX public market API and fits a two-cluster range model. No generative model is claimed.

## Inspect the implementation

| Concern | Implementation |
| --- | --- |
| Provider offers, shared inventory, bonds and settlement | [ScheduledRegistry.sol](packages/contracts/contracts/ScheduledRegistry.sol), [offers](apps/live/src/offers.mjs) |
| Quote, EIP-712, escrow and transaction verification | [protocol](apps/live/src/protocol.mjs), [VM](apps/live/src/evm.mjs), [verifier](apps/live/src/verify.mjs) |
| Durable queue, timeouts and recovery | [SQLite](apps/live/src/db.mjs), [scheduler](apps/live/src/orders.mjs), [workers](apps/live/src/providers.mjs) |
| Retrieval, analytics and validation | [adapters](apps/live/src/services.mjs), [API](apps/live/src/server.mjs), [browser buyer](apps/live/public/handoff.mjs) |
| Repeatable experiments | [test matrix](docs/live/README.md#verification), [release procedure](deploy/tokyo/live/README.md) |

```sh
corepack pnpm install --frozen-lockfile --ignore-scripts
corepack pnpm test:all
corepack pnpm --filter @commit/web build
corepack pnpm package:live
```

The pnpm version and Solidity compiler are pinned. The public-facing runtime is built from `apps/live`, reusing the domain package, contracts and original corpus. The older Next.js, PGlite API and provider implementation remain available for regression work. Run only one process per SQLite database. A change in deployed contract bytecode requires an explicit migration.

## Evidence limits

The [September 18 T31 note](evidence/t31-user-side.md) describes an OKX AI user-side free quote through ASP #13781 followed by a held reservation. A direct HTTP quote today cannot establish current marketplace approval. A public price feed cannot establish a marketplace purchase either.

The [historical receipts](apps/live/data/xlayer-1952.json) separate two records. Commitment 5 used three calls, transferred remaining rights and settled. Commitment 6 retained search outputs. The December 17 snapshot shows `status = 1` (closed, unsettled) and 0.100 locked per provider. See the [status constants](packages/contracts/contracts/CommitmentRegistry.sol#L26). The new service does not move those rights or operate the old wallets.

One project operates both workers, the clock, the verifier and the embedded chain. The verifier can prove internal consistency of signed evidence. Independent consensus, external data truth, cross-market capacity and impartial arbitration remain outside that guarantee. See [trust and privacy](docs/live/README.md#trust-and-privacy) before experimenting.

[MIT](LICENSE). The post-competition implementation and documentation were developed with Codex assistance.
