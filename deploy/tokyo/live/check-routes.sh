#!/usr/bin/env bash
# Only read routes and request an unreserved free quote, no signed order.
set -euo pipefail
node_bin="$(command -v node)"
dir="$(cd "$(dirname "$0")" && pwd)"
source "$dir/release.sh"
base="${1:-http://127.0.0.1:4320}"
[[ "$base" =~ ^http://127\.0\.0\.1:[0-9]{1,5}$ || "$base" == "https://$site" ]] || die 'unsupported host'
version="$(cat "$dir/VERSION")"
probe "$base" "$version"
if [[ -n "${2:-}" ]]; then
  [[ "$base" == http://127.0.0.1:* && "$2" =~ ^[0-9]{1,5}$ ]] || die 'invalid loopback port'
  curl -q --noproxy '*' -fsS --max-time 8 "http://127.0.0.1:$2/api/health" |
  "$node_bin" -e 'const d=JSON.parse(require("fs").readFileSync(0));if(!d.ok||d.version!==process.argv[1]||!d.testOnly||!d.scheduler.active||d.chainId!==31337)process.exit(1); console.log("API",d.service,d.version,d.providers,d.block)' "$version"
fi
