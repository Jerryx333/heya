#!/usr/bin/env bash
# 从冻结提交构建 Windows x64 朋友版安装 EXE。
# 用法：apps/desktop/scripts/build-dist-windows.sh [<ref>]
# 依赖：项目指定的 Node、Go、npm 依赖，以及 Homebrew 的 makensis。
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
repo=$(git -C "$here" rev-parse --show-toplevel)
if [ "${1:-}" = "--check-plugins" ] && [ "$#" -eq 1 ]; then
  exec node "$repo/scripts/engine-plugins.ts" --check
fi
ref=${1:-HEAD}
if [ "$#" -gt 1 ]; then
  echo "用法：apps/desktop/scripts/build-dist-windows.sh [<ref>]" >&2
  exit 2
fi
test_package=${HEYA_WINDOWS_TEST_PACKAGE:-0}
[[ "$test_package" == 0 || "$test_package" == 1 ]]
bytecode_host=${HEYA_WINDOWS_BYTECODE_HOST:-}
engine_shape=js
if [ -n "$bytecode_host" ]; then
  [[ "$bytecode_host" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || {
    echo "HEYA_WINDOWS_BYTECODE_HOST 必须是 SSH 别名" >&2
    exit 2
  }
  engine_shape=bytecode
elif [ "$test_package" = 0 ]; then
  echo "Windows 发布构建必须设置 HEYA_WINDOWS_BYTECODE_HOST" >&2
  exit 1
fi

run_with_deadline() {
  node -e '
    const { spawnSync } = require("node:child_process");
    const [label, seconds, command, ...args] = process.argv.slice(1);
    const result = spawnSync(command, args, {
      stdio: "inherit", timeout: Number(seconds) * 1000, killSignal: "SIGKILL",
    });
    if (result.error?.code === "ETIMEDOUT") {
      console.error(`Windows ${label}超时（${seconds} 秒）`);
      process.exitCode = 124;
    } else if (result.status !== 0) {
      console.error(`Windows ${label}失败（${result.status ?? result.error?.code ?? result.signal}）`);
      process.exitCode = result.status ?? 1;
    }
  ' "$@"
}
ssh_options=(-o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=10 -o ServerAliveCountMax=2)
windows_ssh() {
  local encoded
  encoded=$(node -e 'process.stdout.write(Buffer.from(process.argv[1], "utf16le").toString("base64"))' "\$ErrorActionPreference = 'Stop'; \$ProgressPreference = 'SilentlyContinue'; $3") || return
  run_with_deadline "$1" "$2" ssh "${ssh_options[@]}" "$bytecode_host" \
    "powershell.exe -NoProfile -NonInteractive -OutputFormat Text -EncodedCommand $encoded"
}
windows_scp() {
  local seconds=$((30 + ($2 + 1048575) / 1048576))
  if [ "$seconds" -gt 900 ]; then seconds=900; fi
  run_with_deadline "$1" "$seconds" scp -q "${ssh_options[@]}" "$3" "$4"
}
payload_out=${HEYA_WINDOWS_PAYLOAD_OUT:-}
check_payload_out() {
  if [ -e "$payload_out" ] || [ -L "$payload_out" ]; then
    local entries
    if [ -d "$payload_out" ] && [ ! -L "$payload_out" ]; then
      entries=$(ls -A -- "$payload_out") || return
      if [ -z "$entries" ]; then return 0; fi
    fi
    echo "HEYA_WINDOWS_PAYLOAD_OUT 必须是新目录或空目录" >&2
    return 1
  fi
}
check_payload_out
if [ "$test_package" = 1 ]; then
  public_key_file=${HEYA_WINDOWS_UPDATE_PUBLIC_KEY_FILE:-/dev/null}
else
  public_key_file=${HEYA_WINDOWS_UPDATE_PUBLIC_KEY_FILE:-$HOME/.config/heya/update-keys/mygo-windows-update.pub}
fi
if [ "$test_package" = 0 ] && [ ! -f "$public_key_file" ]; then
  echo "Windows 发布构建缺少更新公钥" >&2
  exit 1
fi
if ! command -v makensis >/dev/null; then
  echo "缺少 makensis，请运行 brew install makensis 后重试。" >&2
  exit 1
fi
commit=$(git -C "$repo" rev-parse --verify "${ref}^{commit}")
if ! git -C "$repo" cat-file -e "$commit:apps/desktop/scripts/installer-windows.nsi" 2>/dev/null; then
  echo "指定提交 $commit 没有 Windows 安装器模板，请指定含安装器的提交。" >&2
  exit 1
fi
work=$(mktemp -d "${TMPDIR:-/tmp}/heya-dist-windows.XXXXXX")
temp_installer=
remote_work=
cleanup_queue=
remove_remote_work() {
  windows_ssh "临时目录清理" 30 "
    if (Test-Path -LiteralPath '$remote_work') {
      if ((Get-Item -LiteralPath '$remote_work' -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Unexpected temporary directory reparse point'
      }
      Remove-Item -LiteralPath '$remote_work' -Recurse -Force
    }"
}

cleanup() {
  local status=$?
  if [ -n "$remote_work" ]; then
    if ! remove_remote_work; then
      mkdir -p -- "$cleanup_queue" && touch -- "$cleanup_queue/${remote_work##*/}" ||
        echo "Windows 构建临时目录待清理记录写入失败" >&2
      echo "Windows 构建临时目录清理失败" >&2
      if [ "$status" -eq 0 ]; then status=1; fi
    fi
  fi
  if [ -n "$temp_installer" ]; then rm -f -- "$temp_installer"; fi
  if [ "$test_package" = 0 ]; then
    git -C "$repo" worktree remove --force "$work/src" >/dev/null 2>&1 || true
  fi
  rm -rf -- "$work"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if [ "$test_package" = 1 ]; then
  [ "$commit" = "$(git -C "$repo" rev-parse HEAD)" ]
  source="$repo"
else
  git -C "$repo" worktree add --detach "$work/src" "$commit"
  source="$work/src"
fi
mac="$source/apps/desktop"
stage="$work/installer"
mkdir -p "$stage/payload"
version=$(node -p 'require(process.argv[1]).version' "$mac/mygo.json")
grep -Fxq "const appVersion = \"$version\"" "$mac/main.go" || {
  echo 'main.go 的 appVersion 与 mygo.json 不一致。' >&2
  exit 1
}

# Only the public key is accepted. Test packages require explicit opt-in.
host_flags=("-H=windowsgui" "-X main.windowsUpdateEngineShape=$engine_shape")
if [ "$test_package" = 1 ]; then
  version="$version-test"
  if [ -n "${HEYA_WINDOWS_TEST_LABEL:-}" ]; then
    [[ "$HEYA_WINDOWS_TEST_LABEL" =~ ^[0-9]+$ ]]
    version="$version.$HEYA_WINDOWS_TEST_LABEL"
  fi
  host_flags+=("-X main.windowsUpdateBase=https://example.invalid/windows/friend")
fi
if [ "$test_package" = 0 ] || [ -f "$public_key_file" ]; then
  public_key=$(tr -d '\r\n' < "$public_key_file")
  [[ "$public_key" =~ ^[A-Za-z0-9+/]{43}=$ ]] || { echo "Windows 更新公钥格式错误" >&2; exit 1; }
  host_flags+=("-X main.windowsUpdatePublicKey=$public_key")
fi
if [ -n "${HEYA_WINDOWS_UPDATE_BASE:-}" ]; then
  [[ "$HEYA_WINDOWS_UPDATE_BASE" =~ ^https://[A-Za-z0-9.-]+(/[A-Za-z0-9._-]+)*/windows/friend$ ]]
  host_flags+=("-X main.windowsUpdateBase=$HEYA_WINDOWS_UPDATE_BASE")
fi
cloud_nodes=${HEYA_CLOUD_NODES:-cn=https://heya.hiyinni.cn,intl=https://relay.hiyinni.com}
# Go linker flags take one quoted argument. Reject quotes and whitespace in node origins.
if [[ "$cloud_nodes" != off && ! "$cloud_nodes" =~ ^[a-z]+=https?://[][A-Za-z0-9.:-]+/?(,[a-z]+=https?://[][A-Za-z0-9.:-]+/?)*$ ]]; then
  echo 'HEYA_CLOUD_NODES expects node=https://host entries or off' >&2
  exit 1
fi
export GOMAXPROCS=${GOMAXPROCS:-2}
(
  cd "$mac"
  env GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -p 2 -trimpath -ldflags="-H=windowsgui -X main.cloudNodes=$cloud_nodes" -o "$stage/payload/Heya.exe" .
  env GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -p 2 -trimpath -ldflags="${host_flags[*]-}" -o "$stage/HeyaHost.exe" ./cmd/heyahost
)
HEYA_ENGINE_CACHE=${HEYA_ENGINE_CACHE:-$HOME/Library/Caches/heya-build}
# Use the frozen engine builder as well as the frozen runtime source.
# Borrow locked build dependencies only when the lockfile matches.
if [ "$test_package" = 1 ]; then
  test -d "$source/node_modules"
elif [ -d "$repo/node_modules" ] && cmp -s "$repo/package-lock.json" "$work/src/package-lock.json"; then
  ln -s "$repo/node_modules" "$work/src/node_modules"
else
  (cd "$work/src" && npm ci --ignore-scripts --no-audit --no-fund --prefer-offline)
fi
HEYA_ENGINE_TEST_SOURCE="$test_package" node "$source/scripts/engine.ts" --out "$stage/payload/engine" --ref "$commit" --target win-x64 --cache "$HEYA_ENGINE_CACHE"
# Keep the engine manifest stable when reissuing the same immutable release.
commit_date=$(git -C "$source" show -s --format=%cI "$commit")
node --input-type=module -e '
  import { readFileSync, writeFileSync } from "node:fs";
  const [, path, date] = process.argv;
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  manifest.builtAt = new Date(date).toISOString();
  writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n");
' "$stage/payload/engine/engine.json" "$commit_date"

write_release() (
  cd "$mac"
  go run -p 2 -ldflags="-X main.windowsUpdateEngineShape=$1" \
    cmd/heyahost/{release_tool,update,release,layout}.go "$stage/payload" "$version" "$commit"
)

if [ "$engine_shape" = bytecode ]; then
  write_release js >/dev/null
  remote_temp=$(windows_ssh "临时目录查询" 30 "
    [Console]::WriteLine([IO.Path]::GetFullPath([IO.Path]::GetTempPath()).Replace('\', '/').TrimEnd('/'))")
  remote_temp=${remote_temp%$'\r'}
  if ! [[ "$remote_temp" =~ ^[A-Za-z]:/([A-Za-z0-9_.-]+/)*[A-Za-z0-9_.-]+$ ]] ||
      [[ "/$remote_temp/" =~ /\.\.?/ ]]; then
    echo "Windows 构建机 TEMP 必须是无空格及中文的本地绝对路径" >&2
    exit 1
  fi
  cleanup_key=$(printf '%s' "$bytecode_host" | shasum -a 256)
  cleanup_queue="$HEYA_ENGINE_CACHE/windows-bytecode-cleanup/${cleanup_key%% *}"
  for pending in "$cleanup_queue"/heya-bytecode-*; do
    [ -f "$pending" ] || continue
    name=${pending##*/}
    [[ "$name" =~ ^heya-bytecode-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$ ]] || continue
    remote_work="$remote_temp/$name"
    remove_remote_work
    remote_work=
    rm -f -- "$pending"
  done
  nonce=$(node -e 'console.log(require("node:crypto").randomUUID())')
  remote_work="$remote_temp/heya-bytecode-$nonce"
  windows_ssh "临时目录创建" 30 "
    Get-ChildItem -LiteralPath '$remote_temp' -Directory -Force | Where-Object {
      \$_.Name -match '^heya-bytecode-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\$' -and
      \$_.CreationTimeUtc -lt [DateTime]::UtcNow.AddHours(-1) -and
      -not (\$_.Attributes -band [IO.FileAttributes]::ReparsePoint)
    } | Remove-Item -Recurse -Force
    New-Item -Path '$remote_work' -ItemType Directory | Out-Null"
  remote_scp="$bytecode_host:/$remote_work"
  mkdir "$work/probe"
  cp "$source/scripts/"{windows-bytecode-probe,windows-bytecode-receipt,engine-bytecode,engine-entries}.ts "$work/probe/"
  COPYFILE_DISABLE=1 tar -cf "$work/input.tar" -C "$stage" payload -C "$work" probe
  input_hash=$(shasum -a 256 < "$work/input.tar")
  input_hash=${input_hash%% *}
  echo "上传 Windows 构建归档（SHA-256 ${input_hash}）"
  input_size=$(wc -c < "$work/input.tar")
  windows_scp "构建归档上传" "$input_size" "$work/input.tar" "$remote_scp/input.tar"
  windows_ssh "编译与冒烟" 940 "
    Set-Location -LiteralPath '$remote_work'
    \$ok = \$false
    try {
      @'
\$ErrorActionPreference = 'Stop'
\$inputHash = (Get-FileHash -Algorithm SHA256 -LiteralPath 'input.tar').Hash.ToLowerInvariant()
if (\$inputHash -ne '$input_hash') { throw 'Input archive SHA-256 mismatch' }
& tar.exe -xf input.tar
if (\$LASTEXITCODE -ne 0) { exit \$LASTEXITCODE }
Remove-Item Env:NODE_OPTIONS,Env:NODE_COMPILE_CACHE -ErrorAction SilentlyContinue
& './payload/engine/node.exe' './probe/windows-bytecode-probe.ts' './payload' './bytecode' '--release' './bytecode-result.json'
if (\$LASTEXITCODE -ne 0) { exit \$LASTEXITCODE }
& tar.exe -cf engine.tar -C bytecode engine
if (\$LASTEXITCODE -ne 0) { exit \$LASTEXITCODE }
\$result = Get-Content -Raw -LiteralPath 'bytecode-result.json' | ConvertFrom-Json
@{
  inputSha256 = \$inputHash
  engineSha256 = \$result.engineSha256
  smoke = \$result.smoke
  archiveSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath 'engine.tar').Hash.ToLowerInvariant()
} | ConvertTo-Json -Compress | Set-Content -Encoding ASCII -LiteralPath 'receipt.json'
'@ | Set-Content -Encoding UTF8 -LiteralPath 'build.ps1'
      \$job = Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile -NonInteractive -OutputFormat Text -ExecutionPolicy Bypass -File build.ps1' -WorkingDirectory '$remote_work' -NoNewWindow -PassThru
      # Cache the process handle before waiting so Windows PowerShell can read ExitCode.
      \$null = \$job.Handle
      if (-not \$job.WaitForExit(900000) -and -not \$job.HasExited) {
        & taskkill.exe /PID \$job.Id /T /F | Out-Host
        throw 'Windows bytecode build timed out (900 seconds)'
      }
      \$exitCode = \$job.ExitCode
      if (\$null -eq \$exitCode) { throw 'Windows bytecode build exit code unavailable' }
      if (\$exitCode -ne 0) { throw ('Windows bytecode build exited: ' + \$exitCode) }
      \$ok = \$true
    } finally {
      if (-not \$ok) {
        Set-Location -LiteralPath '$remote_temp'
        Remove-Item -LiteralPath '$remote_work' -Recurse -Force
      }
    }"
  archive_size=$(windows_ssh "字节码归档大小查询" 30 "
    [Console]::WriteLine((Get-Item -LiteralPath '$remote_work/engine.tar').Length)")
  archive_size=${archive_size%$'\r'}
  [[ "$archive_size" =~ ^[1-9][0-9]{0,11}$ ]] || { echo "Windows 字节码归档大小无效" >&2; exit 1; }
  windows_scp "构建回执下载" 0 "$remote_scp/receipt.json" "$work/receipt.json"
  windows_scp "字节码归档下载" "$archive_size" "$remote_scp/engine.tar" "$work/engine.tar"
  receipt_checker="$source/scripts/windows-bytecode-receipt.ts"
  node "$receipt_checker" --archive "$work/receipt.json" "$work/engine.tar" "$input_hash"
  mkdir "$work/bytecode-engine"
  tar -xf "$work/engine.tar" -C "$work/bytecode-engine"
  node "$receipt_checker" --engine "$work/receipt.json" "$work/bytecode-engine/engine"
  remove_remote_work
  remote_work=
  rm -rf -- "$stage/payload/engine"
  mv -- "$work/bytecode-engine/engine" "$stage/payload/engine"
  rm -- "$stage/payload/release.json"
fi

printf '%s\n' "$cloud_nodes" > "$stage/payload/engine/cloud-nodes.txt"
release_id=$(write_release "$engine_shape")
cp "$mac/scripts/installer-windows.nsi" "$mac/resources/Heya.ico" "$stage/"
(
  cd "$stage"
  # makensis 3.13 aborts with std::bad_alloc writing a Unicode installer under the C locale (no LANG, as in
  # launchd jobs such as the deploy gate), so pin a UTF-8 one.
  LC_ALL=en_US.UTF-8 makensis -INPUTCHARSET UTF8 "-DRELEASE_ID=$release_id" "-DVERSION=$version" installer-windows.nsi
)
# Export the exact version packed into the installer when explicitly requested.
if [ -n "$payload_out" ]; then
  check_payload_out
  if [ -d "$payload_out" ]; then rmdir -- "$payload_out"; fi
  mkdir -- "$payload_out"
  cp -R "$stage/payload/." "$payload_out/"
fi

out=${HEYA_WINDOWS_DIST_OUT:-$repo/apps/desktop/build/windows}
mkdir -p "$out"
installer="$out/HeyaSetup-$release_id-win-x64.exe"
temp_installer=$(mktemp "$out/.heya-setup.XXXXXX")
cp "$stage/HeyaSetup.exe" "$temp_installer"
mv -f "$temp_installer" "$installer"
shasum -a 256 "$installer"
