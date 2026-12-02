# 任务生命周期

## 按钮交接结果回传

`store/handoff-results.ts` 在主聊天按钮请求收尾的同一事务中，用 `sendAgentTask` 把命令与限长、脱敏结果摘要送回原任务；异常、停止、中断、撤回或无回复带失败原因。`task_handoff_results` 按 requestId 持久去重，已关任务跳过，跨机沿用任务转发队列。托管提示明确 start/send/schedule add 走原账本，close/reopen/allow 仍交主会话。验收见 `handoff-results`、`app-tasks`、`computers-handoff`、`computers-ledger` 测试。

## 后台命令活动

- 同一任务在同一执行机上，后台项的类型、标签、启动时间、活动时间和服务标记都相同时，发起端沿用首次观察时间。跨纪元和不适用的状态快照保留该时间。不适用的快照不显示后台项，有效的空清单重置匹配依据。
- `agent/background-liveness.ts` 共用 `serviceSweeper` 的进程表和既有 tick，每会话 60 秒采样子孙 pid、累计 CPU（增量 ≥0.05 秒）及 Claude 输出 mtime；不加定时器或额外 ps。首轮只建基线，下一轮按基线时间或最新活动写 `activeAt`，重启首轮不改已有值，失败跳过；Stop 保留已有时间，写前重读列表。
- `task-columns.ts` 对带 `activeAt` 的后台项用 20 分钟无活动门槛；没有的仍用 2 小时。任务 30 分钟内说话或有步骤仍不问，沿用每段一次、最多同时两单的任务自查，不恢复模型巡检。
- `computers/handoff-liveness.ts` 按任务记最后发送时间，仅 `activeAt` 变化最多 60 秒发一次；其他字段变化即时发。App API 与 Mac 任务行透传和显示，旧对端缺字段照旧；iOS 不改。离线验收：`background-liveness`、`background-services`、`agent-background`、`app-task-columns`、`heya-step2`、`computers-handoff`、`app-tasks` 测试，Mac `TestTaskBackgroundActivitySummary`。

- 跨机任务当前步骤：执行端复用五秒状态同步发送脱敏、限长的 step；发起端按来源、纪元、序号接收，任务列表和详情共用该步骤。空闲、停止、旧纪元及旧版无字段均不显示旧步骤；不变的状态不重复发包。

- Heya 第二步（见 design/tasks.md「Heya 第二步」）：任务用 `heya task plan` 报验收步骤、`--done` 标完成（`src/store/task-plans.ts`，列表 `plan`，任务页清单）；回报以「问你：」开头进 Needs you（`asks`）；`heya schedule add --after <编号>` 在那单做完后跑一次（`schedules.ts` 的 `afterDone`）；`POST /api/questions/<id>` 收附件（`src/channels/app/questions.ts`）；Artifact 的「live updates」后台项算常驻服务，不再让做完的任务挂在 Running。
- 做完了由事实判断（`src/agent/settled.ts`）：任务 idle、没有排队或在送的话、没有审批卡/问题卡/挂起、最新回报是 report 事件且不问老板（`reportAsksOwner` 为假、没有真正要老板动手的「要你做：」段落——只叫老板去批审批卡/评审卡的不算（`ownerMustDo`；：待批卡自己进需要你，批完自然消失，回报不再把单子留在那里）、没有未按的「交给 heya」）、会话没有非服务类后台活（`backgroundItems`）、没有等目录、没有自己的未完成定时、没有还在干活的子任务（ 起任务不再自己关，做完的子任务会一直开着，所以只有本身没停稳的子任务才算「下面还有事」）、计划没有未勾步骤，才算「已停稳」。子任务一停稳（不管写没写「收工」）就按回报编号给上级一次 `settled` 通知（文案「停下了，没有在跑的东西，也没问老板」并附最后回报摘要，`task_family_told` 去重；之后被说话重新跑、再停稳，新回报可再通知一次，两次 `settled` 至少隔 10 分钟）；通知前要求 live 会话的 Stop 已落库（`lastTurnAt` 不早于回报时间），否则这一拍不发。非 `settled` 的结束（收工/关闭/停止）按结束类型和回报编号去重，`settled` 行不挡之后的 `closed`/`stopped`。任务不再自己关（「不要自动关闭，把这个规则去掉吧」推翻）：写了「收工」的、以及已停稳且老板看过的，都留在「做完」那一栏里由老板自己关，`seenAt` 和 `task_family_told` 只在 Heya 里记已读/通知去重，不再触发关闭；`src/agent/auto-close.ts` 与它的 `agent_task_auto_closed` 表已停用（旧表数据留原样）。「停稳」仍用于分栏、给上级的通知和计划漏勾检查。测试 `test/agent-settled.test.ts`、`test/agent-tasks.test.ts`。
- Mac 任务状态方块与 Sessions 共用样式；任务列表/详情的 `displayState` 区分运行、等待、错误、完成；`latestReport/reportedAt/unseen` 及已读接口复用 heya.db 持久记录，Mac 打开详情成功后标记该回报已读，重启/断线不丢。
- 任务回报不进聊天（见 design.md 同名一节）：旧版主会话这一轮只有任务回报时，`closeTurn` 给回复的事件记 `tasks`，任务详情的 `timeline` 把它列为 `review`（`Store.taskReplyEvents`；回复带几个任务时只取讲这个任务的部分，`taskReplyPart`）；当时 Discord 出口只发一行，事件存全文。Mac、iOS 聊天里折成一行，iOS 打开任务详情也标记已读。现行任务消息不进主会话（入库即 `answered`），不再有这种轮次，相关判断已删掉；之前的回复照旧显示。

- 任务开在哪个目录（见 design.md「新建任务自动识别目录」）：本机任务没给目录时 `startTask` 用 `task-cwd.ts` 的 `guessTaskCwd` 推（说明和标题里仓库路径，或标题里项目档案、用过的任务目录的名字；拿不准仍是共享任务目录，不进 heya 私有目录，跨机不推），记在 `agent_tasks.cwdAuto`；老板在 Heya Mac 任务页的目录芯片上看到「自动识别」，可经 `PUT /api/tasks/<id>/cwd`（`moveTaskCwd`）改，改了下一轮前换新会话。主会话派仓库里的活由人设要求带 `--cwd`，定不下仓库才留给推断。

- 后台任务：主会话用 `heya task start` 派，任务会话看不到主会话的对话和记忆；做完一轮的报告作为「[heya 任务 #N 回报]」交回主会话核对后再告诉老板。第一条指令由 `taskPrompt`（`src/agent/tasks.ts`）包上标头、验收要求、仓库 spec 路径和可用座位；老板在 App 里亲开的任务（`byOwner`）用 `ownerTaskHead` 的短标头，按话的分量直接回老板，不写成报告。

- 启动卡住要报、首条消息不丢、收单不落按量账号（见 design/agent.md「启动卡住」「任务会话起不来」、design/computers.md「收单用哪个 Agent」）：`hc.ts` 的启动等不到任何状态时返回带 `quiet`；`session.ts` 的 `startLook` 对没状态的启动满 60 秒报一次屏幕最后几行（`popup.ts` `startStuckNotice`）；`router.ts` 对任务（直连另一台 Mac 的要那台终端答得上来，`StartWaits.there`，；不答才放弃）满 10 分钟没起来不再 `giveUp`，每轮交给 `stuck-restart.ts` 的 `StartWaits.look`（消息留着、任务里报一次；同一次启动整 10 分钟没起来才重启，只按会话行当下的状态判断）；`computers/handoff.ts` 的 `mainLead` 只认订阅或免费的主 Agent，否则 `startHosted` 记下、`applyAtHost` 当场回 `refused: no-agent`。测试 `test/agent-session.test.ts`、`test/agent-tasks.test.ts`、`test/computers-peer-agent.test.ts` 中的相关用例。
- 任务会话一启动就退出：`agent_exited` 时读 hc 已结束终端的 `exit_code`、`signal`、`reason`，日志写 `herdr agent start: agent_exited exit=<n>`（仍不记 argv 和输出）。连续 `agent_exited` 同一会话按 2 秒起、翻倍、上限 60 秒退避；连续 5 次都一启动就退出就放弃这一批并带上退出码，任务不关、再发一条会重试，反复这样请点菜单里的「发送反馈…」；成功起来一次计数清零。经登录 shell 启动程序的几处（hc `terminal.run`、`once`、free probe、`cli-watch` 的 `login`、claude 登录探测 `claudeProbe`、飞书的 `claudeJudge`）把程序名和参数用 `shellQuote` 逐个转义后直接写进 `-c` 字符串，`$0` 照旧，不再用 `exec "$@"`（用哪个 shell 由 `loginShell` 决定：`$SHELL` 是绝对路径且基名是 zsh、bash、sh、dash、ksh 之一才用它，否则 `/bin/zsh`）：用户的 zsh 启动配置可能 `set --` 清空位置参数，`exec "$@"` 会变成空命令、退出码 0、屏幕全空（朋友版 codex 一启动就退出的真因）。逻辑在 `src/agent/start-exit.ts`，测试 `test/agent-hc.test.ts`、`test/agent-session.test.ts`、`test/agent-tasks.test.ts`、`test/cli-watch.test.ts`、`test/ai-once.test.ts` 中的相关用例。
- Heya 体检：`src/setup/heya-doctor.ts` 跑固定十项——后台、herdr-core、Heya 账号、Agent 程序、Agent 登录、真实启动、试答一句、卡住的任务、网络、权限；顺序固定，依赖项失败时标 `skip` 不猜。每项给 `id`、`status`（ok/warn/fail/skip）、`title`、`detail`、`fix`、可选 `action`（login/account/settings/reinstall/terminal/tasks/privacy）和 `data`。第 4 项用 `loginShell` 的 `-l -i` 跑 `whence -a`，只收存在且可执行的绝对路径，找任务实际会用的程序，和 cli-watch 记的版本不一致时 warn，`data.agent` 说清是 claude 还是 codex；第 6 项走任务的启动路径：经 hc 用和任务相同的启动 argv（`hc.ts` 的 `claudeStartArgv`/`codexStartArgv`），Claude 带只含 `claudeStartSettings`（`skipDangerousModePermissionPrompt`、`claudeMdExcludes`）的设置文件 `<HEYA_HOME>/agent/doctor-start/settings.json`，每次在新的 `<HEYA_HOME>/agent/doctor-start/run-*` 里起 `heya-doctor-*` 临时终端（跑完删，崩溃残留超过 1 小时下次清）；启动弹窗用任务同一个 `popup.ts startPopupKeys` 作答（弹窗出现 1 秒后按，按后 10 秒内同一弹窗视为未刷新，每种一次），`data.answered` 记答过的；不写 `~/.claude.json`。最多 15 秒，无论通过、退出、停在确认框、超时还是 hc 出错都 kill 并 rm，残留数写进这一项；停在确认框（`blocked`）是单独的失败文案「Agent 启动时停在一个确认框上，打开任务看看它问什么」，不报成超时；daemon 启动时也扫一遍 `heya-doctor-*` 并清掉。同时只跑一次体检，进行中的请求复用同一份结果。退出时记退出码、信号、原因和屏幕最后 20 行；第 8 项从 heya.db 的 `agent_start_exits` 和路由器的 `StartExits` 取数，不扫日志，卡住和出错按 App 任务栏目的同一份判断（`src/channels/app/task-columns.ts` 的 `ColumnReason`：`error` 计出错，`stuck`、`quiet-stuck`、`long-command` 计卡住）计数，`data.taskId` 是任务页该选中的那一个。第 9 项连不上时不给按钮。第 3 项的账号问题给 `account`，Mac 打开设置 → 设备；Agent 登录给 `login`，`data.agent` 决定登录哪一家。第 1 项的启动项只看本机服务模式的 daemon plist 在不在、`launchctl` 里加载没有（主机 `ai.heya.daemon`，从机/备用机见下条 `launch-mode.ts`），不比对内容（朋友版由 Heya App 写）；第 9 项先查 Heya 账号实际连的服务器（cloud.json 的节点，任一节点答得上就算通），中转站只在配了时才查、才提，没配就完全不提，引擎给了更新地址才顺带说；第 10 项只列设置 → 权限页的两样——任务会话（按 `hcBin` 找记录）和 Heya 后台（`process.execPath`），别的程序记录不算，没有记录写「还没读到」。App 接口 `POST /api/doctor`（参数可选 `answer`，返回 `{at, version, checks}`，见 `docs/app-api.md`），命令行 `heya doctor --heya [--json] [--answer]`；诊断 JSON 另带 App 自己的 `appVersion`（版本格式），`version` 仍是引擎 heya 的版本，Mac 体检标题显示 `appVersion`；界面在 Mac 的「反馈」页和帮助菜单，iPhone 这次不做。
- 体检认服务模式（`src/setup/launch-mode.ts`）：`~/Library/LaunchAgents/ai.heya.peer-daemon.plist`，或 `ai.heya.standby-daemon.plist`（在 LaunchAgents 或 standby.sh 用的 `~/.heya-standby/launchd`）的 `HEYA_HOME` 指向本 HEYA_HOME 时按从机/备用机查 `ai.heya.<模式>-daemon`、`ai.heya.<模式>-hc`（只看装了、加载了，不和 `heya setup` 渲染的比，也不查 relay）；否则查主机的 `ai.heya.daemon`/`relay`/`hc`。Heya 体检的后台启动项同理。
- 任务放弃一轮时没关成旧会话（多见于跨机失联，见 design.md「任务会话跨机」）：`router.ts` 的 `giveUp` 经 `src/agent/owed-restart.ts` 重启，抛错就记进 `agent_owed_restarts`（`src/store/owed-restarts.ts`，独立表、首次用时建；本机任务重启抛错也记）；`dispatchTask` 在换会话、换选项重启和送消息之前先补做，没做成每 30 秒重试、期间只跑起不来的 10 分钟期限。
- 下一轮前的重启或换会话一直失败（herdr 不通、那台失联、工作区关不掉）：以前每秒重试一次、`pendingAction` 不清，排着的话永远不送，任务也走不到起不来的 10 分钟期限。现在由 `src/agent/stuck-restart.ts` 的 `StuckRestarts` 按会话行每 30 秒再试一次（事件 `restart`，结果 `restart-failed:N` / `end-failed:N` / `maintain-failed:N`）：换选项的重启（`restart`：换模型或档位、掉登录、`heya task web`）连败 3 次就清掉 `pendingAction`、告诉，排着的话照常送给原会话（晚约一分钟），新选项等下次重启或换新会话才生效；任务换会话（`new`、换目录）查不到旧会话状态或关不掉旧会话时一直每 30 秒重试（之前见过忙、后来空闲的不再重置期限），满起不来的 10 分钟按「旧会话 10 分钟都没关掉」放弃这几条（`giveUp`，任务留着）；主会话换会话、退回备用座位（`maintain` 里的 `end`）抛错时一直每 30 秒重试，连败 3 次给老板发一条「换新会话没换成」。只在内存里计次，daemon 重启后从头算。重启做完只在 `pendingAction` 仍是 `restart` 时清它（`clearAgentPendingAction`，：重启那几秒里老板发的 `/new`、`/seat` 不再被一起清掉）；主会话正换到备用座位（`fallback`）时 `/new`、`/seat` 不覆盖它，回一句换好后再发；关闭、停止任务时关会话也走这里的每 30 秒重试（那台失联时不再每一轮都等满 ssh 超时）。待重启期间钩子照旧不插话（`hook-deliver.ts` 的 `deliverWanted`、`hook-server.ts` 的 `deliver`），重启做成或放弃后恢复。

- 老板在任务当轮明确要求另开新单时，任务直接用 `heya task start`，无需先查列表；`task --help` / `-h` 免认证说明用法和权限，列表等操作被拒只说明该操作的限制，不把新建任务说成禁止。
- 同一目录同时只让一个任务改（见 design.md 同名一节）：`src/agent/dir-lock.ts` 的 `DirLock` 按工作树根加锁，任务一轮从放进去到没有排着和在途的话为止占着；同一工作树里别的任务这一轮还在做、或 aiw 在那里跑写派单时，后来的进「等目录」（`AgentRouter.dispatchTask` 里在 `send` 前问 `wait`，话留在队列、起会话期限不计时），按开始等的先后放行。记录在 `src/store/task-dir-lock.ts`（`task_dir_waits` 谁在等、`task_dir_free` 只读或自有工作树），App 列表和详情带 `dirWait`，`POST /api/tasks/<id>/go` 放行；`heya task start --ro|--worktree` 不加锁，调研和项目档案任务自动只读；跨机任务和共享任务目录不锁。
- 同仓库被占时自动开工作树（见 design.md 同名一节）：`src/agent/task-worktree.ts` 的 `TaskWorktrees`。`DirLock.wait` 在让任务等之前问 `branch`：仓库主工作树被占时，在旁边开 `<仓库>-wt-<编号>`（分支 `heya/task-<编号>`，写时复制带上被忽略的文件），任务目录挪过去、第一条话前加「[heya 设置]」说明（已有会话的按换目录结束、新会话带 rebrief）；不在仓库里的目录、链接工作树照旧排队。线上仓库（：daemon 自己跑的那份 heya，`TaskWorktrees` 的 `live`，由 `src/daemon/index.ts` 传入）不管被不被占都开：`DirLock.liveRoot` 认出登记在线上仓库、会话还没在那里跑过的任务（只读的也算，`--worktree` 的、跨机的不算），`wait` 先让它 `branch`，开失败的照旧在原处跑。任务关闭或停止后（及 daemon 启动时）`sweep`：只看 `task_worktrees`（`src/store/task-worktree.ts`）登记的，没有未提交改动且已合进原分支（含 squash）的移进 `~/.heya/trash` 并删分支，留着的超过 10 个进要事页「待处理」（键 `heya-worktrees`）；重新打开时工作树已删的回到原目录。

## 任务栏目的显示与体检

- 服务端按最终栏目生成列表、实时任务帧和详情的 `column`、`columnReason`、`icon`、`badge`。字段及旧版兼容见 [App API](../app-api.md)。
- 最新有效去向为 done 且晚于后台项的最后动静时，闲置任务分栏忽略该项。本机任务直接对比本机时间。跨机任务在发起端按任务、对端和纪元记录每项首次收到或内容变化的本机时间，用它与回报收取时间比较。相同项重传或重排不刷新时间。与 done 同毫秒收到的项仍保留。没有 `activeAt` 时，按类型、标签、启动时间和服务标记识别同一项。旧库快照没有本机观察时间时保留原项参与分栏，收到首份新快照后开始计时。原有活动时限继续使用后台项时间。
- 跨机追问缺启动确认时，优先按收存时间、其次按转发时间，满 30 分钟才启用备用计时。正常确认、送达超时和实际回报仍按既有判断。撤回追问视为已用过本段的一次额度，释放并发名额。若仍满足升级条件，从原发出时刻满 30 分钟升级。
- 后台只在内存保留最近一次对外任务列表及各任务详情实际输出的分栏字段。约每 30 分钟检查图标、徽标是否与栏目相符，并用只读连接检查超时仍停在 asking 的任务，替身任务（`via='peer'`）的追问由发起机负责，执行机跳过该项。异常记 `app task-invariant task=<id> rule=<名>`。留给日报允许长期等待。
- Main chat 可运行 `heya task requeue-expired` 查看当前去向为 ask/do 且去向说明或事项提到审批卡过期、超时未批的空闲任务编号。跳过锁定、安全拦截、代其他电脑执行的任务及已有更新请求的旧去向。加 `--send` 才通过主会话的常规转告路径发送 Heya 提醒，消息用转告前缀标识来源，关联发起该操作的主会话请求，无请求时拒绝发送。同一去向成功入队后再次运行不会重复发送。

## 任务回报提醒

（2026-11-27）：任务回报、进入「需要你」、审批、提问和计划确认都不走 Bark。回报和待办在 Heya 内显示，Mac 的系统通知按任务和原因去重。独立手机提醒的范围见 [Bark 提醒与 App 链接](../app-api.md#bark-提醒与-app-链接)。

## 锁定任务

老板在 Heya 新建任务时可以把单锁定到勾选的厂商（座位表新字段 `maker`）：只有这些厂商的模型干活，heya 主会话的 Claude 和别家模型都接触不到单里的内容。设计和挡不住的环节见 `docs/design/tasks.md`「锁定任务」。模块：`src/agent/task-lock.ts`（开单检查、派单守卫、锁定版提示词、给老板的告知）、`src/store/task-locks.ts`（`task_locks` 表，触发器禁改禁删，读时不建表）、`src/agent/task-audit.ts`（`heya task audit <编号>`，只给老板终端）。卡口：开单（`startTask`）、起会话（`session.ts`，锁外座位不起，hook 带 `--locked` 让每次工具调用都交 daemon 判）、工具调用（`hook-server.ts` 的 pretool：拦已知模型命令，派单只许锁内座位且带 `--no-fallback --no-findings`）、出口（回报只记 answered 不进主会话、没有「交给 heya」、Mac 系统通知使用通用文案、浏览器操作不交复核模型）、批量读（主会话 `task list`/交接只给编号，`heya history`、`heya reflect`、每日复盘收集跳过）。Heya Mac：新建任务的「Lock」菜单（`GET /api/tasks/lock`），锁定时座位只列锁内主导座位、不显示派单选择、读完告知才能开单；锁定单的输入框不要灰字续写，本地补全不收锁定单的话。决定：「允许其他厂商」关着、只锁一家厂商时，主导座位不再要求私密——`src/agent/task-lock.ts` 的 `leads` 去掉 `seat.private`，`private: false` 的 Claude Code/Codex 座位（小浣熊账号池等）也能主导；`lockChoices` 的 `lead`、`checkLockStart`、`lockedSeatRefusal` 和 App 的 `GET /api/tasks/lock` 随之放开。派单只在锁内厂商、出口守卫、隐私检查等其余卡口照旧。

朋友版打包（改）：默认用 Developer ID 签名、送苹果公证并钉票据，接公开更新、可产出发布目录，凭据存钥匙串（从临时签名版升上来时把 `~/.config/heya` 里的文件搬进钥匙串）；临时签名（`HEYA_DIST_SIGN=-`）只用来试，接更新但不产出发布目录，凭据存文件。

任务回报：做完直接进 Done。待看层、任务 `review` 字段和 reviewed 接口已删除，未打开的新回报仍按已读机制展示。

## 任务间只读排查

`history task/trace/search --task/show` 解析目标后，对普通任务使用 `checkTaskHistoryAccess`：老板本人、原先可读取的私密主会话、私密任务会话允许；频道和无效令牌拒绝。`show` 必须从会话行解析出 `task:N`，不能靠调用参数自报类型。所有指定任务的入口继续经过 `taskLock` 检查。`checkHistoryAccess` 保持原样，主聊天、无范围搜索、`search --session`、reflect/review 不向任务开放。非私密座位仍不能读取；未配置隐私标记沿用原先的兼容规则。任务间可读所有普通任务，编号不是授权凭据；不放开写入、审批或代操作。

## 计划步骤验收

`heya task plan --done` 必须且只能附 `--check '<命令>'`、`--evidence <文件绝对路径>` 或 `--unverified '<理由>'`。`store/plan-acceptance.ts` 只读 hook 当前会话 transcript，精确配对计划报出之后的 shell 调用和成功结果，不执行验收命令；存 `acceptance`，命令和输出经 redact，输出取末尾 8 行、最多 4000 字符。证据检查普通文件存在非空；没验保留理由。`agent_task_plans.reportedAt` 与更新勾选时间分开；旧数据缺字段正常读取。`end done` 拒绝当前计划未完成且未 drop 的步号，不改 ask/do/external、文字兜底及守卫。列表/详情均返回步骤和验收，跨机镜像保留当前轮验收。Mac 悬停看证据，iPhone 点开看；没验显式区别于已验。验收：`task-plan-acceptance`、`task-plan-rounds`、`task-destinations`、`report-end`；两端计划视图测试。

复查：Claude `run_in_background: true` 不算命令验收，提示前台重跑。Codex 兼容旧 function_call，并由 `store/plan-exec.ts` 静态读取新版 custom_tool_call 的 `text(await tools.exec_command({...}))` 单次调用；只收字面量选项和字符串 cmd，重复字段、多命令、动态表达式或无法解析均拒绝，不求值。custom_tool_call_output 仅取唯一 JSON 结果的 `exit_code === 0` 和 `output`，按 call_id 配对；输出仍先脱敏。两端没验步骤仍打勾，勾与文字用次要颜色，文字后写「· 没验：理由」，计数不变。

## 定时事项的时区显示

主会话人设写明定时采用的配置时区，提醒本机 `date` 可能使用另一时区，并引导排定时前用 `heya schedule list` 查当前时刻。任务运行 `heya task rules schedule` 和查询 `heya schedule list` 时即时显示配置时区和当前时刻，空列表也显示。审批卡及保留原卡正文的审批回执在本机时区与配置时区不同时显示下一次执行的本机时间，跨日时附本机日期。`--after` 只有任务完成条件。

一次性迁移用 `node scripts/retime-schedules.ts --home <目录> --to <IANA 时区> --shift <小时> --ids <逗号分隔的编号> --config-keys <逗号分隔的键>`。默认试跑，`--apply` 先备份配置和数据库，再改所选规则、配置时区及指定的 `backup`、`review`、`schedule:<id>` 钟点。用 `--home <目录> --rollback <清单文件>` 恢复这些规则及备份中的整个配置。工具完成后需重启 daemon 才生效。

可重复传入 `--config-text <旧句> --config-text-to <新句>`，按各参数的出现顺序配对。旧句在 `config.json` 的原文中必须恰好出现一次，旧句和新句都使用 JSON 转义后的文本。试跑列出每项替换，应用及回滚和其他配置改动一起进行。

## 有停止条件的定时事项

`heya schedule add … --until <条件> [--days <1..90>] <要做的事>`：条件限 1–1000 字，默认盯 30 天；仅支持每天、工作日、每周的周期事项。未带 until 的定时保持原样，days 不可单独使用。每次投递提供运行编号，模型在结束前执行 `heya schedule result <运行编号> unchanged|changed|found <说明或依据>`；found 必须提供链接或原文摘录。结果绑定实际请求，不能替别的会话报，重复同结果幂等、不同结果拒绝。漏报按 changed 处理。

unchanged 保留对话和要事记录，不计 digest、不推手机；changed 与 found 优先经 `agent.cliAlert` 单独发送手机推送，没配才退回 `app.notify` 的 NotifyHub watching 事件，都没有只记日志，phoneWatching 时跳过。found 推送包含依据，并将定时停为可恢复状态；`heya schedule resume <编号>` 在老板本轮授权下恢复 30 天。同日运行记录不清理，因此重启和恢复均不重复跑。

到期暂停投递，通过现有问题卡询问「再盯30天」「不盯了」，同时发 watching 通知；三天未答即停。期限及问题关联持久化，后台重启不重问。续盯从回答时间起算。schedule list 显示条件、剩余天数和停止状态。跨机结果通过既有签名账本回发起端，最终回报的 done refs 用于完成轮次与漏报兜底；不把转发时写下的 answered 当作模型已完成。 跨机新建带 until 的事项，发起端回复必须明确带 `watch:true`；缺少标记时执行端立即撤销该事项并提示发起端需更新（撤销未确认则明确报错），首次发送与断线补发均检查。旧版拒绝 schedule.result/resume 时同样提示更新，不再只报请求无效。

- 已关闭组默认按 closedAt 倒序，同值编号倒序；缺失退回 max(createdAt, reportedAt)，行时间有 closedAt 时显示关闭时间；创建时间排序及其他组不变。

## 任务页话题分流

`app.taskTopicRouting.enabled` 缺省关闭。App 任务消息先由 `store/task-topic-routes.ts` 持久接收和去重。只有通过前置闸的输入框消息留在收件表待判，后到的任务请求先结算待判消息。前置闸：带附件但有文字的按文字判，附件随消息进子任务，只有附件没有文字才直通；开着未答的问题卡或审批卡时直通（视为在回答卡）；上轮报了 ask/do 只是回报里问过，照常判（小模型看得到那条回报，实测 30 次回答句全部留原任务）；待判期间才写入的 ask/do 仍取消分流资格。待判消息收下时就预留附件，结算转给最终请求，撤回释放；文件失效时只送文字并注明。分出来的子任务和普通开单做同一个隐私判定。跨机任务（在另一台电脑上运行、`machine=peer:*`）也照常判（ 复查）：上下文用本机同步来的回报，远端同步来的替身审批卡开着时直通，判断期间新到的替身卡取消分流资格；分出的子任务按普通规则在本机开。本机代另一台执行的任务仍直通，由那台判。待判时任务被关或停（本机关、远端关、或绕过改状态入口的直接改写），消息都按原路径落进原任务，再像本机关单放弃已排队消息那样标为放弃（uncertain/abandoned）：原话和附件留在任务页，重新打开不会自动发出；只有任务整个不存在才撤回。换机时作废旧机器的替身卡。执行端的问题卡（agent_questions：只有故障停单卡，AI 的提问和计划在任务会话本来就被拒）经提问卡往返在发起端出替身问题卡（docs/design/computers.md），开着时同样直通（`hasPendingAgentDecisions` 按任务查，视为在回答卡），任一边结束另一边跟着撤。等待卡及本轮 ask/do 的写入永久取消当前消息的分流资格，关单与停止在同一事务里先按原路径结算。待判项沿用队列撤回和立即发送。

`agent/task-topic-routing.ts` 复用小模型，最多两个并发判断，从接收起总预算 5000ms（2000ms 时实测约三分之一的真实消息超时）。提示词只在消息离开上下文也能独立完成、且与任务目标无关时判新话题。只有明确的新话题才能在一个事务里提交子任务、标准首条请求及最终归属。子任务按普通开单准入，不传父任务的目录、权限、批准和上下文。重启时未决消息按原路径结算，回退旧版本前应关闭开关并确认待判项已清空。

## 父任务等待子任务

父任务自己的栏为 waiting、done 或 closed 时，只要任意层未关闭后代处于 running，或 waiting/undelivered、waiting/asking、waiting/approval-reported，或 waiting/scheduled 且全部未完成定时均为一次性 at/after、不等待祖先任务完成，父任务跟随所选后代归 running 或 waiting，columnReason=child；需要老板处理的 you 仍优先。多个后代先选 running、再选 waiting，同栏按任务编号升序，列表和任务页共用 workingChild；done/closed 不维持父任务进行中。childRunning 新增 column（running/waiting）；旧服务端缺字段按 running 显示。重复定时、等待祖先完成或无法确认规则的跨机定时不提升父任务。waiting 时后台的 childRunning 和 taskActivity 均不带 step，列表行写「子任务在等别的 · 标题」，不附旧步骤；running 时照旧写「子任务在跑 · 标题」并可附当前步骤。taskActivity 同样优先选 running 后代、再选 waiting 后代。父任务跟随时，子任务仍按自身事实归栏。

Codex 会话报 external 时须有未完成定时，或本任务及后代有当前待批卡（Claude 同样可用）。卡片依据限审批卡和 plan 提问卡，跨机仍可使用有效权限快照；Claude 本轮后台活仍由 Stop 登记、显示时核实。后台事实由 `agent/task-background.ts` 统一读取，跨机列表也计入；在线状态沿用电脑目录，失联不计远端后台，旧库缺表按无后台读取。

（结构化声明， 更新）：报 ask/do 必须带 `--item "<事项>"`，CLI 缺事项即报错。只写用户本人能处理且阻塞后续的事。建议另开用「要你定：」请用户拍板。可选复查和普通建议写进回报正文，做完就报 done。后端优先采用独立 item，普通 note 只说明本轮去向。旧记录缺 item 时，从本轮回报提取相应的第一段有效事项（ask 取「要你定／问你」，do 优先取「要你做」，其次取未按的「交给 Heya」按钮事项）。正文推断使用同样的取词规则，未按的「交给 Heya」按钮单独提供点击事项。提取的事项去掉前缀、合并换行，最多 120 个 Unicode 码点，超长以「…」结尾。没有回报时保留有效的 ask/do。有回报但仍缺事项的旧 ask/do，有未完成定时或非服务后台活时归 external，否则归 done。时间线保留原有降级标注，无去向追问不因此触发。审批卡独立判定。列表和详情用 `activity.why` 显示事项，子任务保留编号。同一轮继续使用现有 destination 的 item 字段，跨机沿用原协议。

（复审修正）：CLI 的 --item 支持分开传值及 --item=值，仅用于 ask/do；显式空值拒绝，超过 1000 字提示「事项最多 1000 字」。去向表每次使用时检查结构，确保事务或 SAVEPOINT 回滚迁移后可再次补列。子任务给主任务的事项行沿用本地化词条，回报已有同一行时不重复；未按的「交给 Heya」子任务也让主任务停下等答复，与子任务所在栏一致。

## 子任务列表归属

老板在 Heya 亲手关闭或批准 `heya task close` 时，沿 parent 向下最多 11 层、防环，把仍为 running/idle 的子孙一起标为 closing，运行中的会话由原关闭流程结束，跨机任务由原派发循环发送 close；穿过已关闭的中间任务。对 closed/stopped/stopping/closing 上级再关闭也清理开着的后代，上级自身不变、不重复回报；没有开着的后代时保持原关闭响应（closed 成功，stopped/stopping 拒绝）。连带关闭的后代只标 closing，不向主会话逐条回报；跨机上级转交远端前先在本机事务中标记后代。本机没有跨机转发能力时跳过别台的后代，不标 closing；审批卡与关闭资格判断使用同一过滤结果。审批卡仅在有开着的子任务时注明批准时新开的子任务也会一起关。daemon 的电脑操作接线强制保留三个参数，搬家关闭的 cascade=false 原样传到 router。别台上级没有开着的后代时，closed 返回 200 且不再转发，stopped 返回 409。搬家停旧副本（含重试）只关旧副本，不连带；跨机转来的老板关闭仍连带。后台 giveUp 和 stop 不连带，不改做完不自动关。

子任务归最上级任务会话，不单独出现在列表；沿 parent 最多 11 层（直接上级再往上 10 跳），不受祖先开关影响。缺失上级记录时退回链上最后一个存在的任务；直接上级不存在则子任务自己出行。遇到环以环内最小编号为最上级，该任务自己出行。未关闭后代通过 childNeeds（ESCALATE）或未答卡需要老板时，最上级 column=you；decide/do/reopened 原本由开着的上级处理，直接上级为 closed/stopped 或记录缺失无法转达时也算需要老板，columnReason 保留子任务原因，列表、看板和详情 activity 同判。有符合既有 workingChild 规则的运行/等待后代则 column=running、columnReason=child 并带 childRunning；后代全做完仍为 closed，子任务未读回报不另提示。已关闭最上级超过历史窗口时，仍为开着的后代补回入口。只改变展示，不改任务数据；详情 parent 永远为直接上级。Mac/iOS 有 column 时按 column 分组，被提升的关闭任务显示最后活动时间。childNeeds 条目带 column=you；旧后台可缺省。Mac/iOS 在 column=you 时将 decide/do/reopened 分别显示为「要你定／要你做／重新打开」，缺省时保持旧行为。只看直接上级能否转达；更上级关闭不妨碍直接上级答复，直接上级自己再问老板时才提升其需要。

- 任务的实时终端（设计见 design.md「Heya iPhone 打开任务的真实终端」）：`src/agent/hc-attach.ts` 讲 herdr-core 的成帧协议（本机 unix socket 或 ssh `nc -U`）；`src/channels/app/live-terminal.ts` 管 `GET /api/tasks/<id>/live` 和 `keys`、`live/paste|input|resize`（只看、按键、接管三档，接管两分钟无输入就结束）；`src/daemon/live-terminal.ts` 在 `agent.runtime` 为 `hc` 时装配；接管记录在 `src/store/task-takeovers.ts`（自己的表，首次用时建）。

任务撤销：撤销按钮打开「撤销上一步 / Undo last step」（只撤 AI 最后一步，之前的对话保留）和「撤销上一轮 / Undo last turn」（撤掉这一轮，原话回到输入框）菜单。POST undo 接受 mode=step|turn，默认 turn；详情 undo 保留旧整轮字段并新增 step/turn 两份可用性。Claude 一步是最后一条非 sidechain assistant（同 message.id 的多行一起）及后续行，从该步第一行截断；若是用户原话后的第一步，则从原话行截断并回填，否则也返回用户原话。按被撤步的时间范围隐藏任务时间线、保留数据库历史；工具确认仅列被撤范围。其余整轮行为不变。
任务跨机撤销：`computers/task-undo.ts` 提供实时 offer 和同步 execute（签名路由 undo-offer/undo，按 origin/task/epoch 校验）。执行端调用 router.taskUndo，复用本机分叉、停进程、revision 与工具确认。发起端按任务、对端与纪元在内存缓存最近查到的 offers 和查询完成时间；详情立即返回缓存，没有缓存或超过 30 秒时 supported=false、reason=undo-checking。同时后台查询（连接在内最多 3 秒，同一任务同时只查一次），完成后更新缓存，结果变化或从过期恢复时沿现有 tasks SSE 通知 App 刷新；失败缓存以 undo-timeout/remote-unreachable/undo-unavailable 降级。POST 最多 15 秒，仍由执行端实时校验 revision，不以缓存授权。撤销成功同步隐藏范围、返回原话，并经现有 outbox 持久同步隐藏范围，响应丢失仍收敛。执行端回报带原始时间，发起端记 report 时间和已撤范围，拒绝迟到的被撤回报；请求映射独立保留，不随 computer_heard 消费。无文件回退、历史删除或 App 界面改动。验收 `task-undo.test.ts`、`app-tasks.test.ts`、`computers-handoff.test.ts`、`computers-peer.test.ts`。
任务撤销自动叫醒与原因：最近老板请求之后的不同 promptId 自动叫醒属于该轮延续；撤一轮从用户原话行截断并隐藏其后时间线，撤一步仍定位最后一条 assistant，工具清单覆盖选定范围。offer 的 autoWakeups 统计所撤范围涉及的叫醒，确认追加次数，revision 绑定叫醒集合；最新老板请求优先。不可用 offer 返回逐条 reason，跨机透传执行端原因，两端灰按钮以中英文解释具体原因（Mac 悬停、iPhone 长按）；草稿和忙碌状态也说明原因。API 完整字段及代码见 docs/app-api.md「撤销任务上一步或上一轮」。不改分叉文件写法、不回退文件、不删历史。

## 等待原因

 第二段按[等待原因契约](../design/tasks.md#等待原因-waitreason1372-契约)实现。任务列表和实时快照共用 daemon 算出的可选 `waitReason`，任务分栏仍用 `column` 和 `columnReason`。跨机原因复用约每 5 秒扫描一次、变化才发送的任务 `state` 快照，本机原因沿现有 SSE `tasks` 帧推送，OSC kind 随已有终端采样收下。任务列表「需要你」栏的红点沿用按任务计的口径，Mac 菜单栏数字沿用逐卡计。

`waitReason` 是  的 `activity.why` 的当前原因来源。Mac 和 iPhone 的「需要你」任务行只显示  的 `activity.why`，同一句带登录电脑和状态可能过时提示。其余栏显示 `waitReason` 文案，「在等别的」有 `waitingFor` 时优先显示原有定时行。详情顶部的原因、对象和操作由  的 `activity` 呈现。

消息未送达沿用  的分栏优先级。列表和详情先看首个需要你的后代，再看任务自身；若选中的分栏原因为 `you/undelivered`，`activity` 用送达时长、目标电脑和该消息的操作。可重发、撤回可撤的那条消息或确认关闭任务，无法撤回时显示相应提示。仍在送达时限内的子任务留在「在等别的」。送达状态独立于 `waitReason` 七类原因，同一来源任务若有过时提示仍并入该行；同一来源任务若同时要去某台电脑登录，`why` 先写「要去 X 登录」（不登录，重发也进不去），送达时长、重发、撤回、关掉照留（父 定）。 同一任务已确认停在会话原生权限框（OSC permission）时，排队的消息不遮盖批准原因。Heya 在「需要你」引导用户打开任务终端，确认同意后选 Yes。确认框清除后按原送达状态重算。跨机以执行端确认消息实际进入会话为准，转发或接收回执只说明消息在路上。

权限框只覆盖同一任务的送达提示。跨机快照过时或对端沉寂时，仍按原送达状态展示。本机的步骤或钩子活动晚于采样时，旧权限框失效，未知状态的采样不刷新它。数据库分栏可读当前跨机快照。本机内存中的观察不随数据库持久化。执行端撤回的请求仍结清投递记录，但不作为进入新一轮的证据。

本机终端自己发起的轮次没有在途批次时，若排队消息因旧会话忙碌而等待换会话，路由器对已观测到的 permission 约每 30 秒重新采样。确认框仍在则继续显示，采到离开确认框后按原分栏规则重新判断。任务列表和详情每次请求对每个任务只计算一次等待原因，读取失败时记录异常并按原分栏事实生成列表和详情。

Mac 和 iPhone 共用同一条规则：仅有会话等待观测、且没有有效卡片或仍有效的卡住通知时，只在任务那一行写明原因。已确认的 Claude 权限框挡住排队消息时适用上一段规则。

## Anthropic 安全拦截

Claude Code 的 Stop、StopFailure 和会话记录补收识别安全拒绝。结构化 hook 或 `model_refusal_fallback` 记录中的非空 `apiRefusalCategory` 会触发停住。合成的 assistant API 错误条目也接受该字段，或用正文中的 `safeguards flagged` 识别无类别的拒绝。普通回复和工具结果中的字样不参与判定。`cyber` 类别或无类别的合成 API 错误正文明确写出 `Cyber safeguards flagged` 时显示为网络安全拦截。缺少提示 ID 的 Stop 遇到后台通知唤起的新一轮时，从该通知后开始查找拒绝。`task_safeguards` 与错误回报、在途及排队请求的结束同事务提交。自动续接、故障重试、主会话和任务补话都受这一状态约束。本机停住或发起端跨机补记成功时，按任务编号投递本机告警，优先走 Heya。同一次拦截只提醒一次，告警去重或限流只记日志。提醒和回报带任务编号、标题与脱敏说明，请用户回看任务正在做的事，决定换个做法或停止。Heya 在「需要你」给出具体决策事项，只有 Heya 里的人工重开或直接发话解除，原会话的续接标识作废，下一轮另起会话。换模型后当轮仍在执行时不经工具钩子送补话。拦截期间到点的定时不入队，一次性事项记为错过，周期事项跳过本次。

## 自动驾驶

「新任务默认开自动驾驶」出厂关闭。开启后，Heya 直接新建和主会话按本轮用户原话新建的本机未锁定任务默认开启。子任务、定时或系统触发、交接轮次和远端任务保持关闭。所有者可在新建任务时开启，也可在 Heya 任务页切换本机任务的开关。已通过的当前轮在「已完成」展示，关单走所有者入口。自动驾驶任务的「要你定」「要你做」沿用普通分栏规则进入「需要你」。日报按后台时区截点汇总，详见 [自动驾驶设计](../design/autopilot.md)。

自动验收使用 daemon 准入记录和 aiw 运行账本核对只读评审。每张发生写入的工作单都需要本轮的独立评审。默认、受保护或无法核实的推送目标保留审批卡。

仅请老板批准审批卡、评审卡、推送卡或合入卡的 ask/do，按本任务及后代当前的待批状态显示「需要你」。卡已处理后，有活动按原规则显示「进行中」，否则按原有等待证据归栏，无其他证据时显示「审批卡已处理，等任务接着报」，归 `waiting/approval-reported`。子孙没有处于 running 的任务时，距最近回报、去向、活动或本任务及子孙的审批卡决定／plan 提问卡答复满 30 分钟时归 `you/halfway`，不触发去向追问。普通问答、操作请求和错误照旧。父任务按既有规则跟随在跑或等待的后代，跨机待批状态仍由当前卡或有效权限快照提供。两者都没到时，转发记录只能证明请求送达或执行，无法推断对端有卡。

任务分栏按最近 30 分钟的步骤、开轮、后台活动和子任务活动判断。消息刚排队时有 60 秒启动宽限，期间归「进行中」。执行中的任务超时无活动时直接进入「需要你」，带处理动作。空闲的本地和跨机任务的后台活失去近期活动证据时归「在等别的」；Heya 先问任务，确认送达且发出满 30 分钟仍没回报才以 `long-command` 进入「需要你」。目录锁和仅等待的子任务归到「在等别的」。Claude Code 的 Stop 清单与本轮转录里的后台启动回执共同记录后台活，完成通知移除对应记录。后台活是否存在与它最近是否在动分别判断。
