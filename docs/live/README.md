# Scheduled services · 0.2 engineering guide

[简体中文快速开始](../../README.zh-CN.md) · [English quick start](../../README.md) · [OpenAPI](../../apps/live/public/api/openapi.json) · [Contract](../../packages/contracts/contracts/ScheduledRegistry.sol)

The buyer, operator, provider roles and verifier are distinct logical actors. Only the buyer's private signing material lives exclusively in the client. The remaining actors share one operator. This guide describes the post-competition `apps/live` service.

## Architecture

```mermaid
flowchart LR
  D[Agent or browser] -->|Discover and quote| A[HTTP service]
  A -->|Optional handoff| B[Browser review]
  B -->|EIP-712 signature| A
  A -->|Serialized commands| Q[(SQLite WAL)]
  Q -->|Due jobs| T[Scheduler]
  T -->|Attempt 1| P[SearchNode]
  T -->|At most one takeover| S[Nova]
  P --> R[Validate payload and timing]
  S --> R
  R --> V[Review and verifier]
  A -->|Open order| E[Solidity on embedded EVM]
  V -->|Signed checkpoint| E
  E -->|Trie and receipts in same transaction| Q
  Q -->|Order evidence| X[Offline verifier]
```

The Next.js app and PGlite server remain in `apps/web` and `apps/api` for historical compatibility. The new runtime serves a bundled browser client, a Node HTTP API and two HTTP workers on ephemeral loopback ports. SQLite stores the VM trie, headers, ledger, sessions and scheduler state. There is no upstream wallet connection, public signing service or externally accessible JSON-RPC method.

| Step | File and function | Observable effect |
| --- | --- | --- |
| 1 | [offers.mjs](../../apps/live/src/offers.mjs) · `publishOffers` | Both provider roles post signed Solidity `offer` transactions. Their active prices must agree. |
| 2 | [orders.mjs](../../apps/live/src/orders.mjs) · `makeQuote`, `availability` | Validate a slot and quote a price. Inventory remains available. |
| 3 | [protocol.mjs](../../apps/live/src/protocol.mjs) · `protocolTerms`, `intent` | Bind the task, rule, catalog, buyer, nonce, deadline, services and contract to the typed message. |
| 4 | [orders.mjs](../../apps/live/src/orders.mjs) · `book` and [evm.mjs](../../apps/live/src/evm.mjs) · `reserve` | Validate identities, write one signed order, escrow and bonds or roll back together. |
| 5 | [orders.mjs](../../apps/live/src/orders.mjs) · `tick`, `dispatch` | Poll due orders every 350 ms. Record each attempt before making the external call. |
| 6 | [providers.mjs](../../apps/live/src/providers.mjs) · `attemptHTTP` and [services.mjs](../../apps/live/src/services.mjs) · `check` | Check identity, elapsed time, output shape, counts, task and recomputation. |
| 7 | [orders.mjs](../../apps/live/src/orders.mjs) · `auditUnits`, `deliveryEvidence` | Re-run acceptance after consent, an appeal or 60 seconds of inactivity. |
| 8 | [ScheduledRegistry.sol](../../packages/contracts/contracts/ScheduledRegistry.sol) · `finish` and [verify.mjs](../../apps/live/src/verify.mjs) · `verifyOrder` | Apply a verifier-signed checkpoint, release balances and check the two recorded transactions. |

## Try the original quote shape

```sh
curl -fsS -H 'Content-Type: application/json' \
  -d '{"quantity":3,"query":"okx x layer"}' \
  http://127.0.0.1:4320/api/capacity/quote
```

Use `reservationUrl` before `expiresAt`. The fragment contains the short-lived quote ID and expected terms hash. Anyone with this link can read the quoted query and may be first to reserve. Deliver it privately. The handoff page checks stored terms and the intended session, displays all queries, then waits for explicit confirmation. It never calls the reservation route merely because a link was loaded. Quote links do not confer access to booked orders.

The quote endpoint accepts anonymous GET or JSON POST, including the prior `serviceClass: "search"` input. New private endpoints require a same-origin HttpOnly session. `POST /api/live/session` returns a session hash, not a bearer value usable as a cookie. An agent must retain the cookie. `POST /api/live/prepare` accepts `{quoteId, buyer}` and returns the complete typed request and stored quote. Verify against the original order before signing. Submit `{quoteId, buyer, signature}` to `POST /api/reservations`. Retry an unknown result only with the same signed body and session. See [agent.mjs](../../apps/live/scripts/agent.mjs) for a working client.

The protocol uses the [EIP-712 standard](https://eips.ethereum.org/EIPS/eip-712). The domain binds `CommitProtocol` version `1`, chain ID 31337 and the new registry. The signed `CreateCommitment` covers buyer, reservationId, termsHash, primary, backup, nonce and deadline. Reservation ID hashes the quote ID with the buyer session hash. The existing terms structure carries the hash of the ordered task object in `termsVersion`, including service, ordered inputs, catalog identity, acceptance, mode and timing. The browser and CLI recompute the hash. An isolated address receives a one-time grant per order, so its first nonce is zero. The contract also verifies its own used IDs, signatures and nonces. Changing an expired quote, user, chain, contract, query or fault scenario requires a new signature.

## Provider registration and capacity

Default prices in millionths of tCOM are 10000, 15000 and 20000 per accepted invocation. Both roles use their own identities on the embedded chain. To test a restricted offer, generate a separate catalog and launch a fresh service, with the normal service on 4320 left undisturbed.

```sh
node apps/live/.build/offers.mjs .local/offers.json both rfc 12000
node apps/live/.build/offers.mjs .local/offers.json backup units 12
node apps/live/.build/offers.mjs .local/offers.json primary parallel 3
COMMIT_LIVE_PORT=4331 COMMIT_LIVE_DB=.local/catalog.sqlite \
  COMMIT_LIVE_OFFERS=.local/offers.json corepack pnpm start:live
```

Read `/api/services` and `/api/live/registry` on port 4331. Expect 12 calls, three lanes and a protocol price of 0.012. Setting one price to zero or making the two prices disagree removes that service for new buyers on the next controlled startup. Valid price steps are 1000, up to 30000. The script cannot register an arbitrary URL. To add a provider type, implement a reviewed adapter, verifier and catalog entry, update the Solidity service table and add tests. Prior signed orders retain their quoted amounts. Changing offers invalidates stale unsigned quotes.

Bookings span half-open intervals `[start,end)` on 15-second boundaries. The service admits one to twenty serial calls within 30–900 seconds, for a future start up to seven days away. For each occupied bucket it consumes the full quantity and one of six simultaneous lanes across all services. Inventory uses the lower of the two provider limits. Both the SQL admission check and the Solidity hook enforce it. Early settlement cannot reopen a bucket. This is conservative and can waste capacity. It cannot stop the same operator selling capacity outside this registry.

## Settlement

With quantity `Q`, accepted units `S` and unit price `p`, the buyer prepays `0.040 + Qp`. Each role receives a reservation fee of 0.020 and locks 0.100. Exactly one accepted role per unit earns `p`. Unused execution escrow is `(Q−S)p`. Each role owes `min(0.100, 0.020 × attributable misses)`. The buyer's net cost is `0.040 + Sp − penalties`. The user's new balance in this sandbox is `1.000 − net cost`. This test-credit model has no economic Sybil resistance. A user can intentionally request a failure drill. Never attach real assets.

Attempts marked `UNCERTAIN` after recovery, insufficient results and a missed host window do not automatically accuse a provider. Timeout, service unavailability and verifiable identity, content, source or time failures may count as breaches. The visible dispute control calls the same rule-based verifier. A user's disagreement alone cannot redirect funds. There is no independent human appeal in this runtime. The original contract's secondary-market transfer flow remains historical.

## Trust and privacy

- The API has no arbitrary outbound target, direct admin endpoint, session override or payment key. Browser pages use a restrictive CSP, same-origin writes, host checks, HMAC-protected cookies, quotas and response escaping. Public quotes have rate limits and no side effects on inventory.
- Keep the database private. It contains order data, test identities and a session seed. Sessions use a 30-day cookie. Clearing it or changing browsers loses access. The order list returns the latest 50 for the current session. Download evidence while you still have access. Expired quotes are removed opportunistically. Orders and their chain history persist. There is no automatic production retention policy.
- `/api/health` checks the local VM database, scheduler and worker endpoints. It does not poll outside services, attest the marketplace listing or publish the server's own data. Crossref and OpenAlex receive paper keywords. OKX receives an allowlisted market pair. Avoid personal queries. These adapters can fail or be rate limited. There is no silent synthetic success.
- A restart never retries an uncertain primary attempt with the same provider. The backup may still repeat a real-world read. At-most-one accepted fee is narrower than exactly-once external execution. Only read-only side effects are admitted. If both attempts are exhausted, the remainder is refunded. The host and local clock are trusted. Full-machine failure prevents both workers from operating.
- The [offline verifier](../../apps/live/src/verify.mjs) checks the four opening signatures and one closing signature, signed transactions, the RLP commitments of the single-transaction blocks, events, result digest and allocation. A coherent bundle fabricated by a compromised operator is outside this local assurance. Browser and offline verification cannot establish whether an external data source originally told the truth.

## Verification

In the standalone runtime, `node verify.mjs receipt.json` accepts multiple files, or use `node verify.mjs -` to read one JSON order from standard input. The exit code is 0 on success, 1 when any supplied proof fails, and 2 for missing arguments. Errors identify the item and failed check without echoing the document or a stack trace.

Run from the repository root with Node 24, Corepack and Python 3.9+. The build uses pnpm 9.15.9 and local solc 0.8.24. After the first locked install, the compiler and deterministic tests work offline. Browser tests require an existing Playwright and Chromium installation. Provide `COMMIT_PLAYWRIGHT` as the module path and `COMMIT_CHROME` as the browser executable if needed.

```sh
corepack pnpm install --frozen-lockfile --ignore-scripts
corepack pnpm test:all
corepack pnpm --filter @commit/web build
corepack pnpm package:live
bash deploy/tokyo/live/test-rollback.sh
corepack pnpm start:live
```

Run each experiment separately with available slots. The following tests create actual sandbox orders. The `--online` flag sends public examples to data sources. Without it, the main browser suite operates on the included corpus.

The [paired acceptance test](acceptance.zh-CN.md) signs two identical RFC tasks for the same window in separate browser sessions. It checks inventory before and after signing, closes both tabs across dispatch and delivery, confirms both outcomes through the UI and verifies the opening and settlement transactions and balances for each order. One request deliberately exceeds its deadline. The separate [live-mode test](../../apps/live/tests/late.test.mjs) withholds an already computed HTTP response on loopback and checks that a late result and a repeated acceptance cannot cause double payment.

```sh
corepack pnpm test:acceptance http://127.0.0.1:4320 .local/acceptance
corepack pnpm test:browser http://127.0.0.1:4320 .local/browser --online
node --experimental-strip-types --import ./scripts/ts-esm.mjs \
  apps/live/scripts/browser-handoff.mjs http://127.0.0.1:4320 .local/handoff
bash deploy/tokyo/live/check-routes.sh http://127.0.0.1:4320
```

The suite tests replays, overselling, a forged cookie, unrelated origins, stale catalog hashes, unauthorized decisions, concurrent retries, independent order ownership, interrupted workers, invalid evidence, exact transfers, late results and an on-disk restart. The nine-buyer test deliberately expects three conflicts. A separate browser suite expects uncontended capacity. Concurrently running those clients on one busy service can legitimately produce 409s. Keep private evidence and test DBs out of source control.

The lockfile review on 2026-12-17 matched no production advisory. One low-severity transitive development-tool advisory remained for [elliptic 6.6.1](https://github.com/advisories/GHSA-848j-6mx2-7j84) under Hardhat. It did not appear in the application bundles. Recheck the lock and upstream notices when rebuilding. This is a package scan, not a formal security audit.
