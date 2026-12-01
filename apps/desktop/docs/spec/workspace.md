# 主窗口与公共界面

## 屏幕顶部任务进度岛

- 老板纠正了样稿 C「刘海黑岛」的摆放位置。岛在 Mac 屏幕最上沿，Heya 主窗口恢复系统标题栏。独立面板优先选内建屏，其次选主屏，贴顶居中并随显示器配置变化重新定位。收起和悬停时高度等于菜单栏高度（取不到时用 32 点），用约 200 点的中央留空避开摄像头刘海。任务编号或件数居左，进度环和未读红点居右。浅深色共用深底和浅字，进度沿用主题强调色。
- 收起 408 点宽，悬停 520 点并在左翼显示当前动作，点开后 560 点宽、向下按任务内容展开，过高时滚动。原生窗口随岛的实际尺寸变化，系统设了减少动态效果便直接切换。面板以不抢焦点的方式显示，手动展开时可接收 Esc。失去键盘焦点时收起。
- 确定：侧栏「需要你」的待批卡片、等你的会话和要你定的任务常驻在岛上，处理完才消失。收起时左翼显示黄点和等你的件数，右翼最多显示三个在跑任务的进度环，未读红点保留。展开后按「需要你」、刚做完、在跑的顺序列出，任务去重，步骤条只放在首个任务下面。点任务行进任务详情，点卡片标题或会话行跳到对应侧栏项。审批卡在岛上展示内容和有效期，可直接批准或按任务页的理由确认流程拒绝，提交期间禁用按钮。等你定的空闲任务有建议时，可直接在岛上按建议发送一次，面板保持展开。「知道了」清除做完的提醒。
- 新增待办和任务完成只更新岛上的提示，面板只在点击后展开。刚做完的提醒最多保留 10 分钟，打开任务或点「知道了」可清除。Esc 或失焦收起。面板总高度最多为屏幕的一半，列表在上下等距留白之间滚动，内容裁在黑色圆角面板内。无任务和待办时隐藏。设置 → 通用可关闭「在屏幕顶部显示任务进度岛」，默认开启，开关只保存在这台 Mac。
- 岛使用透明无边框的非激活面板，关闭系统窗口阴影，上沿平直贴顶，只由岛自身绘制下面两个圆角。

## 今天总览

- 「今天 / Today」是要事页头的第二段（⌘2， 第 1 批「主窗口骨架」：左栏只一行「要事」，页头分 要处理 ⌘1 · 今天 ⌘2 · 成果；成果收原 Review 组的成果、调研、GitHub 精选和项目（工作记录搜索并进 ⌘K 的「工作记录」开关，见「Heya Mac 搜索」），待办进要处理，工具箱在设置 · 体检和反馈）。页面通过签名 `GET /app/today` 读取本实例数据，沿用 `docs/app-api.md` 的毫秒、四分位和其他分组口径，不自行重新归并家名。
- `internal/pages/today/state.go` 在可见时每 60 秒读取；窗口激活立即重读，隐藏、最小化、离页或进入配对/登录页取消读取。取消上下文和请求代号共同丢弃迟到回包，失败保留旧图并显示重试。
- `internal/pages/today/page.go` 显示日期、更新时间、三张汇总卡、结果补充小字和右侧排行；`complete=false` 显示「部分数据没读到」。所有文案和整数时长使用中英文词条。Agent 家数只能取合并后的 `agents` 长度：接口未给合并前家数。
- `internal/pages/today/clock.go` 用 Painter 的 Path 画 96 格圆弧，0 点朝上、Heya 最外圈，其余按时长递减；审批斜纹、现在虚线、四分位五色、最忙时段。格子用极坐标命中，Tab 可逐格聚焦并显示与悬停相同的提示。圈名字号 11 点，比 C1 原稿大一号。非零格为空时全灰、显示空文案并隐藏图例。
- `TestTodayShots` 用 C1 当天数据生成 1440×1000 亮色图，短时家按接口并入「其他」。网页演示没有用量账本，`internal/demo/today.go` 返回合法空日。

## Heya 界面叫法

- Claude 官方接口任务没有终端；任务页按 `kind=native-api` 隐藏「打开终端」，其他任务沿用设置。

- 干活的座位/助手在中文叫「Agent」，英文句中 agent / agents、句首 Agent；设置侧栏中文 Agent、英文 Agents，走词条。人工智能技术、账号/额度和版本化协议中的 AI 保留，见根目录 `docs/design/i18n.md` 第 10 节。

## 座位头像

- Seats 的开关列表和模型列表都显示图形头像，不再用名字首字。标签里有「浣熊」的座位用浣熊脸，Claude/Codex 沿用会话标记，其他座位有对应图形，未知座位用机器人兜底；停用时头像一并淡化。
- 老板配置里的浣熊座位（example-mac-a 上叫 `xhz`）是纯文本派单座位，经本机账号池调用，不支持 Main chat、任务主导、自动读写仓库。账号 `private` 不再拦派单；服务端仍按 `private: false` 在任务文本里扫密钥。

## Heya Mac Needs you

- Needs you 在 New task、要事下方，是列表滚动区里的第一组，和下面各组一起滚（ 起不再单独钉住）；无项时隐藏（ 起侧栏的 Main chat 换成「要事」，见「Heya Mac 要事页」）。
  顺序为未作答的开放卡片（原顺序）、waiting 会话（原顺序）、要用户确认的任务：回报要你定、
  等你（队列被扣住，没有卡片也算，同 iPhone）、还开着但出错的（同 Tasks，最后动静新的在前，见下；
  已有卡片的任务不再列回报行）。陶土件数和托盘数字只数要你回的（`askOrder`），为零时不画；
  要你回的和新回报都为零时整组隐藏（「需要我的太多了 有压力了」，，同 iPhone 的角标）。
  PendingCount 保留原有含义，通知不变。
- 新回报（ 第 1 批起）是 Needs you 组里排在要你回的后面的行，组的件数只数要你回的，新回报不计，另以灰色小字显示新回报条数，托盘数字仍不计。左栏各任务组可折叠（需要你、进行中默认展开，其余默认折起，存 `nav-folds.json`）；选中的行在折起的组里时，那一组临时展开、不存。
  ⌘J 和 ↑↓ 先走 Needs you 里要你回的，再走其中的新回报，跳过折起的组；回报保留位置、不在 Tasks 重复的规则不变。
  2026-11-10  已删除任务待看层，做完直接进 Done。
- 回报行沿用任务状态方块、标题、时间，主色描边标签 New report（错误为 Error），
  后接非空目录的 basename。Tasks 中 Idle · New 同样改为 New report，目录排序不变。
- 跑在另一台 Mac 上的任务（`machine`）在状态标签后写「on <机器>」，任务详情输入框的目录旁也有一个「on <机器>」小标签；本机的不写。
  有回报行的任务不再在 Tasks / Closed 重复列出（「这种是重复了吧」），离开 Needs you 后回到原处；Tasks 的件数也不算它们，全在 Needs you 时写 No other tasks。有卡片在等的任务仍在 Tasks 出现，焦点和 ↑↓ 位置只归 Needs you；选中时两行都上主色底（浅色 16%、夜间 22%，`navChosen`）。
  打开回报后即使已读仍保留原位置（看过不改时间），切换选中项后离开。保留期间老板回复、
  任务又跑起来（working）时，这一行照实显示：普通边框方块转圈、标签 Running，
  不再是主色方块 + New report。状态方块填主色时转圈用
  onAccent 色，不再是看不清的默认灰。
- 默认最多三行，第四行是 N more ›；展开后为 Show less ⌄，状态在 App.needsOpen。
  整组不设高度上限、没有自己的滚动区：展开后和下面的列表一起滚，不挤小下面的空间（）。
- 任务 idle 的状态词是 Done（原 Idle）。读过、displayState 为 done、没卡片在等、
  不是当前选中、创建超过 24 小时的 idle 任务收进 Tasks 组底部默认折起的
  「Earlier · N」（App.tasksEarlierOpen），折起时不进 ↑↓。「超过 24 小时」和
  行上、详情头的时间都按 max(createdAt, reportedAt)，即最后一次回报的时间。
  Needs you 的回报行、Tasks、Earlier、Closed 同组都按这个时间新的在前，相同再按编号
  （taskBefore；目录跟着各自最新的任务走），一列往下时间只会越来越早（  ，同 iPhone；原来按编号倒序）。
- 排序选择（「加一个时间的排序选择，作为可选项」，，`ui_task_sort.go`）：第一个任务组
  （Running，没有就 Done）标题行尾一个小字按钮（Label `Sort tasks`），写当前顺序 Recent 或 Created，点开两项：
  Recent activity（默认，就是上面的 taskBefore）和 Date created（按 createdAt 新的在前，相同再按编号）。
  选了以后 Running、Done、Earlier、Closed 都按它排（`taskListsBefore`，在 splitTasks 里），置顶的仍在各组最前；
  Needs you（含新回报）不跟着变，照旧按最后动静；行上的时间也照旧是最后一次回报。
  选择存 `~/.config/heya/task-sort`（recent / created），各台各存各的，不经 heya。
- 置顶（「支持给task置顶」，「要做」iPhone 共用）：开着的任务行右键菜单 Pin to Top / Unpin
  （ 第 2 批起，行右键和任务页头右上 ⋯「任务操作」是同一份 `taskActions`：置顶、稍后看、复制编号、在访达中打开目录、
  设置打开时的在终端打开、分隔线下的关闭任务（只在它的页开着时写 ⌘⇧W）；访达只开详情 cwd 在这台 Mac 上的目录，
  别的电脑、另一台 Mac 上的任务和 heya 不在本机时灰掉；页头不再单摆「关闭」「在终端打开」按钮）
  （Closed 里的没有置顶；Needs you 的回报行照样有，`taskMenu`），调 `PUT /api/tasks/<id>/pin`，置顶存在 heya，
  列表里任务的 `pinned` 跟着 `tasks` 帧来。置顶的排在所在组（Running 或 Done，见下）最前、彼此仍按 taskBefore，不收进 Earlier，
  标题后面、时间前面有个小图钉（ 细节普查，原在标题前）；↑↓ 顺序同样（splitRunning、splitEarlierTasks 里的 pinnedFirst）。失败时第一个组标题下一行红字写「#N 没置顶成：原因」（App.markError，不管开着哪一页），点一下收起。
- 稍后看（「放之后再看的会话」「有用但是现在不用」）：任务行右键 Save for Later / Remove from Later，开着关着都有
  （Needs you 的回报行没有），调 `PUT /api/tasks/<id>/later`，存在 heya，iPhone 共用。标了的、不在跑的（`splitLater`）列在 Done 下面、Waiting（在等别的）上面、Closed 上面的 Later
  （稍后在在等别的上面，；进行中、做完了都空时稍后是第一组，带排序按钮），
  开着的和关着的一起按所选排序；在跑的照旧在 Running，跑完回 Later。heya 总把标了的任务放进列表，关了多久都在；不挡自动关单，点开关着的照常重新打开。失败提示同置顶。
- Running / Done 两组（「我们现在的done其实我没办法一眼看出来；running也没法一眼看出来」，，学 Linear 按状态分组；`ui_task_groups.go`）：原来的 Tasks 组拆成两组，看位置就知道状态。
  - Running：在跑、关闭中、停止中，和空闲但后台还在跑的（`taskUnderway`；有卡片在等的在跑任务也在这里，卡片在 Needs you）。等目录的（空闲但服务端说 working）也在 Running，行上照旧是「等目录」标签和提示，不写步骤、不算卡住。行上不再写 Running，改写这一轮正在做的那一步（`step.summary`）；没有步骤时写「还在做」，后台在跑的写 `taskBackgroundSummary`，关闭中、停止中写 Closing / Stopping。自己的回合已经结束、但服务端因有子任务在跑把它留在进行中（`columnReason` 为 `child`）时，行写「子任务在跑 · 子任务标题」，`childRunning.step` 有就再加「 · 步骤」，不写自己的做完了。方块是加粗描边、转圈用正文色（Heya 不在前台时照旧静止）。
  - 卡住（Linear 的 stale）：在跑的这一轮 30 分钟（`staleAfter`）没有新步骤，方块换成 danger 色的时钟，行上 danger 色写「9 小时 50 分没新动作 · 上一步」。从 `step.at` 和 `turnAt` 里较晚的一个算：步骤只在 daemon 内存里，重启就没了，`turnAt` 存在库里（docs/app-api.md）；旧 daemon 两样都没有时不算卡住。在跑的行每分钟重画一次，时长自己往前走。起因是：回报被扔、挂着 Running 10 小时没人发现。
  - Done：其余开着的（读过、没有回报行的 idle）。行上没有状态词，方块换成 `ink2` 实心圆里镂空的勾（同 iPhone 的实心勾，不用绿色）；只剩服务在跑的照旧悬停写后台在跑。Earlier 折叠在这一组底部。
  - 都没有时写 Tasks 0 和 No tasks / No other tasks；只有在跑的时不画 Done。↑↓ 先走 Running 再走 Done（navOrder）。
- ⌘J（窗口中包括输入框、File 菜单、托盘 Next in Needs you）按完整 Needs you
  顺序循环打开下一项；当前不在组内选第一项，空时不动。走到折起项自动展开，
  托盘入口先显示并聚焦窗口。

## Heya Mac 体检

- Settings → 反馈 顶部是体检区域：`开始体检`、`试答一句`，结果逐项显示状态图标加文字（不止靠颜色）、标题、查到什么；fail / warn 显示 fix 和 heya 给的按钮；标题里的版本是 App 自己的 `appVersion`（如 0.3.25），不是引擎 heya 的版本。Help → `体检…` 打开同一处；反馈对话框默认勾上「附上体检结果」，先跑一次再原样显示和发送；任务回报带结构化 `startExit` 时，回报下面给 `体检` 和 `发送反馈`（按字段判断，不匹配回报原话）。
- 反馈对话框最高为窗口高度减去上下留白（`MaxHeightPercent(94)`）：体检列表和 JSON 预览在对话框内部各自滚动，内容列可收缩，`取消`/`发送` 那一行永远留在对话框底部可见（1200×760 的无窗口测试覆盖）。
- heya 的 action 只认七个整串：`login`（Agent 登录，按 `data.agent` 选 `claude auth login` 、`codex login` 或在终端启动 `agy`，不按文字猜）、`account`（打开设置 → 设备，Heya 账号，不是 Agent 登录）、`privacy`、`reinstall`、`settings`、`tasks`（`data.taskId` 有就选中那个任务，没有选 Needs you 第一行）、`terminal`（有 `data.launch` 时在终端里跑那条和任务相同的启动命令，目录用 `data.launchCwd`；没有就打开 Terminal）。`network` 不给按钮。
- `POST /api/doctor` 的 `at` 是 ISO 字符串；Mac 用 `SlowHTTP`（5 分钟）请求，普通 30 秒不够逐项检查。诊断附件由 `report.CleanDiagnostics` 按白名单重建：键名和 heya 实际输出一致（`recordedVersion`、`minVersion`、`exitsLastHour`、`lastExitCode`、`errored`、`daysSinceContact`、`read`、`denied`、`signedIn`、`launchAgent` 等）；顶层的 `version` 是引擎 heya 的版本，另加 App 自己的 `appVersion`（都只放行版本格式）；屏幕去掉所有控制字符，终端宽度折行的行先拼起来再遮蔽，遮蔽 Bearer、带下划线前缀的键名、JSON 的 `"token": "…"`、JWT 和 32 位以上十六进制串；家目录换 `~`、用户名按单词边界换 `<user>`、主机名和电脑名换 `<host>`。

## Heya Mac logs

- 参照 Ikaga，放在 `~/Library/Application Support/Heya/`（internal/applog）：
  `crash.log` 由 `debug.SetCrashOutput` 接 Go 运行时的崩溃，第一行写版本、
  提交和启动时间；启动时若上次的 crash.log 多于这一行，就挪进
  `crashes/<时间>-crash.log`。`~/Library/Logs/DiagnosticReports/Heya*.ips`
  复制进 `crashes/`，`crashes/.ips-seen` 记已复制的；`crashes/` 留 20 个、
  `hangs/` 留 10 个。
- `heya.log`（slog 文本，2 MB 换到 `heya.log.1`）：启动、退出、连接状态变化、
  失败（含 4xx/5xx、传输错误）和超过 3 秒的请求。请求只记方法和路径，查询
  串写成 `?…`，不记正文、请求头、签名。
- 卡顿检测（watch.go）：状态变了、超过 15 秒没出新帧时，先问窗口状态（主线程
  卡住时等 2 秒记「?」）。窗口答了且没聚焦，多半是被盖住，mygo 本来就不出帧：
  只记一行 Info「frames held out of focus」，不写栈，等它聚焦后还没出帧才算卡住
  （到 为止记下的 46 次都是这种）。聚焦或主线程没答时记 Warn「frames
  held」，带窗口是否聚焦、可见、最小化，并把所有协程栈写进
  `hangs/<时间>.txt`（10 分钟最多一次）；出帧后记「frames resumed」和时长。
- `kill -USR1 <pid>`：GC 后在 heya.log 记一行 heap（live、inuse、idle、
  released、sys），并把堆 profile 写进 `hangs/<时间>-heap.pprof`（用
  `go tool pprof` 看），和栈文件一起留 10 个。
- SIGHUP 只记一行 Warn「SIGHUP ignored」，不退出：App 没有终端，可它不时
  收到一个（发送方不明，启动后 3 到 12 分钟），一声不响就没了（2026-10-30
  一天 5 次）。launchd 记的「exited due to SIGHUP | sent by Heya」不是
  发送方：Go 收到没人接的 SIGHUP 会自己再发一次，launchd 就记成 Heya 自己
  （从外面 kill -HUP 任何 Go 程序，launchd 都这么记）。
- 什么都不上传。

## Heya Mac themes

- internal/ui/kit/theme.go holds the themes: Warm (the paper look and
  terracotta Heya began with, the default), Indigo (graphite and a low
  indigo, as the iOS App), Mist (neutral graphite, mist blue), Slate (cool
  blue-grey, grey teal) and Mono (graphite only). Each has a light and a dark
  palette following the system; the window theme's hover, pressed, focus and
  scrollbar colors come from the palette too. In every theme after Warm all
  text colors are at least 4.5:1 on ground, card and card2, and the text on
  the accent too (TestNewThemesAreReadable).
- Settings opens in its own window (ui_settings_window.go). The gear at the
  foot of the left column and ⌘, open it on AI. Fixed tabs: AI, 技能, 设备,
  权限, 主题; 反馈 appears in report-enabled builds, 所有用户 after 设备
  when the server exposes it. 完整记录 at the sidebar foot opens the main chat.
  Escape closes the Settings window.
- 权限  shows everything Heya uses on this Mac: Heya.app's own
  notifications (how the last one went) and Automation for Ghostty
  (automation_darwin.go, read without asking), then the task sessions' and
  the daemon's Full Disk Access, Screen Recording and Accessibility from each
  daemon's HEYA_HOME/privacy, found through the daemons' LaunchAgents
  (appstate/privacy.go privacyPlaces). A Mac with no daemon says no tasks run
  on it. Opening the tab never
  makes macOS prompt.
- 技能  is a Settings tab after AI (; friends never read
  商店 on it). It uses the eight signed
  /api/skills endpoints (heyaapi/skills.go), with loading, list, pending plan
  and fixed error codes in appstate/skills.go. It reads at connection
  initialization, on opening Settings on the tab or choosing it, and on
  settings-frame revision changes;
  explicit refresh fetches the catalog. The page opens on 精选技能 (two cards
  to a row: a letter tile, the name, one line; only what is not installed, a same-named skill of the person's
  own counting as installed).
  已安装(n) beside the search box is one list, Heya 在用的（n）: every skill
  Heya uses, by name, each card with a small grey word of where it came from
  (精选 / 自己加的 / 自带 / 来自 Claude Code / Codex / 通用目录); a skill Heya's own
  (group builtin) has no switch and no removal, and a borrowed one says so.
  Below it is a folded row, 这台电脑上还有 n 个技能没给 Heya 用: skills found in
  ~/.claude/skills, ~/.codex/skills and ~/.agents/skills that Heya does not
  use; each row's 给 Heya 用 switch creates a link under HEYA_HOME/skills and
  records the program in.borrowed (the original folder is never touched);
  不给 Heya 用 removes only that link. The search box narrows both parts; a hit
  below unfolds it, a part with no hit is not drawn, and no hit at all says
  没有找到「…」. Adding can prefill a new task, select a folder, or paste a GitHub URL.
  Plan precedes apply: empty confirm installs directly, otherwise a scrollable
  themed dialog shows uses, replacement and full GitHub commit, and returns
  the exact plan's confirmation items only after confirmation. Cancel never
  applies. Refresh errors retain local management and show the catalog cache timestamp.
  A card is one button that opens the skill's details in a dialog
  (internal/pages/skills/detail.go), where everything is done: install, the switch, update,
  removal, and 让 AI 介绍或修改, a task that explains the skill and changes it when
  asked, opened in the main window (internal/pages/skills/ask.go). A linked skill (the
  owner's own, handed over) is 移除d, its folder left; a borrowed one is 不给 Heya
  用d, its folder left too. Only an older heya answers
  managed:false now, which hides every skill write entry, including the AI-writing shortcut,
  while allowing catalog refresh and read-only shelf/details. The page states
  changes take effect from the next new task. No dependency was added.
- Accounts now lives inside AI (originally the first tab in  /; ui_accounts.go, appstate/accounts.go, heyaapi/accounts.go). One
  concept for the person: an account is who does the work (a Claude
  subscription, one per Mac; ChatGPT subscriptions, each signed in on its
  own; an API, a relay or a model maker's), seats are its uses and are listed
  in its card; aiw stays out of sight. It reads GET /api/accounts
  (docs/app-api.md「AI 账号」) when Settings or the tab opens. No accounts in the
  config: one line that this Mac uses Claude Code's and Codex's own sign-ins.
  Add: ChatGPT Subscription opens a panel with a Name (optional; blank is
  ChatGPT 订阅, numbered past the ones there are,) and Sign In; then heya
  runs `codex login` in its own home
  and the page reads again every 2 s while it runs (the account comes only once
  the sign-in finished); Claude Subscription is greyed with a line once this
  Mac has one; API Key opens the first-run guide's form, and Test and Add runs
  firstrun.ConnectAPI (the guide's check) before the key goes to heya, then
  clears the form; it takes a Name too (blank: the maker's, or Relay, numbered
  past the ones there are). Rename turns a card's name into a field, Save sends
  it (no restart). Sign In Again, Turn Off/On and Remove each ask first
  (App.confirm); the main chat's account cannot be turned off or removed, one
  seats use cannot be removed. After a change heya restarts once idle, and the
  page says so (restarting). heya's refusals show in English by code.
  Once the accounts make two seats (a Claude subscription alone makes a
  large and a small one) and the dispatch component is not installed, a card
  "Let Seats Hand Work to Each Other" asks for it (, decided): Install
  downloads it (progress in MB, read every 2 s like a sign-in), a failure says
  why and offers Try Again; installed, heya restarts once idle and the seats come
  from the accounts (docs/design/seats.md「自动排座位和派单组件」).
- Macs: Main Mac (heya-standby, docs/deploy.md) and, under it, 小浣熊账号池
  (appstate/xhzpool.go). That reads ~/.local/bin/xhz-pool (sample-exercises's
  bin/xhz-pool-switch.py) `status`: mode remote (this Mac uses the other's
  pool through an SSH tunnel), local (this Mac's stand-in pool) or home (the
  Mac the pool lives on), health, and how many accounts this Mac copied when.
  On remote 改用这台 asks, then runs `local`; on local 切回 <host> runs
  `remote`. The home Mac shows the pool only, nothing to switch. No script, no
  section. Like Main Mac it does not go through heya.
- Appearance shows each theme as a card: a small picture of Heya in it (its
  column, a card, the accent) in the look the system is in, the one in use
  outlined in the accent with a check. Picking one recolors every
  window at once and writes its key to ~/.config/heya/theme (0600, through a
  temporary file); the next start reads it, and a missing or unknown key is
  Warm. activeTheme is a package variable only the UI thread changes.
- Dialogs follow the theme (「所有弹窗，要符合主题」).
  ui_dialog.go's themedDialog is every dialog of Heya's own: Add
  phone, the large picture and questions. It puts the card color, a hairline
  and 8-point corners over a scrim of the darkest ink (black in the dark).
- Corners are small (), as on the iPhone: cards, boxes, dialogs, menus and multi-line
  fields 8 points (`RadiusBox`); buttons, chips, tabs, fields and icon squares
  in them 6 (`RadiusControl`); tags 5; dots and avatars round.
  Yes-or-cancel questions (close a task, Unpair, delete a project card, close
  a task) no longer use the system alert. App.ask (dialogAsk) shows
  one over everything and waits for the answer, so it is asked from a.run;
  without a main window the answer is no. A question asked while one is open
  is answered no, and so is one open when the window turns to a pairing page
  (revoked, unpaired), which draws no dialog. Cancel ("取消" when the action is Chinese) has the focus, as
  the system alert's default did, and Escape or a click outside is no too.
  The action is solid in the theme's danger color, and its text is at least
  4.5:1 in every theme (TestDangerButtonIsReadable). Menus' shadows come
  from the same shadowColor. File pickers (attach, choose folder) stay
  system panels.

## 字号、标签与窗口快捷键（ 统一设计稿， 定）

- 文字只用 7 档：11 辅助、13 正文、15 强调、17 节标题、21 页标题、27 总览、29 大数字（`FontCaption` … `FontNumber`）。图标、转圈按图形算，不受限。`TestTypeTiers` 扫 apps/desktop 顶层源文件、Kit 和页面包（English 另有样子）。
- 标签只有一种样子（`TagText`）：11 号、圆角 6、内边距 (1, 6)、1px 边，只换颜色；轮到你的状态加粗。只显示的输入框芯片照，不算标签。
- 窗口快捷键和键帽提示都读快捷键设置（`windowKey`、`shortcutSymbols`），不写死。小键盘的数字和. - / 在窗口里和主键盘的同一个键一样；Plus、F13 以上、PrintScreen 只有菜单认。录制时窗口和菜单都不认的键（CapsLock、NumLock、ScrollLock、小键盘 + ×）不收，提示「这个键当不了快捷键，换一个」；全局「打开 Heya」另有注册方式，不走这条检查。只拦录制：手写配置文件和 `heya app shortcut` 仍按原来的校验。小键盘的 3 和主键盘的 3 在窗口里是同一个键，但重复检查按写法比，两者可设给不同动作（已知，未处理）。

## Heya Mac heya notifications

- appstate.HandleEvent 只把当前 SSE hello.watermark 之后、出口为 app 的
  out/reply 交给 NotifyChat（Discord 出口的回复不弹），按事件 ID 去重；首次事件和断线补传不通知，审批、提问
  等其他事件不重复通知。标题「heya 回复了」，正文固定「点开看看」，点击
  heya-chat:<事件 ID> 打开主会话，独立 heya-chat Group。
- 首份任务列表只记基线。进入「需要你」后按来源任务和原因去重，过时提示不影响去重。做完且有新未读回报仍发「任务 #N 有回报」。需要你通知可显示当前原因，锁定任务显示通用文案。点击 `heya-task:<任务 ID>:<状态>:<回报 ID>` 打开任务详情。
- 卡片通知标题用卡片实际所属任务的「#N 任务名」，缺任务名时用「#N」，主会话用「Heya」，锁定任务沿用通用文案。审批优先显示摘要，其次规则名，提问和计划沿用原正文。任务因卡片进入「需要你」时由卡片入口通知。
- Mac 每 30 秒检查待处理卡片和系统输入空闲。记录缺失或损坏时，首份在线待办里已满 30 分钟的卡直接记为已提醒。此后，本次运行先前见过且自创建满 30 分钟的待处理卡提醒一次，同时到期的多张卡合成一条，点击进入其中第一张。发新卡通知时，只有自创建已满 30 分钟的卡才计为已提醒。前台正在看的到期卡也计为已提醒。记录保存在当前构建配置目录的 `card-reminders.json`，满七天且已离开待处理清单的键会清理。
- 系统空闲满 15 分钟后恢复操作，等到解锁、在线且待办就绪时处理一次。有卡时前台直接选中「需要你」里的第一张卡，后台显示汇总，点击按同一顺序打开当前第一张卡。
- 仅 desktop 且 NotificationsSupported 才调用桌面；在 UI 线程读取当前页，
  Heya 在前台并正打开对应聊天/任务时不发，其他页面仍通知。
- 声音（「heya 经常会发出除了任务声音以外的声音」，承接）：除菜单栏
  测试通知外，所有系统通知（卡片、会话完成、聊天、任务、一起练）都设 Silent，不响 macOS 默认提示音。
  Heya 只有一种提示音：任务进等你时 afplay Glass（出错 Basso）；新待批卡弹通知时同样 afplay Glass
  响一声。不需要老板处理的通知只弹横幅不出声。
- 卡片、会话完成、聊天、任务、测试通知的 Show 结果均进 applog 的 heya.log
  （notificationResult）：成功记「notification shown」，失败记错误；都只记
  通知类别，不记录通知标题、正文。权限拒绝（mygo.ErrNotificationsDenied）
  标「系统没给通知权限」。
- 菜单栏「Send Test Notification」（ 定，排查用）：立刻弹一条
  「Heya 测试通知」，前台也弹（mygo 的通知代理在前台照样显示横幅），在
  goroutine 里发，不占界面线程（第一次要等系统权限弹窗的回答）；ID
  heya-test:<纳秒>，点开打开 Heya 主窗口。

## 告警红条

Mac 的任务和实时告警通知以首份列表为基线。同一次进入「需要你」期间按来源和原因去重，新的待决定回报可再次通知。任务明确离开后重新进入可再次通知，暂时缺席保留记录。本机 Claude 掉登录合并到一条实时告警，明确标记为本机脚本的告警可以单独通知，关联任务的通知点击打开任务。

收 SSE 的 `alerts` 帧（见 `docs/app-api.md`「告警」），存进快照的 `Alerts`。主窗口最上面、左右两栏之上每条画一行：`level` 为 `error` 红底（`danger`），`warn` 黄底（`amber`），粗体写 `title`，下面一行写 `fix`，文字可选中复制。没有关闭按钮，daemon 推空数组时收起。旧 daemon 不推这一帧，就不画。

## Heya Mac 要事页

- 侧栏 New task 下面原来的 Main chat 换成「要事」（ui_highlights.go，selHighlights；⌘1、File 菜单和托盘的
  「要事」也打开它）。行上第二行写「N 件待处理」（live + alerts + 卡片）、没有待处理时「今日简报 N 份」或
  「没有要你处理的事」，页面读到之前不写；有不属于任务的卡片在等时同样挂 Needs you。Needs you 里不属于任务的卡片
  打开要事页（cardOwner 写「要事」），任务的卡片照旧打开任务。
- 页面走 `GET /api/highlights`（docs/app-api.md「要事页」；appstate/highlights.go）：打开时读一次，之后 SSE 的
  event、pending、alerts 帧和流重置都再读，tasks 帧里有任务的 latestReport 和上一帧不同时也读（任务里跑的定时有了回报，；
  newReports），一秒内多帧只读一次（先读、窗口里再来的帧在窗口结束时合成一次；
  highlightsGap）。没打开过就不跟帧读。
- 自上而下三段，不放输入框，版式同设置页（居中最宽 760，白底圆角组、细分隔线），不用彩色侧条和大色块：
  - 待处理：live 告警一行一条，圆圈「!」+「出错 / 提醒」描边标签 + 原因，下一行写怎么修（和窗口顶部红条同一份）；
    alerts 一行一条，时间（今天 HH:MM，更早 M/D）+ line，点了展开全文 Markdown，右侧「知道了」调
    `POST /api/highlights/dismiss`，成功（或 404）立刻从列表去掉，失败在下面红字写原因；任务里定时发现的问题（带 title、task、ref）时间后先写 title，行下有「在任务 #N ›」，「知道了」传 ref（条目按 HighlightItem.Key 认）；卡片用主聊天的 cardView
    原样作答（highlightCards：页面的 cards 与左栏 Pending 对上，批了、答了、过期就消失；问题已答的子问题照旧打勾留到整题结束）。
    都没有时一行灰字「没有要你处理的事」。
  - 今日简报：每份一张卡，默认只显示 title（没有写「简报」）、line 和时间，点开在卡里显示全文 Markdown，再点收起。
    空时「今天还没有简报」。在任务里跑的定时（带 task、ref，没有 eventId）卡片底下一行「在任务 #N ›」，点了 selectTask。
  - 记录：一组一行一条：时间、title、line，点了在行下展开全文；在任务里跑的展开后多一行「在任务 #N ›」。空时「最近 7 天没有记录」。
- 展开状态记在 App.previewOpen（`hl/alert|digest|record/<HighlightItem.Key()>`：有 ref 用 ref，否则 `event:<eventId>`），不跨重启。
- 完整记录：原来的主聊天整页挪到设置里的「完整记录」入口（上一节「Heya Mac themes」里的 Settings 条目），输入框、卡片、
  排队、⌘K 搜索（地点名写「完整记录」）照旧。

- 文件职责：`app_menu.go` 放系统菜单，`ui_chat_progress.go` 放聊天进度与输入区，`ui_find_modal.go` 放搜索弹层和命中预览；行为沿用原实现。

## 界面统一称 Heya

用户只认识 Heya：页面、按钮、提示、弹窗、首次引导、错误信息、通知、英文说明和 CHANGELOG 提到助手时统一写「Heya」，也不让用户去终端跑命令。代码标识符、注释、日志、给 AI 的提示词、协议字段（`X-Heya-*`、通知 ID 和分组）、磁盘路径不在此列。

说法照 Ikaga：Ikaga 的 App、后台、命令行全都只叫 Ikaga（「Ikaga may be busy, or its connection slow.」「Quit Ikaga while a task runs?」），不另起「后台」「服务」这类词；说机器就说 this Mac / another Mac / the Mac that runs the task；外部工具照实叫（herdr、Claude Code、GitHub CLI）。对照：

| 指的东西 | 中文 | 英文 |
|---|---|---|
| 助手本身和后台进程（说话、干活、启动、连接、正忙、版本、配置） | Heya；连接类提示不点名（「正在连接…」「连不上」「还没连上，稍后再试」） | Heya |
| 后台跑在哪台 Mac | 这台 Mac／另一台 Mac；老板的主备切换页叫「主机」 | this Mac / another Mac / the Mac that runs the tasks |
| 回报里交给主会话执行的按钮 | 交给 Heya | — |

后台下发的文字（消息正文、回报、任务时间线里的话、安装命令的输出行）原样显示，不在 App 里改。

## 后台短暂断开不提示

daemon 重启或负载高变慢时，直连 127.0.0.1:8790 的连接会断几秒。`internal/appstate/quiet.go`：在线时断开后 15 秒内（`quietFor`，`Deps.QuietFor` 可改），`Snapshot` 仍报 `Connected`（左下角照旧「在线」），界面不清空；Heya 自己发起的读取（打开的任务、主聊天历史、会话列表，存成 `loadError`）因连不上（传输错误、超时，或刚起来的 daemon 回的 503 `starting`）失败时，15 秒内不显示错误；在线状态下这种失败也先藏 15 秒（daemon 慢时请求超时、或者比事件流先发现断开），按每种读取各自从第一次失败算起，接着失败不顺延，读成功后从头算（codex-sol 评审）。事件流照常按 1、2、4 秒重试，重连后 daemon 推的 `tasks` 帧会重读打开的任务，成功的读取清掉错误。超过 15 秒还没连上，`time.AfterFunc` 触发重画，照常显示「重新连接中…」和「连不上」。老板自己点的操作（发消息、关任务等）失败时照常当场提示。测试在 `internal/appstate/quiet_test.go`。

## 控件动效

七种按钮通过 `internal/ui/kit/motion.go` 的 `PressFeedback` 使用 mygo 公开 Pose/Animation/SpringOptions：按下 100ms 到 0.97、松手 260/20 弹簧；减少动态效果恒为 1。计划步骤用局部状态识别新完成，0.8 回弹并用 Path.Trim 在 300ms 内描勾，文字同步变淡；首屏已完成不播，不改 mygo。测试与截图见 feature-map.md「控件动效」。
