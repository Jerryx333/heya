# 内核与仓库约定

## 模块与入口

| 位置 | 作用 |
| --- | --- |
| `bin/heya` → `src/cli.ts` | 命令行入口：`daemon`、`status`、`launchd render`、`outbox`、`alert`、`memory`、`project`、`decision`、`history`、`reflect`、`task`、`schedule`、`review`、`todo`、`app`、`seat`、`computer`、`doctor`、`setup`、`init`、`migrate`、`send-image`、`claude-token`、`account`、`feishu`、`toolkit`、`where`、`feedback`、`privacy`、`owner-hook`、`shadow`、`handsoff`、`events`、`help json` |
| `src/agent/task-events.ts`、`src/store/task-changes.ts` | CLI 只读任务事件与等待、SQLite 变化日志及每日清理，见「CLI 任务事件和等待」 |
| `bin/heya-hook` → `src/agent/hook-cli.ts` | 分身会话的 hook 进程，经 `hook-socket.ts` 问 daemon（Mac 用 Unix socket，Windows 用回环 TCP 和私有端点文件中的通道令牌）；守卫规则本地判，重启窗口见「守卫重启窗口」；异步事件写 spool，由 `src/agent/ingest.ts` 补收（会话身份校验：已 active 的 Claude 会话不被陌生 `startup` 改绑；heya 送入的文本末尾带 `[heya-delivery:v1:<随机>]` 记号，带记号的那次 UserPromptSubmit 按记号认回真会话、并把这一批判为已送进，在等的那一轮按 `prompt_id` 认回，；新会话首批由启动参数带入、同样带记号，；没有记号的提交不认领任何批次（旧批兼容比对已删），忙时经 hook 插话的批次按 hook 送达记录认；已结束的会话不被晚到的 SessionStart 改回 active，一条记录连着失败 10 次挪进 `spool/bad` 并告诉老板） |
| `bin/repo-sync` | 换台前 `check` 提醒本机和 peer 未提交、未推送及未被忽略的未跟踪文件；未跟踪文件不阻止尝试快进，`pull-all` 行为和日志不变。`peer-state` 输出 `ahead untracked changed`（新文件数放中间，旧版 `check` 只读首尾仍正确），新版 `check` 兼容旧版两段输出（另一台没升级时查不到它的新文件）；只有 `check` 和 `peer-state` 数新文件，`pull-all` 不数；`check` 的 fetch 限 30 秒、`peer-state` 20 秒，后台 `pull-all` 每个仓库限 15 分钟（大的追赶下载能下完，之后每次只拉增量；30 秒时大上游次次被掐、永远追不上），传输卡住时多数由 git 低速中止（HTTPS 60 秒低于 1 KB/s）和 SSH 心跳（连接约 1 分钟无应答）自己断，管不到的（远端还应答心跳但不出数据、DNS、凭证助手等）靠这个上限兜底；每次 fetch 后删掉仓库 `objects/pack` 里放了一小时以上、且没有进程开着的 `tmp_pack_*`（超时掐断的 fetch 留下的半截包， 一周积了 23 GB），新的和被占用的不碰以免删到还在跑的 fetch，没有 lsof 就不删；测试 `test/repo-sync.test.ts` |
| `src/merge/`、`src/store/test-results.ts` | 本机合入校验、独立门槛和主线失败缓存，见[合入排队](../design/merge-queue.md) |
| `src/daemon/` | 启动、单实例锁、关闭、日志、launchd plist 渲染、`status`、合并重启（`restart-queue.ts`）、主线程看门狗（`watchdog.ts`：worker 线程看心跳，卡住就留标记并 SIGKILL，下次启动告警一次） |
| `src/team/` | 分工策略、带 revision 的规则、`offers.ts` 习惯建议、统一暂停、Roster、唯一挑人选择器（`pick.ts` 的 `resolveLane`，任务名单 → 规则 → Agent 页）、admitAi 和 5 秒便宜模型分类；迁移和 aiw 派生写见 `docs/design/seats.md`「分工与暂停统一」「一件活交给谁只有一处」。有规则用得上分类时开单等待分类再一次写入 allow/pick；用不上时不等，建完后台只补 pick 里的 kind 和理由、名单不动；下一批发送只读暂停及已注册的来源映射，不读状态账本，其他准入仍保守检查；手写 aiw 表只同步 disabled，朋友版生成表整表派生；`channels/app/team-routes.ts` 提供本机签名接口，旧座位接口委托新服务 |
| `src/outbox/` | 回复落库后按目的地投递、Markdown 切分 |
| `src/toolkit/` | 全家桶检查：本机和 `computers.json` 的电脑每天跑 `use status --json`、`use upgrade --check --json`（经 ssh），存 `toolkit.json`，新的可升级项推一次 Bark；只查不升。`heya toolkit [--json]`、`heya toolkit check` |
| `src/schedule/`、`src/backup/`、`src/review/` | 定时任务、备份与清理（含 `tidyHome`：删结束满一周的会话设置文件、旧配置副本挪进 `config-history/`）、每日工作复盘（`review/search.ts` 是摘要检索：`findDigestHits` 出命中，`heya review search` 拼文本、App 的 `GET /api/review/search` 回 JSON） |
| `scripts/line-limit.ts`、`scripts/line-baseline.json`、`scripts/install-hooks.ts` | 行数上限检查，接在 `npm run typecheck` 后面，另装成提交前钩子，见「验收」 |
| `scripts/feature-boundary.ts` | Heya 功能模块的边界检查：`apps/ios/Features/` 只能用 `Core/Features/`、主题和字体，外壳只在 `App/Features/FeatureRegistry.swift` 点名功能；接在 `npm run typecheck` 最后 |
| `scripts/feature-map.ts` | Heya 功能地图的检查：`apps/desktop/docs/feature-map.md`、`apps/ios/docs/feature-map.md` 里反引号写的路径存在、代码名在该 App 源码里搜得到，每个界面文件（Mac 顶层的 `ui_*.go`、`internal/ui/kit/` 和 `internal/pages/` 的界面 Go 文件，iOS 的 `App/`、`Features/`、`Widget/`、`Share/` 下的.swift）都写进了地图；接在 `npm run typecheck` 最后。`--commit-msg <文件>` 给 `commit-msg` 钩子用（`scripts/install-hooks.ts` 装）：提交改了界面文件没改地图，说明里也没写「地图不用改」就挡下 |
| `skills/heya-repro/` | 老板报 Heya 问题时先复现的技能：用功能地图认功能、离线复现、回报写「复现了 / 复现不了 / main 上已修好」；本机 `~/.claude/skills/heya-repro` 链到线上目录这一份，私有配置 `agent.skills` 登记后任务会话才看得到 |
| `skills/english-course/` | 朋友版做英语课的技能（内置在 `BUILTIN_SKILLS`）：问清主题或场景和句数（场景课 8–12 句，或用户原文最多 12 句）、可先列句子给用户挑；用 `heya plugins --json` 找英语服务的地址再调 `POST /api/packs/build`，`GET /api/packs/build` 轮询，失败 `POST /api/packs/build/<id>/retry`；做完让用户去 English →「自由练」→「课程」选「自己做的」→「课」。服务没开、AI 没配时用 App 的人话交代；不支持英语以外的语言、英文配中文以外的形式或上传课程文件。随引擎发（`scripts/engine.ts` 的 `HEYA_FILES`） |
| `deploy/config.example.json` | 最小示例配置：只接 Discord、轻量模式，不要私有仓库（`test/example-config.test.ts` 核对它过 doctor、daemon 起得来） |
| `deploy/config.app-only.example.json` | 最小示例配置：不写 `discord`、只用 Heya、分身模式（`test/daemon-channels.test.ts` 按 `agent.kind` 为 claude、codex 各核对一遍：起 daemon、App 消息和定时都答在 App、doctor 只差 herdr-core 和 LaunchAgent） |
| `deploy/owner-session-hook.sh` | Sessions 只上报 hook（`heya owner-hook install`） |
| `src/store/` | 应用状态库 `heya.db`（审批、outbox、任务、记忆、项目档案、确定过的事、对话事件等）；`terms.ts` 是记忆、项目档案、旧会话和工作记录共用的检索打分。`index.ts` 是 `Store` 类：建表迁移、事务、对话事件，其余方法按领域放在同目录的领域文件里（：`seats.ts` 座位，`reviews.ts` 复盘和待办，`schedules.ts` 定时，`outbox.ts` 出站和消息改写，`app.ts` App 配对、设备、对话事件和卡片，`app-attachments.ts` App 附件和发出的图片，`agent-sessions.ts` 分身会话和旧会话记录，`seat-faults.ts` 座位最近一次故障和答完（供应商列表「上次使用时发现」，；`agent_requests.turnSeat` 和记它的触发器也在这里，建在 `widenStatusCheck` 重建表之后；触发器 `agent_requests_turn_seat` 读 `agent_sessions.seat`、`pendingAction`，删改这两列前先删触发器，改完按新结构重建），`agent-tasks.ts` 后台任务，`agent-requests.ts` 分身请求队列、打断和撤回，`agent-prompt-enters.ts` 打字路径“只补一次回车”的按批记账，`memory.ts` 长期记忆、项目档案、交接和确定过的事，`approvals.ts` 审批和提问），写成第一个参数为 store 的函数，`Store` 上留同名的一行委托，调用方照旧用 `store.方法`；领域文件的语句也走 `store.prepare` 那份按 SQL 文本的缓存 |
| `src/security/` | `redact`（脱敏）、`secrets`（按形状识别密钥）、`scan`（外发文本检查）、`shell.ts`（`shellQuote`：ssh 远端命令、经登录 shell 启动程序的 `-c` 行（hc `terminal.run`、`once`、free probe、`cli-watch`、claude 登录探测、飞书判断）这几处要交给 shell 的一行里给一个词加引号；`loginShell` 决定经登录 shell 启动用哪个 shell：`$SHELL` 是绝对路径且基名是 zsh、bash、sh、dash、ksh 之一才用它，否则 `/bin/zsh`；两处全仓库只这一份） |
| 老板的私有仓库（`config.json` 的 `private` / `HEYA_PRIVATE`） | 不在本仓库：完整配置正本（工具、人设补充 `agent.instructions`、带 `id` 的守卫规则、座位、定时）、换电脑清单 `machine.json`、冷备脚本、核对配置的测试；见 docs/deploy.md「私有配置」 |

一页看懂 heya 是什么、代码在哪、哪些事已经定了、怎么验收。细节和来由以设计文档为准（`docs/design.md` 是章节索引，正文按领域分在 `docs/design/`），本文件只做索引和摘要；两者不一致时以设计文档为准，并顺手报告。改了架构、模块划分或约定，要同步更新本文件。

iOS App heya 另有一份：`apps/ios/docs/spec.md`。

- 跑在一台常开 Mac 上的单老板个人助手。老板经 Discord 私聊、老板频道和 iOS App heya 跟它说话；它还跑定时任务、派后台任务、调本机 CLI。危险动作先审批，崩溃或重启后续跑。
- 对用户只有一个助手 Heya。老板看到的概念：Heya（和它的对话叫 Main chat）、任务、Sessions、等你处理、记忆、座位、你的 Mac。「分身」「主会话」「轻量模式」「herdr」是开发用语，不出现在给老板看的文字里（见 design.md「对老板的概念」）。
- 两种运行方式：
  - 分身模式（主要）：对话由 herdr-core 托管的真实 Claude Code / codex 交互会话承担（旧的 herdr 托管 移除，`agent.runtime` 必须写 `"hc"`），heya 经 hook 接管审批、提问、进度和回报。
  - 轻量模式：pi-ai Harness 加 `config.tools` 白名单工具，工具都是本机外部命令，不经 shell。

## 用语

- 用户只认识 Heya：助手回复与界面提到助手、后台统一叫 Heya，不解释主会话、分身等内部划分。交接的已收到提示不代表已执行，不承诺未经核实的结果位置；命令、路径、协议标记不改。

- 助手消息署名：Mac 默认显示 Heya，设置 → 通用的「助手名字」可修改，仅保存在本机；已有消息即时采用新名字，留空恢复 Heya。应用品牌、用户称呼、状态及外部模型会话署名不变。命令 `heya app assistant-name [<名字>]` 与界面使用同一偏好文件。

- Heya 界面称呼：干活的座位/助手在中文叫「Agent」，英文句中 agent / agents、句首 Agent；泛指人工智能技术、账号或额度时仍用 AI，协议正文保留。叫法以根目录 `docs/design/i18n.md` 第 10 节为准。

- 座位：一个固定的干活位置，一个工具（Claude Code、Codex，或经 aiw 接的免费模型）配上模型、思考档位和读写权限。座位名不变，上面的模型可以换；同一个模型也能占几个座位。主会话、任务主导和派单都从座位里挑（ 定保持这个叫法，见 design.md「座位」）。
- 主会话：heya 唯一的那段常驻对话，Discord 私聊和 Heya 都进它（老板在任务页发的话、在 Discord 上引用回复某个任务那一行的话直接进那个任务，见 docs/spec/channels.md「Discord 上回复任务那一行」）。代码和英文文档叫 main session，给老板看的地方（Heya、Discord 命令说明）一律写 Main chat；分身是指 heya 起的 Claude Code / codex 会话进程，主会话、任务会话都是分身。
- 任务会话：后台任务各自的分身会话（`task:N`）。频道会话：Discord 老板频道的会话，不是主会话。Sessions：老板自己在终端里开的会话，heya 只看不管，和主会话无关；文档里也直接叫 Sessions，不再叫老板会话。

状态目录默认 `~/.heya/`，`HEYA_HOME` 可覆盖：`config.json`、`state.db`（durable，只有 daemon 打开）、`heya.db`、`heya-archive.db`（满 30 天的旧请求正文）、`daemon.lock`、`logs/`、`agent/`（分身会话的设置、插件、报告等）。


首次使用需要状态的命令时，如果默认状态目录尚不存在，会原位改名旧目录并沿用数据；旧目录是指向有效目录的符号链接时搬链接本身。新旧目录同时存在时保留两边，普通命令使用当前目录并提示核对，换装先报冲突。迁移锁在状态目录外，先检查目标、库和配置备份，再改名。库主文件和 WAL、SHM、journal 与状态目录一起迁移，失败时逐个尝试恢复，最后把目录换回。

搬目录时改写 `config.json` 和 `standby.json` 中的旧目录绝对路径及 `~/.pal` 写法，覆盖单独的目录值及路径前缀，Windows 忽略大小写。有改动的配置保留 `.pre-heya` 原件。迁移也会将 `standby.json` 的 `stop` 和 `start` 中的 `ai.pal.*` 改为 `ai.heya.*`（`herdr` 改为 `hc`），将 `~/.pal-standby` 搬到 `~/.heya-standby`，目标已存在时保留两边并提示核对。旧环境变量只在同名新变量未设置时生效，命令会提示弃用。

默认目录搬迁或选用目录中存在旧库时，macOS 普通命令发现旧服务仍注册或旧 plist 仍在就暂停迁移，提示用 `heya setup --start`。换装先预检迁移，扫描用户 LaunchAgents 目录并输出需人工恢复的旧服务和命令，再卸载并确认旧进程退出。旧 plist 保留为 `.plist.retired`，由现有安装器按配置重装支持的服务；停服务后迁移失败会提示改回文件名。Windows 普通命令检查当前用户及对应状态路径的旧 `HeyaPal-*` 计划任务，发现时提示运行 `heya service install`。安装先预检，再停用和移除旧任务，迁移后注册新任务。含签名和配对格式的协议标识随应用与后台一起升级。

## 已定的关键决定（摘要）

- 内核用 `@earendil-works/pi-ai`、`pi-durable`、`chord`，精确版本，不 fork；SQLite 用 `node:sqlite`，两库 WAL + `synchronous = FULL`。
- 崩溃续跑：已提交的 durable 步骤重启后不重新调模型，最终恰好一条回复。
- 出站：先落库再投递；结果不确定的分片记 `unknown`，不自动整条重发，由 `heya outbox resolve` 人工处理。
- 审批：`danger` 工具和守卫规则命中的动作逐次由用户批；批准绑定参数摘要、只用一次、会过期；点击只认老板，不进对话。老板在 Heya 开的任务（`agent_tasks.via='app'`，本机、跨机一样）在 Heya 开着时审批发到 App、显示在这个任务里，Heya 不在线回落 Discord；其余会话照旧（见 design.md「分身模式」的「任务会话（B1）」）。

- Mac App 的复盘页（未收尾、工作记录检索、项目档案）的 App 路由只给本机：`src/channels/app/index.ts` 的 `LOCAL_ROUTES` 和邀请路由一样用 `localPairRequest` 判来源，验签前就拒绝，不符合返回 403 `local-only`；App 里待办只能带依据标记做完。daemon 在配了 `review` 时传 `reviewDir`，以及给 `GET /api/review` 的 `reviewInfo`（收记录的机器名、每天收集的时刻，Mac App ⌘K「工作记录」开关的提示用）。接口细节见 `docs/app-api.md`「复盘（仅本机）」。

- 成果（见 design.md「Heya 朋友版：开箱例子和成果页」）：任务提示词让做出文件的任务在回报里单起「成果：<绝对路径>」行（`src/agent/task-paragraphs.ts` 的 `taskOutputs`）；`src/agent/outputs.ts` 认这些行，`reportEnd`（`src/agent/report-end.ts`）先把它们去掉，所以屏幕、Bark、要事上都不显示；任务时间线的回报条目只带个数 `outputs`；`GET /api/outputs`（仅本机，`src/channels/app/pages.ts` 的 `taskOutputs`）现读回报、stat 路径，不另存表。

- Claude 掉登录、额度用完的防护（见 design.md「Claude 掉登录与额度用完」）：配了 `agent.claudeTokenCommand` 时，本机和跨机的 Claude 会话起来时经 `CLAUDE_CODE_OAUTH_TOKEN` 带上老板用 `claude setup-token` 生成、`heya claude-token set` 存进登录钥匙串的一年期令牌（到期日记在 `$HEYA_HOME/claude-token.json`），本地模型座位和 codex 不带；StopFailure 按 `claudeFault`（`src/agent/claude-auth.ts`）认出登录失效或额度用完时记 `agent_alerts`、给老板发一条（同一次故障只一条，6 小时内最多一条），主 Agent 备用列表（`agent_choice` 的 `main:backups`， 第④c1步）按顺序挑第一个能接的。任务：这一轮退回队列，任务改到那个座位（kind 跟座位走）、新会话带 rebrief；按量付费的备用不给任务用（没人可问）。主会话（`src/agent/main-takeover.ts`）：先从转录（`turnToolCalls`，这一轮主线程的工具调用和有没有结果）判断这一轮动过手没有——只读工具白名单（`READ_ONLY_TOOLS`：Read、Grep、Glob、LS、NotebookRead、WebFetch、WebSearch、TodoWrite、TodoRead、ToolSearch、BashOutput、AskUserQuestion）外的任何调用都算动过手，Bash 不论跑什么都算（heya 自己的命令也走 Bash），子 Agent 也算；转录里找不到这一轮、或这条消息之前因出错自动续过，都按动过手。没动手且备用不是按量付费的：照旧当场切，这一轮退回队列，主会话不写交接直接换（`pendingAction='fallback'`），同一条消息由备用重答。动过手：这一轮不重答（标 uncertain），主会话照样换到备用，之后的新消息由它回答；Heya 发一张提问卡（`agent_questions`，`logical='main-takeover'`，24 小时有效）：哪条消息、掉登录还是额度用完、调用过哪些会改东西的工具（工具名加文件或命令，脱敏、每行截到 160 字、最多列 12 个）、不确定的（最后一个调用有没有跑完、停在哪一步），问要不要让备用接着做；「接着做」把这条退回队列，正文前加「[Heya 接着做]」说明（做过的调用、不确定的、先核实再接着做），由备用带着转录交接接着做；「不用」、过期都不做。下一个是按量付费的：不切，这条消息退回队列挂起（动过手的照样标 uncertain），主会话的队列停着（`takeoverHolds`），新消息照常排在后面；提问卡问改不改用它（动过手的一张卡里两件事一起问）。同意：记主会话级同意（`metadata` 的 `main-metered-ok`，`{seat, since}`，只认这次故障的 `agent_alerts.since`，和任务的 `task-metered:<id>` 分开），切过去，挂起的消息由它重答（动过手的选了接着做才退回队列）；不同意或过期（：意思是「这次别花钱」不是「别换人」）：记 `main-metered-no`，这次故障里主会话跳过所有按量付费的备用、不再为它们问，接着沿列表挑下一个不收钱的私密备用（`settleTakeover` 经 router 的 `fallback` 挑）；挑到了就切过去并告诉老板，没动手的挂起消息由它重答，动过手的：同一张卡里打字答过接着做 / 不用的沿用，没答过的再发一张卡问这个备用要不要接着做；挑不到：不切，挂起的消息标 uncertain，告诉。Claude 在老板回答前恢复：收起提问卡（按量的和动过手问接着做的都收），没动手的挂起消息交回 Claude；动过手的保持 uncertain、不自动重答，告诉。红条和通知点名的备用都跳过按量付费的。告警恢复时两个 key 清掉。同一时间只有一件等老板的（`metadata` 的 `main-takeover`），它等着时又失败的没动手的轮次排进同一个等待，动过手的照旧标 uncertain。原来的座位和换到的座位（`to`）记在 `agent_fallbacks`，切回按 `to` 认（老记录没有 `to` 时按当前列表第一个）；「能接」：daemon 的 `usableMainBackups`（`src/agents/main-backups.ts`）先筛掉 validPick 不过、暂停的、和首选同一个账号的，router 再只收 Claude Code / Codex 座位、跳过停用的、本会话自己的、落在老板 Claude 账号上的（会一起坏），以及不是私密的（老板答复前只让私密的自动接手，判断只在 `takesOverUnasked` 一处，跳过时日志记 `backup-skipped:not-private`；Heya 主 Agent 备用菜单里不是私密的项小字写「不是私密的，掉线时不会自动接手」）；自动切换时通知一次，备用座位的正常回复不再逐条追加故障提示。路由器每 10 分钟（存了新令牌时马上）用 `claude -p` 试一次（`claudeProbe`），Claude 自己答完一轮也算恢复；恢复后清告警，任务和主会话在下一轮前换回。Heya Mac 收 `alerts` 帧在窗口顶部挂红条（令牌 14 天内到期挂黄条）；Mac 登录失效和额度故障横幅可点「知道了」，本机按 key + since 保存确认，重连和重启不再弹同次故障，新故障重新显示；故障状态、要事页和恢复检测保留；令牌到期前 14 天和最后一天各提醒一次，`heya doctor` 有一项令牌剩余天数。

- 密钥只在运行时由 `apiKeyCommand` / `tokenCommand` 读取，不进代码、配置、日志、错误信息；子进程只继承 `PATH`、`HOME`、`LANG`、`HEYA_HOME`。
- Windows 的 `heya init` 省略 launchd，写入 hc 的绝对路径。生成的 API 和免费桥账号通过 `read-key-file` 从同一文件句柄检查并限长读取 `HEYA_HOME` 内的初始化密钥。Windows 删账号按卷与文件 ID 核对受管路径及剩余引用，最后一个引用移除后才清理。见 [Windows 设计](../design/windows.md)。
- Windows 后台启动和 doctor 按路径检查 HEYA_HOME、密钥目录及文件、hook 端点和数据库（含 WAL、SHM）的私有 DACL。需要时修复并复验，失败时报告路径。后台在读取配置和密钥前停止启动。

## 代码约定

- Node ≥ 22.19；TypeScript 只用可擦除语法（不用 enum、namespace、参数属性），Node 直接跑 `.ts`，相对导入写 `.ts` 后缀。
- 依赖锁精确版本（不写 `^`、`~`），提交 `package-lock.json`；加依赖要说明理由。
- 出站 `fetch` 只走 HTTP/1.1：`src/core/http1.ts` 的 `fetchOverHttp1` 用依赖 `undici`（锁在 Node 26.12 内置的 8.12.2）的 `Agent({ allowH2: false })` 换掉全局 dispatcher，daemon 启动时和 `realProvider` 里各调一次。原因是 Node 的 HTTP/2 缺陷（nodejs/node）：取消一个请求体还没发完的请求会让主线程死循环；所用 Node 带上修复后可撤，见 `docs/troubleshooting.md`。
- Store 运行期按 SQL 文本复用连接内默认选项的 StatementSync，FIFO 上限 512 条（含动态 SQL）；迁移不走缓存，close 前清空引用。缓存语句不得改选项；iterate 必须同步消费、不得重入同一 SQL。
- 测试全部离线：模型用 pi-ai 的 `fauxProvider()`，Discord 用假 Channel / 客户端，`HEYA_HOME` 指向临时目录，不读真实 `~/.heya`；假密钥要断言不出现在输出里。
- 给老板看的文字用中文白话，遵守「对老板的概念」一节的用词。
- 每单只做派单写明的任务；设计问题和范围外问题写进汇报，不顺手修。与 design.md 冲突的改动先停下汇报。

源码版 daemon 启动时检查自己的 Git 工作区，遇到改动、冲突、合并或变基时记录日志并发送限频告警，继续启动。部署路径见 [上线目录](../deploy.md#源码版的上线目录)。

## 验收

部署和测试用 `/opt/homebrew/bin/node`（终端默认的 fnm Node 下部分 launchd、heya-outer 测试会失败）：

```sh
PATH=/opt/homebrew/bin:$PATH npm run typecheck   # tsc --noEmit
PATH=/opt/homebrew/bin:$PATH npm test            # scripts/test.mjs，跑 test/**/*.test.ts
PATH=/opt/homebrew/bin:$PATH npm test -- test/agent-tasks.test.ts   # 只跑指定文件
```

- 默认并发为 CPU 核数整除 4（至少 1），`-j N` 可调；用户要求跑测试不能多占 CPU，不为提速调高默认并发。bin/ 入口和 test.mjs 默认开 Node 编译缓存（仓库下 `.node-compile-cache/`，已忽略），模块加载约快一倍；只给 heya 自己的进程用，起 Claude 等子进程前会去掉这个变量。`-j N` 可调；`--durations` 列最慢 10 个用例；`HEYA_TEST_HEAVY=1` 开启耗时压力和真实期限用例。没自带超时的用例 10 分钟（`HEYA_TEST_HEAVY=1` 时 30 分钟，`HEYA_TEST_TIMEOUT_MS` 可改）算失败；测试输出经 `scripts/test.mjs` 转出，连续这么久再加 1 分钟没有任何输出（用例超时后留下的定时器、子进程还占着测试文件的进程）就连进程组一起杀掉、整次算失败（`--test-force-exit` 会丢管道里的输出，不用）。
- Windows 的 `bin/heya.cmd` 用普通路径启动 `bin/heya-bootstrap.mjs`，由它按顺序加载编译缓存入口和 CLI。
- `npm run typecheck` 里还有行数上限检查（`scripts/line-limit.ts`，`npm run lines` 单跑）：业务代码（`src/**/*.ts`、`scripts/` 下一层的 `.ts`/`.mjs`、`apps/desktop` 的 Go、`apps/ios` 的 Swift，测试不算）每个文件 ≤ 800 行；存量超标的记在 `scripts/line-baseline.json`，只许变短不许变长，变短后 `npm run lines -- --update` 把基线降下来；新文件超标直接报错，不进基线。基线和上一次提交（`HEAD`）比只许调低：调高、新增在全量检查、`--update`、提交前都报错，`--update` 报错时不写文件。提交前钩子：`scripts/install-hooks.ts`（`npm install` 的 `prepare`、`npm run hooks`）往共用的 `.git/hooks/pre-commit` 里加一段（套着密钥扫描包装时加进它串联的 `pre-commit.before-secret-scan`；设了 `core.hooksPath` 不装），所有工作树共用，跑各自工作树的 `line-limit.ts --staged`：只读暂存区里这次新增、改动的业务代码和暂存的基线，一次 `git cat-file --batch` 取全，报错用中文写明拆文件；工作树里的脚本还没有 `--staged`（旧分支）时跳过。同一脚本还往 `.git/hooks/commit-msg` 加一段功能地图检查（`scripts/feature-map.ts --commit-msg`），脚本还没有 `--commit-msg` 的旧分支同样跳过。
- 提交前钩子也运行存在于当前工作树的 `scripts/private-markers.ts --staged`，只检查暂存的新增行和新文件名，按合并后的[本机名单](../oss-configuration.md)忽略大小写匹配，命中时报告位置并阻止提交。名单为空时输出一次提示并放行。
- 两项都过才算完成；改动行为要有对应测试。部署、升级、回滚照 `docs/deploy.md`，不在开发单里重启 daemon。

## 删除暂存

`bin/agent/rm` 对普通文件和递归删除暂存，临时/草稿/暂存及可重建目录例外；保护目录整条拒绝。条目含原路径、KB、删除秒数、可选任务号及 data 子目录，兼容读取旧布局。`heya trash list` / `heya trash restore <条目>` 由 `agent/trash.ts` 实现，无需 daemon，原处已存在则拒绝。只在 rm 后清理：总量超过 HEYA_TRASH_MAX_KB（默认 20GB）时，从最早的条目起移入 macOS 废纸篓，直到总量不超过上限；失败保留，搬运中和本次刚暂存的条目跳过。不按存放天数清理，daemon 不定时清理。lessons 删除红线不可用 HEYA_LESSON_OK 豁免，授权删除仍暂存、红线仍文字问老板。审批卡只有明确删除动作才显示删除提示，不能仅因 shell 解析失败标删除。细节和已知局限见 design/agent.md；离线验收 test/agent-{rm,trash,lessons}.test.ts、test/approval-card.test.ts。

## 程序里删除文件的复核

`guard.ts` 的纯函数 `scriptDelete` 用 shell 拆词和包装归一化找出解释器调用（Python、Node、Bun、Deno、tsx、Perl、Ruby、osascript、uv/npx，以及带路径直接运行的脚本）和字面 `cd`；只要有解释器，`script-delete.ts` 就把整条命令原文和真正被运行的脚本（解释器在脚本名之前没有 -c/-e/-m/--test 时的第一个脚本参数、bun/deno/uv run 后的脚本、npx tsx 的脚本、带路径直接运行的脚本、`< x.py` 和 `cat x.py | python3` 喂进去的脚本；按运行那一刻的字面 cd 目录解析，小于 256KB 有界读取）一起按删除调用扫一遍；`node --test`、pytest、`npx prettier x.ts`、`sed/cat/git` 提到的文件只是数据，不读，不猜参数位置（按位置解析漏掉 `python3 -I x.py`、`cat x.py | python3`、`require('fs').rmSync`）。解释器参数里的脚本读不到、cd 目标不是字面词都送审。`delete` 只在 osascript 里算。没有临时路径免审（/tmp 下的符号链接能指向任何地方）。浏览器操作和程序删除在同一条命令里时返回 both：不交模型，直接出卡。复用 `guard.json.review.enabled` 与原 pretool 复核通道，不新增配置；守卫、锁定、隐私等原有门禁优先。

`delete-review.ts` 提供删除策略和脱敏限长的命令、脚本片段、会话/命令目录及本任务当前请求里的最近用户原话（originalText/origin），任务转述不作授权。allow 返回 reviewed:true；deny、超时、出错和非法输出转「程序里删除文件」审批卡，正文保留理由，失败写「复核没完成」，现有删除描述保留；日志只记 delete-review 的结论和耗时。不改变 rm 暂存或红线。静态识别不覆盖动态别名、编码执行、模块导入后的间接删除，也不能阻止检查后脚本变化。验收见 test/agent-review.test.ts、test/agent-guard-hook.test.ts 及原 guard/lessons/approval-card/replay 用例。

命令包含 cd/pushd/popd 或 env -C/--chdir 时，脚本目录无法可靠确定，不读取原目录同名文件作为放行依据，按脚本无法读取送审。
- 通用内核与私有配置分开（ 确定、 落地，见 design.md「通用内核与私有配置」）：heya 代码、测试、示例里不写具体老板、机器名、私人工具；老板自己工具的守卫规则、人设补充、清单都在私有仓库。内核提供任务、定时、Git、钥匙串、sudo、发布等默认规则（加座位时含 aiw-seat）；配置规则带 `id` 的排在危险工具规则前面。没配 `timezone` 时用本机时区。
- 普通会话的远端仓库写入规则覆盖 Git 推送、合入和运行时 Git 别名，以及 GitHub REST 的代码、Git 对象、引用、合入、分支改名、转移和模板生成端点。GraphQL 文件输入及改变提交、引用或合入状态的 mutation 走同一规则。分流任务继续应用原有的 GitHub 写入规则。
- `agent.guard.rulesFile` 可指向绝对路径或以 `~/` 开头的 JSON 文件。文件内容是规则数组，加载时放在本机 `agent.guard.rules` 之前，按同一规则校验字段、正则、最多 200 条和唯一 id。文件缺失、不可读或不合法时配置加载失败。POSIX 上文件必须由运行 heya 的用户持有，且不可被组或其他用户写入。两台机器可用同一份私有仓库文件，重启各自后台将合并结果写入本机 `guard.json`。


## CLI 任务事件和等待

- `heya events [--task <编号>] [--json]` 从启动时的游标开始，每 250 毫秒轮询本机库。指定任务会逐行检查当前的任务关系，只输出该任务及其子孙。Ctrl-C 和 SIGTERM 正常结束。
- `heya task wait <编号> --until done|closed [--timeout <秒>] [--json]` 只等指定任务。超时接受正数秒，可带小数。省略超时则持续等待。`closed` 接受 `closed` 或 `stopped`。`done` 在初始快照里只认仍有效的 `heya task end done`。去向记录的 `round` 之后有未撤回的任务请求时，旧去向失效。任务页还可能基于回报文字推断完成，CLI 不采用那个推断。开始等待后的变化按日志 ID 判定，所以等待期间出现过的 `done`、关闭或停止即使随后失效也会被看到。
- 两条命令用 SQLite 只读连接打开本机 `$HEYA_HOME/heya.db`，以同一短读事务取初始游标和快照。每轮重验文件的设备号及 inode、代理 token 和权限。daemon 重启且数据库文件身份未变时可继续读。SQLite 在 WAL 模式下可能需要同目录的 `-wal`、`-shm` 辅助文件，在部署用的 Node v24.22.2 上实测，无 daemon、目录可写且仅有 heya.db 时，首次 SELECT 会创建这两个辅助文件。两条命令不迁移库。
- SQLite 触发器随变更事务写入任务初始状态和状态变化、去向写入、回报请求 ID。首次启动不补发历史。daemon 用每日清理删除 30 天前的日志。游标落后于清理位置时，事件流发 `reset` 并从清理水位继续。事件流只覆盖这三类变化。后台起停从 `daemon.lock` 采样，很短的重启可能看不到。跨机任务以本机镜像提交为准，2 秒目标从本机提交算起。
- 主人和代理使用同一本机数据库。CLI 通过 `HEYA_AGENT_TOKEN` 和祖先进程识别代理，这是命令级约定。代理需有效 token，代理任务范围和锁定状态逐行检查。权限比现有 `history task` 窄。

### JSON 行格式

`--json` 时 stdout 每行一个对象，诊断写 stderr。每帧都有 `v:1`、`type` 和毫秒时间戳 `at`。加可忽略的字段无需升版，删字段或改变含义时升版。消费者应忽略未知的类型及字段。字符串先脱敏，stdout 背压时暂停取数，EPIPE 时退出 0。普通文本每行一句中文。

| type | 额外字段 | 含义 |
| --- | --- | --- |
| `hello` | `cursor`、`pollMs` | 初始日志水位与轮询间隔，成功读到初始快照后发出 |
| `task` | `basis:"log"`、`id`、`task`、`field`、`value`、`prev` | `field` 为 `status` 或 `destination`，插入时 `prev` 为 null |
| `report` | `basis:"log"`、`id`、`task`、`requestId` | 回报的标识，不含正文 |
| `daemon` | `basis:"snapshot"`、`running` | 采样看到的后台起停 |
| `reset` | 无 | 旧游标落后于清理水位 |
| `end` | `reason`、`code` | stdout 可写时发出，原因见退出码 |

### 退出码

| 码 | reason | 条件 |
| --- | --- | --- |
| 0 | `reached` 或 `interrupted` | 达成，或收到结束信号。EPIPE 也退出 0 |
| 1 | `error` | 参数错误、启动时库不可读、缺日志表、代理会话类型或凭据不允许 |
| 2 | `timeout` | 等待超时 |
| 3 | `not-found` | 指定任务不存在，或代理无权查询这个任务。锁定任务也报 3，代理自己的任务被锁定也一样（锁定任务只给主人看，同 `history`） |
| 4 | `closed-without-done` | 等 `done` 时看到任务先关闭或停止 |
| 5 | `lost` | 运行中库消失或被替换、凭据失效、非 BUSY 读错误，或等待游标落后于清理位置 |

SQLite BUSY 会重试，单次最长一秒，有超时的等待受总期限约束。去向表尚未创建时按没有显式去向处理。

### 接受 --json 的全部命令和现行权限

本页与 `heya help json` 同步。Windows 引导命令仅在 Windows x64 使用。表中的权限描述 CLI 自身检查，工具守卫另行执行。已有命令沿用自己的 JSON 格式。

| 命令 | 终端主人 | 主会话 | 任务会话 | 其他会话 | 凭据或条件 |
| --- | --- | --- | --- | --- | --- |
| `heya events --json` | 全部 | 未锁定 | 拒绝 | 拒绝 | 本机库，代理需有效 token |
| `heya events --task <编号> --json` | 所选任务树 | 未锁定 | 自己及子孙，未锁定 | 拒绝 | 本机库，代理需有效 token |
| `heya task wait <编号> --until done\|closed --json` | 可用 | 未锁定 | 自己及子孙，未锁定 | 拒绝 | 本机库，代理需有效 token |
| `heya task audit <编号> --json` | 可用 | 拒绝 | 拒绝 | 拒绝 | 本机库，拒绝非空 token |
| `heya status --json` | 可用 | 可用 | 可用 | 可用 | 本机状态 |
| `heya outbox list --json` | 可用 | 可用 | 可用 | 可用 | 本机库 |
| `heya memory list --json` | 可用 | 可用 | 可用 | 可用 | 本机库 |
| `heya plugins --json` | 可用 | 可用 | 可用 | 可用 | 本机配置 |
| `heya privacy --json` | 可用 | 可用 | 可用 | 可用 | 本机隐私状态 |
| `heya toolkit --json` | 可用 | 可用 | 可用 | 可用 | 本机缓存 |
| `heya doctor --json` | 可用 | 可用 | 可用 | 可用 | 本机检查 |
| `heya doctor --heya --json` | 可用 | 可用 | 可用 | 可用 | 本机检查，可加 --answer 或 --try-answer |
| `heya settings --json` | 可用 | 可用 | 可用 | 可用 | 本机配置和库 |
| `heya team rules --json` | 可用 | 可用 | 可用 | 可用 | 本机配置和库 |
| `heya ai list --json` | 可用 | 可用 | 可用 | 可用 | 本机配置和库 |
| `heya seat list --json` | 可用 | 可用 | 可用 | 可用 | 需座位目录及 aiwConfig |
| `heya skills --json` | 可用 | 可用 | 可用 | 可用 | 本机技能目录和缓存 |
| `heya skills list --json` | 可用 | 可用 | 可用 | 可用 | 同上 |
| `heya review status --json` | 可用 | 可用 | 可用 | 可用 | 本机库 |
| `heya review pending --json` | 可用 | 可用 | 可用 | 可用 | 本机库及复盘文件 |
| `heya todo list --json` | 可用 | 可用 | 可用 | 可用 | 本机库 |
| `heya shadow summary --json` | 可用 | 可用 | 可用 | 可用 | 本机库，可加 --days N |
| `heya shadow rework --json` | 可用 | 私密座位 | 私密座位 | 拒绝 | 本机库，代理按 history task 校验，可加 --days N |
| `heya agents migrate --dry-run --json` | 可用 | 可用 | 可用 | 可用 | 本机配置，可加 --aiw-local <路径> |
| `heya app cloud status --json` | 可用 | 可用 | 可用 | 可用 | 本机云账号状态，无需联网 |
| `heya deploy --json` | 可用 | 可用 | 可用 | 可用 | 编排机部署库和编排任务 ai.heya.deploy，非编排机经 SSH 转发；可加 ref、--no-wait 等，见 `heya deploy` 用法 |
| `heya deploy status --json` | 可用 | 可用 | 可用 | 可用 | 编排机部署库，非编排机经 SSH 转发；可加编号，可能刷新手机安装状态 |
| `heya deploy rollback --json` | 可用 | 可用 | 可用 | 可用 | 编排机部署库和编排任务 ai.heya.deploy，非编排机经 SSH 转发；可加 --to <提交> |
| `heya merge --json` | 可用 | 可用 | 可用 | 可用 | example-mac-a 合入排队服务 ai.heya.merge，非排队机在本地准备中转分支后经 SSH 提交和查状态，可加 <分支\|worktree>、--from <任务号>、--no-wait |
| `heya merge status --json` | 可用 | 可用 | 可用 | 可用 | 查询 example-mac-a 上 ai.heya.merge 的队列状态，非排队机经 SSH 查询，可加编号 |
| `heya setup windows check --json` | 可用 | 可用 | 可用 | 可用 | Windows x64 |
| `heya setup windows status --json` | 可用 | 可用 | 可用 | 可用 | Windows x64 |
| `heya setup windows ensure-tool <工具> --json` | 可用 | 拒绝 | 拒绝 | 拒绝 | Windows x64，拒绝非空 token，可加 --path <路径> |
| `heya setup windows init --agent claude\|codex --json` | 可用 | 拒绝 | 拒绝 | 拒绝 | Windows x64，拒绝非空 token，可加 --port <端口> |
| `heya setup windows probe-account <分身> --json` | 可用 | 拒绝 | 拒绝 | 拒绝 | Windows x64，拒绝非空 token |
| `heya setup windows apply-account <分身> --json` | 可用 | 拒绝 | 拒绝 | 拒绝 | Windows x64，拒绝非空 token |
