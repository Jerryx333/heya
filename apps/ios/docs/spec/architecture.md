# 结构、约定与验收

## heya 规格

一页看懂 heya 是什么、代码在哪、哪些事已经定了、怎么验收。决策和来由以仓库根目录 `docs/design.md`「自研 App 前端」「heya 首页」两章为准，接口以 `docs/app-api.md` 为准，本文件只做索引和摘要；不一致时以那两份为准，并顺手报告。改了架构、模块划分或约定，要同步更新本文件。

服务端和 heya 本体见仓库根目录 `docs/spec.md`。

## 是什么

- 原生 iOS 前端显示名为 Heya。助手和 Mac 上的后台都叫 Heya，连接类提示不点名（「连接超时了」「连不上你的 Mac」），回报的按钮叫「交给 Heya」，时间线和搜索结果里助手那方写 Heya。后台发来的文字原样显示。Bundle ID、`PRODUCT_NAME`（Heya）、`heya://` 链接和 `heyaapp:1:` 配对串使用新名称，客户端与后台须同步升级。旧版配对身份能否沿用取决于原安装使用的 Bundle ID 和钥匙串访问组。
- 界面有中文和英文两种（取代「界面文字尽量全英文」）：设置 → 语言里选跟随系统、简体中文或 English，立即生效；选了哪种，按钮、标题、提示、报错就全是哪种，AI 的回复、任务标题和老板写的内容不翻。本文件下面引用的界面原文（Needs you、Close、Running 这类）是迁移前的写法，以 `Core/L10n/Texts/` 里的词条为准。做法见 `docs/design/i18n.md` 和 `AGENTS.md`「界面文字」。
- 和 Discord 是同一个 heya、同一段聊天。首版范围：聊天（图片双向）、审批 / 提问 / 计划确认卡片、命令按钮、实时进度、任务列表与详情（发话、停止、关闭）、只读终端画面、记忆卡片、座位、分享扩展。

## 模块与入口

| 位置 | 作用 |
| --- | --- |
| `project.yml` | xcodegen 工程定义：目标 `Heya`（App）、`HeyaShare`（分享扩展）、`HeyaWidget`（桌面小组件）、`HeyaTests`；`.xcodeproj` 由它生成，不提交 |
| `App/HeyaApp.swift` | App 入口和根视图 |
| `App/Views/` | SwiftUI 页面：`HomeView`、`HighlightsView`（要事）、`ChatView`（完整记录）、`TasksView`、`PendingViews`、`SeatsView`、`MemoryView`、`TerminalView`、`SettingsView` 等；`Theme.swift`、`Typography.swift` 放色板、按钮样式和字体 |
| `Core/API/` | `APIClient` 和各期接口模型 |
| `Core/Crypto/` | 设备密钥、请求签名、指纹 |
| `Core/Cloud/` | Heya 账号：`CloudClient`（云 API、heya-cloud-v1 签名、两节点轮换；`Core/Cloud/CloudDeviceCode.swift` 是设备码登录）、`CloudNodes` / `NodeOrder`（内置 cn、intl，按地区和最近答话排序，HTTP 和中转共用）、`CloudStore`（钥匙串项 `cloud-session`、`cloud-hosts`、`cloud-pending-key`，和配对的项不相交）；流程在 `Core/Session/CloudModel.swift`，v2 拨号在 `Core/Relay/RelayDialer.swift`，见 `docs/cloud.md` |
| `Core/SSE/` | SSE 解析、实时连接、终端画面、任务的实时终端（`LiveTerminalModel`） |
| `Core/Chat/` | 聊天、卡片、待办、进度、任务面板、首页、要事（`HighlightsModel`）、座位、发送队列、输入框草稿（`Drafts`）、任务页本机记录（`TaskRecords`）的状态逻辑 |
| `Core/Session/AppModel.swift` | 全局会话状态 |
| `Core/Storage/` | 钥匙串（`SecretStore`、`KeychainStore`） |
| `Core/Relay/` | 经 Heya 中转连 heya（协议见 heya-relay `docs/protocol.md`）：`RelayCrypto`（X25519 握手、HKDF、AES-GCM 计数 nonce，按共享测试向量逐字节核对）、`RelayConnection`（一条 WebSocket 会话：hello、握手、多路复用流、25 秒 ping）和 `RelayTransport`（懒连接，会话断了下一个请求重连一次，冷备 Mac 接管照样连上）、`RelayURLProtocol`（把经它的 URLSession 的请求转成隧道帧，响应体逐块交回，SSE 能流式到达）、`RelayDialer`（`V2Dialer`：节点 challenge、设备钥匙签名、两节点轮换）、`RelaySocket`（`URLSessionWebSocketTask`，测试换成假中转）、`RelayTrace`（手机端连接耗时记录） |
| `Core/Media/` | 图片压缩、附件缓存 |
| `Core/Share/`、`Share/` | 分享扩展：从系统分享面板把图片、网页、文字直接签名发给你的 Mac；和小组件一样经 `Core/Cloud/MacLink.swift` 连 Mac（：登录了 Heya 账号就经中转连 App 上次用的那台，钉住的主机钥匙由 App 记下；没登录就报 `MacLink.Missing.signedOut`，提示先登录 Heya 账号，没有别的路） |
| `Core/Widget/`、`Widget/` | 桌面小组件：小、中、大三种尺寸，显示等你处理、新回报、在跑的任务数，下面放得下几条就列几条，点一行经 `heya://task/<id>` 打开任务页；经 `MacLink` 读 `/api/pending`、`/api/tasks`，约 15 分钟刷新一次，App 退到后台时也让它刷新；连不上时显示上次的结果并标出 |
| `Core/Features/` | 功能模块的约定：`FeatureContext`（功能唯一能用的口子：经 heya 转发 GET/POST 到它自己的本机服务，签名、中转照旧）、`AppsModel`（读 `GET /api/plugins`） |
| `App/Features/FeatureRegistry.swift` | 编进 App 的功能（`HeyaFeature`：名字、标题、图标、页面）；外壳只在这里点名功能 |
| `Features/<Name>/` | 一个功能的模型和页面。`Features/English/`：English 打字练习（`EnglishTyping` 数据和一组的题目序列、`EnglishSlots` 每词一格的输入和判定、`EnglishModel` 入口卡、一组、完成页的流程、`EnglishView` 练习页、`EnglishPages` 入口卡、完成页、设置、`EnglishKeyboard` 页面自带的键盘和工具栏、`EnglishKeys` 外接键盘和快捷键、`EnglishVoice` 经 heya 取 Mac 做的 Ava 朗读、`EnglishSound` 按键音和连击音（`Sounds/` 是 example.invalid 的音效）、`EnglishEffects` 彩纸、轻晃、连击、均衡换行、`EnglishSettings` 本机设置） |
| `App/Views/FeatureTab.swift`、`Core/Chat/FeatureWatch.swift` | 功能独占一格底栏时的外壳：页面上方「等你定」那行、练习中的小点、离开时的 6 秒提示；`FeatureTabsModel`（`HeyaApp.swift`）建一次功能的 context、收页面的开始/完成/回到入口，练习时收起底栏 |
| `Tests/` | XCTest，网络用 `URLProtocol` 打桩 |
| `Config/Base.xcconfig`、`Config/Local.xcconfig.example` | 公共构建设置；私人值的占位模板 |
| `scripts/autoresign.sh`、`scripts/install-autoresign.sh` | 7 天描述文件到期前自动重签重装，LaunchAgent 每 30 分钟跑一次，上线时 `bin/deploy-host` 把它换成线上目录 heya-live 的脚本、构建 heya-ios-main；每台手机的结果写进状态目录供 `heya deploy status` 显示（[部署文档](../../../../docs/deploy.md#手机补装)）；配置读仓库外的 `~/.config/heya/ios.env` |

`Core/` 不含界面代码；`App/` 只放界面。

- 功能地图：`docs/feature-map.md` 按功能列入口、代码、读屏名、演示页和测试，给 AI 认截图、复现问题用；改界面同一提交里改它，`scripts/feature-map.ts` 在 `npm run typecheck` 里查。

## 已定的约定

- Heya 界面称呼：干活的座位/助手在中文叫「Agent」，英文句中 agent / agents、句首 Agent；泛指人工智能技术、账号或额度时仍用 AI，协议正文保留。叫法以根目录 `docs/design/i18n.md` 第 10 节为准。

- SwiftUI，最低 iOS 17；不加第三方依赖，也不加 Swift Package。
- 改协议先改 `docs/app-api.md`，服务端（`src/channels/app/`）和 App 一起改，不能只改一边。
- 私人值（Team ID、设备 UDID、Bundle ID 前缀、入口主机名）只放在被忽略的 `Config/Local.xcconfig` 和仓库外的 `~/.config/heya/ios.env`；仓库里只有带占位符的 example。提交前 `git diff --cached` 自查。
- 视觉：配色和 Mac 同一套五个主题（Warm 默认、Indigo、Mist、Slate、Mono，`HeyaTheme`），浅色和夜间跟随系统，Settings 里可选主题和外观；Warm 浅色的次要文字、状态色和陶土色文字比 Mac 再深一点，手机上到 4.5:1。圆角收小（，同 Mac）：卡片、框、整行宽的按钮 8 点，里面的小按钮、格子、图标方块 6 点，标签 5 点，圆点和圆键照旧（`Metrics.boxRadius` / `controlRadius`）；底部面板贴着屏幕底边、只圆顶上两角 12 点（`panelRadius`）：系统给面板四个角同一个圆角，所以面板本身不要圆角，底色顶上画圆（`panelGround`）；自己画满底色的整屏面板（主聊天座位、搜索、改报告）照旧用系统的角，真机上底角藏在屏幕的圆角里。系统画的半屏面板、分组列表、导航栏按钮用 iOS 26 之前的样式（Info.plist `UIDesignRequiresCompatibility`，iOS 26 的面板浮在底边上方、四角都圆，改不了），只有两处照 iOS 26 留着：返回键只画墨色箭头、不写「返回」（推进去的页面都带 `pushedPage`，新加的页面也要带），英文的列表小标题照写的大小写、不转大写（`.textCase(nil)`，新加的英文小标题也要带）；苹果在 26 之后的 SDK 去掉这个开关，换那版 Xcode 编译时面板和分组列表要自己画。此前：照 `docs/design.md`「视觉」和 `docs/app-design/` 的「B 温暖」稿：米色底、细线、卡片圆角 14pt，浅色和夜间跟随系统；陶土色只用在主要按钮、发送键、选中的标签和角标；状态点「等你」琥珀色，在线和干活中暖棕，没做成暗红；不要绿色按钮、彩色侧条、粉色按钮、吉祥物、光晕。
- 老板有干眼症，看得清优先：文字用跟随系统字号的 `.geist()` / `.geistMono()`；正文对比度到 4.5:1；点击范围至少 44×44pt；图标用 SF Symbols；按钮复用 `Theme.swift` 的样式；加载、空、出错、禁用、提交中状态要齐。完整自查清单见 `apps/ios/AGENTS.md`。
- 给老板看的文字用「对老板的概念」一节的用词（heya、任务、等你处理、记忆、你的 Mac）。

## 验收

```sh
cd apps/ios && xcodegen generate
xcodebuild test -scheme Heya -destination 'platform=iOS Simulator,name=HeyaAppTest'
```

- 模拟器自己建（`xcrun simctl create HeyaAppTest <机型> <运行时>`），不用别的项目的模拟器。单元测试全部离线，不连真服务。
- 改界面后：模拟器字号调到辅助功能第二档看一遍不截断；浅色、夜间、增强对比度各截一张图对照。要看真实画面就配开发服务器 `scripts/app-dev-server.ts`（仓库根目录，无 daemon、无模型，假 agent 回话）。
- 改了服务端接口时，根目录的 `npm run typecheck` 和 `npm test` 也要过。

## 文档索引

- `docs/design.md`「自研 App 前端」「heya 首页」：已定决策。
- `docs/app-api.md`：接口合同。
- `docs/app-design/`：可交互设计稿（`prototype.html`）。
- `docs/deploy.md`「App 入口」：隧道、Access、Bark 配置和上线验证。
- `apps/ios/AGENTS.md`：执行方须知和改界面自查清单。
- `apps/ios/docs/interaction.md`：交互说明（键盘、列表分组排序、标题、会话页滚动与搜索、新建任务、状态词、复制重发停止），DSH 等其他 App 照它做；改了交互同步改它。
