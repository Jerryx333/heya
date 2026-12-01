#!/bin/bash
# Builds Heya for friends: the App with heya inside — Node and heya's
# source, built by scripts/engine.ts into Contents/Resources/engine — as a
# disk image to hand out. On a Mac new to heya its first-run guide installs
# herdr-core and Claude Code or Codex, has the friend sign in and starts heya
# from that engine. The owner's own build (update-local.sh) carries no
# engine and no updates, and is unchanged.
#
#   apps/desktop/scripts/build-dist.sh [<ref>]     # default: HEAD
#
# Built in a clean detached worktree of the commit; the engine's heya is that
# commit too, and the version is that commit's mygo.json. HEYA_DIST_SIGN names
# the signing identity, by default the "Developer ID Application" one in the
# login keychain: the App, every program in it (the engine's Node) and
# the disk image are signed with it under the hardened runtime, and the disk
# image goes to Apple's notary service and gets the ticket stapled, so macOS
# opens what friends download without asking them to allow it. Notarizing
# uses the notarytool keychain profile HEYA_NOTARY_PROFILE (default
# heya-notary); without one, the first run stores it with
# "xcrun notarytool store-credentials" from the App Store Connect API key
# HEYA_NOTARY_ENV names (default ~/.appstoreconnect/heya.env: ASC_KEY_ID,
# ASC_ISSUER_ID, ASC_KEY_PATH; never printed). Over ssh the login keychain
# stays locked, so when the keychain HEYA_SIGN_KEYCHAIN exists (default
# ~/Library/Keychains/heya-signing.keychain-db) it is unlocked with the
# password in HEYA_SIGN_KEYCHAIN_PASS (default ~/.config/heya/signing/
# keychain-pass) and holds both the Developer ID and the notarytool profile
# (: releases run from ExampleMacBook-Pro, where the update key stays).
# Waiting for Apple's verdict
# stops after HEYA_NOTARY_WAIT seconds (default 3 hours). HEYA_NOTARIZE=0
# skips notarizing for a trial. HEYA_DIST_SIGN=- signs ad hoc
# instead, for a trial too: Gatekeeper then asks to allow the App once, and it
# keeps the credentials in files (credentialsInFile) as the friends' ad-hoc
# versions before 0.4 did. Only a notarized Developer ID build is ever
# published. HEYA_DIST_OUT is where the disk image goes (default
# ~/Library/Caches/heya-build/dist); HEYA_BUILD_CACHE keeps Node's download.
# ENGLISH_LEARN_DIR selects the committed english-learn repository (default
# ~/code/ai/english-learn when present); the plugin is optional.
# --check-plugins checks that input offline.
#
# HEYA_UPDATE_URL enables signed updates. A notarized build with
# HEYA_UPDATE_KEY can also publish update assets. HEYA_UPDATE_MIRRORS names
# optional regions and matching download roots (e.g. cn=https://…).
# HEYA_REPORT_URL enables the opt-in report and feedback feature, with
# optional HEYA_REPORT_MIRRORS. HEYA_CLOUD_NODES overrides the official nodes or disables them with off.
set -euo pipefail

# Shared with the offline configuration tests; sourcing never starts a build.
write_dist_config() {
  node -e '
    const fs = require("node:fs"), [mac, identity, url, key, report, mirrors = "", nodes = "", reportMirrors = ""] = process.argv.slice(1);
    const path = `${mac}/mygo.json`, config = JSON.parse(fs.readFileSync(path, "utf8"));
    const adHoc = identity === "-";
    config.macos = { ...config.macos, helperEntitlements: { "engine/node": "node.entitlements" } };
    if (url) config.updates = { publicKey: fs.readFileSync(`${mac}/update.pub`, "utf8").trim(), url, ...(key ? { privateKey: key } : {}) };
    else delete config.updates;
    fs.writeFileSync(path, JSON.stringify(config, null, 2) + "\n");
    fs.writeFileSync(`${mac}/dist_build.go`, `// Written by scripts/build-dist.sh: Heya for friends.
package main

func init() {
\tupdateDir = ${JSON.stringify(url)}
\tcredentialsInFile = ${adHoc}
\tkeychainPrefix = ${JSON.stringify(adHoc ? "" : "friend-")}
\treportURL = ${JSON.stringify(report)}
\treportMirrors = ${JSON.stringify(reportMirrors)}
\tupdateMirrors = ${JSON.stringify(mirrors)}
\tcloudNodes = ${JSON.stringify(nodes)}
\tfriendEdition = true
}
`);
  ' "$1" "$2" "$3" "$4" "$5" "${6:-}" "${7:-}" "${8:-}"
}
prepare_dist_agreement() {
  node - "$@" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const [mac, repo, override] = process.argv.slice(2);
const target = fs.realpathSync(override);
const outsideRepo = file => {
  const resolved = fs.realpathSync(file);
  const relative = path.relative(fs.realpathSync(repo), resolved);
  if (!relative || !relative.startsWith('..' + path.sep)) {
    throw new Error('HEYA_AGREEMENT_DIR and both agreement files must be outside the repository');
  }
  return resolved;
};
const read = name => fs.readFileSync(outsideRepo(path.join(target, name)), 'utf8').trim();
outsideRepo(target);
const zh = read('zh-Hans.txt');
const en = read('en.txt');
const version = /^版本：([A-Za-z0-9][A-Za-z0-9._-]*)$/m.exec(zh)?.[1];
if (!version || /^Version: (.+)$/m.exec(en)?.[1] !== version ||
    !zh.includes('\n') || !en.includes('\n')) {
  throw new Error('Agreement files must have matching 版本： and Version: lines');
}
const go = path.join(mac, 'agreement.go');
const versionLine = /^const agreementVersion = "([^"]+)"$/m;
const source = fs.readFileSync(go, 'utf8');
const current = versionLine.exec(source)?.[1];
if (!current || current === version) {
  throw new Error('Custom agreement must use its own version');
}
fs.writeFileSync(go, source.replace(versionLine, `const agreementVersion = "${version}"`));
fs.writeFileSync(path.join(mac, 'agreement.txt'), zh + '\n');
for (const [lang, body] of [['zh-Hans', zh], ['en', en]]) {
  const file = path.join(mac, 'locales', lang + '.json');
  const entries = JSON.parse(fs.readFileSync(file, 'utf8'));
  entries.agreementText = body;
  fs.writeFileSync(file, JSON.stringify(entries, null, 2) + '\n');
}
JS
}

write_dmg_agreement() {
  cp "$1/agreement.txt" "$2/许可协议.txt"
  node -e '
    const text = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).agreementText;
    if (typeof text !== "string" || !text.trim()) throw new Error("English agreement is empty");
    process.stdout.write(text + "\n");
  ' "$1/locales/en.json" > "$2/License Agreement.txt"
}

[[ ${BASH_SOURCE[0]} = "$0" ]] || return 0

# This preflight also works offline, without creating a worktree or signing.
repo=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
if [ "${1:-}" = "--check-plugins" ]; then
  PATH=/opt/homebrew/bin:$PATH node "$repo/scripts/engine-plugins.ts" --check
  exit $?
fi
ref=${1:-HEAD}
identity=${HEYA_DIST_SIGN-}
notary_env=${HEYA_NOTARY_ENV:-$HOME/.appstoreconnect/heya.env}
notary_profile=${HEYA_NOTARY_PROFILE:-heya-notary}
sign_keychain=${HEYA_SIGN_KEYCHAIN:-$HOME/Library/Keychains/heya-signing.keychain-db}
sign_keychain_pass=${HEYA_SIGN_KEYCHAIN_PASS:-$HOME/.config/heya/signing/keychain-pass}
notary_wait=${HEYA_NOTARY_WAIT:-10800}
notarize=${HEYA_NOTARIZE:-1}
cache=${HEYA_BUILD_CACHE:-$HOME/Library/Caches/heya-build}
out=${HEYA_DIST_OUT:-$cache/dist}
update_url=${HEYA_UPDATE_URL:-}
update_key=${HEYA_UPDATE_KEY:-$HOME/.config/heya/update-keys/mygo-update.key}
report_url=${HEYA_REPORT_URL:-}
report_mirrors=${HEYA_REPORT_MIRRORS:-}
update_mirrors=${HEYA_UPDATE_MIRRORS:-}
cloud_nodes=${HEYA_CLOUD_NODES:-cn=https://heya.hiyinni.cn,intl=https://relay.hiyinni.com}
[[ -z $update_url || $update_url =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~-]+)+$ ]] || { printf '==> 更新地址 %s 不对：要 https、不带结尾的 /\n' "$update_url"; exit 1; }
[[ -z $report_url || $report_url =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~-]+)+$ ]] || { printf '==> 报告地址 %s 不对：要 https、不带结尾的 /\n' "$report_url"; exit 1; }
[[ -z $report_mirrors || $report_mirrors =~ ^[a-z]+=https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~-]+)+(,[a-z]+=https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~-]+)+)*$ ]] || { printf '==> 报告镜像 %s 不对：要 "cn=https://…"，逗号分隔\n' "$report_mirrors"; exit 1; }
# mygo takes the key from here before the configuration's file: only the file.
unset MYGO_UPDATER_PRIVATE_KEY
export PATH=/opt/homebrew/bin:$PATH
# In an agent session, aiw's build gate goes first so the build waits its turn.
if [ -n "${AIW_SHIMS-}" ] && [ -d "$AIW_SHIMS" ]; then export PATH="$AIW_SHIMS:$PATH"; fi
unset GOROOT

say() { printf '==> %s\n' "$*"; }

notary_keychain=()
if [ "$identity" != - ] && [ -f "$sign_keychain" ]; then
  security unlock-keychain -p "$(cat "$sign_keychain_pass")" "$sign_keychain" || { say "签名钥匙串 ${sign_keychain} 解不开（密码在 ${sign_keychain_pass}）"; exit 1; }
  notary_keychain=(--keychain "$sign_keychain")
fi
if [ -z "$identity" ]; then
  identity=$(security find-identity -v -p codesigning | sed -n 's/^ *[0-9]*) [0-9A-F]\{40\} "\(Developer ID Application: .*\)"$/\1/p' | head -n 1)
  [ -n "$identity" ] || { say "钥匙串里没有 Developer ID Application 证书：要试用临时签名就设 HEYA_DIST_SIGN=-"; exit 1; }
fi
case $identity in
  -) notarize=0 ;;
  "Developer ID Application: "*) ;;
  *) say "签名身份 ${identity} 不是 Developer ID Application，朋友的 Mac 不认；试用临时签名设 HEYA_DIST_SIGN=-"; exit 1 ;;
esac
# notarytool takes the API key from its keychain profile, never on its
# command line.
notary() { # <notarytool command> <args>…
  xcrun notarytool "$@" --keychain-profile "$notary_profile" ${notary_keychain[@]+"${notary_keychain[@]}"}
}
if [ "$notarize" = 1 ] && ! notary history >/dev/null 2>&1; then
  # No profile yet (or it does not work): stored once from the API key, read
  # in a subshell, its values never printed; store-credentials checks it
  # with Apple first.
  ( set +x; set -a; . "$notary_env" 2>/dev/null; set +a
    [ -n "${ASC_KEY_ID-}" ] && [ -n "${ASC_ISSUER_ID-}" ] && [ -f "${ASC_KEY_PATH-}" ] || exit 2
    xcrun notarytool store-credentials "$notary_profile" --key "$ASC_KEY_PATH" --key-id "$ASC_KEY_ID" --issuer "$ASC_ISSUER_ID" ${notary_keychain[@]+"${notary_keychain[@]}"} >/dev/null ) || {
    say "公证要钥匙串里的 notarytool 配置 ${notary_profile}：建不起来（要 ${notary_env} 里的 ASC_KEY_ID、ASC_ISSUER_ID、ASC_KEY_PATH，还要连得上苹果；试打可设 HEYA_NOTARIZE=0，那样的包不能发布）"; exit 1; }
  say "公证密钥已存进钥匙串（notarytool 配置 ${notary_profile}）"
fi

node "$repo/scripts/engine-plugins.ts" --check

commit=$(git -C "$repo" rev-parse "$ref^{commit}")
short=$(git -C "$repo" rev-parse --short "$commit")
work=$(mktemp -d "${TMPDIR:-/tmp}/heya-dist.XXXXXX")
cleanup() {
  git -C "$repo" worktree remove --force "$work/src" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

say "从 ${ref}（${short}）打朋友版"
git -C "$repo" worktree add -q --detach "$work/src" "$commit"
mac="$work/src/apps/desktop"
if [ -n "${HEYA_AGREEMENT_DIR:-}" ]; then
  prepare_dist_agreement "$mac" "$repo" "$HEYA_AGREEMENT_DIR"
  (cd "$mac" && go tool mygo generate)
fi
# Heya logs and reports main.go's appVersion; one out of step with mygo.json
# shipped 0.3.4 calling itself 0.3.3.
grep -q "^const appVersion = \"$(node -p 'require(process.argv[1]).version' "$mac/mygo.json")\"\$" "$mac/main.go" || {
  say "main.go 的 appVersion 和 mygo.json 的版本不一致，先改成一样"; exit 1; }
[ -z "$update_url" ] || [ -s "$mac/update.pub" ] || { say "${short} 没有 apps/desktop/update.pub：这个提交的 Heya 还不会自己更新"; exit 1; }
# Only the Apple silicon App ships the engine (Node is built for arm64).
engine="$mac/resources/darwin-arm64/engine"
nice -n 10 node "$repo/scripts/engine.ts" --out "$engine" --ref "$commit" --cache "$cache"
printf '%s\n' "$cloud_nodes" > "$engine/cloud-nodes.txt"
nice -n 10 node "$repo/scripts/engine-plugins.ts" --engine "$engine" --maps "$cache/maps/plugins"

signed_updates=""
if [ "$notarize" != 1 ]; then
  say "${identity/#-/临时签名}、不公证：这个包能自己更新，但它本身不能当新版发布"
elif [ -n "$update_url" ] && [ -f "$update_key" ]; then
  signed_updates=$update_key
else
  say "没有更新签名私钥（${update_key}）：这个包以后能自己更新，但它本身不能当新版发布"
fi

# Under the Developer ID the App runs hardened, where Node's JIT needs its
# own entitlements (node.entitlements). The owner's mygo.json has neither
# them nor updates, so the copy in the worktree gets them.
/usr/bin/plutil -lint -s "$mac/node.entitlements"
write_dist_config "$mac" "$identity" "$update_url" "$signed_updates" "$report_url" "$update_mirrors" "$cloud_nodes" "$report_mirrors"

say "打包 App 和磁盘映像（签名：${identity}，更新：${update_url}，报告：${report_url}${report_mirrors:+，先试 ${report_mirrors}}）"
(cd "$mac" && nice -n 10 go tool mygo build -sign "$identity" >"$work/build.log" 2>&1) || {
  tail -n 30 "$work/build.log"
  say "打包失败"
  exit 1
}
app="$mac/build/darwin-arm64/Heya.app"
dmg=$(find "$mac/build" -maxdepth 2 -name '*.dmg' -print -quit)
[ -d "$app" ] && [ -n "$dmg" ] || { tail -n 30 "$work/build.log"; say "没找到打包结果"; exit 1; }
# The license agreement goes in the disk image beside the App too; mygo has no
# way to add a file, so the image gets it through a shadow file and is written again.
shadow=$work/agreement.shadow
mnt=$(hdiutil attach -nobrowse -noverify -noautoopen -shadow "$shadow" "$dmg" | awk -F'\t' '/\/Volumes\//{print $NF}')
[ -n "$mnt" ] || { say "磁盘映像挂不上，放不进许可协议"; exit 1; }
write_dmg_agreement "$mac" "$mnt"
hdiutil detach -quiet "$mnt"
hdiutil convert -quiet "$dmg" -shadow "$shadow" -format UDZO -o "$work/with-agreement.dmg"
mv -f "$work/with-agreement.dmg" "$dmg"
# Scan the copied plugin directory too; only the exact shared loader may be source.
if [ -e "$app/Contents/Resources/engine/plugins" ]; then
  node --input-type=module -e 'const {checkPluginFiles} = await import(process.argv[1]); checkPluginFiles(process.argv[2]);' "$repo/scripts/engine-plugins.ts" "$app/Contents/Resources/engine/plugins"
fi
# The engine must still run as signed in the App.
"$app/Contents/Resources/engine/node" --version >/dev/null
/usr/bin/codesign --verify --deep --strict "$app"

if [ "$identity" != "-" ]; then
  # Rewriting the image dropped mygo's signature of it: signed again, then
  # notarized as a whole, App and all, and the ticket stapled to the image
  # and to the App, which the update archive mygo made before holds without
  # one (macOS asks Apple for the ticket online; stapledTicket in mygo's
  # internal/update lets deltas differ there).
  /usr/bin/codesign --force --timestamp --sign "$identity" "$dmg"
  /usr/bin/codesign --verify --strict "$dmg"
fi
if [ "$notarize" = 1 ]; then
  say "送苹果公证 $(basename "$dmg")（几分钟）"
  field() { node -p 'try { JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))[process.argv[2]] ?? "" } catch { "" }' "$work/notary.json" "$1"; }
  # Uploaded once; the wait asks again when the network drops meanwhile.
  id=""
  for try in 1 2 3; do
    notary submit "$dmg" --output-format json >"$work/notary.json" 2>"$work/notary.err" || true
    id=$(field id); [ -n "$id" ] && break
    sleep 10
  done
  [ -n "$id" ] || { cat "$work/notary.err" >&2; say "交不上公证"; exit 1; }
  # Until Apple says, or the deadline: a wait that fails (the network, the
  # service) is tried again after a pause.
  status="" deadline=$((SECONDS + notary_wait)) failed=0
  while [ "$SECONDS" -lt "$deadline" ]; do
    left=$((deadline - SECONDS)); [ "$left" -lt 1800 ] || left=1800
    if notary wait "$id" --timeout "${left}s" --output-format json >"$work/notary.json" 2>"$work/notary-wait.err"; then failed=0; else failed=1; fi
    status=$(field status)
    case $status in Accepted|Invalid|Rejected) break ;; esac
    # Only the wait's own time limit is no failure: Apple is still at it.
    [ "$failed" = 0 ] || [ -n "$(field message)" ] || sleep 30
  done
  if [ "$status" != Accepted ]; then
    if [ -z "$status" ]; then
      notary info "$id" --output-format json >"$work/notary.json" 2>"$work/notary.err" || true
      status=$(field status)
      if [ "$status" = "In Progress" ]; then
        say "苹果过了 $((notary_wait / 60)) 分钟还在处理（In Progress，提交 ${id}；新开发者账号头几次常要更久）：之后再打包"; exit 1
      fi
      cat "$work/notary-wait.err" "$work/notary.err" >&2
      say "notarytool 出错，没拿到公证结果（提交 ${id}${status:+，状态 ${status}}）：看上面它的原话"; exit 1
    fi
    # What Apple found, file by file.
    if notary log "$id" "$work/notary-log.json" >/dev/null 2>&1; then
      node -e 'for (const i of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).issues ?? []) console.error(`${i.severity}: ${i.path}: ${i.message}`)' "$work/notary-log.json" || true
    fi
    say "公证没过（${status}，记录 ${id}）"; exit 1
  fi
  # Stapling fetches the ticket from Apple, which may not have it out yet.
  staple() {
    local try
    for try in 1 2 3 4 5; do
      xcrun stapler staple -q "$1" && return 0
      [ "$try" = 5 ] || sleep 30
    done
    say "票据钉不上 $(basename "$1")"; return 1
  }
  staple "$dmg"
  staple "$app"
  xcrun stapler validate -q "$dmg"
  # As macOS judges what a friend downloads: the App, and the image it opens.
  spctl -a -t exec "$app"
  spctl -a -t open --context context:primary-signature "$dmg"
  say "已公证并钉上票据"
fi

mkdir -p "$out"
version=$(node -p 'require(process.argv[1]).version' "$mac/mygo.json")
target="$out/Heya-${version}-${short}.dmg"
cp "$dmg" "$target"
say "App $(du -sh "$app" | cut -f1)，磁盘映像 $(du -h "$target" | cut -f1)：$target"

[ -n "$signed_updates" ] || exit 0
# What publish-dist.sh puts in the download directory: the archive the App
# installs, deltas from earlier versions, the disk image, and the manifest
# installed apps read, which names the archive and deltas under update_url.
manifest=$(find "$mac/build" -maxdepth 2 -name 'update-darwin-arm64.json' -print -quit)
[ -n "$manifest" ] || { tail -n 30 "$work/build.log"; say "有私钥却没有更新清单"; exit 1; }
# The files it names, which must lie under update_url.
files=$(node -e '
  const fs = require("node:fs"), [path, version, url] = process.argv.slice(1);
  const m = JSON.parse(fs.readFileSync(path, "utf8"));
  if (m.version !== version) throw new Error(`更新清单的版本是 ${m.version}，不是 ${version}`);
  // The archive name Heya takes (internal/updatesource).
  const archive = `${url}/heya-${version}-darwin-arm64.tar.gz`;
  if (m.url !== archive) throw new Error(`更新清单的整包是 ${m.url}，Heya 只认 ${archive}`);
  for (const file of [m.url, ...(m.deltas ?? []).map(d => d.url)]) {
    const name = file.slice(url.length + 1);
    if (!file.startsWith(url + "/") || !/^[A-Za-z0-9._-]+$/.test(name)) throw new Error(`更新清单里的 ${file} 不在 ${url} 下`);
    console.log(name);
  }
' "$manifest" "$version" "$update_url")
release="$out/release-${version}-${short}"
rm -rf "$release"
mkdir -p "$release"
for name in $files; do cp "$(dirname "$manifest")/$name" "$release/"; done
cp "$manifest" "$release/"
cp "$dmg" "$release/Heya-${version}.dmg"
say "发布目录（publish-dist.sh 用）：$release"
ls -l "$release" | sed 1d
