#!/bin/bash
# Publishes Heya's skill store: the directory scripts/skill-store.ts build
# writes, to the static download directory of both nodes. First the packages
# (new names only: a published package never changes), then the signed catalog
# that installed Heyas read. Going live is the owner's call.
#
#   apps/desktop/scripts/publish-skills.sh <build's output directory>
#
# HEYA_SKILLS_URL is where the apps look (default
# https://relay.example.com/dl/heya/skills/v1), HEYA_SKILLS_DL that directory over
# ssh; HEYA_SKILLS_URL_CN / HEYA_SKILLS_DL_CN the mainland mirror (DL_CN=none
# skips it). A trial names.../dl/heya-test/skills/v1 in each and starts Heya
# with HEYA_SKILL_STORE pointing there.
set -euo pipefail

release=${1:?用法：publish-skills.sh <skill-store.ts build 的输出目录>}
url=${HEYA_SKILLS_URL:?Set HEYA_SKILLS_URL}
dest=${HEYA_SKILLS_DL:?Set HEYA_SKILLS_DL}
url_cn=${HEYA_SKILLS_URL_CN:-}
dest_cn=${HEYA_SKILLS_DL_CN:-none}
catalog="$release/catalog.signed.json"
say() { printf '==> %s\n' "$*"; }
serial_of() { node -e 'const e = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")); console.log(JSON.parse(Buffer.from(e.payload, "base64").toString()).serial)' "$1"; }

[ -f "$catalog" ] || { say "没有 ${catalog}"; exit 1; }
serial=$(serial_of "$catalog")
live=$(mktemp); trap 'rm -f "$live"' EXIT

publish() { # <url> <host:dir>
  local at=$1 host=${2%%:*} dir=${2#*:} code published=""
  code=$(curl -sS --compressed --max-time 30 -o "$live" -w '%{http_code}' "$at/catalog.signed.json") || { say "连不上 ${at}"; return 1; }
  case $code in
    200) published=$(serial_of "$live") ;;
    404) ;;
    *) say "查 ${at} 已发布的目录得到 HTTP ${code}"; return 1 ;;
  esac
  # Installed Heyas refuse a catalog older than one they have seen.
  if [ -n "$published" ] && [ "$serial" -le "$published" ]; then
    if [ "$serial" = "$published" ] && cmp -s "$live" "$catalog"; then say "${at} 已经是序号 ${serial}"; else say "序号 ${serial} 不比 ${at} 上的 ${published} 新：重新 build"; return 1; fi
  fi
  say "发布目录序号 ${serial} 到 ${at}（之前：${published:-没有}）"
  ssh -o ConnectTimeout=20 "$host" "mkdir -p '$dir/packages'" || { say "${host} 上建不了 ${dir}"; return 1; }
  rsync -t -p --chmod=u=rw,go=r --ignore-existing "$release/packages/" "$host:$dir/packages/" -r
  # Every package is checked as served before the catalog that names it goes up.
  local name
  for name in "$release"/packages/*.skill; do
    [ -e "$name" ] || continue
    curl -fsS --max-time 60 "$at/packages/$(basename "$name")" | cmp -s - "$name" || { say "核对没过：${at}/packages/$(basename "$name") 和本地的不一样（发布过的包不能改内容，要加版本号）；目录没有动"; return 1; }
  done
  # rsync writes a temporary file and renames it: apps read the old catalog or the new one.
  rsync -t -p --chmod=u=rw,go=r "$catalog" "$host:$dir/catalog.signed.json"
  curl -fsS --compressed --max-time 30 -o "$live" "$at/catalog.signed.json" && cmp -s "$live" "$catalog" || { say "核对没过：${at} 上的目录不是刚传的"; return 1; }
  say "已发布到 ${at}"
}

publish "$url" "$dest"
[ "$dest_cn" = none ] || publish "$url_cn" "$dest_cn" || { say "国内镜像没发成：海外已发布，国内的朋友还看旧目录；重跑本脚本即可"; exit 1; }
