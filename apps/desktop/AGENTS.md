# Heya Mac App（`apps/desktop`）

heya daemon 的 Mac 桌面客户端，独立 Go 模块（`heya/apps/desktop`）。界面用 mygo
原生视图；只经 HTTP 和 daemon 通信，走 `docs/app-api.md` 的合同。根
`AGENTS.md` 的 Node 约束不管这一部分。

## Go 版本与那个坑

用 Homebrew 的 Go 1.27.3。本机 shell 里有 `GOROOT=/usr/local/go`（旧的
1.23.4），不去掉会报 `encoding/json/v2 is not in std`，所以所有命令都加：

```
env -u GOROOT
```

不要再在前面加 `PATH=/opt/homebrew/bin:$PATH`：本机 shell 里 Homebrew 的 go 本来就排在
`/usr/local/go` 前面；agent 会话的 PATH 最前是 aiw 的编译准入（`go build/test/vet` 排全机名额、
限并行，见 `~/code/ai/aiw/docs/reference.zh-CN.md`「编译准入」），把 Homebrew 挪到它前面就绕过了排队
（2026-10-30）。

先读总纲 `apps/desktop/docs/spec.md`，再按索引读相关分册。改了架构、模块划分或约定，同一提交更新对应分册。

## 功能地图与先复现

按「功能 → 文件 → 测试 → 怎么点到」查页面和无窗口截图入口，见 `docs/feature-map.md`；改了界面同一提交里改它（`npm run typecheck` 会查；提交改了顶层 `ui_*.go`、`internal/ui/kit/` 或 `internal/pages/` 的界面文件没改地图会被挡下，确实不用改就在提交说明里写「地图不用改：<为什么>」）。老板报 Heya 问题先按根目录 `skills/heya-repro/SKILL.md` 复现。

## 界面文字（ 多语言）

Heya 有中文和英文两种界面，设计见 `docs/design/i18n.md`。

- 界面上的字不直接写在 Go 里：在 `locales/zh-Hans.json`（源语言，带 `@key` 说明）和 `locales/en.json` 各加一条，跑 `env -u GOROOT go tool mygo generate`，代码里写 `locales.Xxx()`。`catalog_gen.go` 是生成的，要提交。key 起名 `<页面><含义>`，如 `settingsWindowTitle`；带数量的整句用 ICU 复数，不拼半句。
- `internal/appstate`、`internal/firstrun` 给人看的句子同样用 `locales`。功能模块（`internal/features/<name>/`）不能 import `locales`，文字放自己目录的 `texts.go`。
- 根目录 `npm run typecheck` 的 `scripts/ui-text.ts` 会挡下新写死的界面文字（含中文的字面量、直接传给 `ui.Text`、`.Label` 等的英文）；存量记在 `scripts/ui-text-baseline.json`，只许变少，迁完一个文件跑 `node scripts/ui-text.ts --update`。确实是内容（演示数据、协议里的词）就在行尾写 `// l10n:content <原因>`。
- 测试默认说源语言中文（没人设语言时词条说源语言）。测英文用 `language_test.go` 的 `showLanguage(t, tt, "en")`。两种语言的词条必须一样多，`TestCatalogsSayEveryMessageInEveryLanguage` 会查。
- 判断不比显示出来的词（比状态代码）；不把说出来的句子存起来以后再显示，语言一换就错。窗口标题、菜单这类只设一次的，加到 `ui_tray.go` 的 `relabel` 里。

## 常用命令

在 `apps/desktop/` 下：

```
# 文案生成：locales/catalog_gen.go 在 git 里；改了 locales/*.json 后跑这句重新生成，和 json 一起提交；
# mygo build / dev / web 会自己生成，直接 go vet / build / test 不会
env -u GOROOT go generate./locales

# 类型检查与构建
env -u GOROOT go vet./...
env -u GOROOT CGO_ENABLED=0 nice -n 10 go build./...

# 离线测试（默认全部离线，不连网络、不读真实钥匙串）
env -u GOROOT nice -n 10 go test -p 2./...

# 联调：起 scripts/app-dev-server.ts，配对、连 SSE、发一条消息
env -u GOROOT HEYA_MAC_IT=1 nice -n 10 go test -p 1 -run Integration -v./internal/heyaapi

# 开发（热重载）与打包
env -u GOROOT go tool mygo dev
env -u GOROOT go tool mygo build
```

联调测试从测试文件位置向上找仓库根，用 `/opt/homebrew/bin/node` 起
`scripts/app-dev-server.ts --no-pair --no-startup-wait`，再用
`internal/heyaapi/testdata/pair-helper.ts` 跑仓库自己的 `pairDevice`（打印配对串、
等老板输入 `y`）。dev server 自己也打印配对串（ 起没有二维码了），用 helper
是为了让测试单独收它的 stdout。dev server
和 helper 共用同一个临时 `--home`；helper 的 stdout 由测试收集，配对串只进
测试内存，不出现在测试输出里。

## 日常用的那份

老板日常用的是 `~/Applications/Heya.app`，连线上 daemon（8790），首次启动自动配对。更新它：`apps/desktop/scripts/update-local.sh [<ref>]`（默认 `main`），在干净的 detached worktree 里构建，退出旧 App，旧版先挪开，换上新版再打开，起来后删掉旧版；新版起来后还会删掉以前留下的副本（中断时挪开的 `.Heya-old-*.app`、`Heya.app.old` / `Heya.app.prev` 这类、旧脚本的 `~/.local/state/heya-app-backups`）；新版起不来就换回旧版。弹窗挡住退出时脚本不替换，直接报错。**副本永远都不要留**：手动换版也不许另存 `Heya.app.old`、`.prev`、备份目录之类，换完只剩 `~/Applications/Heya.app` 一份。钥匙串 service 跟 identifier（`ai.heya.mac`）走，重装不丢配对；2026-10-28 从 `ai.heya.mac` 改过来，改后首次启动会重新自动配对。

在任务会话里不要直接 `open` Heya：`open` 会把终端的环境变量（含 hc 的 `HC_SCOPE`）带给 App，关这个任务时 hc 会把带同一个 `HC_SCOPE` 的进程全部结束，Heya 先收到 SIGHUP、0.5 秒后收到 SIGTERM 退出（2026-10-30 当天 7 次）。要打开就用 `update-local.sh`，它会去掉 `HC_*` 再 open；手动打开写 `env -u HC_SCOPE -u HC_TERMINAL_ID -u HC_TERMINAL_SOCKET -u HC_SESSION open ~/Applications/Heya.app`。

## 网页演示版

官网「在线体验」是这个 App 编成的 js/wasm，后面接 `internal/demo` 里编的 heya（只在 js&&wasm 编，Mac 版里没有，`TestNativeBuildHasNoDemo` 查）。设计、加接口和剧情的写法见 `docs/design/web-demo.md`。打包：`ENGLISH_LEARN_DIR=~/code/ai/sample-language-plugin scripts/build-web-demo.sh`，会扫一遍隐私词（`~/.config/heya/private-words`，不进 git）。网页里没登记的请求答 404 并记下，验收要求 `heyaDemoMissing()` 为空：加了新页面或新接口，演示版也要跟着补。

## 朋友版

给朋友的 dmg 用 `apps/desktop/scripts/build-dist.sh [<ref>]` 打：App 里带引擎（Node + heya 源码 + 裁剪过的依赖，`scripts/engine.ts`），首次打开直接进主窗口，在新任务页的卡片里走 `internal/firstrun` 的引导（装 herdr-core 和 Claude Code / Codex、登录、启动 heya； 起不再先挡一页，`ui_setup.go`）。老板自己的 `update-local.sh` 不带引擎、不出引导。引擎的位置由 `internal/heyacli/engine.go` 找：daemon 的 LaunchAgent 写的那份 → App 里带的 → 老的默认路径。验收在 lume 虚拟机里做（克隆 heya-vm，模拟下载的隔离标记，用访达拖进「应用程序」；命令行拷进去会被 App Translocation 搬走运行，看到的是「先放进「应用程序」」的配置卡）。设计见 `docs/design/app.md`「Heya 朋友版」。

朋友版会自己更新（mygo 更新器，地址在 Oracle 的 `https://relay.example.com/dl/heya`）。

- 只有 `build-dist.sh` 打的包带 `updates`：mygo.json 里不要写，否则老板这台会去换成朋友版。
- 发新版：
  1. 改 `mygo.json` 的版本号（`main.go` 的 `appVersion` 跟着改，测试会查），在 `CHANGELOG.md` 加「## 版本号」一段（更新窗口显示它，没有这段打不出包）。
  2. `build-dist.sh` 打包，要本机有私钥 `~/.config/heya/update-keys/mygo-update.key`、钥匙串里的 Developer ID Application 证书和公证用的 App Store Connect API 密钥（`~/.appstoreconnect/heya.env`）。
  3. 用户确认后，`publish-dist.sh <release 目录>` 上传。海外核对过后，它接着用同一个提交跑 `update-local.sh` 给老板两台换版（：老板的构建不自动更新，版本号不能落后朋友版；试用地址 `dl/heya-test` 和 `HEYA_OWN_SWAP=0` 跳过），然后才同步国内镜像。
- 菜单项「Check for Updates…」是 Heya 自己的，点了调 `updater.CheckForUpdates()`。别换成 `updater.MenuItem()`：它一建就要到主线程取语言，测试里会卡死。
- 换包后 heya 自己在空闲时重启（`src/daemon/engine.ts`），Heya 不用管。
- 朋友版用 Developer ID 签名，配对信息和云账号会话存钥匙串，条目名带 `friend-` 前缀（`keychainPrefix`），不碰临时签名的旧版留下的条目，免得问密码。临时签名的版本（以前的朋友版、现在 `HEYA_DIST_SIGN=-` 的试用包）存 `~/.config/heya/credentials.json`、`cloud.json`（`internal/credfile`）：钥匙串按签名认 App，每次更新都会问密码。Developer ID 版启动时先把这两个文件搬进钥匙串（`credentials.go` 的 `moveCredentialFiles`，存进去读回来一样才删文件，同一台设备、同一把钥匙）；只在钥匙串已解锁时、关着钥匙串对话框搬（`keychain_quiet_darwin.go`），钥匙串不收就接着用文件，下次再搬，连着 5 次不成就不再搬；用着留下的文件时取消配对、退出账号连钥匙串里那份一起删。开关 `credentialsInFile`、`keychainPrefix` 由 `build-dist.sh` 写进 `dist_build.go`。
- 朋友版发崩溃报告和反馈到 `reportURL`（`build-dist.sh` 写进 `dist_build.go`，老板的构建为空、整个功能不出现）。报告走白名单（`internal/report`：Go 崩溃记录只留运行时的话和栈，.ips 只留认得的字段，heya.log 只留认得的字段和 Heya 自己的报错），新加的日志字段、要发的东西都得先加进白名单，别发原文；`report.Scrub` 只是最后一道，只认主目录、网址参数和 IP。测试里的地址用 example.com。
- 下载走 `internal/updatesource`。它对 mygo 有几个假设：整包叫 `heya-<版本>-<平台>.tar.gz`、增量包以 `.delta` 结尾、`Info.plist` 是 XML、清单用 `encoding/json/v2` 读。升级 mygo 时核对这几条还成立，不成立朋友就收不到更新。

## 约束

- `CGO_ENABLED=0`；依赖锁精确版本（`go.mod` + `go.sum`），mygo 钉在
  v0.7.5-0.20261106015623-266026423a6d，升级单独提交。新增依赖要先说明理由。
- 默认测试离线：Go 测试用 `httptest.Server` 和假钥匙串；只有
  `HEYA_MAC_IT=1` 才起 Node 开发服务器。测试不读真实 `~/.heya`，也不碰登录
  钥匙串。
- 私钥、配对码、Access secret、设备私钥的 DER 不进日志、错误信息、测试
  输出。`internal/heyaapi` 的 `Error` 只带状态码、`error` 代码和
  `Retry-After`，不带响应体（唯一例外：`prompt-secret` 的 `found`，只有密钥的
  类型和线索，不含值）；`Credentials`、`Pairing`、`AccessToken` 的
  `String`/`GoString` 都做了遮盖。改这些类型时保留
  `TestErrorsAndValuesDoNotLeakSecrets` 并补断言。
- 只经 HTTP 与 daemon 通信，不 import 仓库 `src/`（`testdata/pair-helper.ts`
  是测试用的 Node 脚本，不算 Go 包）。
- `internal/heyaapi` 是纯 Go，不 import mygo；mygo 用在根目录的 App / UI / 菜单等文件和视图测试，以及 `internal/ui/kit`、`internal/pages`、
  `internal/keychain`、`internal/updatesource`、`internal/features`。
- 不提交 `build/` 和 `.mygo/`（模板 `.gitignore` 已覆盖）。

## 结构

- `internal/ui/kit`：主题、设计令牌、图标及通用界面件。
- `internal/pages/<页>`：内建页面和自己的表单状态，通过页面定义的 `Host` 接外壳。
- `main.go`：组装主窗口、设置与各页面、菜单栏、托盘和通知；`main_test.go` 用
  `ui.NewTester` 做无窗口视图测试。
- `internal/heyaapi`：配对串解析、P-256 密钥与指纹、`Store`（含内存实现）、
  请求签名、HTTP 客户端（`starting` / `busy` 重试）、SSE 解析与重连。
- `internal/heyacli`：免配对码用的本机 CLI 调用（`app pair --local --confirm-fingerprint`），node 与仓库路径默认 `/opt/homebrew/bin/node`、`~/code/ai/heya`，可用 `HEYA_MAC_NODE`、`HEYA_MAC_REPO` 覆盖；配对串只进内存，stderr 含 `heyaapp:` 的行丢弃。不 import mygo。
- `internal/keychain`：`mygo.Secrets` 实现的 `heyaapi.Store`，service 是
  `mygo.json` 的 identifier（`ai.heya.mac`），只存一条 JSON。
- `internal/credfile`：文件实现的 `heyaapi.Store`（`~/.config/heya/credentials.json`，0600、去 ACL、不跟链接），只给临时签名的朋友版用，Developer ID 版从这里搬进钥匙串。
- `internal/report`：朋友版的崩溃报告和反馈：找没报过的崩溃记录、记用户的选择、拼报告并去掉个人信息、发到中转站；界面在 `ui_report.go`。

- 其他 internal 包：`applog`（日志）、`appstate`（状态与动作）、`cloud`（云账号）、`features`（功能接口与 English）、`firstrun`（首次引导）、`relay`（中转隧道）、`updatesource`（朋友版更新源）。

## 合同核对

客户端严格按 `docs/app-api.md`。合同没写清的地方用 `json.RawMessage`
原样保留（`GET /api/status` 的响应、事件的 `replyTo`），不猜结构。发现合同
或服务端实现不一致时，写进汇报，不改 `src/`、`docs/`、`scripts/`。
