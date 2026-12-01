# shellcheck shell=bash
# One Heya swap at a time on this Mac: two tasks that both changed Heya ran
# update-local.sh in the same minute, and their swaps on example-mac-b moved each
# other's bundles away until none was left. Sourced first thing by
# update-local.sh and update-peer.sh:
#
#   heya_queue "$0" "$@"
#
# re-runs the script under lockf(1), which waits its turn (up to
# HEYA_UPDATE_WAIT seconds, 1800) for a kernel lock the system drops when the
# holder exits, so a run that died never leaves it held. update-peer.sh run by
# update-local.sh inherits HEYA_UPDATE_LOCKED and does not wait on its own
# parent; open_app strips it so Heya never carries it on.
heya_queue() {
  [ "${HEYA_UPDATE_LOCKED-}" = 1 ] && return 0
  local lock=${HEYA_UPDATE_LOCK:-$HOME/.local/state/heya/update.lock}
  mkdir -p "$(dirname "$lock")" || { printf '==> 建不了换版锁的目录 %s，没换\n' "$(dirname "$lock")"; exit 1; }
  # Only for the message: whoever gets the lock is decided by lockf below.
  /usr/bin/lockf -s -t 0 "$lock" true 2>/dev/null || printf '==> 另一个换版在跑，排队等它换完\n'
  local rc=0
  HEYA_UPDATE_LOCKED=1 /usr/bin/lockf -k -t "${HEYA_UPDATE_WAIT:-1800}" "$lock" /bin/bash "$@" || rc=$?
  [ "$rc" -eq 75 ] && printf '==> 等了 %s 秒还没轮到，这次没换\n' "${HEYA_UPDATE_WAIT:-1800}"
  exit "$rc"
}
