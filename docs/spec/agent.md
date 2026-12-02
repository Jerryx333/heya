# 分身与会话

## 仓库写入、发布与删除守卫

- `guard.ts` 拆分 Bash 命令，并让新增规则识别 SSH 远端命令。`release-guard.ts` 识别部署、发布和上传命令，走现有老板审批。内置和自定义规则仍先于新增规则匹配。
- `repository-guard.ts` 只在 daemon 中做只读归属核验。免审批只核验可确定的 Git 命名远端和受支持的 GitHub 合入目标。直接传 Git URL、外部 SSH 命令或自定义接收程序的推送出卡。配置 `agent.guard.githubLogin` 后同时要求 GitHub 当前登录名一致。GitHub 必须同时确认登录身份，以及目标为个人所有的私有非 fork 仓库。网络查询各限 950 毫秒，同时到达的同仓库请求共用查询，未能确认时缓存 15 秒。断网、超时、查询异常或目标不明确均继续出卡。后续放行须取得新查询结果，涉及多个命令、远程 shell 或未知参数的写法直接出卡。事件分流的 `github-write` 保持优先。
- 任务直接推默认分支会被拒绝。使用 `heya merge` 提交审批，服务故障应急仍走推送审批。见 [合入主线](dispatch.md#合入主线)。判断推送目标时，不带冒号的源 ref 先按 Git 解析成完整名。默认分支名同时问 GitHub（仍限 950 毫秒）和读本地 `refs/remotes/<远端>/HEAD`：GitHub 及时答复以 GitHub 为准；超时或失败时，只在推送地址就是该远端唯一拉取地址时用本地记录；两边都确认不了就当作推默认分支拦下。本地记录在 GitHub 改过主线名后可能过期，这是为避免网慢时误拦全部推送接受的取舍（#1473）。
- 本机 POSIX Codex 仍经登录 shell 启动。在启动配置文件加载后，先把仓库的 `bin/agent` 和 `bin` 放在 PATH 开头，再启动 Codex。工具 shell 继承此环境，禁用工具逐次启动登录 shell，避免启动配置把回收站命令移出首位。`apply_patch` 送到钩子时，任务只读检查核对所有补丁路径，线上源码保护核对新增、修改、删除和移动路径。离线实测 Codex CLI 0.172.0 将补丁放在 PreToolUse 的 `tool_input.command`，钩子拒绝后目标文件未生成。

Windows 主聊天的 Claude Code 和 Codex 会话记录本次启动的模型、档位、账号环境与供应商参数摘要。后台重载后，摘要变化或旧会话缺摘要时，等当前轮和待办决定结束，再在终端空闲时关闭会话进程。下次发消息沿用原有续接规则，按新配置启动。

## 模块与入口

| 位置 | 作用 |
| --- | --- |
| `bin/heya-aiw` | 经包装脚本调用 aiw，座位白名单和超时由配置的工具命令经 `HEYA_AIW_SEATS` 传入 |
| `src/settings/` | Heya 设置都让 AI 能配（见 design/app.md「设置都让 AI 能配」）：`items.ts` 是设置项唯一清单（命令、覆盖的写接口和本机偏好、危险命令、技能里的说法），守卫规则（`settingsGuardRules`）和技能表 `skills/heya-use/settings.md`（`scripts/settings-check.ts --update` 生成）都从它来；`cli.ts` 是 `heya settings`、`heya team`、`heya ai`、`heya dispatch`，业务调 `src/team/change.ts` 等 App 路由同用的函数；`mac-local.ts` 写这台 Mac 的主题、任务页、崩溃报告文件，`heya privacy open`；`notify.ts`、`src/store/settings-rev.ts` 记设置版本，App 收 `settings` 帧当场重读。`scripts/settings-check.ts` 进 `npm run typecheck` 和提交前钩子：新加写接口、Mac 设置分页、Mac 本机文件或 iPhone `@AppStorage` 键没登记就失败。 |
| `src/agent/` | 分身模式：`router.ts`（请求分批、路由到主会话或任务）、`delivery.ts`（送达记号：送入前存回执、按 UserPromptSubmit 里的记号认领、只回升“提交未确认”、跨机纠正回执）、`send-batch.ts`（打字和启动参数两条送入路共用的拼批、转 sending 和回执）、`start-batch.ts`（启动参数带入的首批：等这次启动的 SessionStart、退回队列、120 秒从报到算起）、`input-box.ts`（纯函数：从纯文本屏幕判断 Claude 最后一个输入框里是不是这一批的字——本批记号，或行数对得上的 `[Pasted text …]` 占位——供打字路径闲时补一次回车）、`task-warm.ts`（老板开始写话时提前叫醒睡着的任务）、`session.ts`（起会话、续会话）、`hc.ts`（herdr-core 的适配；`herdr.ts` 只剩运行时接口的类型和 `HerdrError`）、`hook-server.ts`（审批、提问、派单检查）、`guard.ts`（守卫规则）、`persona.ts`（人设）、`tasks.ts`（后台任务）、`task-cwd.ts`（没给目录时推任务目录、改目录）、`rotation.ts`（换会话交接）、`provenance.ts`（消息来源盖章）、`dispatch-scan.ts`（派单前检查）、`approval-card.ts`（审批卡文字）、`background.ts`（从任务会话记录里读还在后台跑的命令和子代理，命令的标签用 agent 写的用途说明、没写才用程序名，子代理用启动它的 Agent 调用的 `description`（SendMessage 恢复的沿用），不给提示词；给 App 任务详情和任务列表的 `background`（`kind` 分 `command`、`agent`），也给路由器判断待命任务能不能休眠；另列出任务进程下面的 shell，只给路由器）、`session-model.ts`（从会话记录里读实际的模型和档位、有没有被安全机制换模型，给任务详情的 `actual`）、`usage.ts` / `task-usage.ts`（按单统计花费：从任务各会话的记录和 aiw 账本读 token、时长，按任务 / 派单、座位、模型汇总，给任务详情的 `usage`，读不到的记未知；读到过的存 `src/store/task-usage.ts` 的 `task_usage` 表）、`placement.ts`（SSH 电脑名录和执行机心跳的读取，`--machine` 点名用；新任务的自动选址已移到 `computers/placement.ts`，按各机综合余量比较） |

- Windows 的本机 hook 回调从接受连接起有 5 秒鉴权期限，最多同时容纳 32 个未鉴权连接和 128 个总连接。Windows 的 `heya init` 在 `HEYA_HOME/runtime/windows-install.json` 记录安装 SID、规范状态目录、hc 会话和 128 位随机后缀。后台启动或连接 hc、attach 提示和本机 hc 客户端共用 `\\.\pipe\herdr-core-h<后缀>-<会话>.sock`。旧配置沿用 hc 配置文件中的 socket 或默认管道。hc 服务器启动与 `terminal.run` 只传所需的 Windows 环境变量和 heya 显式设置的值。
- Windows 上监督器准备 hc、daemon 启动和本机 RPC、attach 建连都核验服务端 PID、创建时间、令牌用户 SID 和映像路径。新安装记录保留 hc 可执行路径，旧记录使用私有配置的路径。核验复用 PowerShell 进程，身份冲突或核验失败时拒绝发送。
- Claude 任务会话收到自己的 `<task-notification>` 时记录 prompt ID。匹配的 Stop 或 `idle_prompt` 可结束这轮，即使没有请求批次。没有在途批次时任务回到 idle。若终端仍因后台活显示忙，路由可继续投递队列；新的提交或进程启动会清除这次空闲证据。迟到的结束事件不能放行较新的通知轮次。
- Windows 上 Codex 的终端投递先通过 hc 的 `terminal.attach` 等括号粘贴和 detach 帧的写入完成后断开，按粘贴字符数等 500–2000 毫秒（500 字以内等 500 毫秒）再走独立的 `terminal.keys` Enter。首次按键调用返回约 10 秒后，若同一会话代次的批次仍待确认，且空闲终端的最后一个输入框还显示本批记号（含终端折行）或字符数与本批相同的完整粘贴占位，可以补按一次。读屏 RPC 失败时每 10 秒再查，直到 120 秒期限，失败日志的 `reason` 只记录错误类别。粘贴写入无法确认时跳过首次回车，也进入同一查屏流程，原批保留且不重贴。补按前落库，送达仍以 UserPromptSubmit 为准。后台用 JSON 记 `event=windows-codex-prompt`，字段包括 `logical`、`batchId`、`sessionRow`、`startGen`、毫秒时间戳 `at`、阶段 `stage`（`paste`、`enter`、`enter-retry`）及结果或跳过原因 `result`。
- Windows 主聊天的 Claude Code 同样将粘贴和回车拆开。hc 状态为 idle、done 或 unknown 时，当前代次须已收到 SessionStart、可见输入框为空，后续轮次还须有上一轮已结束的后台记录。实际粘贴前再次核对输入框。正文和末尾标记分两次括号粘贴，正文折叠时标记仍可见。首次和补按回车都要求可见输入框内有本批标记。配置变化触发自动关停时，三种状态均须核对空输入框，并在读屏前后核对会话代次、轮次和在途请求。有 prompt ID 时，只有同代次且 ID 匹配的成功、失败或已确认中断可结束这一轮。没有 ID 的本地提交只接受同会话、同代次、钩子采集时间不早于提交的 Stop 或 StopFailure，批次仍按原回执规则结算。确认旧终端退出后，新代次从空闲轮次开始。后台按批次记录粘贴、回车、补按和钩子认领。
- Codex API 账号的「工具默认」在匹配到有模型预设的 Responses 端点时，使用该供应商模型。桌面会话和引导验证共用这条规则。
- 任务消息的送达确认（见 design/agent.md「入站」）：不再逐字比对提交原文，也不再仅凭转录没出现就全文补发。heya 每批送进终端的文本末尾加独立一行 ASCII 记号 `[heya-delivery:v1:<随机>]`，记号前一行是「下一行是传输记号，不用回应，也不要复述」；送入前在同一事务存好记号与请求集合、会话行、启动代次、协议版本（`agent_delivery_receipts`、`agent_delivery_requests`）。只有通过现有 token 校验的 UserPromptSubmit 里的记号能认领这一批（粘贴包裹内也算，多个记号归同一轮），带记号的新批只按记号认领；只有仍 `pending` 且 `batchId` 对得上的回执能认领，已 `submitted` 的旧回执重放不能改写重发后的新批。满 120 秒没认领标 `uncertain` 并记原因（`/stop`→`stopped`、StopFailure→`execution`、打断→`interrupted`、idle_prompt 没回复→`answer`、spool 放弃→`other`、120 秒→`delivery`），只有“提交未确认”（`delivery`）能由同一会话行、同一启动代次的记号回升到 sent，再由双方 ID 都存在且相等的 Stop 改成 answered；工具活动、无 ID 的 Stop、模型复述记号都不算。回升回的旧批与后来的新批可同时在途，Stop/StopFailure/idle_prompt 按请求上持久记下的 `promptId` 收自己那一批，转录收尾在 `closeTurn` 去重时不让批停在 sent。回升只撤销那一次送达误报的任务出错展示（本机由 `uncertainSource` 推出回报 ID，仍是最新回报时才加一条更正），不掩盖后来的真实错误、不重开或更正已停止/已关闭的任务；交接摘要迟到确认仍走专用出口。模型复述成独立一行的记号在回复、任务回报、交接摘要和 rebrief 里剥掉。没有记号的提交不认领任何批次，不再保留旧批的原文比对。从引入送达记号前直接升级上来的「已 sent、既无记号也无 hook 记录」旧批是唯一例外：Stop/StopFailure/idle_prompt 的 ID 与请求上记下的 `promptId` 双方都有且相等才收尾；缺任何一方就不认领，agent 空闲、这一轮结束时由看守标 `uncertain`（原因 `answer`）并提醒一次，不卡队列、不重发。忙时经 hook 插话的批次本来就没有记号，按 hook 送达记录认：请求记了 ID 就必须与事件相等，没记 ID 时只有它仍是本会话最新的在途批才认。跨机的记号由执行端生成和认领，报告回执和 `delivery-corrected` 都带执行端的 `source`，发起端校验来源机器、epoch 且该 `source` 仍是目标回报后才撤销。native-api 不加记号、行为不变。新会话的首批走启动参数（见 design/agent.md「入站」）：程序名和参数后面加 `--` 和原文，回执按这次启动的会话行和启动代次在起进程前写好；整条 `-c` 超过 256 KiB 或原文含 NUL 时不带，起来后照常打字。只有 `terminal.run` 明确没执行（core 拒绝、run 前失败）和 `agent_exited` 后补收仍 pending 才算确定没送到；run 之后的错误按「可能已带入」保持 sending（`HerdrError.ran`）。放回队列前，进程可能还活着的必须先关掉这次启动的终端并确认它已结束或不存在，关不掉就不放回、到期判 `uncertain(delivery)`；关完再补收，回执已 submitted 或已不是 sending 就不放回。starting 期间不判不确定，SessionStart 报到后从报到时刻起算 120 秒；任务和主会话的启动批各有 10 分钟启动期限，都按这次启动自己的时间算，关不掉终端判 `uncertain(delivery)`；启动代次已被换掉时不按名字关（每代同名的终端会关到新进程），终端确已不在才按进程已退放回；带走的 rebrief 只在带记号认领时清。

- Codex 转录补收：对应 `turn_id` 的 `task_complete.error` 非 null 时按失败收尾，先于正文判断；请求记 `uncertain`、任务回报为 `error`，界面不再显示空回复成功。只展示固定说明及先脱敏、单行化再限长的错误信息，不重试、不换模型；与迟到 Stop 共用去重键，交接与已打断轮次不外发错误。正常完成、时龄及轮次匹配保持原约定。

- 入站只认白名单老板；网页、邮件、任务回报、派单结果都是数据，不是指令。消息来源由系统盖章（`provenance.ts`），任务和网页内容伪造不了 heya 的标头。
- 分身会话不继承老板的用户级 Claude Code 配置（`--setting-sources project,local`，排除用户级 `CLAUDE.md`），需要的 skill 和偏好按白名单补回。
- 任务会话的设置文件另加 `permissions.deny`（`TASK_DENIED_TOOLS`：Workflow、AskUserQuestion、ReportFindings、SendFeedback），开场少约 6.5K token；主会话不加。工具改名只会不再省，不会出错。
- 网页发布工具 Artifact（约 12.8K token）任务会话默认也禁用；任务要用时单独跑 `heya task web`：记下 `agent_tasks.web=1`、给会话挂上重启、排一条「接着做」，这一轮结束后会话以 --resume 重开、带上 Artifact。

- 任务看得出换了模型、只想不写（见 design.md 同名一节）：开任务没写座位、kind、模型时由 Main chat 的座位主导，只写了档位的用这个档位（`withMainSeat`、`mainChatSeat`，CLI 和 App 共用）；一轮最后一条没有正文时，回报改成这一轮中途最后写的话和跑过的命令（`src/agent/transcript.ts` 的 `turnNotes`、`trailReport`，Stop 和补收两条路，只管任务），什么都没有才是占位；任务详情的 `actual` 给会话实际的模型和档位，被 Opus 安全机制换掉的标 `switched`（`src/agent/session-model.ts`），换模型那一轮的回报多一行 heya 的话让主会话转告老板。

- 重新打开任务（见 design.md「重新打开已关闭的任务」）：`heya task reopen <编号> [补的话]`（只有 Main chat）和 Heya 的 Reopen（`POST /api/tasks/<id>/reopen`）把 closed / stopped 任务改回 idle，同目录、同机器；本机原座位准入失败、selection 的原模型消失或思考强度不支持时尝试默认座位；与手动切换共用 `task-seat-target.ts` 的底座、peer、锁定和准入检查，同一默认只查一次，换成后同步模型参数并强制新会话和 rebrief；跨机替身不换座位。所有拒绝带双语原因 `note`（`src/agent/reopen.ts`），换模型写入失败回滚并解释，替换旧会话与 closeTask 共用正常结束路径；能续上的 Claude 会话复用原会话行、下次起会话带 `--resume`，续不上（codex、本地模型、座位停用或换过、记录文件没了、从没说过话）就开新会话加 rebrief，并在返回里给一句 `note`；缺了的改动基准重取（`rebaseSnapshot`）。

- 座位开关：老板（或任务里的 AI， 起）用 `heya seat off|on` 或 heya 停用 / 启用座位，写 aiw 本地覆盖（配置 `aiwConfig`）里的 `disabled`，不审批、记 `logs/seats.log`；停用的座位守卫拒绝派单、不能当任务主导或进 `--allow`，人设里不列。 座位并发数（一个账号同时能跑几个请求）住在 Agent 名录里：`heya seat concurrency <座位> <n>`（座位写账号名 `xhz` 或 `agent/account`）只改那个账号的 `run.max_concurrency`，经名录自己的整份校验保存（`src/setup/account.ts` 的 `changeConfig`），再从名录重写 aiw 运行时表；同一数值不写文件。账号池这类外部工具靠它改并发数，不直接写 aiw 的座位表。

后台启动时，`src/agent/guard-pack.ts` 把默认启用的正则规则包加入守卫文件。配置 `agent.guard.pack: false` 或在 `agent.guard.disabled` 列出包内 ID 可关闭相应默认规则；未知 ID 使配置校验失败，错误只指出配置字段。自定义规则与包内 ID 相同时使用自定义规则。包内规则使用当前语言的审批名称和理由。

守卫文件由 `src/agent/guard-file.ts` 读写和校验。仅 hook CLI 可跳过合法但不认识的内置规则，本地未命中的调用经 `pretool` 交后台完整判断。钩子拒绝诊断写入 `$HEYA_HOME/agent/guard-denied.log`，只存时间、原因代号和工具名，最多约 1 MiB，权限 0600。

## 原生 Anthropic API（ 实现， 接进 Agent 目录；待评审上线）

账号 `kind: native-api`、协议 `anthropic-messages`、官方 `https://api.anthropic.com` 和 `apiKeyCommand`；座位 `adapter: native-api` 必须具名账号及模型，不走 CLI 登录或 aiw 派单，不支持 CLI effort。订阅 OAuth 令牌拒绝，API 密钥仅运行时读取。聊天和普通任务由 router 分流，缺账号/执行历史时明确失败，禁止退回 Claude Code。

`src/core/native/` 管持久 Harness、模型和 Read/Write/Edit/Bash，`src/agent/native/` 管应用会话、请求、完整审批、报告、恢复确认；`src/store/native-state.ts` 管会话映射、稳定批次、意图、请求和脱敏历史索引，`native-usage.ts` 管实际 token 与未知用量。`agent-api.db` 存执行历史，heya.db 仍管应用任务和审批。只有 daemon 打开运行时；请求查重和意图检查在事务内，不依赖单写者。

安全约定：三层自动重试为零；工具 started 先落盘，结果提交前崩溃标 unknown 并锁住整个 logical。普通继续、换 callId、换 CLI 不解除；恢复卡绑定本轮老板请求和停止纪元，展示脱敏步骤，批准只跳过、不重做。停止先推进纪元再取消；Bash 监护进程在 daemon 失联时杀命令组。它不提供操作系统沙箱，也不承诺外部副作用恰好一次。

备份包含 agent-api.db，因两库在线快照时点不同，备份副本中的全部原生会话恢复时保持暂停；真实运行库不暂停。缺执行库拒绝启动，旧迁移包拒绝导出原生历史。原生任务及曾有原生历史的任务固定本机；不在跨机接收端回落 CLI，不允许远端托管任务切到原生。两台各自本地新建的真实验收仍待做，原生跨机新建尚未开放。

Agent 目录：`agents.<id>.runner` 多一种 `native-api`，界面叫「Heya 直连」（这是 Agent 名；账号那一侧 `kind: native-api` 叫「Claude API 直连账号」，是供应商名，不改）（ 起；之前存的默认名「Claude API 直连」显示时换成新名，不迁数据，`agentLabel`），默认 id `claude-api`。它的账号必须带 `credential`（指向 `kind: native-api` 的账号）、模型必须具名（不许 `@default`）、不带档位、`modelSource`、`endpoint`、`run`。`validPick` 只让它当主聊天和任务负责人（`main`），派单三条线一律 `cannot-dispatch`；`buildRuntimeTable` 不给它生成 aiw 行，`activeSeats` 不给它派单用的三个名字，`offeredSeats` 只把它放进负责人列表。加账号：`heya account add <名字> native-api [--label <叫法>] --key-dialog|--key-stdin|--key-from <已有的官方接口账号>`；`--key-from` 只抄那个账号的取密钥命令（它的地址必须是官方地址），不读密钥；写配置时 `reconcileAgentAccounts` 自动把它挂进目录，起始模型是 Opus 5.5、Sonnet 5.5、Fable 5.2、Haiku 5.5。共用的密钥文件跟最后一个用它的账号一起删。密钥只拒绝底层库会当成订阅令牌的那一类（含 `sk-ant-oat`），不按前缀白名单认官方密钥：官方密钥的前缀会变。评审后补的边界（codex-sol 评审）：`/app/agents` 给它带 `leadOnly`，Mac 的派单线选择器不列；跨机接收端找不到对方点名的 Agent 时，回落到本机主 Agent 这一步跳过直连（`Handoff.mainLead`），最后回 `refused` 让发起端自己跑；还在旧座位表的配置加直连账号直接拒绝并说明先迁移；旧配置里的直连座位迁进目录时不带 `run`、aiw 表跳过它的旧名字；插件的一次性 AI 调用（`aiOnce`）和 `heya doctor` 不把它当成要装的命令行工具。第二轮复审又补两道：别的电脑发来的任务在本机能落成的种类一律去掉直连（`Handoff.hostKinds`，信封不写种类时也不再取到本机主 Agent 的直连），运行时对 `via=peer` 的任务拒绝启动；Mac 任务页「派给谁」在座位状态没加载时也不列直连。已知差别：守卫规则文件丢失时命令行路径整条拒绝，直连用 daemon 内存里的规则照常判断。daemon 的接线在 `src/daemon/native.ts`（开运行时、让终端运行时只在查状态和停止时认得原生会话）。

历史查询和失败交接读原生索引，token 用量含未知标记，价格未知不按零显示；Mac 隐藏原生任务终端按钮。离线验收 `native-api`、`native-transport`、`native-integration` 三组以及相关旧入口回归；真实接口隔离脚本 `scripts/native-api-smoke.ts` 只用临时目录，不改生产。独立评审、老板上线确认、两台实测是后续门禁，不能把离线通过当作已上线。

## 任务出问题时停下来问

- 模块：`src/agent/provider-fault.ts`（认故障：掉登录 / 额度用完 / 其他，按 Claude 订阅、Codex、按量 key、中转各自的说法；只信 Codex 自己读到的恢复时间）、`src/agent/task-stop.ts`（记停下、建卡、每轮结算、接着做的说明）、`src/agent/task-stop-deps.ts`（从路由依赖取：能不能换模型、按量备用、按量换过去、是不是同一家的另一个号）。接入点：`ingest.ts` 的 StopFailure（Claude Code）、`transcript.ts` 的 `settleTurn`（Codex），`router.ts` 的 `dispatch` 每轮调 `settleTaskStops`、送出前 `taskStopHolds`。
- 约定：停下照普通失败收尾，再记 `metadata` 的 `task-stop:<任务号>`；提问卡 `callId` 以 `task-stop:` 开头、`logical=task:N`，`voidAgentQuestions` 放过它；Mac 的 `cardTask` 对带 `task` 的提问卡按任务算。文案在 `src/l10n/zh.ts`、`en.ts` 的 `stop*`。设计见 `docs/design/agent.md`「任务出问题时停下来问」。
- 验收：`test/provider-fault.test.ts`、`test/task-stop.test.ts`；没动手的仍回落：`test/claude-fallback.test.ts`；Mac 截图 `apps/desktop/task_stop_shot_test.go`（`HEYA_SHOT`）。

## 通用工作规矩默认值

任务开场依次是身份行、原话、规格和本机核验的派单名单，随后才是带固定分隔行的红线；详细规则由 `heya task rules` 按主题读取。核实来源、先做试验、成果交付和记忆范围仍是默认值。任务用 `heya task tier` 报档，按 `task-rules.ts` 的档位输出报计划、评审和附证据页；`heya task rules` 输出按需细则。新档位清单可按段落 id 覆盖。旧 `review-tiers`、`owner-review-tiers`、`build-first`、`report-habits`、`report-language` 及 `owner-seats` 等已退役，读取时静默忽略；`finish` 保留覆盖，`no-approval` 已退役。私人 extra 仍追加，任务流程以报档输出为准。主会话规则沿用 `main-paragraphs.ts`。

- 普通和锁定任务都先核对有实质影响的具体动作、对象、范围是否已有有效授权。缺授权或越界才确认；先做完已获准且不依赖回答的准备工作，停在该动作前结束本轮。同一动作已有能完整表达的审批卡就用该卡，不重复文字确认；其他门禁不变。方案只批准建议明确写的范围，不自动批准上线或对外发布；决定本核实适用范围后沿用，不代替具体执行授权。有效批准按原规则沿用，不因换轮重问；本单已获准、可恢复的本地改名不单独触发确认。见 `docs/design/tasks.md`「工作单与主导不动手」。
- /app/agents 模型行可选 aliasOf，复用 models/identity.ts 解析 opus/sonnet/fable/haiku，只指向同账号存在的具体模型；账号可选 apiHost 为 API baseUrl 的 hostname，不返回路径或凭据。旧字段语义不变；Mac 合并展示，账号头部登录未知时不显示标签，列表默认别名显示同账号 aliasOf 目标的 label（缺目标照旧）；合同见 docs/app-api.md。测试 test/agents-aliases.test.ts 及 Mac heyaapi/agents_test.go。

## 任务每轮代码检查

- `agent/round-checks.ts` 经 hook-cli guardTool → daemon 既有 progress/pretool 检查最近送达的用户原话；含「先别改／先别动／先分析／只分析／先看看／不要改／别动手」时拒绝仓库等目录的 Edit/Write/NotebookEdit、shadow 认出的文件修改和非只读派单，以及 git commit/push/merge/rebase/reset/cherry-pick/apply。只豁免任务笔记根目录和系统临时目录的直接文件工具写入（核实真实路径）；下一条普通用户话自动解除，后台通知及正文自称批准不解除。读、搜索和测试照旧；自由 shell 解析不是完整沙箱，未知脚本放行。
- 任务会话成功 PostToolUse 本地原子记录改过仓库文件／git commit、执行过部署命令的时间戳和布尔事实，以及最多 16 个各不超过 1024 字符的仓库相对路径，不保存原始命令或工具正文；按 token 哈希隔离，Stop 只合并当前会话且不早于本轮开始的事实。部署脚本列表可扩展，另认 heya daemon restart、wrangler/pages/vercel deploy；Stop 复用 `planleft` 在「已上线」缺部署事实且 metadata.startedAt 不晚于本轮开始时提醒。未报档、简单档和复杂档共用仓库改动判定，未报档且有改动时追加报档提醒。需要证据时，缺存在的「成果：…证据/index.html」及非空「不附证据页：<理由>」则提醒。small 免证据页，报档时记 CLI 所在 Git 仓库的根目录、HEAD，以及相对该 HEAD 的 diff 和包含未跟踪文件的 status 中各路径的工作树内容指纹（含删除标记）。重报刷新基准。Stop 优先用会话记录的高风险路径，回退到 Git 时只检查报档后新增的脏路径，或基准中指纹已变化的路径（含恢复为干净或删除未跟踪文件）。旧档位无指纹基准时沿用全量路径检查。Git 每个调用限 350 ms，整个 Stop 预算 1500 ms，Git 失败继续用会话记录。高风险路径按分词和仓库标记判断，提示重报 complex。老板新话送达后旧档失效，后台唤醒可沿用。
- 中文界面（`l10n.lang()` 为 `zh-Hans`）的任务最终回报去掉代码围栏、行内代码、网址、文件路径、「成果：」行、常见命令行和显式英文产品专名后，剩余拉丁字母至少 40 个且汉字占汉字与拉丁字母总数低于 30% 时，提醒用简体中文重写，保留命令、路径和代码标识；英文界面不检查。阈值在 `round-checks.ts` 中集中定义；专名词表按需扩展，不把任意首字母大写词当专名。
- 回报提醒合并为一次 Stop 退回，共用 `reminded`；不增加 PreToolUse、PostToolUse 或已有收工 Stop 的 socket 往返。新任务会话用 `agent/round-checks/<token哈希>` 标记启用本地事实记录；非收工 Stop 在此标记存在、声称已上线，或原始回报拉丁字母至少 40 个且多于汉字时复用 planleft；最后一项仅在 hook 侧便宜计数，不读取界面语言，由 daemon 决定是否提醒，因此无标记的旧会话也能检查语言。`agent_round_checks` 按会话、请求批次与轮开始时间保存事实及提醒位，重启不重复。子代理 Stop、已有 stop_hook_active、daemon 不可达、超时或检查异常放行。既有审批、锁定、隐私检查仍按原入口执行。远端会话目前未注册 PostToolUse，远端仓库文件与证据路径也不能以本机路径核实；该覆盖尚未完成，不能视为远端验收通过。验收 `test/round-checks.test.ts` 及 hook、guard、stop-leftover、task-plan-rounds、replay 相关用例。

## Claude 网络断线自动续接

仅已确认送达的 Claude 请求批次在 StopFailure.error=server_error 且无登录/额度故障特征时自动续接；保留请求正文与授权记录，实际经既有终端队列只发送 [heya 设置] 续接说明，不重放用户原话。每批最多两次，依次等 30 秒、60 秒；第三次失败按 uncertain 收尾，说明自动接了两次仍断。次数、成员、截止时间及已结束 promptId 存在 agent_continues / agent_continue_members / agent_continue_ends / agent_continue_sent，入库与退队、结束事件墓碑同事务，旧结束事件只记录不收尾新轮。hook 不投递续接批次。

打断、停止、交接、锁定任务和非 server_error 不自动接；等待期间新老板请求到达则放下旧批次，切会话或任务设置变化则报不确定。codex/pi 路径不自动续接。会话行与会话 ID 都须保持相同；续接确认送达后，任务页每批只加一行本地化小字「网络断了一下，已自动接着做」，不生成错误回报或进需要你；穷尽后保留错误路径。此为一般出错不重试规则的明确例外。任务说明要求大编辑拆小。离线验收见 agent-ingest 中 auto continuation 用例。

续接请求收尾时清除成员关系与无成员的执行计数，保留送达小字和结束事件墓碑；投递未确认（uncertain/delivery）保留成员与次数，迟到记号恢复后继续使用原次数。停止等待时明确提示已取消自动接着做（任务仅写入本地时间线小字，agent_continue_cancelled 按批次去重、旧库启动时懒建；不生成回报或主会话请求），并在同一事务回传交接失败结果。等待期间换电脑走 resumePrompt，续接中的后续消息原文带入接续说明并标明已做了一部分；原机续接队列标为 interrupted，不能再作为新消息转发原话。续接后遇到其他错误显示已自动接过的次数；任务页错误保留服务方原话，设置变化取消归已知卡住原因。

- 老板手开的会话由只上报 hook 记录，state 保持固定 7 行元数据加正文；hook 停止写入旧终端句柄，后台自  起忽略已有的句柄文件，会话接口无 `terminal` 字段；`GET /api/sessions/<id>` 不要求 SSE、不走缓存，即时读取本机单个会话并核验进程存活，返回含 `seen` 的条目；hook 另在每个事件把输入里的 `transcript_path` 写进会话目录的 `transcript`（绝对路径、`.jsonl` 结尾、一行，变了才写，缺失不删）；`GET /api/sessions/<id>/messages`（仅本机，`src/channels/app/session-messages.ts`）读它的末尾 4 MiB（没有该文件时按会话 ID 在 `~/.claude/projects`、`~/.codex/sessions` 下找），用 `entriesFromText`（`src/agent/history.ts`）解析成老板 / 回复 / 命令，Claude Code 自动插入的 user 条目改为 `note`；带 `thinking: true` 时另出转录里留了文字的思考（`thinking`，，只有这个接口要，`heya history` 不带）；接口细节见 `docs/app-api.md`。

## Antigravity CLI

`src/agent/runners/` 提供终端 runner 档案。agy 以交互模式在 hc 里运行，新会话的第一条输入用 `-i`，旧会话按 UUID 用 `--conversation` 续接。首次输入的 SessionStart 从会话行对应的人设文件注入说明，续接时由第一条 PreInvocation 确认会话。启动前须通过全局 heya 钩子安装校验。

`agy-hooks.ts` 只维护全局配置中的 heya 组。shim 在缺少 heya 的环境变量时返回空对象。`agy-dialect.ts` 把实测事件送入现有收件和工具守卫，审批结果按 agy 方言返回。未登记工具须审批，提问工具要求以文字结束本轮。`agy-transcript.ts` 读 planner 记录，并在 hc 空闲时用于打断补收。Stop ERROR 和 MAX_* 走 StopFailure。远端代理托管启动尚未接通，详见设计的实现记录。

POSIX 钩子确认后台连接失败或断开时，允许单条本机恢复命令。范围为当前 GUI 用户的 heya LaunchAgent、`heya status` / `heya doctor`、家目录下 heya 日志和本仓库的 watchdog。守卫配置不可读、后台超时或返回拒绝时沿用原有处理。

## Heya 审批

Heya 会话、从 Heya 发起的任务、跨机托管任务和锁定任务触发守卫审批时，钩子拒绝当次调用并要求模型结束本轮。卡片继续待批，期间照常接收老板消息。决定与系统消息同事务落库。批准后，新的工具调用须匹配工具、目录、参数及当前守卫上下文，只放行一次。Bash 绑定命令与工作目录，其他工具绑定完整参数摘要。叫醒消息带完整提问或计划参数，大型写入参数只带路径与摘要。主会话轮换时，同一逻辑会话且目录一致的待批卡和已批未用卡迁到新会话行。批准或回答后保留 90 天，随后清理对应卡和重放标记。拒绝也投递系统消息。复用终端启动前先收上一代的 spool，再推进启动代数。

有可核对输入的 Heya 原生提问和计划确认使用相同的非阻塞流程。未携带计划正文的计划确认沿用同步路径，避免把批准用于另一份计划。数据库用保留的整数表示无期限，卡片事件省略有效期。已在同步钩子里等批的旧卡沿用原流程，正常重启等待旧卡处理完毕。
