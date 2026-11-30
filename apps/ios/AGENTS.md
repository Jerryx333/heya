# heya iOS App：给执行方的须知

先读仓库根目录的 `AGENTS.md` 和 `docs/design.md`「自研 App 前端」一章，它们是已定决策；接口以 `docs/app-api.md` 为准。与之冲突的改动先停下汇报，不要自行改设计或协议。

动手前先读总纲 `apps/ios/docs/spec.md`，再按索引读相关分册。改交互再读 `apps/ios/docs/interaction.md` 并同步更新它。改了架构、模块划分或约定，同一提交更新对应分册。

## 功能地图与先复现

按「功能 → 文件 → 测试 → 怎么点到」查页面、离线演示和 SimRun 入口，见 `docs/feature-map.md`；改了界面同一提交里改它（根目录 `npm run typecheck` 会查；提交改了界面.swift 没改地图会被挡下，确实不用改就在提交说明里写「地图不用改：<为什么>」）。老板报 Heya 问题先按根目录 `skills/heya-repro/SKILL.md` 复现。

## 工程

- SwiftUI，最低 iOS 17。不加第三方依赖，Swift Package 也不加。
- 工程由 xcodegen 生成：`cd apps/ios && xcodegen generate`。`.xcodeproj` 不提交。
- 目录：`Core/` 放签名、配对串、API、SSE、聊天状态，不含界面代码；`App/` 放 SwiftUI 页面；`Tests/` 放 XCTest；`scripts/` 放重签脚本。
- 功能模块：和 heya 本身无关的功能放 `Features/<Name>/`，只能用 `FeatureContext`、主题和字体；外壳只在 `App/Features/FeatureRegistry.swift` 点名功能。边界由根目录 `npm run typecheck` 里的 `scripts/feature-boundary.ts` 检查，见 `docs/design/app.md`「功能模块」。
- 测试：`xcodebuild test -scheme Heya -destination 'platform=iOS Simulator,name=HeyaAppTest'`。模拟器自己建（`xcrun simctl create HeyaAppTest <机型> <运行时>`），不要用别的项目的模拟器。网络用 `URLProtocol` 打桩，单元测试不连真服务。

## 私人值

- Team ID、设备 UDID、Bundle ID 前缀、入口主机名都是私人值，只放在被忽略的 `Config/Local.xcconfig` 和仓库外的 `~/.config/heya/ios.env`。仓库里只有 `Local.xcconfig.example`、`ios.env.example` 里的占位符。
- 提交前用 `git diff --cached` 自查，不能带出这些值。

## 协议和安全

- 改协议要先改 `docs/app-api.md`，服务端和 App 一起改，不能只改一边。
- 设备密钥：真机用 Secure Enclave（CryptoKit 的 `SecureEnclave.P256.Signing.PrivateKey`），模拟器用软件密钥并存进钥匙串。私钥、签名、nonce、配对码不进日志，也不显示在界面上。
- 不认识的事件类型和字段要忽略，不能崩。

## 界面文字（ 多语言）

Heya 有中文和英文两种界面，设计见 `docs/design/i18n.md`。

- 界面上的字不直接写在视图或 `Core/` 的函数里：到 `Core/L10n/Texts/` 里对应分组的文件，协议加一条、中文和英文两个实现各加一条（少写一个编不过），代码里写 `L.<分组>.<名字>`。带参数的写成 `static func`，整句出，不拼半句。新分组是 `Texts/` 里一个新文件加 `L.swift` 里一行。
- 功能模块（`Features/<Name>/`）的文字放自己目录的 `L10n/` 里（同样协议加两个实现），只从 Core 拿 `Language`。
- 当前语言只有一个来源 `LanguageStore.shared`，`L` 读它；视图里经 `L` 取字，语言一换自动重画。日期和数字用 `L.locale`，不写死 `zh_CN`。
- 根目录 `npm run typecheck` 的 `scripts/ui-text.ts` 会挡下新写死的界面文字；存量记在 `scripts/ui-text-baseline.json`，只许变少，迁完一个文件跑 `node scripts/ui-text.ts --update`。确实是内容（演示数据、协议里的词）就在行尾写 `// l10n:content <原因>`。
- 测试进程固定说中文（现有断言都是中文）；测英文用 `L.with(.en) { … }`。
- 判断不比显示出来的词（比状态代码）；不把说出来的句子存进模型或缓存留着以后显示。
- 改的过程中用 `scripts/typecheck.sh` 快速查能不能编（约一分钟，不开模拟器）；合入前照旧跑 `xcodebuild test`。

## 视觉

-  起照 Mac App：五个主题（`HeyaTheme`，Warm 默认），浅色和夜间跟随系统，版式照 `docs/app-design/phone.html`；「heya 暗色改版」和下面「靛蓝」的说法只作历史记录，陶土色（或所选主题的强调色）只用在主要按钮、发送键、选中的标签和角标。
- 老板的口味：克制；不要绿色按钮、卡片彩色侧条、粉色按钮、吉祥物、暖色系（暖棕、陶土红、米色）、大面积高饱和色、光晕。状态靠形状加文字，不只靠颜色。

### 改界面前后自查（2026-10-26 确定，摘自 impeccable 的 iOS 规则，已去掉和上面口味冲突的条目）

老板有干眼症：看得清优先于好看，颜色和光晕越少越好。

1. 字号：用 `.geist()` / `.geistMono()`，它们跟随系统字体大小；不写 `.system(size:)` 给文字，不用 `Font(UIFont)`。改完在模拟器里把字号调到辅助功能第二档（`xcrun simctl ui <UDID> content_size accessibility-medium`）看一遍，不能截断关键文字或挤出屏幕。
2. 对比度：文字只用 `Palette.ink`、`ink2`、`inkStrong`、`danger`（和靛蓝按钮字）；`ink3` 只给禁用、拖动条等非文字。新加颜色时，正文对底色、列表底、下沉色都要到 4.5:1，图形（状态形状、图标）到 3:1。
3. 点击范围：可点的东西至少 44×44pt；外观要更小时用 `hitArea(width:height:)` 扩大点击范围，不改布局。
4. 靛蓝只用在主要按钮、发送键、选中的标签、角标和「干活中 / 等你」的形状；不加光晕、外发光、彩色阴影。
5. 图标用 SF Symbols，不用 ✓ ✕ ■ ▾ 这类字符；装饰性图标 `accessibilityHidden(true)`。
6. 优先用系统组件：sheet、confirmationDialog、List、Toggle、PhotosPicker。自己画的弹层要补读屏的关闭手势（`accessibilityAction(.escape)`）。
7. 按钮复用 `Theme.swift` 里的 `PrimaryButtonStyle`、`OutlineButtonStyle`、`CardButtonStyle`，输入框用聊天和任务详情共用的同一个输入组件（左边加图、细边框、圆角 12、靛蓝圆形发送键）；同一种东西在不同页面长得一样。
8. 状态要齐：加载中（转圈，不闪烁）、空、出错（说清原因和怎么办）、禁用（看得出不能点）、提交中（哪个按钮在转）。删除这类不可撤销的操作先确认。
9. 动效照 `docs/design.md`「视觉」：短、轻，只给新出现的东西；每处都判断「减少动态效果」。
10. 默认、增强对比度、辅助功能字号（`xcrun simctl ui <UDID> increase_contrast enabled`）各截一张图对照。要看真实画面就配开发服务器 `scripts/app-dev-server.ts`；它目前只打二维码、不打配对串，模拟器扫不了码，配对要另想办法（待改）。

不照搬的 impeccable 条目：界面换成系统字体（确定了 Geist）、改用系统语义色（确定了暗色 A 色板）、加更多颜色或给外框上色（违背克制配色）、顶层页面用大标题。

## 范围

每单只做派单写明的任务，验收命令以派单为准，不得放宽测试。发现设计问题或范围外问题，写进汇报，不要顺手修。
