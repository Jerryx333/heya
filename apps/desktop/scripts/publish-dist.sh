#!/bin/bash
# Publishes a release of Heya for friends, the directory build-dist.sh
# writes with the update key for a build signed with the Developer ID and
# notarized (checked here too), to the download directory on Oracle (heya-relay
# docs/deploy.md「下载目录」): first the archive, the deltas and the disk image,
# then the manifest that installed apps read, and last Heya.dmg, the image new
# friends download. Files of earlier versions stay there: mygo makes the next
# version's deltas from them. Going live is the owner's call ( 规矩).
#
#   apps/desktop/scripts/publish-dist.sh <release dir>
#
# HEYA_UPDATE_URL is where the apps look (default https://relay.example.com/dl/heya),
# the URL the release was built for; HEYA_DL is that directory over ssh (default
# oracle:<openresty's www>/sites/relay.example.com/dl/heya). A trial names
#.../dl/heya-test in both.
#
# Then the same files go to the mainland mirror (heya-relay
# docs/design/cloud-account.md §5): HEYA_DL_CN (default
# heya-cn:/var/www/heya/dl/heya, served as https://cloud.example.com/dl/heya)
# fetches each one from the address above, since uploading to Shanghai from
# here is slow, and keeps it only if its SHA-256 matches the file here; the
# manifest and Heya.dmg go last, as above. HEYA_DL_CN=none skips the mirror.
#
# Shanghai reaches the address above at some 20–80 KB/s, but Cloudflare at
# megabytes a second (measured 2026-11-12): so the files of this release
# are first put in an R2 bucket of the owner's (HEYA_R2_BUCKET, default
# heya-dl-mirror, its objects deleted after 7 days by a lifecycle rule, so it
# holds a release or two, far inside the free 10 GB), served at HEYA_R2_URL
# (set explicitly for R2 publishing), and the mirror fetches each from there,
# falling back to the address above. The manifest is not put there: it is small
# and the one file that changes. HEYA_R2_BUCKET=none skips R2. Uploading needs
# wrangler signed in (npx wrangler whoami); without it the mirror fetches as before.
set -euo pipefail

release=${1:?用法：publish-dist.sh <build-dist.sh 打出的发布目录>}
url=${HEYA_UPDATE_URL:?Set HEYA_UPDATE_URL}
dest=${HEYA_DL:?Set HEYA_DL}
cn=${HEYA_DL_CN:-none}
host=${dest%%:*}
dir=${dest#*:}
manifest="$release/update-darwin-arm64.json"

say() { printf '==> %s\n' "$*"; }

[ -f "$manifest" ] || { say "没有 ${manifest}：要用带更新私钥的 build-dist.sh 打包"; exit 1; }
version=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version' "$manifest")
# The archive and deltas the manifest names, all under url (a build for
# another place does not go here).
files=$(node -e '
  const fs = require("node:fs"), [path, url] = process.argv.slice(1);
  const m = JSON.parse(fs.readFileSync(path, "utf8"));
  for (const file of [m.url, ...(m.deltas ?? []).map(d => d.url)]) {
    const name = file.slice(url.length + 1);
    if (!file.startsWith(url + "/") || !/^[A-Za-z0-9._-]+$/.test(name)) throw new Error(`更新清单里的 ${file} 不在 ${url} 下`);
    console.log(name);
  }
' "$manifest" "$url")
for name in $files "Heya-${version}.dmg"; do
  [ -f "$release/$name" ] || { say "发布目录里缺 ${name}"; exit 1; }
done
# Only what Apple notarized goes out: friends on the Developer ID would
# take an ad-hoc App for another, and new ones would have to allow it.
if ! xcrun stapler validate -q "$release/Heya-${version}.dmg" >/dev/null 2>&1 ||
  ! spctl -a -t open --context context:primary-signature "$release/Heya-${version}.dmg" >/dev/null 2>&1; then
  say "Heya-${version}.dmg 没有用 Developer ID 签名公证：用 build-dist.sh 默认的签名重新打包"; exit 1
fi
# And the App in the archive installed Heyas update to: whole, and ours.
team=X547QK48BD
unpacked=$(mktemp -d)
archive="heya-${version}-darwin-arm64.tar.gz"
tar -xzf "$release/$archive" -C "$unpacked" || { rm -rf "$unpacked"; say "${archive} 解不开"; exit 1; }
packed_app=$(find "$unpacked" -maxdepth 2 -name '*.app' -print -quit)
packed_team=$([ -n "$packed_app" ] && codesign -dv "$packed_app" 2>&1 | sed -n 's/^TeamIdentifier=//p')
if [ -z "$packed_app" ] || ! codesign --verify --deep --strict "$packed_app" 2>/dev/null || [ "$packed_team" != "$team" ]; then
  rm -rf "$unpacked"; say "${archive} 里的 App 签名不对（团队 ${packed_team:-没有}，要 ${team}）：用 build-dist.sh 默认的签名重新打包"; exit 1
fi
rm -rf "$unpacked"

# Only a newer version, or the rest of this very release: installed apps
# never go back, and the files of a published version never change.
live=$(mktemp)
trap 'rm -f "$live"' EXIT
code=$(curl -sS --compressed --max-time 30 -o "$live" -w '%{http_code}' "$url/update-darwin-arm64.json") || { say "连不上 ${url}"; exit 1; }
case $code in
  200) published=$(node -p 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version' "$live") ;;
  404) published="" ;;
  *) say "查已发布的版本得到 HTTP ${code}"; exit 1 ;;
esac
if [ "$published" = "$version" ]; then
  # A publish that stopped after the manifest went up: this very release
  # goes on with what is left; another build of that version does not go.
  cmp -s "$live" "$manifest" || { say "线上已有另一份 ${version}：改版本号重新打包"; exit 1; }
  say "线上已是这一份 ${version}，接着做完没做完的"
elif [ -n "$published" ]; then
  node -e '
    // As installed apps compare, with update.Compare of mygo
    // (internal/update/update.go): dot-separated fields, numbers as numbers
    // and before words, words byte by byte, a prerelease before its release.
    const number = s => {
      if (!/^[+-]?[0-9]+$/.test(s)) return null;
      const n = BigInt(s);  // strconv.Atoi: int64, or not a number
      return n >= -(2n ** 63n) && n < 2n ** 63n ? n : null;
    };
    const fields = (a, b) => {
      const x = a.split("."), y = b.split(".");
      for (let i = 0; i < x.length || i < y.length; i++) {
        const p = x[i] ?? "", q = y[i] ?? "";
        if (p === q) continue;
        if (p === "") return -1;
        if (q === "") return 1;
        const pn = number(p), qn = number(q);
        if (pn !== null && qn !== null) {
          if (pn !== qn) return pn < qn ? -1 : 1;
          continue;
        }
        if (pn !== null) return -1;
        if (qn !== null) return 1;
        return Buffer.compare(Buffer.from(p), Buffer.from(q));
      }
      return 0;
    };
    const compare = (a, b) => {
      const cut = v => {
        v = v.replace(/^v/, "").split("+")[0];
        const i = v.indexOf("-");
        return i < 0 ? [v, ""] : [v.slice(0, i), v.slice(i + 1)];
      };
      const [ar, ap] = cut(a), [br, bp] = cut(b);
      const c = fields(ar, br);
      if (c !== 0 || ap === bp) return c;
      if (ap === "") return 1;
      if (bp === "") return -1;
      return fields(ap, bp);
    };
    const [next, now] = process.argv.slice(1);
    for (const v of [next, now]) {
      if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(v)) { console.error(`版本号 ${v} 不对`); process.exit(1); }
    }
    if (compare(next, now) <= 0) { console.error(`${next} 不比已发布的 ${now} 新`); process.exit(1); }
  ' "$version" "$published"
fi

say "发布 ${version} 到 ${url}（之前：${published:-没有}）"
ssh "$host" "mkdir -p '$dir'" || { say "${host} 上建不了 ${dir}：下载目录要先由老板跑一次 heya-relay 的 oracle-root.sh"; exit 1; }
"$(dirname "$0")/publish-runtime.sh"
for name in $files "Heya-${version}.dmg"; do
  rsync -t -p --chmod=u=rw,go=r "$release/$name" "$host:$dir/$name"
done
# rsync writes a temporary file and renames it: apps read the old manifest or the new one.
# (The mode is written as both rsyncs take it: macOS has openrsync, which
# takes no F644.)
rsync -t -p --chmod=u=rw,go=r "$manifest" "$host:$dir/update-darwin-arm64.json"
ssh "$host" "cd '$dir' && cp 'Heya-${version}.dmg' .Heya.dmg.tmp && mv .Heya.dmg.tmp Heya.dmg"

now=$(curl -fsS --compressed --max-time 30 "$url/update-darwin-arm64.json" | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).version')
[ "$now" = "$version" ] || { say "核对没过：线上清单是 ${now}"; exit 1; }
size=$(curl -fsSI --max-time 30 "$url/Heya.dmg" | tr -d '\r' | awk 'tolower($1) == "content-length:" { print $2 }')
[ "$size" = "$(stat -f %z "$release/Heya-${version}.dmg")" ] || { say "核对没过：线上 Heya.dmg 是 ${size:-?} 字节"; exit 1; }
say "已发布 ${version}：新朋友下载 ${url}/Heya.dmg；装了的 Heya 一天内会提示更新"

# The owner's Macs run their own build from source, which never updates itself
# (it would become the friends' build): they take the commit of this release,
# so the version they show never lags the friends'. Not for a
# trial; HEYA_OWN_SWAP=0 skips it, and so does a rerun once this Mac shows the
# version (update-local.sh would quit and reopen the App again). A failed swap
# does not stop the mirror.
commit=$(basename "$(cd "$release" && pwd -P)"); commit=${commit#release-"${version}"-}
own=$(defaults read "${HEYA_APP:-$HOME/Applications/Heya.app}/Contents/Info.plist" CFBundleShortVersionString 2>/dev/null || true)
if [ "${HEYA_OWN_SWAP:-1}" = 0 ] || [[ "$url" == */dl/heya-test ]]; then
  :
elif [ "$own" = "$version" ]; then
  say "老板这台已是 ${version}，不再换版（另一台要换就跑 update-local.sh ${commit}）"
elif ! [[ "$commit" =~ ^[0-9a-f]{7,40}$ ]]; then
  say "发布目录名里看不出提交，没给老板两台换版：手动跑 update-local.sh <提交>"
elif ! "$(dirname "$0")/update-local.sh" "$commit"; then
  say "老板两台没全换上 ${version}（${commit}）：看上面的报错，重跑 update-local.sh ${commit}"
fi

[ "$cn" = none ] && exit 0
cn_host=${cn%%:*}
cn_dir=${cn#*:}
r2=${HEYA_R2_BUCKET:-heya-dl-mirror}
src=""
if [ "$r2" != none ]; then
  src=${HEYA_R2_URL:?Set HEYA_R2_URL when publishing through an R2 mirror}
  for name in $files "Heya-${version}.dmg"; do
    # One put a file (a few per release; R2's free tier is a million a month).
    if ! npx -y wrangler@4 r2 object put "$r2/$name" --file "$release/$name" --remote >/dev/null 2>&1; then
      say "放不进 R2 的 ${r2}（npx wrangler whoami 看看登录）：国内镜像照旧从 ${url} 慢慢拉"; src=""; break
    fi
  done
fi
say "国内镜像 ${cn_host}:${cn_dir}（从 ${src:-$url} 拉，核对 SHA-256）"
# The link to Shanghai is slow (about 10 KB/s) and drops, so the mirror fetches
# each file itself, detached from this ssh: a partial file is kept under a name
# from its hash and the fetch resumes until the hash matches, then the file is
# renamed into place. A file already there with the right hash is not fetched.
fetch() { # <name on the mirror> <file here> <name at url> [then: command on the mirror once it is in place]
  local sum
  sum=$(shasum -a 256 "$2" | cut -d' ' -f1)
  local try
  for try in 1 2 3 4 5; do ssh -o ConnectTimeout=20 "$cn_host" "mkdir -p '$cn_dir' && cd '$cn_dir' || exit 1
    if [ -f '$1' ] && echo '$sum  $1' | sha256sum -c --quiet >/dev/null 2>&1; then rm -f .fetch-$sum; ${4:-:}; exit 0; fi
    pgrep -f '^sh -c : fetch-$sum-loop' >/dev/null && exit 0 # ^sh: the fetch, not this shell
    nohup sh -c ': fetch-$sum-loop; t=.fetch-$sum; for i in \$(seq 1 300); do
        { [ -n \"${src:+$src/$3}\" ] && curl -fsS -C - --connect-timeout 30 --speed-limit 10000 --speed-time 30 -o \$t \"${src:+$src/$3}\"; } ||
          curl -fsS -C - --connect-timeout 30 --speed-limit 1000 --speed-time 60 -o \$t \"$url/$3\"
        if echo \"$sum  \$t\" | sha256sum -c --quiet >/dev/null 2>&1; then chmod 644 \$t && mv \$t \"$1\" && ${4:-:}; exit 0; fi
        sleep 10; done' >/dev/null 2>&1 &" && return 0; sleep 10; done
  say "连不上国内镜像 ${cn_host}：海外已发布，国内的朋友还拿旧版；重跑本脚本会接着下"; exit 1
}
here() { # <name on the mirror> <file here>: whether the mirror has it in place
  local sum
  sum=$(shasum -a 256 "$2" | cut -d' ' -f1)
  ssh -o ConnectTimeout=20 "$cn_host" "cd '$cn_dir' && echo '$sum  $1' | sha256sum -c --quiet >/dev/null 2>&1"
}
# What installed Heyas update from goes first; the manifest only once it is all
# there; the dmg for new friends last, swapped in as Heya.dmg when it lands.
for name in $files; do fetch "$name" "$release/$name" "$name"; done
waited=0
for name in $files; do
  until here "$name" "$release/$name"; do
    [ "$waited" -ge 14400 ] && { say "国内镜像四小时还没下完 ${name}：海外已发布，国内的朋友还拿旧版；重跑本脚本会接着下"; exit 1; }
    sleep 60; waited=$((waited + 60))
  done
done
src="" fetch update-darwin-arm64.json "$manifest" update-darwin-arm64.json
until here update-darwin-arm64.json "$manifest"; do
  [ "$waited" -ge 14400 ] && { say "国内镜像的清单没换上：重跑本脚本"; exit 1; }
  sleep 10; waited=$((waited + 10))
done
say "国内镜像已同步 ${version} 的更新：装了的 Heya 一天内会提示更新"
fetch "Heya-${version}.dmg" "$release/Heya-${version}.dmg" "Heya-${version}.dmg" \
  "cp Heya-${version}.dmg .Heya.dmg.tmp && mv .Heya.dmg.tmp Heya.dmg"
say "国内安装盘在服务器上接着下，下好自动换成 ${HEYA_MIRROR_URL:-${url}}/Heya.dmg（之前新朋友装到 ${version} 前一版，打开会提示更新）"
