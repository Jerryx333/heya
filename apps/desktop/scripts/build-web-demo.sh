#!/bin/bash
# Builds Heya's website demo (decided; docs/design/web-demo.md):
# the real App for js/wasm, its heya made up in the page.
#   ENGLISH_LEARN_DIR=~/code/ai/english-learn scripts/build-web-demo.sh [<out dir>]
# HEYA_DEMO_AUDIO: a directory of audio made before (make-audio.ts), reused
# and filled in. HEYA_PRIVATE_WORDS: a file of words, one a line, that must
# not be in what ships (default ~/.config/heya/private-words; never in git).
set -euo pipefail
cd "$(dirname "$0")/.."
learn=${ENGLISH_LEARN_DIR:?set ENGLISH_LEARN_DIR to the english-learn checkout}
out=${1:-build/web-demo}
audio=${HEYA_DEMO_AUDIO:-build/web-demo-audio}
words=${HEYA_PRIVATE_WORDS:-$HOME/.config/heya/private-words}
node_root=${HEYA_NODE_ROOT:-$(git rev-parse --path-format=absolute --git-common-dir)/..}
work=$(mktemp -d "${TMPDIR:-/tmp}/heya-web-demo.XXXXXX")
trap 'rm -rf "$work"' EXIT

env -u GOROOT nice -n 10 go tool mygo build -platform web -o "$work/build" . >/dev/null
wasm=$(ls "$work"/build/web/heya.*.wasm)
name=$(basename "$wasm").gz
mkdir -p "$work/site"
gzip -9 -c "$wasm" > "$work/site/$name"
cp "$work/build/web/wasm_exec.js" "$work/build/web/icon.png" "$work/site/"
cp resources/Mechvibes-LICENSE.txt "$work/site/"
HEYA_NODE_ROOT=$node_root node web-demo/english/build.mjs "$learn" "$work/site/english-demo.js"
TMPDIR=$work nice -n 10 node web-demo/english/make-audio.ts "$learn" "$audio"
cp -R "$audio" "$work/site/english-audio"
bytes=$(wc -c < "$work/site/$name" | tr -d ' ')
size=$(awk -v b="$bytes" 'BEGIN{printf "%.0f", b/1048576}')
sed -e "s/__WASM__/$name/" -e "s/__BYTES__/$bytes/" -e "s/__SIZE__/$size/" web-demo/index.html > "$work/site/index.html"

# What ships must not name the owner, their Macs or accounts: the words
# file, plus this home directory and the Mac's name, in the wasm and in every other file.
list=$work/words
if [ ! -f "$words" ] || [ ! -r "$words" ] || [ ! -s "$words" ]; then
  echo "停：没有隐私词表 $words（普通文件，一行一个：账号、邮箱、电脑名……）" >&2
  exit 1
fi
cat "$words" > "$list.raw" || { echo "停：读不了隐私词表" >&2; exit 1; }
{ echo "$HOME/"; scutil --get ComputerName 2>/dev/null || true; } >> "$list.raw"
/usr/bin/grep -v '^[[:space:]]*$' "$list.raw" > "$list" || { echo "停：隐私词表是空的" >&2; exit 1; }
# grep: 0 found, 1 none, anything else failed to scan; a failed scan stops too.
scan() { local rc=0; "$@" || rc=$?; [ "$rc" -le 1 ] || { echo "停：隐私扫描出错（$rc）" >&2; exit 1; }; }
found=$work/found
scan /usr/bin/grep -a -o -i -F -f "$list" "$wasm" > "$found"
scan /usr/bin/grep -r -l -a -i -F -f "$list" "$work/site" --exclude="$name" >> "$found"
hits=$(sort "$found" | uniq -c)
if [ -n "$hits" ]; then
  echo "停：要发的文件里有不该出现的字：" >&2
  echo "$hits" >&2
  exit 1
fi
rm -rf "$out"
mkdir -p "$(dirname "$out")"
mv "$work/site" "$out"
echo "ok: ${out}（wasm 压缩后 ${size} MB）"
