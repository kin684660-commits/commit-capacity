#!/usr/bin/env bash
# One-way installation of the first scheduled release, with reversible cutover.
# Only the Commit hostname and three pre-existing Commit units are in scope.
# No .env, wallet, admin panel, unrelated project or Caddy configuration is read.
set -Eeuo pipefail
umask 077
export LC_ALL=C
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

site=commit.jibai.site
bridge=172.18.0.1
old=/www/wwwroot/commit
backup_base=/var/backups/commit-scheduled
prefix=/opt/commit-scheduled
units=/etc/systemd/system
unit=commit-scheduled.service
state_dir=/var/lib/commit-scheduled
probe_port=14721
legacy=(commit-web.service commit-api.service commit-providers.service)
die() { printf 'STOP %s\n' "$*" >&2; exit 1; }
utc() { date -u '+%Y%m%dT%H%M%SZ'; }
check_file() {
  [[ -f "$1" && ! -L "$1" && "$2" =~ ^[0-9a-f]{64}$ ]] || die 'invalid artifact'
  printf '%s  %s\n' "$2" "$1" | sha256sum -c - >/dev/null
}
safe_root() {
  [[ ! -L "$1" && -d "$1" && "$(realpath "$1")" == "$1" && "$(stat -c %u "$1")" == 0 ]] || die "unexpected directory $1"
  [[ -z "$(find "$1" -maxdepth 0 -perm /022 -print)" ]] || die "directory is writable by others $1"
}
load_case() {
  [[ "$1" =~ ^[0-9]{8}T[0-9]{6}Z-[0-9]+$ ]] || die 'pass the backup identifier'
  safe_root "$backup_base"
  record="$backup_base/$1"; safe_root "$record"
  [[ -f "$record/backup.ok" ]] || die 'no verified backup'
  (cd "$record" && sha256sum -c backup.sha256 >/dev/null)
  check_file "$0" "$(cat "$record/installer.sha256")"
}
choose_node() {
  local p
  for p in /usr/local/bin/node /usr/bin/node /www/server/nodejs/*/bin/node /opt/node*/bin/node; do
    [[ -x "$p" ]] || continue
    p="$(readlink -f "$p")"
    [[ "$p" =~ ^/(usr/(local/)?bin|www/server/nodejs/[a-zA-Z0-9._-]+/bin|opt/node[a-zA-Z0-9._-]*/bin|usr/local/lib/nodejs/[a-zA-Z0-9._-]+/bin)/node$ ]] || continue
    [[ "$(stat -c %u "$p")" == 0 && -z "$(find "$p" -maxdepth 0 -perm /022 -print)" ]] || continue
    if "$p" --experimental-sqlite -e 'const [a,b]=process.versions.node.split(".").map(Number);if(a<22||a===22&&b<13)process.exit(1);require("node:sqlite")' 2>/dev/null; then
      printf '%s\n' "$p"; return
    fi
  done
  return 1
}
inspect() {
  local node_bin service
  date -u; uname -sm; systemctl --version | head -n 1
  for service in "${legacy[@]}" "$unit"; do
    systemctl show "$service" -p Id -p LoadState -p ActiveState -p SubState -p Result -p NRestarts -p UnitFileState -p WorkingDirectory -p StateChangeTimestamp || :
  done
  if node_bin="$(choose_node)"; then echo "Node $node_bin $("$node_bin" -v)"; else echo 'No compatible Node detected'; fi
  df -h /www /var /opt; free -m
  [[ ! -d "$old" ]] || echo 'Commit application directory present'
  [[ ! -d "$old/.local/staging-pglite" ]] || du -sh "$old/.local/staging-pglite"
  ip -o -4 addr show | awk -v ip="$bridge" 'index($4,ip"/")==1 {print $2,$4}'
  ss -ltn '( sport = :3100 or sport = :3180 or sport = :3142 or sport = :3143 or sport = :14721 )'
  curl -q -sS -o /dev/null --max-time 8 --resolve "$site:443:127.0.0.1" -w 'Commit HTTPS health %{http_code}\n' "https://$site/api/health" || :
}
unit_snapshot() {
  local service active enabled wd load
  for service in "${legacy[@]}"; do
    load="$(systemctl show -p LoadState --value "$service")"
    if [[ "$load" == not-found ]]; then printf '%s absent absent\n' "$service"; continue; fi
    [[ "$load" == loaded ]] || die "review $service load state"
    wd="$(systemctl show -p WorkingDirectory --value "$service")"
    [[ "$wd" == "$old" || "$wd" == "$old/apps/web" || "$wd" == "$old/apps/api" || "$wd" == "$old/apps/providers" ]] || die "unexpected path in $service"
    active="$(systemctl show -p ActiveState --value "$service")"
    enabled="$(systemctl show -p UnitFileState --value "$service")"
    [[ "$active" =~ ^(active|inactive|failed)$ && "$enabled" =~ ^(enabled|disabled|static)$ ]] || die "review $service transient state"
    if [[ "$enabled" == enabled ]]; then
      [[ -L "$units/multi-user.target.wants/$service" && "$(readlink -f "$units/multi-user.target.wants/$service")" == "$units/$service" ]] || die "unexpected enable link for $service"
    fi
    printf '%s %s %s\n' "$service" "$active" "$enabled"
  done
}
copy_db() {
  local src="$old/.local/staging-pglite"
  [[ -d "$src" || -L "$src" ]] || return 0
  [[ "$(realpath "$src")" == "$src" && ! -L "$src" && -d "$src" ]] || die 'PGlite path requires review'
  cp -a --reflink=auto -- "$src" "$1"
  [[ -d "$1" ]] || die 'PGlite snapshot missing'
  # Compare the relative file names and lengths without opening the contents.
  cmp <(cd "$src" && find . -type f -printf '%P %s\0' | sort -z) \
      <(cd "$1" && find . -type f -printf '%P %s\0' | sort -z) >/dev/null || die 'PGlite snapshot changed'
}
archive_code() {
  # Positive list: source files only, no arbitrary run-state files, no symlinks.
  local part
  (
    cd "$old"
    for part in apps packages scripts pnpm-lock.yaml pnpm-workspace.yaml package.json LICENSE README.md; do
      [[ -e "$part" && ! -L "$part" ]] || continue
      find "$part" -xdev \( -type d \( -name '.*' -o -name node_modules -o -name dist -o -name cache -o -name artifacts -o -name coverage \) -prune \) -o \
        \( -type f ! -iname '*wallet*' ! -iname '*secret*' ! -iname '*credential*' ! -iname '*private*' ! -iname '*key*' ! -name '.*' \
         \( -name '*.ts' -o -name '*.tsx' -o -name '*.mjs' -o -name '*.js' -o -name '*.cjs' -o -name '*.css' -o -name '*.sol' -o -name '*.html' -o -name 'package.json' -o -name 'LICENSE' -o -name 'README.md' -o -name 'pnpm-lock.yaml' -o -name 'pnpm-workspace.yaml' \) -print0 \)
    done | tar --null --no-recursion -T - -czf "$record/legacy-source.tar.gz"
  )
  tar -tzf "$record/legacy-source.tar.gz" >/dev/null
}
backup() {
  local stamp
  [[ ! -e "$units/$unit" && ! -L "$units/$unit" && ! -e "$state_dir" && ! -L "$state_dir" && ! -e "$prefix" && ! -L "$prefix" ]] || die 'existing scheduled installation requires a reviewed upgrade'
  [[ "$(systemctl show "$unit" -p LoadState --value)" == not-found ]] || die 'unit already exists'
  [[ -d "$old" && "$(realpath "$old")" == "$old" ]] || die 'review actual Commit application root'
  [[ -d "$backup_base" ]] || install -d -m 700 "$backup_base"
  safe_root "$backup_base"
  stamp="$(utc)-$$"; record="$backup_base/$stamp"; mkdir -m 700 "$record"
  unit_snapshot > "$record/units.before"
  archive_code
  if ! grep -q '^commit-api.service active ' "$record/units.before"; then
    copy_db "$record/pglite-before"
  else
    # The old on-disk directory is never modified by this migration. Take an
    # initial opaque snapshot before stopping, and a second after quiescence.
    src="$old/.local/staging-pglite"
    if [[ -d "$src" ]]; then
      [[ "$(realpath "$src")" == "$src" ]] || die 'unexpected PGlite path'
      cp -a --reflink=auto -- "$src" "$record/pglite-before"
    fi
  fi
  install -m 700 "$0" "$record/release.sh"
  sha256sum "$0" | cut -d' ' -f1 > "$record/installer.sha256"
  (cd "$record" && sha256sum units.before legacy-source.tar.gz installer.sha256 release.sh > backup.sha256 && sha256sum -c backup.sha256)
  touch "$record/backup.ok"
  echo "BACKUP=$stamp"; cat "$record/units.before"
}

probe() {
  local base="$1" path version="$2"; shift 2
  for path in / /api/config /api/live/registry /api/health /api/openapi.json /learn /docs /evidence/run_510deba24b1d; do
    curl -q --noproxy '*' -fsS --max-time 9 "$@" -D - -o /dev/null "$base$path" |
      tr -d '\r' | grep -Fix "x-commit-version: $version" >/dev/null || return 1
  done
  curl -q --noproxy '*' -fsS --max-time 9 "$@" "$base/api/health" |
    "$node_bin" -e 'const h=JSON.parse(require("node:fs").readFileSync(0)); if(!h.ok||h.version!==process.argv[1]||h.chainId!==31337||!h.testOnly||!h.providers.primary.ok||!h.providers.backup.ok||!h.scheduler.active) process.exit(1)' "$version" || return 1
  curl -q --noproxy '*' -fsS --max-time 9 "$@" -H 'content-type: application/json' -d '{"quantity":3,"query":"okx x layer"}' "$base/api/capacity/quote" |
    "$node_bin" -e 'const q=JSON.parse(require("node:fs").readFileSync(0));if(q.quantity!==3||q.asset.chainId!==31337||!q.reservationRequired||q.preview<1||!q.reservationUrl.startsWith(process.argv[1]+"/reserve#offer=")) process.exit(1)' "$base" || return 1
  printf 'ROUTES OK %s %s\n' "$base" "$version"
}
wait_ready() {
  local n
  for n in {1..24}; do
    if curl -q --noproxy '*' -fs --max-time 2 -o /dev/null "$1/api/health"; then return 0; fi
    sleep 1
  done
  return 1
}
render_unit() {
  cat <<UNIT
[Unit]
Description=Commit scheduled service (isolated EVM 31337)
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=180
StartLimitBurst=12

[Service]
Type=simple
DynamicUser=yes
StateDirectory=commit-scheduled
StateDirectoryMode=0700
WorkingDirectory=$release
ExecStart=$node_bin --experimental-sqlite $release/server.mjs
Environment=NODE_ENV=production
Environment=COMMIT_LIVE_PORT=3100
Environment=COMMIT_LIVE_API_PORT=3180
Environment=COMMIT_LIVE_ORIGIN=https://$site
Environment=COMMIT_LIVE_BIND=$bridge
Environment=COMMIT_LIVE_PROXY_PREFIX=172.18.0.
Environment=COMMIT_LIVE_DB=/var/lib/commit-scheduled/live.sqlite
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelModules=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
PrivateTmp=yes
PrivateDevices=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK
RestrictRealtime=yes
RestrictSUIDSGID=yes
CapabilityBoundingSet=
LockPersonality=yes
UMask=0077
Restart=on-failure
RestartSec=12
TimeoutStopSec=35
MemoryMax=420M
TasksMax=96
LimitNOFILE=4096

[Install]
WantedBy=multi-user.target
UNIT
}
stage() {
  local id="$1" revision="$2" expected="$3" pilot target
  load_case "$id"
  [[ "$revision" =~ ^[0-9a-f]{40}$ && "$expected" =~ ^[0-9a-f]{64}$ ]] || die 'pin a full commit and SHA-256'
  [[ ! -e "$record/stage.ok" && ! -e "$record/switch.started" ]] || die 'case already staged or activated'
  node_bin="$(choose_node)" || die 'Node >=22.13 required'
  ip -o -4 addr show | awk -v ip="$bridge" 'index($4,ip"/")==1 {found=1} END {exit !found}' || die 'review bridge address'
  [[ -z "$(ss -H -ltn "sport = :$probe_port")" ]] || die 'isolated preflight port occupied'
  [[ "$(awk '/MemAvailable:/ { print $2 }' /proc/meminfo)" -ge 550000 ]] || die 'insufficient memory for safe staging'
  [[ "$(df -Pk /var | awk 'NR==2{print $4}')" -ge 750000 ]] || die 'insufficient free state space'
  target="$record/commit-runtime.tgz"
  if [[ ! -f "$target" ]]; then
    curl -q --proto '=https' -fsS --max-time 55 --max-filesize 4000000 -o "$target.download" \
      "https://raw.githubusercontent.com/kin684660-commits/commit-capacity/$revision/deploy/tokyo/live/commit-runtime.tgz"
    check_file "$target.download" "$expected"
    mv "$target.download" "$target"
  fi
  check_file "$target" "$expected"
  version="$(tar -xOf "$target" VERSION)"
  [[ "$version" =~ ^0\.2\.0-[a-f0-9]{12}$ ]] || die 'unexpected version'
  [[ -d "$prefix" ]] || install -d -m 755 "$prefix"
  safe_root "$prefix"
  [[ -d "$prefix/releases" ]] || install -d -m 755 "$prefix/releases"
  safe_root "$prefix/releases"
  release="$prefix/releases/$version"
  if [[ ! -d "$release" ]]; then
    local build
    build="$(mktemp -d "$prefix/releases/.stage-XXXXXXXX")"
    tar -xzf "$target" -C "$build" --no-same-owner --no-same-permissions
    [[ -z "$(find "$build" ! -type d ! -type f -print)" ]] || die 'unexpected link in archive'
    find "$build" -type d -exec chmod 755 {} +
    find "$build" -type f -exec chmod 644 {} +
    mv -T "$build" "$release"
  fi
  safe_root "$release"
  tar -xOf "$target" SHA256SUMS | cmp - "$release/SHA256SUMS"
  (cd "$release" && sha256sum -c SHA256SUMS >/dev/null)
  printf '%s\n' "$revision" >"$record/revision"
  printf '%s\n' "$node_bin" >"$record/node"
  printf '%s\n' "$version" >"$record/version"
  render_unit > "$record/$unit"
  systemd-analyze verify "$record/$unit" > "$record/unit-verification.log" 2>&1 || die 'unit validation failed'
  pilot="commit-preflight-$id"
  systemd-run --unit="$pilot" --collect -p DynamicUser=yes -p "RuntimeDirectory=$pilot" -p RuntimeDirectoryMode=0700 \
    -p RuntimeMaxSec=105 -p MemoryMax=420M -p NoNewPrivileges=yes -p ProtectSystem=strict -p ProtectHome=yes \
    -p "WorkingDirectory=$release" --setenv="COMMIT_LIVE_PORT=$probe_port" --setenv="COMMIT_LIVE_DB=/run/$pilot/pilot.sqlite" \
    "$node_bin" --experimental-sqlite "$release/server.mjs"
  trap "systemctl stop '$pilot.service' >/dev/null 2>&1 || :" EXIT
  local base="http://127.0.0.1:$probe_port"
  wait_ready "$base" || die 'isolated service did not start'
  probe "$base" "$version"
  timeout 65 "$node_bin" "$release/agent.mjs" "$base" rfc 'RFC 9110' invalid accept "$record/canary.json" >"$record/canary-result.json"
  "$node_bin" "$release/verify.mjs" "$record/canary.json" | "$node_bin" -e 'const p=JSON.parse(require("node:fs").readFileSync(0));if(!p.final||p.delivered!==1||p.wallet!==970000)process.exit(1)'
  "$node_bin" -e 'const o=JSON.parse(require("node:fs").readFileSync(process.argv[1]));if(o.attempts[0].code!=="CONTENT"||o.results[0].role!=="backup")process.exit(1)' "$record/canary.json"
  systemctl stop "$pilot.service"; trap - EXIT
  (cd "$record" && sha256sum commit-runtime.tgz revision node version "$unit" canary.json > stage.sha256 && sha256sum -c stage.sha256 >/dev/null)
  touch "$record/stage.ok"
  echo "PREFLIGHT OK $version $revision"
}

staged() {
  load_case "$1"
  [[ -f "$record/stage.ok" ]] || die 'missing verified stage'
  (cd "$record" && sha256sum -c stage.sha256 >/dev/null)
  version="$(cat "$record/version")"; node_bin="$(cat "$record/node")"
  release="$prefix/releases/$version"
}
rollback_case() {
  local service before enabled link restored=0
  [[ -f "$record/switch.started" && ! -f "$record/rolled-back" ]] || { echo 'Nothing to roll back'; return 0; }
  if [[ -e "$units/$unit" ]]; then
    cmp -s "$record/$unit" "$units/$unit" || { echo 'New service file changed. Review required.'; return 1; }
    systemctl stop "$unit" || return 1
    link="$units/multi-user.target.wants/$unit"
    if [[ -L "$link" ]]; then
      [[ "$(readlink -f "$link")" == "$units/$unit" ]] || return 1
      mv "$link" "$record/new-enable-link" || return 1
    fi
    mv "$units/$unit" "$record/installed-unit" || return 1
  fi
  while read -r service before enabled; do
    link="$units/multi-user.target.wants/$service"
    if [[ -L "$record/link-$service" ]]; then
      [[ ! -L "$link" && ! -e "$link" ]] || return 1
      mv "$record/link-$service" "$link" || return 1
    fi
  done < "$record/units.before"
  systemctl daemon-reload || return 1
  for service in commit-providers.service commit-api.service commit-web.service; do
    if grep -q "^$service active " "$record/units.before"; then
      systemctl start "$service" || restored=1
      systemctl is-active --quiet "$service" || restored=1
    fi
  done
  [[ "$restored" == 0 ]] || { echo 'Review previously active Commit units'; return 1; }
  touch "$record/rolled-back"
  printf 'ROLLBACK restored previous unit selection. Data preserved. Previous HTTP health may have been 502.\n'
}
recover_if_needed() {
  local failure=$?
  trap - EXIT INT TERM HUP
  if [[ -f "$record/switch.started" && ! -f "$record/active.ok" ]]; then
    echo 'Activation incomplete. Restoring previous Commit units.'
    rollback_case || { echo "Check rollback: $record"; exit 2; }
  fi
  exit "$failure"
}
check_target() {
  systemctl is-active --quiet "$unit" || return 1
  cmp -s "$record/$unit" "$units/$unit" || return 1
  probe "https://$site" "$version" --resolve "$site:443:127.0.0.1" || return 1
  systemctl show "$unit" -p ActiveState -p MainPID -p NRestarts -p MemoryCurrent -p UnitFileState
}
activate() {
  local id="$1" service before enabled link
  staged "$id"
  [[ ! -e "$record/switch.started" && ! -e "$units/$unit" && ! -L "$units/$unit" && ! -e "$state_dir" && ! -L "$state_dir" ]] || die 'previous activation or unknown service data'
  [[ "$(choose_node)" == "$node_bin" ]] || die 'Node changed'
  safe_root "$release"
  tar -xOf "$record/commit-runtime.tgz" SHA256SUMS | cmp - "$release/SHA256SUMS"
  (cd "$release" && sha256sum -c SHA256SUMS >/dev/null)
  unit_snapshot | cmp - "$record/units.before" || die 'Commit service state changed since backup'
  [[ ! -e "$units/multi-user.target.wants/$unit" && ! -L "$units/multi-user.target.wants/$unit" ]] || die 'unexpected enable link'
  # Independent fallback for terminal loss, including an abrupt shell exit.
  systemd-run --unit="commit-restore-$id" --on-active=4min --collect /bin/bash "$record/release.sh" guarded-rollback "$id"
  trap recover_if_needed EXIT
  trap 'exit 1' INT TERM HUP
  touch "$record/switch.started"
  while read -r service before enabled; do
    if [[ "$enabled" == enabled ]]; then
      link="$units/multi-user.target.wants/$service"
      mv "$link" "$record/link-$service"
    fi
    if [[ "$before" == active ]]; then systemctl stop "$service"; fi
  done < "$record/units.before"
  if grep -q '^commit-api.service active ' "$record/units.before"; then copy_db "$record/pglite-quiesced"; fi
  [[ -z "$(ss -H -ltn '( sport = :3100 or sport = :3180 )')" ]] || die 'Commit ports occupied by another process'
  install -m 644 "$record/$unit" "$units/$unit"
  ln -s "$units/$unit" "$units/multi-user.target.wants/$unit"
  systemctl daemon-reload
  systemctl start "$unit"
  wait_ready "http://$bridge:3180" || die 'private health check failed'
  check_target || die 'Caddy or application verification failed'
  touch "$record/active.ok"
  trap - EXIT INT TERM HUP
  echo "ACTIVE $version. Rollback: bash $record/release.sh rollback $id"
}
main() {
  [[ "$EUID" == 0 && "$(uname -s)" == Linux && -d /run/systemd/system ]] || die 'requires the target Linux systemd host'
  unset NODE_OPTIONS NODE_PATH NODE_EXTRA_CA_CERTS
  if [[ "${1:-}" == inspect ]]; then inspect; return; fi
  [[ -f "$0" && ! -L "$0" ]] || die 'run a verified local script file'
  exec 9>/run/lock/commit-scheduled.lock
  flock -w 45 9 || die 'another Commit release is in progress'
  case "${1:-}" in
    backup) backup ;;
    stage) stage "${2:-}" "${3:-}" "${4:-}" ;;
    activate) activate "${2:-}" ;;
    check) staged "${2:-}"; check_target ;;
    rollback) staged "${2:-}"; rollback_case ;;
    guarded-rollback)
      staged "${2:-}"
      if [[ ! -f "$record/active.ok" ]]; then rollback_case; fi
      ;;
    *) die 'inspect | backup | stage CASE REVISION SHA256 | activate CASE | check CASE | rollback CASE' ;;
  esac
}
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
