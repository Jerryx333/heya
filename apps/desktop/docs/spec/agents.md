# 座位与分工

## Heya Mac seats

- ui_seats.go is Settings' Seats tab (「有时候要不走座位；有时候要
  关闭指定座位」, docs/design.md「Heya Mac 座位页」). Until 2026-11-02 it was a
  page of its own with a row under Main chat; the owner moved it into
  Settings, so the left column says nothing of the seats.
- Under the title, one line says what a seat is (seatsIntro;   「保持座位吧，给座位一个解释」): a tool with its model, effort and access;
  the model can change, the seat keeps its name.
- The page reads GET /api/seats/status: at start, with every sessions poll
  (until the stream sends `seat-status` frames, which then keep it current)
  and when opened. First "Usage" , the response's
  quota: a row per window ("Claude · Weekly", "Codex · Weekly"; only weekly
  since heya) with "16% used" and when it resets ("resets 04:00", "resets
  tomorrow 03:00", "resets Nov 4 13:36", "Reset" once passed); hidden when
  the server sends none. On the Dispatch tab, "Send work to seats" is aiw's
  dispatch switch (PUT /api/dispatch): off until midnight, for 2 hours or until
  turned on; the switch turns it off until midnight; under it the dispatch
  order. Then on Seats every seat, Paid and Free: initial, label, place in
  the dispatch order, what it does (Working · N, Paused until …, Error 503 ·
  2h ago, Idle, Off), its model menu and, when aiw lists it (switchable), a
  switch (PUT /api/seats/disabled); a seat that can run Main chat or lead a
  task has those buttons under its row. A seat that is off is faded with an off icon.
  One switch at a time; a refused one says why above the sections.
- Each seat's row has its model menu (「座位能支持配置模型…以及 agent
  对应的强度」; a "Models" section of its own until 2026-11-03), for a Claude Code or Codex seat with a menu
  "GPT-6.1-Sol · medium": Model (GET /api/seats models for its adapter; the
  seat's own first when the list lacks it), then Effort (the tiers that model
  takes). Picking sends PUT /api/seats/model in the same one-at-a-time line as
  the switches, then reads the seats again; a new model keeps the tier when it
  takes it, else its own default. Opening the page reads the seats again too,
  for Codex's list.
- New task has a Dispatch chip after Agent: Default (no allow, heya's order),
  None (every role null) or a seat per job (Write, Review, Draft), picked in
  the same menu; a job not changed takes the first seat of its order that is
  not off. Seats that are off are greyed and cannot be picked. The choice
  is that task's only: once the task starts the chip is back on Default (  it used to stay until the App quit). A
  task that failed to start keeps it.
- New task's Seat chip (was Agent until) and menu show each seat's label with its tier,
  "Opus 5.5 · low", so two seats on one model tell apart;
  a seat with no tier (a local model) shows its label alone (  「模型强度也展示一下」).
- The Dispatch chip and its per-job menu say each seat by its short name and
  tier, "Opus · low" (seatShortEffort), for the same reason.
- New task's Lock chip (, ui_task_lock.go): its menu, read
  from GET /api/tasks/lock when first opened, ticks the makers a task is
  locked to ("Locked · DeepSeek"). While locked: the box asks no model for
  grey text (composer.private), the Seat chip lists the locked makers' lead
  seats only (the first by default), there is no Dispatch chip (heya hands
  jobs to the lock's seats alone), and the notice of what a lock cannot stop
  shows under the box as a reminder, with nothing to tap. The lock is
  sent as `lock: {makers}` with no `allow`; a locked start does not become the
  next task's seat, and the lock turns off once the task starts.
- A locked task (task.locked): its box asks no model for grey text, its bar
  shows "Locked · deepseek", its words stay out of the local completion
  history, and its reports have no 「交给 heya」 (heya sends no `handoff`).

## 所有座位模型菜单

每个座位都在自己那一行显示当前模型和菜单（ 起不再单列 Models 一节）；优先读 API 的 models.seats，避免免费供应商误用 Claude 清单。没有档位时隐藏 Effort，单模型说明当前接入仅支持此模型；保存成功后刷新列表。模型同步未确认时显示失败，不把选择假装保存。

## 座位优先级与会话入口

用户要求调整优先级，并让座位与 Main chat 互通。Mac Seats 页提供写代码、评审、起草各自的有序列表，可上移、下移、移除和添加已接入 aiw 的座位；第一项优先，停用项跳过，空列表表示不用。沿用 PUT /api/seats/roles，成功后采用服务端返回的顺序，不改派单总开关，不追改已创建任务的 allow；失败显示错误并保留服务端顺序。

朋友的 Mac（`GET /api/seats` 带 `recommended`）：某个角色在 `suggested` 里时，列表上方出「有新的分工建议：A → B」和「用建议的顺序」；三类有任何一类和推荐不同时，区块顶上出「恢复推荐分工」，点了先列出会改哪几类，再点「确认恢复」才保存。保存后重读座位，建议以服务端为准。老板这台没有这两个字段，页面不变。

有 canMain 能力的座位在模型行提供“用作 Main chat”，发送既有 /seat 命令并打开聊天查看交接结果，不提前标成切换成功。有 canLead 能力的座位可用“新建任务”预选为任务主导；两种用途不互斥，主会话座位不会从列表消失。真正的 aiw 派单仍只列 switchable 座位（Codex 已同时支持两边）；Claude 的主会话名与 aiw 名不同，不伪造可派单能力。本地座位可接主会话和任务主导，但没有 aiw 接入时不能加入派单顺序。免费文本座位没有会话适配/私密上下文授权，仍只能被派单，页面明确说明。

验收：离线 UI 测试操作排序/增删并核对默认派单；请求失败不改顺序；签名 API 合同与空列表编码；Main chat 入口发送正确命令、任务入口预选正确座位，文本座位没有主会话入口。低优先级、单并行执行相关测试，安装版再看页面。

## Heya Mac Agent 页

- 设置 → AI 默认分工；供应商、Agent 和用量收在「已连接的账号和 Agent」管理页。本节只写 Agent 的工具列表与详情。「分工」「规则」内容不变。工具列表用同组细线行，摘要列账号名和默认模型；关掉、明确没安装或所有启用（未暂停）账号额度均用完的工具排在底部「未启用 N 个」，默认收起、点开仍可进入详情和开关。未核实的安装或额度状态不算未启用；已过重置时间的额度读数不算用完。
- 工具详情顶部是「Agent › 工具名」及工具总开关，Agent 可点回列表；每个账号一张卡。账号头部一行名字、收费标签（订阅 / 按量计费 / 免费 / 积分，按量和积分醒目色）、登录状态；后端没有登录读数则不显示登录标签；明确已登录为绿色，明确未登录显示未登录。下一行只显示该账号来源实际返回的额度、重置时间和读取时间；没有今日花费数据就不显示。
- 模型每行对齐四列：模型、默认强度、在用、开关（末列保留 ⋯）。强度下拉关闭时只显示当前值，打开固定顺序低、中、高、很高、最高，保留单档暂停的禁用语义。保存通过 `agentSeatFor` 匹配本账号座位，显示 `seat.Effort`，使用现有 `SetSeatModel` 保留 `seat.Model` 只修改座位强度；`SeatSwitching` 期间不重复发送。不改账号 defaults；没有座位时禁用并显示目录默认档，提示「没有座位用这个模型」。原来的未指定强度与额外档位仍可读、分工选择器不变。
- 「在用」按相同工具、账号和模型的主聊天及分工首选/备用展示，运行数只取同账号模型座位的 `working`，按座位去重；无用途时空白。删除右侧重复的模型/强度和常驻空闲标签。点击模型名或行尾 ⋯ 可打开「用作聊天 / 新建任务」菜单（换模型 「去掉」，走模型选择器）（仍须有可配对座位）。账号删除禁用原因直接写在菜单内（主聊天、具体分工、任务/规则个数及旧座位名）；终端登录说明仅在明确未登录时显示。
- 数据边界：`/app/agents` 通过可选 aliasOf 提供后台已解析的同账号别名指向；没有按账号统计今日花费，不编数字、不隐藏未知模型。账号管理、账号池、守卫和规则仍沿用现有接口。列表/分组在 `ui_agents_list.go`，别名与目标仅在开关状态一致时合并，共同暂停/恢复并将别名对应主聊天和座位用途计入目标行；不一致各自单列。模型强度与用途在 `ui_agents_model.go`，卡片与菜单在 `ui_agents_detail.go`，标签/额度/别名显示辅助在 `ui_agents_meta.go`。
- `internal/heyaapi/agents.go` 读 GET /app/agents、写 PUT /app/agents/team；rev 为不透明字符串，只发改动的 main、单个 lanes 项、`defaults` 或 `pauses`；旧的 `trusted` 写字段已移除。labels 用于 Pick 展示；按强度暂停只禁用对应 Pick；安装 null 不记为问题，登录 null 不显示账号头部标签。
- `internal/appstate/agents.go` 保存不可变页面与忙碌/错误状态，串行化读取及修改。成功采用完整回包；409 重新 GET，成功后提示再改一次，不重试写；400/422 原样呈现 error，不刷新页面；404 给旧后台说明。打开设置、切回新页及已有 team 刷新入口重读，未打开新页不额外读取。
- `internal/demo/agents.go` 为网页演示提供相同接口的内存数据，也应用 pauses。两种语言在 locales；无窗口、签名和错误合同测试见 feature-map 的新 Agent 节。

- 账号菜单只在后端能判定同凭据、`identity` 相同时合为一行，名称使用凭据名；不同工具模板的默认登录（如 pi/pi 与 omp/omp）保留独立行。已有直连会话保留直连，新任务优先 CLI。共用选择器 `ui_pick_steps.go` 的 `accountChoices`。

设置主聊天保留同身份的 CLI 与直连两种连接；当前直连任务切模型仍用直连，强度栏只列该直连支持的档位，不显示 CLI 各档；新任务在主聊天为直连时也优先 CLI。测试 account_identity_test.go。

任务撤销：任务输入框旁 Undo，由详情 undo 决定可用性；工具调用先确认，成功回填并刷新。菜单「撤销上一步」说明「只撤 AI 最后一步，原话回到输入框」/「Withdraw the AI's last step; your words return to the box」。撤上一步无论是否首步均回填该轮用户原话，已有草稿时拼在前面；非首步仍保留会话和时间线里的用户原话，只截掉 AI 最后一步。撤销上一轮不变。

### Agent 样图对齐

- 模型可选 aliasOf 来自后台已有身份解析，合并同账号目标行，缺目标仍单列；列表默认模型若为别名，显示同账号 aliasOf 目标的 label，缺目标照旧；不改模型 ID 和 defaults 的账号级语义。
- 账号标签按 cost 与登录读数显示；周/5 小时额度带细进度及 ResetsAt 本机时区星期时间，apiHost 只展示接口主机，无今日花费则不编。模型关闭灰显、在用写已关。
- 离线截图夹具含 Claude Code 双账号、pi 双账号、Codex 及三种未启用工具，中英明暗各输出列表收起/展开/详情。

<!-- 回归：TestAgentsEffortOrderAndSave、TestAgentsQuotaRequiresEveryEnabledAccount、TestAgentsAliasSwitchesUsageAndSeats、TestAgentsEffortDisabledWithoutSeatAndDuringSwitch；TestAgentsEnglishAndShots 保留分工/规则英文断言及截图。 -->

## Agent 选择器和账号删除

- 分工首选、备用及主 Agent 的模型行下始终显示工具和账号，同名模型按工具/账号分别选择；同工具账号重名时补账号 ID。只有本菜单按连接分行，其他页面选择器不变。
- Claude Code 无 apiHost 的工具默认归 Anthropic，Codex 无 apiHost 的默认归 OpenAI；中转默认不按工具猜厂商，明确模型 maker 仍优先。
- 暂停/未启用工具的账号菜单仍可删除未被引用的凭据；账号主聊天及 seats 依据服务端删除检查返回，不用工具开关推断占用。菜单中任务、规则各合并为一个计数条目（单个也写「1 个任务」「1 条规则」，不显示内部编号）；主聊天、三条分工和旧座位名照旧去重，保留首次出现顺序。合并后超过 5 条只列前 5 条，尾部加「等 N 处」，N 为合并后的总条目数；历史任务仍算占用，不更改服务端删除判定。删掉最后一个凭据后目录由后台既有 reconcileAgentAccounts 去掉空工具，配置刷新后列表消失。
- 回归和截图：agents_account_choices_test.go；HEYA_SHOT 输出 agent-check-picker.png、agent-delete-unused.png、agent-delete-used.png。

## 分工第一层

设置 → AI 默认直接显示分工与原有通用规则、规则块。页头「账号和 Agent ›」与分工底部账号/Agent 数量卡进入同一个管理页；管理页路径「分工 › 已连接的账号和 Agent」可返回。供应商、Agent、用量分段仅在管理页内部，详情与添加流程保留。

分工选人弹层上方列已连好的 Agent，模型行说明工具、账号和按量计费；下方提供本机未登录的 Claude Code/Codex 和 API key 入口。API 表单原地复用，取消清密钥；ChatGPT 复用账号登录，Claude 复用体检的终端登录入口。仅按返回的凭据名或已确认登录的工具选择，分工写入确认后关弹层，旧首选移入备用 1，失败可重试。登录检查限时 11 分钟，关闭弹层停止检查。

首次没有主 Agent 时只开放「选主 Agent」，其他用途写「没单独选，交给主 Agent」。首次选择成功后提醒检查换一家，「以后再说」或进入检查选人时将关闭状态存入本机 division.json，损坏内容视为未关闭；无设置目录只在本次运行关闭，选人不等待保存成功；实际写入失败显示错误。同家公司只使用服务端 checkSameMaker 或明确模型 maker，比对改东西首选（由主 Agent 自己改时才与主 Agent 比）；守卫打开才标黄，未知厂家不猜。行右侧额度只用 /app/usage 的对应账号窗口，过期、未知或读取失败不显示。

第二轮：原地连接从备用入口发起时追加到该行备用，不替换首选，收到备用保存回包才关闭。把关未单独选择时，换公司检查开启也按同一家标黄，黄字同行提供换一家，不描整行边框。空状态按钮居中且保持普通大小。分工页顶部保留主 Agent 默认按量提示，用量页保留重试。

做完把关的同家公司判断只与改东西首选比较，改东西由主 Agent 自己做时才与主 Agent 比。黄字写明比较对象，同行保留「换一家」按钮；把关由主 Agent 自己做的提醒继续保留。

Antigravity 的 Google 账号可在分工的「连接」菜单打开终端登录；Agent 详情按周额度和 5 小时额度分别显示各模型组的剩余百分比与后台提供的恢复时间。

## 异厂商把关建议

已连接的异厂商模型可把关时，分工上方显示建议。点「好」保存把关首选并开启跨厂商检查，点「不用」记住这条建议；两种操作都更新页面。加自定义中转账号须填模型。预设来源优先使用连接结果的小模型，缺省用试连接的模型。

## 连接 Qwen Code

Agent 页的添加入口和分工选择器的连接菜单都可添加本机 Qwen Code。未安装时可复制安装命令，未登录时显示终端登录提示。账号卡标明只读跑法未核实的连接只接改动任务。

## 本机外接 CLI

设置 → AI → Agent → 添加及分工选择器的「连接」依据 `/app/agents` 的本机探测状态列出 Qwen Code 和 OpenCode。未安装可复制安装命令，版本不支持时显示所需范围。Qwen Code 提示在终端登录，OpenCode 免费模型无需登录，可直接添加。账号详情按服务端的 `readOnlyOk` 提示是否只能派活。

## 本机 App 连接（ 第 3 步）

macOS 朋友版的添加面板显示 WorkBuddy AI、Qoder、豆包。已安装时添加请求先显示「正在测试能不能用…」，后端测通才写名录。失败显示后端返回的原因。豆包卡片说明「只出文字，不看仓库」，分工里可选查资料。未核实只读版本的 WorkBuddy AI、Qoder 只供派活。Windows 朋友版的添加面板只有 WorkBuddy（国内版）可添加，同样先测通再写名录，5.11.3 可把关；不支持的工具（OpenCode、Qwen Code、Qoder、豆包）列在添加面板里，写「<工具> · Windows 上暂不支持」，没有添加按钮。Windows 上也显示派活组件卡片。

供应商列表的待确认旧删除若缺少本机绑定或世代证据，会显示原 UID。可选择「保留本机账户并归档这条旧删除」，重开设置后不再提示。确认了本机绑定及世代的条目可确认删除。
