# 连接、账号与朋友版

## Heya 云账号

合同是 heya-relay 的 `docs/design/cloud-account.md`（§1.1、§1.3、§1.4、§2.4）。

- 模块：`internal/cloud` 纯 Go，不 import mygo：节点（`ParseNodes`、`Order`、`Region`）、客户端（`Client`：每个节点 4 秒没回、连不上、502/503/504 就换下一个，记住上次回话的节点；4xx 是回答，不换；登录的 start 和 finish 只在发起的节点）、签名（`SignedString`，标签 `heya-cloud-v1` 加节点 ID）、登录（`StartCode`/`FinishCode`、`OAuthStart`/`OAuthFinish`、`OAuthResult` 读 `heya://login?r=`）、`Session`（`String` 不打钥匙）。
- Mac/Windows 节点表默认使用 `cn=https://heya.hiyinni.cn,intl=https://relay.hiyinni.com`。Mac 的 `build-dist.sh` 写入 `dist_build.go`，Windows 的 `build-dist-windows.sh` 通过链接参数写入 `cloudNodes`。打包和运行时都可设置 `HEYA_CLOUD_NODES`，运行时优先，`off` 进入本机模式。两种包也把设置写入随附引擎的 `cloud-nodes.txt`。先连哪个节点看 `AppleLocale` 和时区（中国大陆→cn，其余→intl），连不上换另一个；页面上不让人选地区，也不显示用的是哪个（「不用区分大陆还是海外，直接都列出来」）。登录方式是先回话那个节点的 `methods` 加上它 `via` 转给别的节点的（cn 把 Google 转给 intl），所以哪里都列全。
- 一把钥匙：设备钥匙和配对 heya 的 App 接口钥匙是同一把（合同 §2.1）。已配对就用配对的那把登录；首次引导先登录再配对，`appstate.Deps.GenerateKey` 换成 `cloudKey`，配对时取登录存下的那把。同一把钥匙被移出过账号（409 key-revoked）就换新钥匙重登，并用新钥匙重新配对本机 heya（`rekeyPairing`：先解除配对，再按指纹自动配对）。
- 登录流程：取消、换个邮箱都让正在跑的那次作废（`attempt`），它回来的结果不存、新加的设备顺手移除；`heya://login` 只认本机发起的那次，`?error=` 只认节点会发的 `flow-gone`、`provider`，别的链接不理、不把链接里的字显示出来。
- 存放：钥匙串条目 `cloud`（`keychain.Item`），朋友版放 `~/.config/heya/cloud.json`（`credfile.Blob`，0600、去 ACL，同凭据文件）。
- 本机 heya 入网：`/v1/hosts/enroll` 拿入网码，再跑 `heya app cloud join <码> --trust <本机钥匙公钥> --api <给码的节点>?node=… --api <另一个>?node=…`（`internal/heyacli/cloud.go`），先 `heya app cloud status --json` 看已在哪个账号；别的账号不动，提示先 `leave`。登录了就自己入网（ 起有账号才能用 Heya），失败时账号页「加入账号」重试。
- 开启云账号时须登录：没有账号会话时 `mainView` 和设置窗口的 `settingsView` 都只画 `signInGate`（登录页），首次引导的登录步跳不过去；没登录不弹新设备加入提醒（登录后再弹），也不发系统通知、菜单栏不显示待办数字（`App.signedOut`，每帧更新）。退出登录回到登录页。
- 设备码：这台 Mac 当新设备时 `/v1/auth/device/start`（签 `HostMessage("devicecode","",key,nil)`）拿 8 位码、在给码的节点上每 interval 秒 `poll`；当批准方时 `/v1/auth/device/show` 每个节点都问（码只在发起的节点），显示是哪台再 `approve`，记下它的设备 ID，它的加入提醒直接算留下。
- 新设备加入提醒（老板照 Ikaga 定：手机登录账号就能用，不再在 Mac 上点允许）：每 2 秒（`watchCloud` → `cloudTick`）连着时问 `GET /api/cloud/pending`（404 就一分钟后再问；heya 只列新加入、还没告诉过的），新出现的弹一次「新设备加入了你的账号」；「知道了」、Esc、点外面都算留下，走 `POST /api/cloud/pending` accept=true；「不是我的，移除」走 accept=false（这台 Mac 马上吊销）再 `DELETE /v1/devices/<cloud>` 按云端 ID 移出账号（老配对转来的手机这里的 ID 和云端不同），Mac 没登录账号时说它还在账号里。账号页设备列表写「手机 N 台，Mac N 台」，每台标 iPhone / Android / Mac 上的 Heya / Mac，可改名、移除（设备登录时报 `platform`：iPhone 报 ios、Android 报 android、Mac 报 mac；ios 和 android 都计入手机，heya-relay）。此前是允许新设备、核对 6 位数字。
- 移除：别的设备先问再 `DELETE /v1/devices/<id>`；自己那台就是退出登录（钥匙作废，界面写明）。签名请求回 403/401 说明这台被别处移除了，清掉登录。
- 试用和激活：注册时激活码可选，旧节点要求激活码时用原表单重试。账号页从 `GET /v1/account` 读试用截止时间和联系邮箱。成功刷新时把 `trial.ends_at` 和 `activated` 存进云会话，激活成功时立即写入激活状态。启动读取缓存后立即判断是否到期，离线也生效。没有缓存的会话沿用原登录流程，旧节点缺少试用和激活字段时沿用该账号的缓存，无缓存则按已激活处理。
- 本机试用到期、签名云请求收到 403 `activation-required` 或当前中转收到关闭码 4007 时，主窗口只显示居中的激活页，提供联系管理员和退出登录入口。当前 v1 中转服务不发送 4007。设置只开放账号页，菜单、快捷键、托盘和通知都不能打开功能页。每十分钟的账号复查先于本地连接状态判断，断线或上锁时仍可复查。激活成功后保留会话和配对，刷新账号并重连当前中转。激活接口返回 403 `forbidden` 时立即刷新，云端确认已激活即解锁并重连。
- 「所有用户」用 `GET /v1/admin/accounts` 给设备名单补充试用状态，读取失败时省略状态。两页都显示「试用还剩 N 天/小时」，满 24 小时按天向上取整，其余按小时向上取整。
- 「所有用户」仅在签名读取管理员名单成功且读取时的登录账号与当前登录相同、该行 `can_delete=true` 时提供删除。二次确认默认聚焦取消，确认后用当前会话签名发送 `POST /v1/admin/accounts/{id}/delete`（`{"confirm":true}`）。删号只发给首选节点，超时、5xx 或响应无法读取时提示结果未知并刷新名单。200、404 或 410 后立即从本地名单移除已删账号，跳过后台缓存刷新，旧名单和刷新失败都不会恢复已确认删除的 ID。名单读取失败时清除缓存的删除权限。
- 更新源：`updatesource.New(dir, order...)`，`dist_build.go` 的 `updateMirrors`（`cn=https://cloud.example.com/dl/<和 updateDir 同名的目录>`）按地区排在 `updateDir` 前面；清单仍须写 `updateDir` 下的包名，文件从给清单的那个目录读，读不到换下一个，15 秒没开始回就换。国内那份由 `publish-dist.sh` 同步（：国内机器从海外拉、核对 SHA-256）。

## 朋友版签名

`build-dist.sh` 默认用钥匙串里的 Developer ID Application 证书签名（hardened runtime），dmg 送苹果公证并钉上票据；这样的包接公开更新，有更新私钥时生成发布目录，`publish-dist.sh` 只发公证过的 dmg。临时签名（`HEYA_DIST_SIGN=-`）只用来试：照样接更新（能从它升到 Developer ID 版），凭据存文件，不产出发布目录。

GitHub 手动下载包复用同一打包器，由显式发布模式创建 Release 草稿。签名、公证和校验流程见 [Mac 安装包发布](../../../../docs/release-mac.md)。

## 第一次使用的样子（ 第 5 批）

开源安装包的首屏协议说明 Apache-2.0 许可和官方云中转服务条款，按版本记录用户确认。Mac 打包可从仓库外提供另一个版本的双语协议，首屏与磁盘映像使用同一套文字。

协议（`agreementView`）、登录页（`signInGate`）、锁定（`lockedView`）、配对（`pairingView`）都画成窗口正中一张卡片（`ui_first_card.go`）：`firstCard` 顶上是 Heya 标志，协议和登录页右上带中文 / English；卡片从第一帧起就在它所在那块的正中（设置窗口没登录时在标题栏下面那块，`firstPage` 用上下两个 Spacer 夹一个能缩的滚动区，不靠上一帧的高度），那块放不下卡片时滚动区缩小、能滚到按钮；英文登录卡片最后一行放不下时，「已有账号、加新设备」那几个字换行，链接和按钮保持完整。锁定、配对共用 `statusCard`：图标、一句话、一行说明、一个出口；能自己恢复的（三天没连上、正在连接、正在接入账号）只给一行转圈字，不给按钮。等待一律是 `waitLine`（转圈 + 字）；出错一律是 `ErrorRow`（红底行，第一个「：」或「: 」前不超过 32 个字、当标题；12：30 这种数字夹的冒号跳过、接着找下一个，后面是原话，都能选中复制），引导、登录、配对、锁定接入、连不上后台都用它（细节普查第 2 批起，主窗口和设置里页面级、分区级的出错也都用它，带「重试」的放在行尾，`ErrorRowWith`；字段校验、列表行内的状态还是红字（`fieldError`；同一处既可能是输入不对又可能是请求失败的，用 `problemLine` 分开）；主聊天标题栏里一行的「历史没读到」、附件条、排队条的提示也还是红字，地方太窄），第一次使用几屏的出口按钮在它下面：换一个 Agent 在左、重试在右。登录卡片：邀请码、GitHub / Google、「或者用邮箱」分隔、邮箱框，最后一行左边「用已登录的 Mac 批准」、右边「发验证码」；验证码页最后一行左边换个邮箱和重发倒计时、右边「登录」；批准码放在一个底色框里。引导的步骤条去掉序号，做完的打勾、当前的强调色加粗，中间用「·」隔开。朋友版的配置外壳（下一节）照旧留着左栏和第一条消息的输入框，只换了里面的步骤条、等待和出错行。

## 朋友版先进主窗口

朋友版（`firstrun.Needed`）首次打开不再先挡引导页：`mainView` 在 `setupNeeded`（引导没完，或完了但还没连上过：除 `Connected` 外的状态都算，第一次请求失败进 `Reconnecting` 也还在外壳里，codex-sol 评审）时画 `ui_setup.go` 的配置外壳——左栏 `New task` 加一张配置卡（`setupStatus`：到哪一步、在跑转圈、出错变红），右边新任务页上是「先把 Heya 配好」卡片，里面是原来的引导内容（`guideView`，账号登录、拖进应用程序、选 AI、安装、登录、启动、出错重试都照旧），引导完到连上之间显示等一分钟的说明，配对失败显示原话和「重试」。卡片下的输入框（`composer.held`）能先写第一条但不发；连上后换成三栏，`newDraft` 不变，点 Send 就发，不用重开。「先拖进应用程序」仍挡在选 AI 前：后台的 LaunchAgent 跑 App 里的 Node，App 必须在固定位置。连上过一次后（`setupOver`）本次运行不再回外壳，之后断线、解除配对照老板的构建走三栏和配对页；外壳里解除配对的说明也给「重新连接」。老板的构建没有引导（`a.guide == nil`），不进外壳，行为不变。

引导页认 Claude 登录：`firstrun.signedInHere` 先照旧直接跑 `claude auth status --json`（环境由 `env` 去掉 Heya 自己带来的 `ANTHROPIC_*`/`CLAUDE*` 等）；说没登录时，Claude 再经用户登录 shell（`shellAsk`，`-l -i`，从同样去掉过的环境起，另去掉 Heya 带来的 `ZDOTDIR`，所以只认用户启动文件里设的）跑 `shellTokenScript`：`auth status` 报 `authMethod: oauth_token`（`~/.zshrc` 里 export 了 `claude setup-token` 生成的 `CLAUDE_CODE_OAUTH_TOKEN`），且用它真跑一句 `claude -p`（假令牌 `auth status` 也报已登录，只有这里回 401）成功，才算已登录；先 `cd` 回主目录，进不去就算没登录（不在 Heya 的启动目录里读项目设置）；fd 3 上只出 yes/no，令牌不进页面和日志，限时 60 秒。后台起 Claude 也走同一个登录 shell（`src/agent/hc.ts`），所以不用另存令牌。检查期间持 `tokenMu`，认出过一次就记在 `tokenSeen`，卡片上的「已登录」和点卡片后的 `signIn` 共用，同时触发也只试一次；`Begin` 里 Claude、Codex 两张卡各自检查，Claude 等服务器时不拖 Codex 的标签；登录页轮询仍只用直接检查。Codex 不变。测试：`TestGuideGoesOnWithTheLoginShellsClaudeToken`、`TestSignedInDirectlyDoesNotAskTheShell`、`TestShellTokenAsksTheLoginShell`、`TestShellTokenEnvLeavesOutHeyasZdotdir`、`TestShellTokenAskedOnceWhenChecksOverlap`、`TestCodexCardNotHeldByClaudesCheck`（后三个来自 codex 评审）。

朋友版可选 Antigravity（agy），使用官方脚本安装；用户在终端完成 Google 登录和首次设置，Heya 静默确认登录状态与本机完成标记后启动后台。

## 朋友版国内镜像

`firstrun.install`：官方安装脚本先拿到文件、确认是脚本（`#!` 开头）再跑，拿回网页就算地区不让下（`downloadTrouble` 的 refused）。Claude Code、Codex（`mirrorOf`）的官方安装出现下载类问题（`trouble` 看最后几行，不只看最后一行）时，当次改走 `fromMirror`（`mirror.go`）：读 `Options.Registry`（默认 `https://registry.npmmirror.com`）上的版本信息 → `verify` 核包名、版本下限、npm 发布签名（`npmKeys` 写死，ECDSA P-256）、下载地址同源（跳转只许同协议、同主机或同一主域名下，`sameSite`；跳去别处算核对失败）→ 下载边算 SHA-512 对 integrity → 只解 `root` 下的普通文件和目录 → `Options.Codesign`（默认 `/usr/bin/codesign`）按 `anchor apple generic and identifier … and certificate leaf[subject.OU] = …` 核厂商签名 → 挪到官方安装的位置、从 `~/.local/bin` 链过去。核对失败是 `checkError`：当场停、不重试，临时目录 `~/.local/share/heya/.download-*` 删掉；网络失败时共尝试三轮。herdr-core 没有镜像。离线测试用假镜像（`httptest`，测试自己的签名钥匙换进 `npmKeys`）和假 codesign；`HEYA_MIRROR_IT=1 go test -run TestMirrorIntegration./internal/firstrun/` 连真镜像、真 codesign 装一遍再跑 `--version`（约下 300 MB）。

- 启动读取凭据：只有 `heyaapi.ErrNoCredentials` 自动配对；其他读取错误显示「读不到本机凭据，稍后重试」，不发配对请求、不删除原凭据。
- `internal/appstate/start.go` 放启动时读取凭据和构造客户端；`state.go` 保留状态及配对生命周期。

## 接口大版本

Mac 在加载业务页面前及每次 SSE 连接前检查 `/api/status` 的 `apiMajor`，仅支持第 1 代。缺失或更低版本显示现有的后台升级提示；身份校验及启动错误保持原有语义。更高版本以 `api-incompatible` 拒绝连接。明确不兼容不进入断线静默窗口，拒绝标记仅在当前连接成功重验后解除。


## Windows 交叉编译

在 `apps/desktop` 用 `env -u GOROOT GOOS=windows GOARCH=amd64 go build./...` 和同环境的 `go vet./...` 检查 Windows 分支。交叉编译覆盖 amd64。系统 ACL、计划任务、云登录和首次会话仍需在 Windows 原生环境验收。

## Windows 朋友版安装包

用 `apps/desktop/scripts/build-dist-windows.sh [<ref>]` 从冻结提交构建 Windows x64 安装包。构建需要 Node、Go 和 `brew install makensis`。正式包需设置 `HEYA_WINDOWS_BYTECODE_HOST=<SSH 别名>`，在 Windows x64 上编译并验证随包引擎。使用 `HEYA_WINDOWS_TEST_PACKAGE=1` 从当前工作树构建测试包，可省略构建机并打包 JS。输出在 `apps/desktop/build/windows/`，可用 `HEYA_WINDOWS_DIST_OUT` 指定其他目录。文件名含发行 ID，脚本打印安装 EXE 的 SHA-256。 可通过 `HEYA_WINDOWS_PAYLOAD_OUT` 将安装器中的版本目录导出到新目录或空目录。字节码构建的重建检查、回执校验与时限见 [Windows 构建设计](../../../../docs/design/windows.md#字节码与构建a)。

安装器使用当前用户的 `%LOCALAPPDATA%\Heya`、开始菜单、桌面和 HKCU 卸载项。Host 校验整版文件散列后发布版本目录，再同卷替换 `active.json`。随包引擎和 `Heya.exe` 装在同一版本目录。管理员通过同账号 UAC 登记 S4U，普通用户直接登记本人登录任务。自启失败时桌面入口给出补装提示，`heya doctor` 可检查任务是否已登记。卸载须先退出桌面端，再移除本人的自启任务和程序。默认保留数据、工具和桌面凭据，勾选「同时删除我的数据」会先将 `heya` 和旧 `pal` 数据目录改名，再清理数据并尝试移除空安装目录。目录仍在时卸载日志会记录原因。

### Windows 桌面首次引导

Host 和桌面端用同一套 `active.json` 校验定位内置 Node、bootstrap 和 HEYA_HOME。引导显示工具、后台启动、配对、账号及首轮阶段。后台从固定 Host 启动，按指纹自动配对。配对后自动读取已有账号。试发后最多检查五分钟，持久化的首轮回复确认后自动进入主聊天。登录会话和配对凭据放在 `%LOCALAPPDATA%\Heya\desktop\credentials`，入网码由桌面经 stdin 交给引擎。日志放在 `%LOCALAPPDATA%\Heya\desktop\logs\heya.log`。中英文桌面词条在 Windows 使用平台覆盖。

### Windows 朋友版整版更新

固定 `HeyaHost.exe update` 从独立的 Windows 朋友版 feed 取签名清单。Host 使用编入的 Windows Ed25519 公钥核对签名，下载后核对长度、SHA-256、发行清单和每个文件的散列，再登记 `pending`，随后调用现有空闲重启入口。固定计划任务接回监督器。只有这次试启动报告新代际、hc、daemon 就绪及已配置的 relay 连通后才写入新 `active`。交互桌面和 doctor 根据旧 `active` 选版，直至记录提交。试启动失败后旧版继续启动，原因记在 `%LOCALAPPDATA%\Heya\update.log`。试启动须先关旧桌面。若后台记录桌面仍打开，关闭后再调用 update 请求空闲切换。版本清理保留 active、previous 以及仍有运行映像或受管配置引用的版本目录。更新后的数据和会话绑定兼容性须在 Windows 测试机验证。已有旧固定 Host 的安装通过安装器换到支持此协议的 Host。

Windows 公钥用 `HEYA_WINDOWS_UPDATE_PUBLIC_KEY_FILE` 指定，在 `build-dist-windows.sh` 里通过链接参数写入 `main.windowsUpdatePublicKey`。Windows 私钥沿用 mygo 的 Base64 Ed25519 私钥文件格式与凭据注入流程，使用单独的密钥对。发布机从 `HEYA_WINDOWS_UPDATE_KEY` 读取运行时提供的文件，默认路径为 `~/.config/heya/update-keys/mygo-windows-update.key`，对应公钥是同目录的 `mygo-windows-update.pub`。准备整包用 `publish-dist-windows.sh <已验证字节码版本目录> <新输出目录>`，显式 `--publish` 时才上传整包并在核对服务器散列后提交 feed。

在 Mac 构建时设 `HEYA_WINDOWS_PAYLOAD_OUT` 可导出安装器里的整版目录。省略构建机生成的 JS 测试包可用于独立探针。把 `scripts/windows-bytecode-probe.ts`、`scripts/engine-bytecode.ts`、`scripts/engine-entries.ts` 一起复制到测试机，再用输入版本自带的 `engine\node.exe` 运行探针，传入输入版本目录和新的输出目录。独立探针默认用 `windowsBytecodeProbe:true` 标识实验副本。发布构建传入 `--release`，完整冒烟通过后才写 `bytecode:true`。另一类 x64 CPU 上的缓存兼容性仍需实机复验。

## 本机 Unix 专用口

本机配对串带 `socket` 和 `instance`。经 TCP 连接的旧凭据可从 `GET /api/me` 接收 `localSocket` 和 `localInstance`。在回环 HTTP 原路上收到这两个字段时，先核对套接字父目录为本人所有且权限为 0700，拨号后在已连接的同一个描述符上核对 Unix 对端 UID，再核对父目录的设备号、inode、属主和权限与拨号前一致。之后用无签名的 `GET /api/local/instance` 核对实例号。通过后两个字段一起保存并重建客户端。每条新 Unix 连接都在承载普通请求、上传或 SSE 前完成核对，沿用原 URL、Host 和签名规则。已绑定的套接字不可用或实例不符时，保留绑定并在重连时继续核对。解除配对会清除绑定。选中转、连接非回环地址或运行于 Windows/JS 时沿用这些平台和连接方式原有的传输。新版配对遇到 403 `local-only` 提示从本机 Heya 配对或升级 Heya。

Windows 桌面进程在打开凭据前取得每用户实例锁；快捷方式和安装器重复启动时，已有窗口可接收激活请求。首次引导和主窗口共用这一个进程的连接。SSE 在只收到 hello、还没收到持久事件时也保留服务端水位，短断开按已有退避重连并补收消息回执。

### Windows 退出后重新登录

邮箱验证码、GitHub／Google 及设备码登录都在 Windows 生成新钥匙。保存云会话后，用这把钥匙重新配对，即使旧配对凭据已被清理。后台按本机配对 CLI 给出的指纹确认。Windows 桌面写好本机凭据后才通知 CLI 确认。写入失败时，CLI 收到输入结束并删除这次配对的待确认记录。重新登录同一账号时，名单可能先把这把钥匙注册到本机。配对码认领返回 410 后，桌面只有用该云会话的设备 ID 和钥匙签名访问本机 `/api/me`，且读回同一设备 ID、指纹和有效状态，才接用这条记录。

本机确认连接后自动入网。若后台属于不同账号，Windows 先从新账号取得入网码，再用预期旧设备 ID 和新账号 ID 调用后台入网命令。后台在认领前私密保存本次钥匙，认领成功后保存结果，换号写入失败时重试沿用同一设备。确认新身份时撤销旧名单自动授予的本机访问，保留独立配对。切回原账号时，仍在当前名单里的设备可重新授权，明确吊销继续有效。常驻中转连接按文件变化重连，旧后台设备会尝试从旧名单移除。首次收到新账号名单时，把现有设备记为已知，后续加入继续提示。账号刷新只更新发起请求时的桌面会话。已登录时，若配对被拒绝且无法接用名单记录，桌面在 410 或明确吊销时生成新的本机钥匙，以新的配对邀请和指纹确认重试一次。有效云会话继续用于账号和后台入网，新本机凭据只绑定到当次云设备。桌面日志记录换钥匙、本机确认和后台入网结果。
