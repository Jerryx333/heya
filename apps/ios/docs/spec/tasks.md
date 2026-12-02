# 任务和工作单

GET 和 SSE 任务快照共用 `TaskSummary.waitReason`。缺失、null、未知类型、坏形状及缺执行机名的 auth 均沿用原状态显示。有效原因有「要批」「要回答」「要你做」「要去 <机器名> 登录」「出错」「卡住」「等外部」。`stale: true` 加「状态可能过时」。

- 任务详情照 Mac 的 `taskDetail`（`TaskDetailView`，读时间线的逻辑在 `TaskTurns`，同 `apps/desktop/ui_tasks.go`、`ui_replies.go`）：标题下一行「现在」状态（服务端 `activity`，和列表分栏同一套判定：做完了 / Heya 在做：当前一步 / 后台在跑：什么 · 多久 / 在等 #子任务（它此刻在做什么） / 轮到你：几张卡或要你定 / 停下 5 分钟（没在跑一轮、也没后台活、还没做完，不到 15 分钟）/ 多久没动静 / 在等别的，外加 `activity.moving` 说此刻是否在动），再下一行状态「Running ·  · 2m ago」，右上 Close；已关闭、已停止的任务右上换成 Reopen（`TaskReopenButton`，`POST /api/tasks/:id/reopen`，不用确认），能续上原来的对话就什么都不说，续不上时输入框上方写服务端给的 `note`（已开新对话并带上之前的记录）往来记录里老板的话在右边，上面写这一轮把它怎么样了（Working on this / Interrupted / Queued），下面复制，最后一句还有一支笔：停下这一轮、把原话放回输入框重写，原话照旧留着（「支持停止后重新编辑」）；Report 带「用时」，回报里写的「回『…』」变成按钮，点了就当老板回了这句；要你定的回报下面一个「按建议做」；回报带 `handoff`（写了「交给 heya：」加一条命令）时下面一个「交给 heya」，点了发到主聊天由 heya 直接执行、不再弹审批，发出后换成「已交给 heya，在主聊天里看结果」；heya 补充是灰色提示行，带「你在聊天 HH:MM 说的」，点了跳到主聊天那句并亮框。回复某一条回报（补充）：轻点正文可从菜单 Reply 引用整条、Copy Message 复制整条原文；关闭的任务仍能复制，老板消息也支持轻点复制。长按选字保留。不再有箭头按钮（「这个回复按钮太扎眼了」），长按回报或 heya 的回复里的文字、或选中一段，系统弹出的菜单最前面是 Reply（回整条）和 Reply to Selection（只回选中的那段，`TextReply` 环境值经 `SelectableText` 的 `editMenuForTextIn` 加进去；读屏另有「Reply to this」动作）；输入框上方出现「Replying to report · HH:MM：…」或「Replying to part of report · HH:MM：“…”」（× 取消），发出时带它的 `ref` 和选中的 `quote`；老板那句话上面一行灰色引用，点了滚回那一条。底下依次是等你的卡片（超高时自己滚）、「还在做（已 X）· 最近：…」、「● 后台在跑 N 个」、排队栏（`queue` 帧，Edit 撤回放回输入框、Delete 撤回、暂停时 Send now）、输入框（目录和模型；在跑时 Working 和 ■ 只打断，写了字是 Queue；空闲时 Continue、How's it going?、Do as suggested、Send）、座位和派单开关一行。不再有「改动文件」「完整报告」（「跟mac保持一致」）。
- 任务页的子任务看板（Mac 同一设计）：有子任务时标题下多一个分段「对话 | 子任务 N」，有等你时 N 后面带强调色数字；两页用系统翻页左右滑（`TabView` 的 `.page`），对话页输入框上方只留一行折叠条，点它翻到看板。看板顶上是一条总进度分段条和图例，下面固定四组「轮到你 / 在做 / 在等别的 / 做完了」，空组不显示，做完了默认收成一行；卡片占满宽，写标题和状态、正在做的一步（出错时再写一行出错原因）、计划进度 n/m、电脑名；在做组的卡上后台还有东西在跑时写「后台在跑：label · 已跑时长」（服务端 `background`，取代没动静），只有后台没活、也没在跑一轮时，15 分钟起灰字「N 分钟没动静」，30 分钟起强调色「卡住 N 分钟」，满 60 分钟写「N 小时没动静」/「卡住 N 小时」，从服务端 `lastActionAt` 算；在等别的组不写、不显示卡住，不写座位；轮到你那组的卡按原因写「等你批」「出错」「卡住」「没说清去向」等，旧服务端没有可识别的原因时写「等你批」。轮到你那组的待批卡挂在卡下直接批；点卡片从底部升起这个子任务的完整记录（`ChildRecordSheet`，含输入框），子任务仍不进任务列表、不单独开页。首页父任务行底下加 3 像素的四组分段条和「子任务 做完/总数」（服务端 `childCounts`）。四组叫法固定，不用绿色。从等你点进主任务直接落到子任务页；从通知/查找打开的子任务在 做完了 组时展开该组。新待批卡出现时不把对话页翻走，只把输入框上方的折叠条标成强调色。页面的 `TabView` 始终包住对话页，第一次出现子任务时不换掉输入框所在视图，焦点不丢。
- 子任务派单动作：`SeatStatusList.dispatches` 宽松解码，缺列表为空、坏条目忽略、坏 activity 按无动作处理，座位名缺失时写「未知」。`SeatsModel` 保存最新快照；任务页前台且有在做子任务时复用 `loadStatus()` 每 15 秒刷新，离开/后台/没有在做子任务即停止。卡片与完整记录共用 `TaskDispatchActivity`，只取属于该子任务的 running，每个座位一行，开始时间从早到晚，同时间按座位名排。优先用座位表里模型在前的标注，查不到时显示派单座位名。卡片最多三行，剩余显示「还有 N 个座位在做」。文案与 Mac 一致：正在／派出的单（卡片已有计划步骤时），无动作只写已跑时长，不足一分钟刚开始，满小时按整小时；lastAt 距今至少 5 分钟写次要色没动静。完整记录每行默认收起，可独立展开最近 5 步，最新在上、每步 N 分钟前。中英词条 `DispatchActivityText`，演示 `children-board`，离线测试 `DispatchActivityTests`。
- 首页「Heya」和连接状态固定在顶上，列表在下面滚；关任务的确认是底部卡片，写明任务名、关了会怎样，红色 Close task 和 Cancel 两个大按钮；New task 不再用系统表单，要做的事是一张大卡片（字多会长高，Add images、Clear 在卡片里），目录一行带清空，座位和档位、派单是点开选的菜单行（「输入的部分优化一下用户体验」；当时键盘上的 Done 已在 去掉，改为下滑或点空白处收起）；任务输入框里快捷回复挪到框上方一排胶囊，框里只剩文字和附件、目录模型、圆形发送键一行（「优化一下输入框」）。
- 时间线不再懒加载，收起键盘后不再留一片空白（「输入法下去了就空白了」）；Settings、New task 不再带系统标题，列表不再被往下压（「怎么被拉下去了」）。
- 任务详情的标题和「Running ·  · now」各一行放进导航栏，夹在返回键和 Close 中间，点标题弹出全名；输入框空着时只有一行，写字时最多长到六行；座位行取消，派单开关并进框里目录、模型那行小字；快捷回复胶囊缩到 28pt 高（点击范围仍是 44）；老板自己往上翻（一次拖动超过 40pt、离页底超过 160pt，iOS 18 起；回到离页底 60pt 内就展开，排版变化本身不会收起）、框里没字时，快捷回复、步骤行、后台行和框里小字都收起，发送键换成 ↓ 回到最新；打字时同样收起这些，框里多一个收键盘的键。New task 的键盘 Done 只在它自己的输入框聚焦时出现，不再漏到任务页的键盘上。
- 任务页长文输入（#1484）：键盘弹出或带图时保留输入框一至六行的自然高度，优先压缩时间线。聚焦收起页脚子任务折叠条和页码点。排到第三行可展开成全屏编辑，沿用同一份草稿及发送路径；收起时恢复原来的输入焦点。详见 [交互说明](../interaction.md#4-会话页主聊天任务页)。
- 点标题弹出的框里标题下面列出拆分：总数、累计运行时长、另有几处未知，再一行当前上下文（上一轮结束时，只给数），再按任务 / 派单、座位、模型每组一行（token 和时长）加一行输入、输出、读缓存、写缓存（`Core/API/TaskUsage.swift`、`App/Views/TaskUsageView.swift`）。字段见 `docs/app-api.md`「任务详情」`usage`，旧服务不给就不显示。
- 导航栏第二行末尾显示当前上下文（「Running · #N · now · 上下文 58K」，每走一步就更新，超过 30 万标红，还没调用过模型时不写），累计挪进点标题弹出的框：第一行「当前上下文 58K」，下面「累计 3.2M token · 运行 1h 05m」和拆分（`TaskUsage.contextShort`）。
- 导航栏第二行上下文后面再写这单所用账号（Claude 或 Codex，按实际模型、没有就按座位认；免费座位不写）的本周额度「额度 42%」，80% 起标红；点标题弹出的框在累计上面列出 Claude、Codex 各自「已用 42%」和「周四 03:00 重置」，本单的账号排第一，超过 30 分钟的旧数注明「15:08 的数」。座位页加「额度」一栏，内容同 Mac 座位页的 Usage。数据都来自 `GET /api/seats/status` 的 `quota`（`QuotaFormat`）。
- 标题弹框省略累计量的固定说明。
-：任务详情框里小字行的模型名可点（带上下箭头），弹出菜单：Model 一组列能带任务的座位（`SeatsModel.leadSeats`，当前的打勾），Effort 一组列档位；只换座位时沿用任务现在的档位。选了走 `PUT /api/tasks/<id>/seat`（`TaskPanelModel.switchSeat`），提示「下一轮起换成新模型…」，换到另一类模型时说会开新会话、heya 会交代任务。换好之前服务端 `actual` 为 null，小字写新座位加档位（`TaskSummary.effort`）。任务已结束、没有座位或座位表没读到时只显示文字。

- （跨电脑 exact 任务换模型）：任务带 `selection`、本机没有座位时，小字按 selection 显示模型和强度（不再按它的 `kind` 显示成 Claude/Codex），点开是新建任务同款模型菜单：那台电脑能跑的模型和强度（`SeatsModel.taskSelectionOptions`，不带新建任务草稿的查询），选了走同一个 `PUT /api/tasks/<id>/seat` 带 `selection`（`TaskPanelModel.switchSelection`），提示「下一轮起那台用新模型…」；跑不了时提示换一个。本机有座位的任务照旧。
- New task 的主座位和 Effort 沿用上一次开任务时选的，存在本机（`@AppStorage`），重开 App 也在；那个座位停用或不能当主座位了就回到默认（主会话的座位）。派单几项仍只管这一单。
-：New task 的菜单都给当前项打勾（系统菜单自带的勾，每项是 Toggle，大字号下也在）；Default 写出实际值：Seat 的 Default 第二行写由哪个座位带（`SeatsModel.defaultTaskLead`，同 heya 的 `withMainSeat`），每个座位带自己的档位；Effort 只列这个座位的模型支持的档位（`GET /api/seats` 的 `models.seats`，`SeatsModel.efforts(forLead:)`），没有档位的写 Not adjustable，换座位后不支持的档位回 Default；派单三行的 Default（跟设置走，第二行写会派给谁）和 None（这一单不派）分开。关掉的座位在菜单里灰着标 Off，不再消失。细节见 `docs/interaction.md` 第 5 节。
-：New task 的 Seat 和 Write / Review / Draft 点开改成底部面板（`SeatPickerSheet`，半屏、可拉到全屏），Effort 和目录仍是系统菜单。面板最上是 Default（派单多一个 None），座位行照座位页带状态点和状态词，后面接着模型和档位（`SeatsModel.panelDetail(for:)`，名字里已有模型就不重复）；关掉的座位排最底下 Off 一组、点不了；点一项勾先移过去再收起；选中的座位在下面时打开就滚到看得见、离底边留一段（选中行下面挂一块看不见的留白，滚到留白露出来；看得全就不动），旧版 heya 不给模型目录时第二行用座位自己的模型 id（codex-sol 评审）。细节见 `docs/interaction.md` 第 5 节。
-：New task 整页改成大输入框加下面一张三行的卡片（Folder、Seat、Dispatch，左边名字、右边写值，大字号下值写在名字下面；先做的并排三格挤小了字），行上写这一单会用什么（`SeatsModel.leadSummary`、`dispatchSummary`），去掉分组标题和一行行的设置。三行点开同一种底部面板（`NewTaskPanels.swift` 的 `PickerPanel`：标题和 Done，顶上固定跟着一起选的东西、一条细线下面列表滚，大字号下顶上一起滚）：目录面板顶上路径框、下面 Default 和 Recent；座位面板顶上 Effort 一排档位、下面座位列表（原 `SeatPickerSheet` 的列表改成 `SeatChoices`）；派单面板顶上 Write / Review / Draft 三格、下面选中那格的列表。点一项马上生效、勾移过去，面板不收，Done、下拉或点上方收起；系统菜单不再用。细节见 `docs/interaction.md` 第 5 节。

- 输入框草稿：任务页、完整记录、New task 和卡片里打的字放在 `ChatModel.drafts`（`Core/Chat/Drafts.swift`），不再是页面自己的 `@State`，返回、换标签、换主题再回来都在；每个任务一个 `TaskDraft`，各是各的（字、图片、正在回复的那条、改了重发的标记）。字另存 `Application Support/heya/drafts.json`（`FileDraftStore`，同 Mac 的 `drafts.json`：只存有字的框；改了 0.5 秒后写，进后台、聊天停下时马上写），App 被系统关掉、装了新版重开都放回原框；图片和回复对象只在 App 开着时留着，同 Mac。任务页点发送或排队时立即清空本次发送的草稿，并退出重编辑。发送失败时，框仍空着才放回原文字、图片和回复引用；重试沿用待发请求，新草稿留在框里。取消配对、设备被吊销时和发件箱一起清掉。
- 任务空闲但后台还有命令在跑（任务的 `background`）时，按在做显示：列表和首页的状态写「后台在跑」、用半实心圆，详情的状态点同样，页底卡片上方多一行「后台在跑 N 个：派 codex-sol 评审新功能 5 分 · tsc 9 分」（`TaskBackgroundText`，和 Mac 同写法；每个命令用 agent 写的用途说明，没写才用程序名，「看不懂」；「正在跑应该不是done吧」）。

- 任务页不放只读预览：旧的只读终端 sheet 已去掉。
- 打开任务的真实终端：任务在跑（`running` / `idle`）时任务页右上角有终端按钮，全屏打开 `App/Views/LiveTerminalView.swift`。`Core/SSE/LiveTerminalModel.swift` 连 `GET /api/tasks/<id>/live`，字节喂给 `Core/Session/TerminalEmulator.swift`（自己写的 VT 屏幕，不加第三方包），最多每秒 20 次重画。默认只看；输入框走任务发话，卡住时改成只填不回车（`live/paste`）；控制键走 `keys`；「接管」后隐藏的 `KeyCatcher` 把键盘直通 `live/input`，30 毫秒攒一批，两分钟不动、离开或切后台退回只看。接口见 `docs/app-api.md`「任务的实时终端」。

- 文件职责：`ChatModelActions.swift` 放聊天进度显示和卡片操作入口，提交状态仍由 `ChatModel` 管理；`App/Views/FlowLayout.swift` 放可复用的换行布局。

- Heya 第二步（见根目录 `docs/design/tasks.md`「Heya 第二步」）：`TaskSummary` 多 `asks`、`plan`、`then`（`Core/API/TaskPlan.swift`）。回报以「问你：」开头的任务和「要你定」一样进 Needs you，那一行写「Has a question for you」、分组 pill 写 Question（同 Needs you 实心）。任务行在 pill 旁写「2/5 steps」（`rowTag`，和 Pinned 同处）；任务页时间线最上面是清单（`App/Views/TaskPlanView.swift`：「Plan 2/5」加细进度条，每步方框，做完的实心勾、字变淡），下面「Then · #N 标题 runs once this is done」。提问卡的「Other answer…」和计划的「What to change…」左边加回形针（相册，最多同发消息），上面一排缩略图（`DraftStrip`），能只发图（`ChatModel.submitText(_:images:)` 先传图再作答，图不被收时重传一次）；已结束的卡片补答只收文字，不显示回形针。iPhone 的「后台在跑」不再算出错的任务（和 Mac 一致）。

- iPhone 计划清单完整显示所有步骤，目前没有折叠按钮（`TaskPlanView`）；Mac 可折叠。

## 工作单

任务详情解码可选 orders 和 handsoff；旧服务端缺字段时为空，损坏的单条忽略。工作单在计划上方，默认收起，展开原文；显示最后一次自行执行原因；最后一次是「主导不动手已关闭」时不占这一行。Core/API/TaskOrder.swift、App/Views/TaskOrdersView.swift。

评审修正：工作单折叠行显示编号、风险等级、要做什么；未知动作、判断出错、标记保护与开关变化各有独立文案。列表仅摘要，进入详情才有正文；iOS 摘要解码允许缺少 body。静态绑定验收 `test/task-order-ui-contract.test.ts`；原生构建/交互验收独立记录，不用静态检查代替。

展开工作单正文后，列出带成品版本的执行/评审运行（工作单版本、座位、结果、短提交号或摘要）；无法绑定显示「未核实」，旧记录没有版本则不显示。无 `runs` 的旧服务端照常解码。

## Heya 派单总开关

Mac 设置 → 通用 → 派单，iPhone 设置 → 派单，提供「主导不动手」「隐私遮罩」「新任务默认开自动驾驶」三项及中英文说明。只控制当前连接电脑，显示「这台电脑」和服务端 machine；shadow 为接口只读状态。两端直接发送配对设备签名请求，不交给主聊天代执行。接口见 docs/app-api.md 的 GET/POST /api/settings/switches；拒绝任务 token、hook 消息、未配对、未激活和撤销设备。成功写入递增 settings_rev，实际变化逐项记全局 switch-on/off 事件；无变化不重复记事件。Mac 随 settings 帧重读，两端每次进入重读，等待或失败时禁用开关、失败显示重试。CLI 保持原行为，跨机设置转发未实现。

验收：test/app-switches.test.ts（内存调用真实 HTTP/hook handler，不监听端口）、apps/desktop/switches_test.go、apps/desktop/internal/heyaapi/switches_test.go、apps/ios/Tests/SettingsSwitchesTests.swift。

新任务新增 TaskOptions/TaskSelection，统一 GET /api/task-options；models 每个模型一项，efforts 明确 null；两种菜单读 cells，POST 携带 selection/computer，按量确认只随当前请求。旧后台保留旧菜单。单元测试 TaskOptionsTests。

默认强度：新任务模型面板将 null 行显示为「默认 / Default」，放在明确强度之后，对齐 Mac；Auto 使用 ready 格子，有订阅时无需按量确认。测试 `TaskOptionsTests.testDefaultEffortIsLastAndAutoUsesReadySubscription`。

评审修正：新建任务目录不可用（404 或空 models）时保留旧座位开单；task-options 查询携带 privateWork（锁定状态）。

- 账号选择按后端可选 `identity` 去重，`identitySeats` 保留当前直连或优先 CLI；无 identity 的旧后台按原 ID。

`LeadPanel` 启用合并，`SeatChoices` 经 `panelSeatGroups` 先分启停组再合并 identity+model+effort；`DispatchPanel` 保留全部模型、强度和权限行。任务详情通过 `Core/Chat/SeatsModel.swift` 的 taskLeadSeats 从完整 seats 补回当前直连（含 canLead=false 的行），再按同键保留；直连不显示 CLI 强度。新任务在主聊天为直连时也优先 CLI。离线用例 `Tests/AccountIdentityTests.swift` 的 testLeadMergesOnlySameIdentityModelEffortAndPartitionsAvailability。

v2 用例：`Tests/AccountIdentityTests.swift` 的 testTaskDetailRestoresCurrentDirectAfterCanLeadFiltering，真实加载 canLead=false 的当前直连行。

v3：MainSeatSheet 的 mainSeats/otherSeats 按 canMain 分组，不按身份合并；同身份直连与 CLI 均可选，当前直连保持可选，即使 canLead=false。AccountIdentityTests.testMainSeatSheetKeepsDirectAndCLISelectableIndependentlyOfCanLead 覆盖真实响应加载、页面分组、改当前档位和从 CLI 切回直连的发送路径。

任务撤销：任务输入框旁 Undo，服务端支持才可点；有草稿或图片时禁用，有工具调用先系统确认，成功原话回填、刷新记录。不回退文件或外部效果。

## 父任务等待子任务

父任务自己的栏为 waiting 或 done 时，只要任意层未关闭后代处于 running 或 waiting，父任务归 running、columnReason=child；需要老板处理的 you 仍优先。多个后代先选 running、再选 waiting，同栏沿用既有顺序；done/closed 不维持父任务进行中。childRunning 新增 column（running/waiting）；旧服务端缺字段按 running 显示。waiting 时列表行写「子任务在等别的 · 标题」，不附旧步骤；running 时照旧写「子任务在跑 · 标题」并可附当前步骤。taskActivity 同样优先选 running 后代、再选 waiting 后代。不改 taskColumn 或子任务自己的分栏。

## 子任务列表归属

子任务归最上级任务会话，不单独出现在列表；沿 parent 最多 11 层（直接上级再往上 10 跳），不受祖先开关影响。缺失上级记录时退回链上最后一个存在的任务；直接上级不存在则子任务自己出行。遇到环以环内最小编号为最上级，该任务自己出行。未关闭后代通过 childNeeds（ESCALATE）或未答卡需要老板时，最上级 column=you；decide/do/reopened 原本由开着的上级处理，直接上级为 closed/stopped 或记录缺失无法转达时也算需要老板，columnReason 保留子任务原因，列表、看板和详情 activity 同判。有符合既有 workingChild 规则的运行/等待后代则 column=running、columnReason=child 并带 childRunning；后代全做完仍为 closed，子任务未读回报不另提示。已关闭最上级超过历史窗口时，仍为开着的后代补回入口。只改变展示，不改任务数据；详情 parent 永远为直接上级。Mac/iOS 有 column 时按 column 分组，被提升的关闭任务显示最后活动时间。childNeeds 条目带 column=you；旧后台可缺省。Mac/iOS 在 column=you 时将 decide/do/reopened 分别显示为「要你定／要你做／重新打开」，缺省时保持旧行为。只看直接上级能否转达；更上级关闭不妨碍直接上级答复，直接上级自己再问老板时才提升其需要。

## 重新打开的原因

任务重开被拒或换座位开新会话时显示后台非空 `note`；未带或空白时沿用原状态/新会话文案。验收：`TaskReopenTests`。

/：关任务确认卡说明仍开着的子任务也会一起关闭，由后台统一处理。

Mac 和 iPhone 共用同一条规则：会话报了在等、但既没有有效卡片，也没有还算数的卡住通知时，只在任务那一行写明原因，不因此进「需要你」栏。

「在等别的」任务行有 `waitingFor` 时优先显示原有定时行（何时再看 · 看什么），没有定时行时才显示 `waitReason.external`。

## 轮到你的原因和操作

任务详情顶部按 `activity.why` 说明原因，并把操作发送给 `activity.who`。要你做可点「我做好了」发一条确认，收到确认后清掉事项。要你定可点「回复」引用事项并聚焦编辑框。安全拦截提供关闭或打开新任务表单。登录提供复制登录命令、打开终端、登好了继续，终端弹窗卡住可打开终端，去向未明可继续或关闭。审批和提问卡保留原位。子任务看板优先显示可选 `why`。详情顶部有多个子任务等候时写「还有 N 个子任务等你」。旧服务端缺字段时沿用原说明。

`waitReason` 是  的 `activity.why` 的当前原因来源。Mac 和 iPhone 的「需要你」任务行只显示  的 `activity.why`，同一句带登录电脑和状态可能过时提示。其余栏显示 `waitReason` 文案，「在等别的」有 `waitingFor` 时优先显示原有定时行。详情顶部的原因、对象和操作由  的 `activity` 呈现。ask/do 的具体事项在首页卡片副文和详情顶部显示，最多两行，子任务事项带编号。其他子任务原因在副文补上子任务标题。只有任务自身出错时才用错误样式，分组沿用服务端 `column`。

消息未送达沿用  的分栏优先级。列表和详情先看首个需要你的后代，再看任务自身；若选中的分栏原因为 `you/undelivered`，`activity` 用送达时长、目标电脑和该消息的操作。可重发、撤回可撤的那条消息或确认关闭任务，无法撤回时显示相应提示。仍在送达时限内的子任务留在「在等别的」。送达状态独立于 `waitReason` 七类原因，同一来源任务若有过时提示仍并入该行；同一来源任务若同时要去某台电脑登录，`why` 先写「要去 X 登录」（不登录，重发也进不去），送达时长、重发、撤回、关掉照留（父 定）。 撤回后回填目标任务的输入框。

自动驾驶开关在新建任务和任务详情提供，自动放行流水在详情显示。要事的自动驾驶日报可关闭选中的已验收任务。
