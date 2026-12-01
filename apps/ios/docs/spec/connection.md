# 连接与安全

接口版本不兼容期间，iPhone 主聊天发件箱里的待发消息显示「等 Mac 升级后发送」或「等手机上的 Heya 升级后发送」。普通网络等待仍显示「发送中…」。通过重新核对并收到 hello 后按原流程补发。

- 设备（`DeviceSettingsView`）：Heya 账号、我的设备和管理入口（`CloudAccountView`）、当前主机、连接状态。列表合同没有 platform 字段；host 用电脑，client 名字含 iPhone/iPad 时用对应图标，否则电脑，管理页一致。主机切换仍写「在 Mac 上切换」，无新接口；本机权限、小浣熊账号池不搬。

：任务待办、回报、卡片与 Claude 或本机脚本告警在 Heya 内显示，手机不收这些推送。

## 连接与安全

- 云账号默认节点在 `Config/Base.xcconfig`，经 `App/Info.plist` 的 `HeyaCloudNodes` 传给客户端。中国大陆为 `https://heya.hiyinni.cn`，海外为 `https://relay.hiyinni.com`。在 `Config/Local.xcconfig` 中可覆写 `HEYA_CLOUD_NODES`（URL 内写 `https:/$()/`），设为 `off` 后云账号节点为空。

- Android 设备：账号页批准新设备时，`DeviceCodeAsking.kindWord` 将 `platform=android` 显示为 Android；中英文经 `L.cloud.androidKind`，不改设备列表合同和登录请求。

- App 只经 HTTP 和 daemon 通信，不碰 `src/`。daemon 只听 `127.0.0.1`，公网入口是 Cloudflare Tunnel，前面加 Cloudflare Access，再加设备签名。
- 每台设备一把 P-256 私钥：真机放 Secure Enclave，模拟器用软件密钥存钥匙串。每个请求（含 SSE 的 GET）带设备 ID、时间戳、nonce、签名，格式见 `docs/app-api.md`「签名」。
- 老配对（Mac 终端 `heya app pair` 出码、App 扫码、终端确认）2026-11-10 从 App 里删掉：配对页、扫码、配对串、入口令牌（Cloudflare Access）、原路 / 中转切换、This iPhone 页都没有了；以前配对过的手机打开就是登录页；老配对留下的钥匙串项后来也不再清理。老板 Mac 上 5 台老配对的手机 2026-11-10 已吊销。v1 中转（配对串里的中转令牌，`RelayConfig`、`V1Dialer`）随后也删了，传输层的测试改走 `V2Dialer`。
- 实时：SSE（`GET /api/events`），断线带 `Last-Event-ID` 续传；进度和终端画面只推不存。手机断线时写的消息本机排队，连上后按客户端 ID 补发。
- 免费 Apple ID 自签，没有推送能力；定时摘要等已有的独立提醒由 daemon 经 NotifyHub 发送，带 `heya://` 链接的提醒可点开直达。
- 中转：`APIClient` 的两个 URLSession 只挂 `RelayURLProtocol`，地址是给中转认的假地址，路径、签名照旧。App 在后台待满 15 秒再回前台时，中转会话当作已断，下一个请求重连。heya 重启：会话断开时还没收到回应的 GET，`APIClient` 重新签名（新时间戳和 nonce，heya 不收同一个 nonce 两次）在新会话上再发一次，别的方法不重发；第一轮拨号里某个节点回 `host-offline` 时，那个节点自己每 0.25 秒再问一次，最多 6 秒（不超过这一轮的等待），先等到 heya 回来的节点接住会话，不再等慢节点回话后退避。连接耗时记录：`RelayTrace` 把拨号（每个节点用时、谁赢）、会话关闭（原因、存活多久、静默多久）、慢于 400 毫秒或要等连接的请求（等流、等首包、总时长、字节数）、事件流的首包、回前台（离开多久、是否作废会话）、任务页第一次读详情、启动时定位服务用时写进 `Library/Caches/relay-trace.log`（约 256 KiB 封顶，满了留后一半），用 `xcrun devicectl device copy from --domain-type appDataContainer` 取；只记时间、节点、原因和路径模板（只留接口的固定字眼，数字换 `:n`，其余段换 `:x`，去掉查询串），不记密钥、正文和请求头。
- 云账号（产品逻辑见根目录 `docs/design/app.md`「Heya 账号的产品逻辑」）：手机登录 Heya 账号（邮箱验证码、GitHub、Google、已登录的 Mac 批准），经 heya-relay 的 `/v2/client` 自动连账号里开着的 Mac；登录就能用（老板照 Ikaga 定：不核对数字、不在 Mac 上点允许，Mac 上的 Heya 事后提醒新设备加入、可移除），第一次连某台 Mac 记下账号给的主机公钥，之后变了不连。有账号才能用：没登录打开就是登录页，以前配对过的手机也一样。连上后首页写「Online · <账号里 Mac 的名字>」（`ChatModel.macName`），也在这时学地点（原来只在老配对的路上学；十分钟内只问一次，按 Mac 分开记，换了 Mac 就问新那台，前一台迟到的回答丢掉）。登录页多「用已登录的 Mac 批准」（`/v1/auth/device/start` 拿 8 位码，在给码的节点每 interval 秒 `poll`，10 分钟过期，`取消` 停）。账号页也能批准别的新设备（和 Mac 的设置 → Heya 账号 → 批准新设备一样）：输入码，`/v1/auth/device/show` 逐个节点查是哪台，老板点批准才 `/v1/auth/device/approve`（只在查到的那个节点，只用查看时那个码），回来的设备和查到的不一样就不认。设计骨架见 `docs/cloud.md`（其中核对数字、和老配对并存的部分已作废）。
- 登录方式和合并（见根目录 `docs/design/app.md`「同一个人不同登录方式进同一个账号」）：账号页（`CloudAccountView`）多「登录方式」一段，列 `/v1/account` 的 `logins`，可「添加 GitHub」「添加 Google」（系统登录面板，`/v1/identities/oauth/...`，只在 intl）、「添加邮箱」（验证码，`/v1/identities/code/...`）。登录或添加时证明的东西是另一个账号的，根视图弹「合并成一个账号？」（`CloudMergeAlert`），点「合并」才 `POST /v1/account/merge`（只发给给出提议的节点），会话里的账号换成合并后的；「不合并」什么都不动。提议带 `codeTo`（只有 GitHub 担保的邮箱带来的）时，第一次「合并」只让服务器往那个邮箱发码（回 202），再弹一个输入验证码的框，「确认合并」带上码才合并，可「重发验证码」。GitHub 的邮箱没人用时登录或添加回 `suggestEmail`，账号页提示「添加这个邮箱」，走邮箱验证码（`addSuggestedEmail`）。老节点邮箱绑定完成回 204 当作已添加。逻辑在 `CloudModel` 的 `linkEmail`、`finishLinkEmail`、`linkOAuth`、`answerMerge`，接口在 `Core/Cloud/CloudLink.swift`。
- 私钥、签名、nonce、邮箱验证码、设备码（`deviceCode`，只有轮询用）不进日志、不上界面；给人在另一台设备上输入的 8 位码（`userCode`）要显示。不认识的事件类型和字段要忽略，不能崩。
- 不用 Face ID：批准审批、改删记忆卡片点一下就生效，和 Discord 一样。

## 接口大版本

iOS 支持 `APIClient.apiMajor = 1`。这是 HTTP 接口代数。首次业务请求和每次 `GET /api/events` 连接（含重连）前，用签名请求 `GET /api/status` 核对。

- 404、缺字段、null、低于 1 都归为 `backendTooOld`。字符串、小数、其他非整数值及无法解析的 JSON 在 iOS 也归为 `backendTooOld`，Mac 对这类格式错误报告坏响应。
- 高于 1 归为 `appTooOld`。首页「需要升级」分别提示升级 Mac 上的 Heya 或这台 iPhone 上的 Heya App。
- `APIClient` 在 HTTP 和流式请求共用的检查中挡住业务请求，返回 `APIError.incompatible`。状态接口仍可读取，未发消息和附件继续排队。
- 断网、超时和 5xx 保留已有判断，鉴权、启动、账号锁定沿用原有错误。升级提示在重连等待和后台期间保留。自动重连、回前台或首页下拉可重新核对，当前 Mac 确认兼容后恢复业务。切换 Mac 建立独立的检查状态，取消旧连接的核对并丢弃迟到结果。

离线 XCTest 见 `APIVersionTests` 中的 `testMissingNullLowAndMalformedVersionsRequireMacUpgrade`、`testMissingEndpointAndNewerVersionBlockBusinessRequests`、`testEachEventConnectionRechecksAndUpgradeRestoresBusinessRequests`、`testTemporaryAndAuthenticationErrorsPreserveTheirMeaningAndVerdict`、`testIncompatibleStateStaysVisibleUntilForegroundRecheckSucceeds`、`testQueuedMessageIsSentOnlyAfterForegroundRecheck`，以及 `CloudTests.testChoosingAnotherMacDiscardsLateVersionCheck`。
