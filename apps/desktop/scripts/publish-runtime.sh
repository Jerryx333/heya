#!/bin/bash
# Puts the dispatch component (src/seats/runtime.ts PYTHON: the Python a friend's Heya
# downloads from <HEYA_UPDATE_URL>/runtime once it has two agents) in the download
# directory. It was never put there by publish-dist.sh, so the settings page's 重试
# failed for everyone until it was copied by hand. Run by publish-dist.sh before
# each release; on its own it can be run any time. A file of the pinned size already
# there is left alone; otherwise it is fetched from python-build-standalone, checked
# against the pinned SHA-256, uploaded, and checked again at its public address.
#
#   apps/desktop/scripts/publish-runtime.sh
#
# Both packages pinned there are published: PYTHON (macOS) and WINDOWS_PYTHON.
#
# HEYA_UPDATE_URL and HEYA_DL as in publish-dist.sh. Heya only reads the component
# from HEYA_UPDATE_URL (HEYA_RUNTIME_URL), so the mainland mirror does not need it.
set -euo pipefail

url=${HEYA_UPDATE_URL:?Set HEYA_UPDATE_URL}
dest=${HEYA_DL:?Set HEYA_DL}
host=${dest%%:*}
dir=${dest#*:}/runtime
root=$(cd "$(dirname "$0")/../../.." && pwd)

say() { printf '==> %s\n' "$*"; }

publish() {
local name=$1 file bytes sha release encoded there work
# The pinned file, size and checksum, read from the source that downloads it.
read -r file bytes sha <<<"$(node -e '
  const text = require("node:fs").readFileSync(process.argv[1], "utf8");
  const block = new RegExp(`export const ${process.argv[2]} = \\{([\\s\\S]*?)\\};`).exec(text)?.[1] ?? "";
  const field = key => new RegExp(`${key}: *'"'"'?([^'"'"',\\n]+)`).exec(block)?.[1];
  const [file, bytes, sha] = [field("file"), field("bytes")?.replaceAll("_", ""), field("sha256")];
  if (!file || !/^[A-Za-z0-9._+-]+$/.test(file) || !/^\d+$/.test(bytes ?? "") || !/^[0-9a-f]{64}$/.test(sha ?? "")) throw new Error(`runtime.ts 里读不出 ${process.argv[2]} 的 file/bytes/sha256`);
  console.log(file, bytes, sha);
' "$root/src/seats/runtime.ts" "$name")"
release=$(sed -E 's/^cpython-[0-9.]+\+([0-9]+)-.*/\1/' <<<"$file")
encoded=${file//+/%2B}

there=$(ssh "$host" "stat -c %s '$dir/$file' 2>/dev/null || stat -f %z '$dir/$file' 2>/dev/null || true")
if [ "$there" = "$bytes" ]; then
  say "派单组件已在下载站：${file}"
else
  say "派单组件不在下载站，从 python-build-standalone ${release} 取 ${file}"
  work=$(mktemp -d); trap 'rm -rf "${work:-}"' EXIT
  curl -fsSL --max-time 600 -o "$work/$file" "https://github.com/astral-sh/python-build-standalone/releases/download/${release}/${encoded}"
  [ "$(shasum -a 256 "$work/$file" | cut -d' ' -f1)" = "$sha" ] || { say "下载的 ${file} 校验值不对，没上传"; exit 1; }
  ssh "$host" "mkdir -p '$dir'"
  rsync -t -p --chmod=u=rw,go=r "$work/$file" "$host:$dir/$file"
fi
# What Heya fetches is what is checked: its own address, the + written %2B as Heya writes it.
[ "$(curl -fsS --max-time 600 "$url/runtime/$encoded" | shasum -a 256 | cut -d' ' -f1)" = "$sha" ] \
  || { say "核对没过：${url}/runtime/${encoded} 下回来的校验值不对"; exit 1; }
say "派单组件可下载：${url}/runtime/${encoded}"
}

for name in PYTHON WINDOWS_PYTHON; do (publish "$name"); done
