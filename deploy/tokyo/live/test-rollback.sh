#!/usr/bin/env bash
# Offline, synthetic service files. This test never calls the host service manager.
set -Eeuo pipefail
dir="$(cd "$(dirname "$0")" && pwd)"
source "$dir/release.sh"
workspace="$(mktemp -d "${TMPDIR:-/tmp}/commit-rehearsal.XXXXXXXX")"
workspace="$(cd "$workspace" && pwd -P)"
trap 'if [[ "$workspace" == */commit-rehearsal.* ]]; then python3 -c "import shutil,sys;shutil.rmtree(sys.argv[1])" "$workspace"; fi' EXIT
node_bin=/usr/local/bin/node
choose_node() { echo /usr/local/bin/node; }
ss() { :; }
systemd-run() { echo "$*" >> "$sim/guard.log"; }
systemctl() {
  local action=$1 srv="${2:-}"
  case "$action" in
    daemon-reload) return 0 ;;
    start|stop)
      case "$srv" in
        commit-web.service|commit-api.service|commit-providers.service|commit-scheduled.service) ;;
        *) exit 70 ;;
      esac
      echo "$action $srv" >> "$sim/actions"
      if [[ "$action" == start ]]; then echo active > "$sim/$srv.status"
      else echo inactive > "$sim/$srv.status"; fi ;;
    is-active) [[ "$(cat "$sim/$3.status")" == active ]] ;;
    show)
      srv="$5"
      case "$3" in
        LoadState) echo loaded ;;
        WorkingDirectory) echo "$old" ;;
        ActiveState) cat "$sim/$srv.status" ;;
        UnitFileState)
          if [[ -L "$units/multi-user.target.wants/$srv" ]]; then echo enabled; else echo disabled; fi ;;
        *) exit 71 ;;
      esac ;;
    *) exit 72 ;;
  esac
}
safe_root() { [[ "$1" == "$workspace/"* && ! -L "$1" && -d "$1" ]]; }
staged() { [[ "$1" == rehearsal && -f "$record/stage.ok" ]]; }
wait_ready() { [[ "$mode" != readiness-fails ]]; }
check_target() { [[ "$mode" != routing-fails ]]; }
setup() {
  mode="$1"; sim="$workspace/$mode"
  record="$sim/record"; units="$sim/units"; state_dir="$sim/state"
  release="$sim/release"; old="$sim/old"; version="$(cat "$dir/VERSION")"
  mkdir -p "$record" "$units/multi-user.target.wants" "$release" "$old"
  cp "$dir/commit-runtime.tgz" "$record"
  tar -xzf "$dir/commit-runtime.tgz" -C "$release"
  render_unit > "$record/$unit"
  grep -Fq "COMMIT_LIVE_DB=/var/lib/commit-scheduled/live.sqlite" "$record/$unit"
  ! grep -Eq 'EnvironmentFile|COMMIT_ALLOW|0\.0\.0\.0' "$record/$unit"
  touch "$record/stage.ok"
  for name in "${legacy[@]}"; do
    printf 'old unit\n' > "$units/$name"
    echo inactive > "$sim/$name.status"
  done
  echo active > "$sim/commit-web.service.status"
  echo failed > "$sim/commit-api.service.status"
  for name in commit-web.service commit-api.service; do
    ln -s "$units/$name" "$units/multi-user.target.wants/$name"
  done
  printf 'untouched\n' > "$sim/bystander"
  ln -s "$sim/bystander" "$units/multi-user.target.wants/bystander.service"
  printf 'original app\n' > "$old/untouched"
  unit_snapshot > "$record/units.before"
}
restored() {
  test -f "$record/rolled-back"
  test ! -e "$units/$unit"
  test ! -L "$units/multi-user.target.wants/$unit"
  test -L "$units/multi-user.target.wants/commit-api.service"
  test -L "$units/multi-user.target.wants/commit-web.service"
  test ! -L "$units/multi-user.target.wants/commit-providers.service"
  unit_snapshot | cmp - "$record/units.before"
  test "$(cat "$old/untouched")" = 'original app'
  test "$(cat "$units/multi-user.target.wants/bystander.service")" = untouched
  test "$(grep -Fc 'start commit-web.service' "$sim/actions")" = 1
  if grep -Eq 'start commit-(api|providers)\.service' "$sim/actions"; then exit 74; fi
  grep -Fq 'guarded-rollback' "$sim/guard.log"
  echo "PASS $mode"
}
for run in readiness-fails routing-fails success; do
  setup "$run"
  set +e
  (set -Eeuo pipefail; trap - EXIT; activate rehearsal)
  result=$?
  set -e
  if [[ "$run" == success ]]; then
    test "$result" = 0; test -f "$record/active.ok"
    test -L "$units/multi-user.target.wants/$unit"
    test "$(cat "$sim/$unit.status")" = active
    rollback_case; rollback_case
  else
    test "$result" != 0
  fi
  restored
done
