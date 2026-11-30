#!/usr/bin/env bash
# 生成 Windows 朋友版整包及签名清单，显式 --publish 时才上传。
# 用法：publish-dist-windows.sh <已验证的 Windows 版本目录> <新输出目录> [--publish]
# 依赖：Go、Windows 独立 Ed25519 keypair，上传另需 SSH 与 curl。
set -euo pipefail
[ "$#" -eq 2 ] || { [ "$#" -eq 3 ] && [ "$3" = --publish ]; }
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
release=$(cd -- "$1" && pwd -P)
output_parent=$(cd -- "$(dirname -- "$2")" && pwd -P)
out=$output_parent/$(basename -- "$2")
case "$out/" in "$release/"*) echo "输出目录必须在版本目录外" >&2; exit 1 ;; esac
mkdir -- "$out"
base=${HEYA_WINDOWS_UPDATE_BASE:?Set HEYA_WINDOWS_UPDATE_BASE}
[[ "$base" =~ ^https://[A-Za-z0-9.-]+(/[A-Za-z0-9._-]+)*/windows/friend$ ]]
export HEYA_WINDOWS_UPDATE_KEY=${HEYA_WINDOWS_UPDATE_KEY:-$HOME/.config/heya/update-keys/mygo-windows-update.key}
export HEYA_WINDOWS_UPDATE_PUBLIC_KEY_FILE=${HEYA_WINDOWS_UPDATE_PUBLIC_KEY_FILE:-$HOME/.config/heya/update-keys/mygo-windows-update.pub}
archive=$(
  cd "$here/.."
  env -u GOROOT go run -p 2 cmd/heyahost/{update_tool,update,release,layout}.go "$release" "$out" "$base"
)
manifest=update-windows-amd64.json
if [ "${3:-}" != --publish ]; then
  printf '%s\n' "$out/$archive" "$out/$manifest"
  exit
fi
dest=${HEYA_WINDOWS_DL:?Set HEYA_WINDOWS_DL}
host=${dest%%:*}
dir=${dest#*:}
[[ "$host" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ && "$dir" =~ ^(/[A-Za-z0-9._-]+)*/windows/friend$ ]]
live=$(mktemp)
trap 'rm -f -- "$live"' EXIT
code=$(curl -sS --max-time 30 -o "$live" -w '%{http_code}' "$base/$manifest")
prior_sha=missing
case "$code" in
  200)
    prior_sha=$(shasum -a 256 "$live" | awk '{print $1}')
    node --input-type=module -e '
      import { readFileSync } from "node:fs";
      const [old, next] = process.argv.slice(1).map(p => JSON.parse(readFileSync(p, "utf8")));
      if (old.manifest === next.manifest && old.signature === next.signature) process.exit(0);
      const versions = [old, next].map(e => JSON.parse(Buffer.from(e.manifest, "base64")).version);
      if (!versions.every(v => /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(v))) process.exit(1);
      const [a, b] = versions.map(v => v.split(".").map(BigInt));
      const i = a.findIndex((n, i) => n !== b[i]);
      if (i < 0 || a[i] >= b[i]) process.exit(1);
    ' "$live" "$out/$manifest"
    ;;
  404) ;;
  *) echo "检查 Windows feed 得到 HTTP $code" >&2; exit 1 ;;
esac
ssh "$host" "mkdir -p '$dir'"
remote_stage=$(ssh "$host" "mktemp -d '$dir/.windows-release.XXXXXXXX'")
[[ "$remote_stage" == "$dir"/.windows-release.* && "$remote_stage" =~ ^[A-Za-z0-9/._-]+$ ]]
trap 'rm -f -- "$live"; ssh "$host" "rm -rf -- '\''$remote_stage'\''"' EXIT
scp "$out/$archive" "$out/$manifest" "$host:$remote_stage/"
ssh "$host" "set -e
  if [ -e '$dir/$archive' ]; then cmp '$remote_stage/$archive' '$dir/$archive'
  else ln '$remote_stage/$archive' '$dir/$archive' || cmp '$remote_stage/$archive' '$dir/$archive'; fi"
# The feed becomes visible only after the immutable archive is reachable.
expected=$(shasum -a 256 "$out/$archive" | awk '{print $1}')
actual=$(curl --fail --silent --show-error --max-time 300 "$base/$archive" | shasum -a 256 | awk '{print $1}')
[ "$actual" = "$expected" ]
ssh "$host" "set -e
  exec 9>'$dir/.publish.lock'
  flock -x 9
  current=missing
  if [ -f '$dir/$manifest' ]; then current=\$(sha256sum '$dir/$manifest'); current=\${current%% *}; fi
  [ "\$current" = '$prior_sha' ]
  mv -f '$remote_stage/$manifest' '$dir/$manifest'"
