# 任务页与子任务

## Heya Mac task status tiles

普通首页任务行优先用服务端可选的已知 `icon`。图标缺省或未知时按 `column` 取图标，`you` 举手、`running` 转圈、`waiting` 时钟、`done` 打勾、`closed` 关闭标记。两字段均缺省时按旧状态取图标。提供了字段但两者都无法映射时显示未知图标。普通分栏任务行中，只有 `you` 显示要求作答或操作的徽标，只有 `done` 使用完成勾。「需要你」中的待处理卡片固定用举手并保留徽标。`waiting` 保留等待说明，包括 Heya 正在追问任务去向的行文。「新回报」里的进行中任务保留转圈图标，并显示「新回报」标签。

- 任务详情的时间线是左右对话：老板的话靠右，用主聊天的
  气泡，上面是 Working on this / Queued 这类状态和时间，不标 You；回报、heya 的话
  靠左，上面是 Report / heya 和时间；条目之间没有分隔线。
- 按建议做（「有建议的时候，就给我个按钮，点击直接回复你给我的建议」）：
  任务 idle、时间线最后一条是回报（或 heya 的回复）、里面有「要你定」这类字（任务说明
  要求待定事项以「要你定：」开头）、老板没有话在排队时，回报下面一个主色按钮「按建议做」，
  点了给任务发「按你的建议做」（`askedToDecide`、`suggestReply`）。这时输入框上的
  「Do as suggested」不显示，免得重复；其余时候它照旧。
- 任务按钮收到 `task-safeguarded` 时，按服务端的 `safeguardCyber` 显示本地化的安全拦截原因。旧后台缺少该字段时显示通用安全拦截提示。
- 回复某一条回报（「按你的建议做」）：任务还开着时，右键回报和 heya 的
  回复（`replyBlock`），菜单最前面是 Reply（回整条），选中了其中的字时多一项 Reply to Selection
  （只回选中的那段），再下面是复制、全选；不再有「↩ Reply」按钮（老板 「这个回复按钮
  太扎眼了」）。Heya 里的右键菜单（回报、会话消息、其他文字块）都用 `MenuOn`、`Menu`，按主题画在窗口里，不用系统菜单（「这个右键要跟我们的设计风格」）。都经 `MenuOn`（`internal/ui/kit/menu.go`）画在 mygo 的 `ContextMenuBase` 上，键盘、焦点、读屏照 mygo；外观和动作照 GitHub 上做得好的实现（「完全没有ios的体验」「先学习一下github优秀的UI UX」）：尺寸照 macOS（行高约 22、13 号字、面板内边距 5、项圆角 5、面板圆角 10、分隔线上下各留 5，macos_ui 的量法）；悬停和键盘选中的那一项是淡淡的悬停色、字色不变，鼠标离开菜单项就不再高亮（Radix）；点中后那一项闪一下（90 毫秒）再执行，随后菜单淡出，打开时淡入（Zed、系统菜单）；按住右键拖到某项松开就选中它，原地松开菜单留着（macOS、Radix）；系统设了减少动态效果时不闪不淡。选座位、目录的下拉（`menuChip`、`menuItem`）用同一套尺寸和悬停色。复制只有一项（`copyItem`）：选中了字是 Copy（复制选中的），没选中是 Copy All（复制整条），不再有灰掉的 Copy 和 Select All（「copy 为啥禁用了？」）。选了以后输入框上方一行「↩ Replying to report · HH:MM：…」或「↩ Replying to part of
  report · HH:MM：“…”」和 Cancel，发出时带它的 `ref` 和选中的 `quote`（`SendTaskReply`，重试沿用）。老板那句话上面一行灰色
  引用（`replyEntryLine`），点了列表滚到那一条（`taskJump`）。快捷回复、「按建议做」不带。
- 交给 heya（「类似的需要去主会话操作的，都改为按钮，直接发送过去」）：回报带
  `handoff`（它写了「交给 heya：」加一条命令）时，回报下面一个主色按钮「交给 heya」，悬停显示命令；点了经
  `State.Handoff` 发到主聊天（`POST /api/messages` 带 `handoff`），heya 直接执行、不再弹审批。发送中按钮写「发送中…」，
  发出后换成一行「已交给 heya，在主聊天里看结果」，失败在旁边写原因（`handoffButton`）。

- 旧后台缺少 `icon` 和 `column` 时，Tasks / Closed 的任务行与 Sessions 共用 `statusTile`：32×32、6 点圆角、
  细边框、18 点图标，10 点横向间距；第一行标题和时间，第二行状态标签或
  在做的一步，字号与 Sessions 一致。目录（和另一台 Mac 的机器名）是第二行
  末尾的淡色小字，在时间正下方（`taskPlace`）：原来压在行右下角  「右下角的 heya 就很奇怪」，挪过来，同 iOS。running / closing / stopping 显示 Spinner；有待批
  卡片时优先显示强调色举手；idle 显示对勾，closed / stopped 为灰色对勾。
  error / failed 显示现有的停止方块图标及 Error 文字，waiting / blocked
  显示举手；这些扩展状态目前服务端尚不提供，未知状态显示问号。
- 任务行标题前用等宽次要色显示「#编号」，标题截断时编号保留；详情头的
  状态行是「Done ·  · 20m ago」，可选中复制（：回报里的
   在 Heya 里要对得上号，同 iOS）。
- Mac 接入服务端 `latestReport/unseen` 和 `POST /api/tasks/<id>/seen`：
  成功加载的详情携带回报 ID 才标已读，失败保留强调色并显示原因。已读记录在
  heya.db 持久保存，重启 App / daemon 和断线重连都按回报 ID 判断；无回报的
  idle 不显示 New。迟到的旧 ID 不改变最新已读记录，详情请求不隐式标已读。
- 服务端 `displayState` 与任务生命周期 status 分开：待批卡片或暂停队列为
  waiting，最近一条失败回报使 idle / closing / closed 为 error；新一轮 running
  清除错误显示，老板 stopped 显示灰色对勾。正常结束显示 done。旧后台的首页任务行及任务详情用
  displayState，错误显示停止方块及 Error 文字，不通过耗时猜测卡住。
- Heya 不在前台时所有转圈停在一帧（App.spinner：同样的辐条，不动），回到前台
  接着转：转圈每 75 ms 画一帧，窗口露着就一直不能空闲、放不掉绘制缓冲。
  主聊天这一轮的「已 N 秒」只在字变了时重画：第一分钟每秒，之后每分钟。

## Heya Mac 子任务看板

- 位置与开关：任务页右侧面板（默认 340 宽，可拖宽），左边一条分隔线；不管窗口多宽、有没有新卡，都默认收起。右上角 `›`（读屏名 `收起子任务看板`）收起。只有老板点标题栏按钮或折叠条会打开；从等你点进主任务、从通知/查找打开子任务（`childToParent`、`selectCard`）都不打开，新待批卡出现也不打开。开/收不记进文件，只在内存里记「当前展开的任务号」（`App.boardOpenTask`）：只对当前看的这一个任务有效，切到别的任务或重开 Heya 就回到收起（「默认不要再右边展示」）。旧 `task-page.json` 里的 `boardOpenByOwner` / `boardOpen` 键不再读、保存时也不写回，任何任务进来都收起。收起后标题栏 `关闭` 旁边多一个 `子任务 N · M 等你`（N 是子任务数，M 是轮到你那组数；M 为 0 时只写 `子任务 N`），输入框上方只留一行折叠条：`› 子任务 N　轮到你 X · 在做 X · 在等别的 X · 做完了 X　K 个等你批`（空组不写，K 是子任务待批卡数）；点标题栏按钮或折叠条都打开看板，读屏名 `打开子任务看板`。看板打开时输入框上方不再有那行折叠条（子任务的审批/问话卡照旧在中间对话区）。打开的子任务在 `做完了` 组时，老板之后打开看板就展开该组。
- 拖宽：看板左边缘一根 6 宽拖拽条（`ui.CursorResizeEW`），向左拖变宽、向右拖变窄，双击恢复默认 340；范围 280–560，松手后存 `~/.config/heya/board-width`（0600、临时文件改名），下次启动读回，读不出或超范围用默认。窗口不够时中间任务页（对话+输入框）至少留 `sideMinContent`(580)：实际画出来的宽度取 `max(280, min(保存的宽度, 窗口宽-左栏宽-580))`，存的值不因窗口变窄而被改。左栏和右栏都不动。
- 面板：标题 `子任务 N`；顶上一根 6 高的总进度分段条，顺序是做完/在做/轮到你/在等别的，宽度按各组个数分，空组不画（在等别的是一圈细边框，其余是实心）；下面图例 `做完 N · 在做 N · 轮到你 N · 在等别的 N`，空组不写。分组固定叫 `轮到你`/`在做`/`在等别的`/`做完了`，顺序如此，closed 的子任务归 `做完了`；`做完了` 默认收成一行 `做完了 · N ›`，点开显示卡片，再点收起。面板本身可滚动。不用绿色。
- 卡片：标题加右上角状态词（轮到你且有待批卡写 `等你批`，出错/卡住/在问主任务沿用原词；未交代去向写 `没说清去向`，旧服务端没有可识别的原因时写 `等你批`；在等别的组里子任务问上级的（reason 为 decide/do）也写 `在问主任务`，其余写组名）；`正在：<当前一步>` 只在有 step 时写；细进度条 56×4 和 `n/m`（没计划不画）；电脑名（`machine`，没有不写）。只有在做组的卡说没动静：最后动作超过 15 分钟起灰字 `N 分钟没动静`，超过 30 分钟换成强调色 `◷ 卡住 N 分钟`，满 60 分钟按小时写 `N 小时没动静` / `◷ 卡住 N 小时`；在等别的组不显示没动静、不显示卡住。时间取后端子任务的 `lastActionAt`，旧服务端没有这个字段就不写。有在做卡时看板按分钟重画，时长自己往前走。
- 派单动态：每个在跑座位一行，开始时间从早到晚，同时间按座位名排。座位表能匹配时用模型在前的座位标注，缺座位资料用派单座位名，缺座位名写「未知」。卡片显示前三行，再用「还有 N 个座位在做」提示剩余数。有计划步骤时动作写「派出的单」，没动作只写已跑时长，至少 5 分钟未动的派单行用次要色。卡片展开区和完整记录显示所有在跑座位，每行默认收起，可各自展开最近 5 步。
- 卡片展开：点卡片就地展开，沿用原来的步骤清单、最新回报（可展开/收起）和 `看全部记录`；`看全部记录` 仍是在任务页上盖一层子任务完整对话，层底有输入框（见「任务页：子任务」）。轮到你那组只保留状态词和分组，不画审批卡的按钮。子任务的审批卡和问话卡一律画在中间对话区输入框上方，卡上方写 `子任务 #号「标题」的审批`，同一张卡只出现这一处（，：审核按钮都放到主窗口）。
- 左栏父任务行：有子任务的行底部加一根 3 高的分组条（同上四组，空组不画）和 `子任务 做完/总数`（closed 算做完）；没有子任务的行不加。数据来自列表的 `childCounts`（只数直接子任务）。
- 代码：`ui_task_board.go` 的 `taskBoardShown`、`setTaskBoard`、`taskBoard`、`boardSegmentBar`、`boardLegend`、`boardLane`、`boardDoneLane`、`boardCard`、`boardQuiet`、`boardFoldLine`、`boardCountsOf`、`boardState`；`ui_board_width.go` 的 `boardWidth`、`boardDrawWidth`、`boardResizer`、`loadBoardWidth`、`saveBoardWidth`（拖宽与窗口约束，常量 `boardWidthDefault`/`boardWidthMin`/`boardWidthMax`）；`ui_main.go` 的 `rightPane` 把任务页和看板并排；`main.go` 的 `App.boardOpenTask`（当前展开的任务号，内存、不持久化）；`ui_task_header.go` 的 `taskPagePrefs`、`saveTaskPage`；`ui_task_reopen.go` 的 `taskHeaderButtons`（标题栏按钮）；`ui_tasks.go` 的 `taskFooter`（收起时的折叠条）、`taskNavRow`（左栏计数）；后端 `src/channels/app/task-family-view.ts` 的 `childLines`（`lastActionAt`）、`task-routes.ts`（`childCounts`）。
- 测试：`task_children_test.go` 的 `TestTaskChildrenOnPage`、`TestChildCardOpensParentPage`、`TestTaskBoardShutsAndOpensNarrow`、`TestTaskBoardOpenShutOnTaskSwitch`（切任务即收起）、`TestTaskBoardIgnoresOldBoardOpenByOwner`（旧 json 全收起）、`TestTaskPageSaveDropsBoardOpenByOwner`（保存不写回）、`TestTaskBoardQuietAges`、`TestTaskBoardRowCounts`、`TestNoChildrenNoList`；`board_width_test.go` 的 `TestBoardWidthDragsKeepsAndRestores`、`TestBoardWidthNarrowWindowKeepsMiddle`（拖宽、上下限、双击恢复、保存重读、窄窗口留中间区）；`test/app-task-family.test.ts` 中的相关用例。

## Heya 第二步

- 「问你：」开头的回报：行上写 Question（`waitingWord`），和 Needs you 同样强调色，在 Needs you 组里。
- 计划清单：行的第二行开头一个细边框小框「2/5」（`planCount`，全做完变淡）；任务页标题和状态行下面一块浅底：「Plan 2/5」加细进度条，每步一个小方框，做完的填色带勾、字变淡（`ui_task_plan.go`）；有等它做完再跑的定时时，再一行「Then · #N 标题 runs once this is done」。
- 提问卡的「Other answer…」和计划的「What to change…」：左边回形针选文件，框里可粘贴图片，上面一排缩略图（复用 `attachStrip`），可只发图；图在服务端不被收时卡片写「an attached file can no longer be sent…」。

## 父任务等待子任务

父任务自己的栏为 waiting 或 done 时，只要任意层未关闭后代处于 running 或 waiting，父任务归 running、columnReason=child；需要老板处理的 you 仍优先。多个后代先选 running、再选 waiting，同栏沿用既有顺序；done/closed 不维持父任务进行中。childRunning 新增 column（running/waiting）；旧服务端缺字段按 running 显示。waiting 时列表行写「子任务在等别的 · 标题」，不附旧步骤；running 时照旧写「子任务在跑 · 标题」并可附当前步骤。taskActivity 同样优先选 running 后代、再选 waiting 后代。不改 taskColumn 或子任务自己的分栏。

Mac 和 iPhone 共用同一条规则：会话报了在等、但既没有有效卡片，也没有还算数的卡住通知时，只在任务那一行写明原因，不因此进「需要你」栏。

「在等别的」任务行有 `waitingFor` 时优先显示原有定时行（何时再看 · 看什么），没有定时行时才显示 `waitReason.external`。

## 轮到你的原因和操作

任务详情顶部按 `activity.why` 说明原因，并把操作发送给 `activity.who`。要你做可点「我做好了」发一条确认，收到确认后清掉事项。要你定可点「回复」引用事项并聚焦编辑框。安全拦截提供关闭或打开新任务表单。登录提供复制登录命令、打开终端、登好了继续，终端弹窗卡住可打开终端，去向未明可继续或关闭。审批和提问卡保留原位。子任务看板优先显示可选 `why`。详情顶部有多个子任务等候时写「还有 N 个子任务等你」。旧服务端缺字段时沿用原说明。

`waitReason` 是  的 `activity.why` 的当前原因来源。Mac 和 iPhone 的「需要你」任务行只显示  的 `activity.why`，同一句带登录电脑和状态可能过时提示。其余栏显示 `waitReason` 文案，「在等别的」有 `waitingFor` 时优先显示原有定时行。详情顶部的原因、对象和操作由  的 `activity` 呈现。子任务原因在副文补上子任务标题。只有任务自身出错时才用错误样式，分组沿用服务端 `column`。

消息未送达沿用  的分栏优先级。列表和详情先看首个需要你的后代，再看任务自身；若选中的分栏原因为 `you/undelivered`，`activity` 用送达时长、目标电脑和该消息的操作。可重发、撤回可撤的那条消息或确认关闭任务，无法撤回时显示相应提示。仍在送达时限内的子任务留在「在等别的」。送达状态独立于 `waitReason` 七类原因，同一来源任务若有过时提示仍并入该行；同一来源任务若同时要去某台电脑登录，`why` 先写「要去 X 登录」（不登录，重发也进不去），送达时长、重发、撤回、关掉照留（父 定）。 撤回后回填目标任务的输入框。

自动驾驶开关在新建任务和任务详情提供，自动放行流水在详情显示。要事页头可查看自动驾驶日报和关闭选中的已验收任务。

展开工作单正文后可看每次派单的座位、开始与结束时间、状态和用时。点运行行展开时间线，进行中每三秒刷新。旧工作单、跨机或本地记录缺失时在对应位置显示说明。
