# Commit scheduled service · Tokyo cutover

This is the first-install path for `commit.jibai.site`. It requires an authorized operator on the original Linux systemd host. Do not deploy the parent directory's old installation recipe. The checked-in archive contains the standalone Node application, the contract build, the public assets and license notices. It contains no wallet, database, deployment credentials, development login or administrative web route.

## Runtime and memory

Use a root-owned, non-writable Node executable with SQLite support in a trusted directory. If a shared binary is owned by an ordinary user, keep it in place. Verify the distribution and the executable digest independently before provisioning a private copy for Commit. The installer checks the executable again before activation. Never point the service at a user-controlled installation.

The compact profile checks for at least 510,000 KiB of available memory before staging. It caps the loopback rehearsal at 280 MiB and the long-running service at 340 MiB. They run sequentially. Confirm that the service manager enforces these limits. Record available memory, the service peak and the restart count after the recovery interval. These are deployment constraints, not a measured throughput guarantee.

## Scope and checkpoints

1. On the local source checkout, run `bash deploy/tokyo/live/test-rollback.sh`. This uses simulated units in a temporary directory. Run `bash deploy/tokyo/live/check-routes.sh http://127.0.0.1:4320` against a local release. Record the release commit, script hash and archive hash on a separate trusted machine.
2. On the intended host, only run a reviewed, hash-verified copy of `release.sh`. `inspect` outputs selected Commit unit states, a targeted HTTPS status, ports, free resources and compatible Node binaries. Confirm the target instance, the old application directory, the Docker bridge and the legacy service names before continuing.
3. `backup` creates a restricted case directory under `/var/backups/commit-scheduled`. It records the previous unit selection, a filtered snapshot of source files, installer checksum and a local opaque copy of the expected PGlite data if present. The original app, environment files, wallet material, service files and Caddy configuration remain in place. This backup is for reverting the cutover on the same host, not rebuilding a lost server. If PGlite was live, the first copy is provisional. A second copy is taken after stopping the active legacy API.
4. `stage` accepts the exact source revision containing the release and the independently verified archive SHA-256. It validates a Node 22.13+ runtime, available memory, disk and private bind address. It checks the archive and manifest before launching a temporary process on loopback. A real local order injects a bad primary response, runs the backup RFC lookup, settles and verifies the receipt. A failure never stops the original service. There is no dependency install on the shared host.
5. `activate` requires a verified case. It compares actual unit states with the backup, arms a four-minute recovery job, temporarily moves only the specific legacy enable links, stops only previously active Commit units, refuses occupied ports and starts a locked-down dynamic-user service. The new listener uses the existing Docker bridge on 3100 and 3180. No shared proxy is reloaded. It checks local health and the HTTPS site through the existing proxy, including header version, both providers, historical pages, registry and free quote. If the switch fails it restores the original selection. The fallback job does nothing once `active.ok` exists.
6. Inspect the status independently and run the HTTPS check from off-host. Confirm the same release identifier in the browser. Distinguish a deployment fault from an individual upstream outage. If a confirmed deployment fault warrants rollback, use the recorded command, then check the previous status. Reverting to an initially unhealthy site can restore the original 502.

## Commands

Use Bash. Replace the revision and hashes with the trusted release values. The case identifier is printed after backup. Inspect each phase before proceeding. Allow at least 180 seconds for staging. The host must already have a supported Node and working TLS forwarding.

```sh
bash release.sh inspect
bash release.sh backup
bash release.sh stage "$CASE_ID" "$REVISION" "$ARCHIVE_SHA256"
bash release.sh activate "$CASE_ID"
bash release.sh check "$CASE_ID"
```

From the trusted checkout, verify the public site. This creates an unreserved quote. Signed orders are a separate, explicit experiment.

```sh
bash deploy/tokyo/live/check-routes.sh https://commit.jibai.site
```

To reverse the switch on the original host, use the saved copy.

```sh
bash "/var/backups/commit-scheduled/$CASE_ID/release.sh" rollback "$CASE_ID"
```

The new database remains on that host after rollback. It contains test identities and session data. Do not transfer it to a public repository or discard it as a routine reset. This script deliberately stops on an existing scheduled deployment. A subsequent migration must consider active orders, database compatibility and the contract bytecode fingerprint.

## Rebuild

From the repository root, run `corepack pnpm build:live` then `corepack pnpm package:live`. `apps/live/scripts/package.py` reads a fixed file allowlist, checks hashes and creates a deterministic gzip/USTAR archive. Compare the uncompressed SHA256SUMS as well as the archive hash when environments differ. On the same toolchain, both should reproduce. The archive checksum authenticates a copy only when the expected digest comes from the trusted source.

Verify the preflight node version and the exact bridge on the server. One scheduler and one SQLite database are a deliberate limit. Monitor disk use, state growth, restarts and upstream availability. The web health check does not check third-party rate limits or verify an OKX AI marketplace listing.
