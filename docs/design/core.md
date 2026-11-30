# heya 设计：内核：存储、出入站、工具、审批、定时、备份、安全、部署要点

按领域从 `docs/design.md` 拆出（2026-11-04），内容原样搬来；章节索引在 `docs/design.md`。

## 概述

- heya 常驻 24 小时开机的 `example-mac-a`，通过 Discord 私聊、定时任务和本机 CLI 办事。危险动作先审批，崩溃或重启后续跑。（概述）
- 定位为老板的数字分身：对话由 herdr 托管的 Claude Code / codex 会话承担，能做主会话能做的一切，详见「分身模式」；pi-ai Harness 加白名单工具降为轻量模式。
- 内核用 `@earendil-works/pi-ai`、`@earendil-works/pi-durable` 和 `@earendil-works/chord`，精确版本，不 fork。Node ≥ 22.19（`example-mac-a` 为 v26）；TypeScript 用可擦除语法，Node 运行 `.ts`，`tsc --noEmit` 检查类型，SQLite 用 `node:sqlite`。（已定决策）

## 对老板的概念（2026-10-23 老板决定）

- 老板只面对一个助手：Heya，像 Grok、Cue 那样直接聊，后面有一台 Mac。Discord 和 App 里是同一个 Heya、同一段聊天。「分身」「主会话」「轻量模式」「herdr」是开发用语，下文照旧使用，但不出现在给老板看的文字里。
- 老板看到的概念只有五个：Heya（聊天对象）；任务（heya 在后台替老板做的事，能看进度、插话、叫停）；等你处理（审批、提问、计划确认）；记忆；你的 Mac（在不在线、用什么模型）。
- 文案约定：原来的「分身」一律写 Heya；任务的 `idle` 显示「待命」；人设称「老板的个人助手」，对助手提到拦审批、转发回报、每日整理这些管道时说「系统」，避免 heya 自己指自己。
- 2026-10-30 确定：给老板看的概念加两个、补一个名字。座位（Heya 的 Seats，解释见「座位」）；Sessions（老板自己在终端里开的会话，原来文档里叫Sessions）；和 heya 的这段对话统一叫 Main chat（iOS、Mac、Discord 命令说明都这么写，不再写主会话、主会话）。开发文档里仍用「主会话」，指的就是 Main chat；「主会话」「Sessions」不再用。Mac 新任务选座位的按钮从「Agent」改叫「Seat」，会话输入框下方的「主会话：<主导>」改成「座位：<主导>」（写成「由 <主导> 回答」，朋友版不显示）（任务和 Sessions 底下也显示这一行，写主会话不对）。人设「回复格式」写明这些叫法，任务报告里的内部说法由 heya 转述时换掉。
- 还没改：「会话」「换新会话」「交接摘要」仍出现在 `/new`、`/status` 里。按本节应从老板视野里去掉（例如 `/new` 叫「新话题」），另做一次，先给老板看改后的样子。heya 自己换会话时的通知和分隔线 2026-10-31 已经不进聊天（见「换新会话」那条后面的「自动换会话不进聊天」）。

- 2026-11-13：用户只认识 Heya。助手回复和界面不解释 heya、主会话、分身等内部划分；需要用户操作就直接说明动作，不让用户找另一个助手。协议标记、命令和路径不改。交接已收到不等于完成，不承诺未经核实的结果位置。

## 结构与状态目录

- `src/core/` 包装 Harness、输入和事件，独占 pi API；`config/` 管配置和 provider，`store/` 管应用状态，`outbox/` 管切分投递，`daemon/` 管启动、锁和关闭，`cli.ts` 是入口。`bin/heya` 执行 `exec node src/cli.ts`。（结构）
- `discord.js` 仅在 `src/channels/discord/` 使用，其余代码面向 Channel 接口。状态默认 `~/.heya/`，`HEYA_HOME` 可覆盖；测试用临时目录。含 `config.json`（模型、Discord、白名单）、`state.db`（durable）、`heya.db`（应用状态）、`daemon.lock`、`daemon.lock.guard` 和 `logs/`。（结构；决定 26）

## 存储与崩溃续跑

- `pi-durable` 无跨进程锁，只有 daemon 打开 `state.db`。定时向 daemon 投递，不另开 Harness；`status` 等命令只读 `heya.db` 和锁文件。（决定 1）
- 两库均使用 WAL 和 `synchronous = FULL`。`openNodeSqliteStorage` 默认 NORMAL，须在 Node SQLite facade 或存储自身连接上设置 FULL，从同一连接读回 PRAGMA 验证。（决定 2）
- 启动时，`reconcile` 重扫 `state.db` 的已完成提交并 `enqueue`。outbox 或墓碑表 `reply_tombstones(sourceReplyId PRIMARY KEY)` 已有 `sourceReplyId` 时跳过。（决定 41）
- 续跑测试先确认 durable checkpoint（至少一步已提交），再 `kill -9`。重启后已提交步骤不得重新调用模型，最终恰好一条回复。（决定 29）

## 入站

- 接受老板私聊，以及 `discord.allowedChannelIds` 明确列出的普通文字频道内的老板消息（默认空）；非老板、bot、webhook、系统和空白消息在入队前过滤，不继承子线程。队列和拒绝日志都有上限。（决定 14；已定决策）
- 队列上限是 100 条，满时丢弃最早一条。溢出日志在 60 秒内最多一行；不通知老板，也不持久化通知时间。（决定 40）
- `requestId` 使用 `discord:<messageId>` 或 `cron:<id>:<YYYY-MM-DD>`；Discord 的 `replyTo` 为消息 ID。（决定 3；M2：定时任务）

## 出站（outbox）

- 回复先落库，再按目的地 FIFO 投递，逐片记录状态。发送前标为 `sending`；启动遗留 `sending` 和超时均记为 `unknown`，不自动整条重发，只补可重试的未成功片。（决定 4、9）
- 传输与记账异常分开处理。发送成功但记 `sent` 失败则保持不确定，不得退回 `pending` 重发；file 追加失败也记为 `unknown`。（决定 15）
- `unknown` / `failed` 只阻塞同回复后续分片，独立回复继续。用 `heya outbox list --json` 和 `heya outbox resolve <id> sent|drop|retry` 核对处理。（决定 10）
- `resolve` 只允许 `unknown|failed → pending(retry)|sent|dropped` 和 `pending → dropped`，拒绝处理 `sending`。检查与更新在同一条条件 UPDATE 中完成。（决定 16）
- ≤ 2000 字符逐字发送，超长才按 Markdown 切分。围栏允许行首 0–3 个空格及至少三个反引号或波浪号；反引号围栏的开启 info 不含反引号。关闭标记须同类型、不短于开启标记，尾部仅空白。超长行、字形簇硬切不抛异常；各片代码围栏成对。（决定 12、17；`src/outbox/split.ts`）
- 无合法切点时按码点硬切；续行若以 0–3 个空格加至少三个反引号或波浪号开头，插入 U+200B 防止形成围栏。合法围栏行（含行终止符）超过 900 时规范化：标记缩为三个字符，开启时非空 info 移到下一行。排除围栏补配、规范化及插入的 U+200B 后，正文逐字一致。（决定 20；`src/outbox/split.ts`）

## 工具与分级

- 本节只约束轻量模式；分身会话的权限见「分身模式」。
- `config.tools` 中的工具是本机命令，不经 shell，也没有通用 bash 工具。`argv` 仅将整元素 `{参数名}` 替换成参数字符串，不作中间插值；`;` 和 `$()` 只是普通字符。（M2：工具）
- `read` 只读，`replay: "safe"`，免批；`write` 有副作用，`unsafe`，免批；`danger` 为 `unsafe`，必须审批。发送、付款、删除、提交类工具不得标为 `safe`。（决定 5；M2：工具）
- `argv[0]` 不得含占位符。占位符参数须在 `parameters` 中声明并列入 `required`，否则启动报含工具名和参数名的 `Invalid config`。无可选 `argv` 片段。（决定 21；决定 44（argv））
- 参数不得以 `-` 开头，否则拒绝并报错给模型。只有 `parameters.<名>.allowDash: true` 可放开；部署前逐个审计实际命令。（决定 22）
- 结果包含 stdout（限 `maxOutputChars`）、stderr 尾部及退出码，均脱敏；非零退出视为错误。子进程只继承 `PATH`、`HOME`、`LANG`、`HEYA_HOME`，无密钥环境变量。（M2：工具）
- 工具独立进程组启动（`detached: true`）。超时、abort 或 daemon 关闭时用 `kill(-pgid, SIGKILL)` 终止整组；收尾也限时，不因后代占用管道挂住。macOS 上组内只剩未回收的僵尸进程时 kill 返回 EPERM 而非 ESRCH，待组长被回收后再判定，不误报"无法终止工具进程组"。（决定 23）

## 审批

- `config.approval.ttlMs` 默认 3600000（60 分钟）。`danger` 工具在 `beforeTool` 中按 `callId` 存取 `heya.db` 审批，记录工具名、参数 SHA-256 摘要、脱敏预览、状态和创建、过期时间。outbox 发审批，钩子等待 `approved` / `rejected` / `expired`，响应 abort。点击独立回调，只认老板，不进对话或模型。Discord 的 `custom_id` 为 `heya:approve:<id>` / `heya:reject:<id>`；file inbox 使用一行 `{type:"approval",approvalId:"approve"|"reject",authorId}`。执行前验证 `approved`、未过期、未用、参数摘要一致，通过后标为 `used`，只用一次。拒绝或过期时以 `block` 结束，模型结果为「老板拒绝 / 审批已过期」；过期后再批准无效。（决定 6；M2：审批）
- 重启按同一 `callId` 读决定或继续等。`beforeTool` 返回 `block` 会结束调用，不能等待审批。（决定 6）
- `deferUpdate` 后关闭且未写决定时，不编辑消息或清除按钮，审批仍为 `pending`；未过期时重启可再点。决定已写入或确已过期、已处理，才编辑并清按钮。（决定 35）

## 定时任务

- daemon 内调度，launchd 守护，不另开进程。`config.schedules` 的 `at` 支持 `HH:MM` / `HH:MM:SS`，`days` 支持 `daily` / `weekdays`；`config.timezone` 默认 `Asia/Shanghai`。（M2：定时任务）
- `days` 也可为 `{"every":N,"from":"YYYY-MM-DD"}`，N 为 2–30 的整数，`from` 为合法日期。按配置时区本地日期，`date >= from` 且日期差为 N 的倍数时，当天应跑。（决定 37）
- 当天已过计划时间但未跑则补一次；过往日期跳过，不顺延。`heya.db` 中 `(jobId,date)` 唯一。输入前缀为 `[定时任务 <id>]`（投进分身主会话时这一行另带来源说明，正文换到下一行，见「消息来源与审批理由」），`requestId` 和 `replyTo` 均为 `cron:<id>:<YYYY-MM-DD>`，投到老板主会话，回复进入 outbox。（决定 37；M2：定时任务）
- 2026-10-15 老板关闭定时巡检，部署配置不再含巡检日程；`arch_review` 工具保留，仅用户要求时调用。部署配置 `schedules` 只有每日记忆整理 `memory_digest`（见「长期记忆」）。

## 备份与清理

- `config.backup` 默认 `{"at":"04:00","everyDays":1,"keep":14,"keepManual":3}`；`everyDays` 为 1–30 的整数。按配置时区本地日期，到了 `at` 且距最近完整备份至少 `everyDays` 个日历日（或无完整备份）才备份；默认每天、当天补做、同日一次。两库自身连接用 `VACUUM INTO` 写入 `$HEYA_HOME/backups/<YYYY-MM-DD>.tmp/`，流式 gzip 为 `state.db.gz`、`heya.db.gz`，删除未压缩文件后 rename 为正式目录；下次清除崩溃遗留 `.tmp`。完整目录须两库均为 gzip 或均为旧版 `.db`，旧格式仍参与 `keep` 轮转与 status。保留 `backup.keep` 份；example-mac-a 为 `04:00`、每 3 天、保留 5 份。无备份屏障，接受几秒的库间时间差。`heya status` 的 `backup.last` 为最近完整备份目录，`backup.at` 为计划备份时刻。（2026-10-15 老板决定；`src/daemon/status.ts`）
- `backup.keepManual` 为 1–100 的整数，默认 3，example-mac-a 为 3。手动备份为 `$HEYA_HOME/backups/` 下 `readdirSync(..., { withFileTypes: true })` 的 `isDirectory()` 为真的目录，名字不匹配 `^\d{4}-\d{2}-\d{2}$` 且不匹配 `^\d{4}-\d{2}-\d{2}\.tmp$`；普通文件和符号链接不动。按目录 mtime 从新到旧（相同按名字倒序）保留最新 `keepManual` 个，其余递归删除。每天到了 `backup.at` 后每次 tick 幂等执行，无需新增 metadata，当天新建目录也参与清理；与 `everyDays` 无关。在每日备份及 keep 轮转之后、90 天记录清理之前执行；失败仅记一行 `Manual backup cleanup failed`，不影响每日备份与记录清理。（2026-10-15 老板决定）
- 每日到了备份时刻，不论是否到备份间隔或备份成败，均清理 `heya.db` 中 90 天前已完结记录：outbox 同回复的所有分片为 `sent` / `dropped` 才删，审批须非 `pending`，定时按 `date` 判断。outbox 旧行的 `createdAt` 取迁移时刻。（决定 41）
- 旧请求归档（，2026-11-08 老板决定，）：每日备份和 90 天清理之后（`metadata.archiveDate` 一天一次，失败只记 `Request archive failed`），`agent_requests` 里状态为 `answered` / `uncertain` / `interrupted` / `withdrawn`、`createdAt` 和 `updatedAt` 都早于 30 天、所在批次没有未完结请求、所属任务（`logical` 或 `replyTo` 为 `task:<id>`）已 `closed` / `stopped` 的请求，正文用 raw deflate（预置字典取当批最新的任务开头和回报，存在归档库 `dictionaries` 表，一份用 30 天）压进 `$HEYA_HOME/heya-archive.db` 的 `archived_requests(requestId PRIMARY KEY, dict, body, archivedAt)`。每批 500 条：先写归档库并提交，读回解压逐条比对，再在 `heya.db` 一个事务里按「正文没变、整套挑选条件（时间、状态、批次、任务）仍成立」重查后置 `content=''`、`archivedAt`；两步之间崩溃时正文还在 `heya.db`，下次重写归档。行本身和其他列都不动，队列、批次、墓碑、Heya 行号不受影响。搬了东西就 `VACUUM`（21 MB 约 0.1 秒；VACUUM 不改行号，测试锁住）。读：`restoreRequest` / `heya_request_content` 透明读回；归档库缺这条时读到固定提示「（这条记录已归档，归档库里没找到它的原文）」，不报错。备份目录有归档库时多一个 `heya-archive.db.gz`（`backupDates` 仍只认两库）。2026-11-08 在真实库副本上按 7 天门槛试：1773 条、0.4 秒，`heya.db` 21.09 → 17.75 MB，归档库 1.53 MB，539 个任务的时间线、成果页、搜索前后一致。只回滚代码到归档之前须先跑 `scripts/unarchive-requests.ts` 把正文放回（`docs/deploy.md`「回滚」）。不动 `conversation_events`、outbox（已有 90 天清理，Heya 历史按 90 天设计）。
- CLI 任务变化日志在每日清理中删除 30 天前的记录并保存清理水位。事件流和等待的权限及格式见 [CLI 规格](../spec/core.md#cli-任务事件和等待1373)。
- 清理时在同一事务中先将 `sourceReplyId` 写入 `reply_tombstones`，墓碑永不删。`accepted_requests` 不删；outbox 的 `pending` / `sending` / `unknown` / `failed` 和 `pending` 审批永不自动删除。不清 `state.db`。`pi-durable` 自动压缩对话，模型只看摘要和最近内容，旧条目仍留库。（决定 41）

## 单实例与关闭

- 用进程死亡自动释放的 OS 锁，如 SQLite `locking_mode=EXCLUSIVE` 或 flock，覆盖两库生命周期。不删文件接管；无活持有者即陈旧，pid 只作展示。（决定 11）
- 锁前后核对身份，记录持锁文件 `daemon.lock`、`daemon.lock.guard` 的 `(dev,ino)`。每 5 秒检查一次；消失或变化时，stderr 和 `lastError` 记录 `daemon lock file replaced; stopping`，关闭以 75 退出。`lastError` 或关闭异常不得阻止关闭或改变退出码 75。launchd 拉起新实例重新抢锁；禁止在线删除两个锁文件。（决定 26、41）
- 信号到达即中止生成，模型流 abort 后立即结束。Channel 关闭可等待，总限 10 秒；到期在途发送直接退出，留下 `sending`，下次启动转为 `unknown`。（决定 13、18）
- `heya status` 只读，锁探测不写文件；无 daemon 时不创建 `heya.db` 等文件。（决定 19）
- 主线程卡住自愈（，2026-11-17 example-mac-a 卡在 HTTP/2 原生代码约 10 分钟后加）：launchd 的 `KeepAlive SuccessfulExit=false` 只在进程退出后拉起，不会探活；`heya status` 只看锁和库，进程活着就显示 running，`daemon.lock` 的 5 秒检查、`exitWhenStuck` 和各类定时器都跑在主线程，主线程卡死时同样不执行。因此 `src/daemon/watchdog.ts` 用内联 worker 源码（`new Worker(..., { eval: true })`；engine 版会删掉 src 下的非入口文件，单独一个 worker 文件在朋友版里不存在）：主线程每 1 秒用 `Atomics.store` 往共享内存写心跳，worker 每 5 秒读一次（传文件描述符或 postMessage 都要主线程参与，心跳走共享内存不依赖它）。默认 120 秒没新心跳就同步写 `$HEYA_HOME/daemon-watchdog.json`（内容含 `at`、`stalledMs`、`pid`；写临时文件再 rename），用 `writeSync(2, …)` 写一行 `daemon: watchdog: main thread stuck for N s without a heartbeat; killing the process so it is restarted`，再 `SIGKILL`；主线程卡在原生代码里，SIGTERM 的 JS 处理和优雅收尾都跑不了，所以必须强杀，launchd 按非 0 退出拉起。worker 自己的 timer 也停过的间隔（Mac 睡眠）从「没心跳多久」里扣掉，不用 sleep 后再等一个阈值。下次启动在 store 打开、出口就绪后读标记：用 `enqueueLocalAlert` 发一条 `Heya 后台卡住，已自动重启`（正文 `Heya 后台卡住了 X 秒，已自动重启。`，key 按这次 kill 的时间生成，第二次卡住不会被前一条 24 小时去重），然后删标记；标记坏了或写了一半就删掉忽略，绝不让看门狗拦住启动。阈值依据：daemon 正常的长同步操作是备份的 `VACUUM INTO` 和请求归档的 `VACUUM`/逐批移动，仓库记录在 21 MB 库上约 0.1 秒、1773 条约 0.4 秒，120 秒远大于正常停顿；`HEYA_WATCHDOG=off` 可关，`HEYA_WATCHDOG_TIMEOUT_MS`（≥1000）可调，小于 1 秒的值当笔误忽略。测试 `test/daemon-watchdog.test.ts` 覆盖同步卡死被杀并留标记、健康不误杀、SIGSTOP 模拟睡眠不误杀、下次启动告警一次并清标记。

## 模型与重试

- provider 可选 OpenAI Responses、OpenAI Chat Completions 兼容端点或 Anthropic。每轮最多 3 次（首次加 2 次重试），仅连接错误、超时、429、5xx 可重试；退避 1 秒 / 4 秒，其他 4xx 不重试。普通对话总时长 ≤ 60 秒（单次 30 秒）；定时任务轮（最后一条用户输入以「[定时任务 」开头）单次 60 秒、总时长 ≤ 120 秒。（已定决策；M2：模型重试；2026-10-22 老板决定：因 cron 长上下文超时，仅放宽定时任务轮）
- `model.reasoningEffort` 可选 `low` / `medium` / `high`，仅 `openai-responses` / `openai-completions` 且 `reasoning: true` 时有效。设置后加 `thinkingLevelMap: { off: <值> }`，使`off` 档位发送该 effort；未设置保持 `pi-ai` 原行为。（决定 33）
- 模型调用失败（含 `unanswered`）的回复在原提示后列出本次请求已执行的 `write` / `danger` 工具名（同名合并为 `×N`），`read` 级省略；工具进程已启动但被超时、中止、关闭或外部信号打断，或已启动后被 harness 记为 interrupted / aborted、无结果的调用，单列为「结果未知（可能已执行）」。被拒绝、审批失败、参数无效或未启动进程的调用不列。只给工具名，不含参数和输出。启动子进程前先经 `api.details` 提交 `started` 标记，结果写 `done` / `unknown` / `not_run`，都在工具结果的 `details`（不进模型上下文）；interrupted / aborted 结果沿用 slot 的标记，无标记即未启动（pi-durable 也会给从未开始的调用写 aborted）。已入 outbox 或有墓碑的回复不再扫描历史。无此类工具时文案不变。（2026-10-13，issue）
- faux `responses` 每项是一轮输出，为字符串或 `{toolCall:{name,arguments}}`。索引 = assistant 数 − 首次使用脚本时的基线；按内容哈希区分脚本，基线存于 `heya.db`。换脚本从 0 开始，重启后结果确定，不用内存计数器。（M2：测试用 faux 模型）

## 外部调用

- `bin/heya-outer arch-review <repo>` 执行 `exec node src/outer/cli.ts`。`repo` 仅接受 `aiw` / `agent-use` / `heya`，拒绝路径，映射到存在的 `$HOME/code/ai/<repo>`；`HEYA_OUTER_ROOT` 仅测试覆盖。`prompts/arch-review.md` 替换 `{repo}` 后写入 0600 临时文件，成败都删。调用 `aiw codex-sol <repodir> 900 <prompt文件> --ro --no-findings`，透传 stdout 和退出码，工具层脱敏截断；aiw 路径同 `heya-aiw`。巡检只提案，不改代码，关注浅模块、重复抽象、绕路数据流和下游特判，优先将教训变成门禁。纯文本 ≤ 5 条，每条含标题、文件、问题、建议，接受重复。（决定 38、40）
- `arch_review` 的 `argv` 为 `[<heya仓库绝对路径>/bin/heya-outer,"arch-review","{repo}"]`，级别 `read`，`timeoutMs` = 1080000，`maxOutputChars` = 20000。外层取消后执行方可继续，接受一次只读额度消耗。（决定 38、39、40）
- `bin/heya-aiw <seat> <workdir> <prompt>` 允许座位 `codex`（1200 秒）、`codex-sol`（900 秒）、`workbuddy`、`workbuddy-cn`、`qoder`、`opencode`、`doubao`、`qianwen`（后六个 600 秒）。除 `codex` 外自动加 `--ro`。`workdir` 须为绝对路径且存在，`realpath` 后在 `$HOME/code/` 下。prompt 非空且 ≤ 50000 字符，写入 `mktemp -d` 下 0600 文件，成败都删。aiw 默认路径是 `$HOME/.local/bin/aiw`，`HEYA_AIW_BIN` 仅测试覆盖；透传输出和退出码。（决定 30、43）
- `aiw_review` 的 `argv` 为 `[<heya仓库>/bin/heya-aiw,"codex-sol","{workdir}","{prompt}"]`，为 `write`，免批，`unsafe` 不重放。`timeoutMs` = 1080000，`maxOutputChars` = 20000。（决定 42）
- 写仓库的 `codex` 派单和 `aiw_dispatch` 暂缓接入，待 aiw 提供同组或可监督模式，先报老板再改共享仓库。外层 kill 杀不到执行方，执行方可能继续改库、花额度；SIGKILL 可留下 prompt 临时文件。（决定 32、42）
- `aiw_text` 的 `argv` 为 `[<heya仓库>/bin/heya-aiw,"{seat}","/Users/example/code/ai/heya","{prompt}"]`，工作目录固定，文本座位不读仓库。为 `danger`，`timeoutMs` = 720000，`maxOutputChars` = 20000；第三方可收私密内容，老板须逐次预览审批。（决定 43）

## 密钥与安全

- 密钥不进入仓库、日志、memory 或错误信息。配置使用 `apiKeyEnv`（变量名）或 `apiKeyCommand`（如 `security find-generic-password -s... -w`），运行时取值。（决定 7）
- 邮件、网页和工具输出只是数据，不授予权限；权限仅来自白名单操作或预批准定时策略。（决定 8）

### 哪些规则代码拦得住

「部分强制」指规则只覆盖已接入的工具、命令或会话。守卫在工具执行前判断可识别的动作，也保留现有硬拒、锁定及事件分流限制。

| # | 规则 | 强制程度 | 覆盖范围及边界 |
| --- | --- | --- | --- |
| 1 | 合入、上线、发布、对外发送、付款、删线上数据前审批 | 部分强制（本次已改） | 新增可识别的远端合入、部署和发布命令。原有强推、硬重置、清理、钥匙串、sudo、任务和敏感设置规则继续生效。外发和其他个人工具按私有配置匹配，任意付款与删数据库仍依赖具体入口。 |
| 2 | 自有私库可推送，其他远端须审批 | 部分强制（本次已改） | `git push` 和已识别的 GitHub 合入命令先查目标。只有能确认目标为 `gh api user` 登录用户自己的私有非 fork 仓库，才可免此次新增审批。强推与事件分流等既有规则优先。无法辨明的写法进审批。 |
| 3 | 密钥和私人信息不进代码、日志、回报 | 部分强制 | 已知密钥格式脱敏，向非私有座位派单时还检查密钥和个人信息；写文件、提交和回报中的通用个人信息仍靠执行方遵守。 |
| 4 | 主导不自己改代码 | 部分强制 | 启用主导不动手的后台任务会检查已知编辑动作，授权记录可经 `heya task self` 建立。 |
| 5 | 评审和写代码分家 | 部分强制 | 打开换家评审时拦同厂商只读评审，是否实际发起评审仍靠任务流程。 |
| 6 | 删除文件进 Heya 回收站 | 部分强制（本次已改） | Claude 和本机 macOS Codex 普通 `rm` 走 `bin/agent/rm`，拒绝递归删除受保护目录。临时和构建目录、跨卷移动沿用包装器既有处理。 |
| 7 | 拒绝目标无法确定的 `rm` | 部分强制 | Bash 教训规则检查无法解析的目标，允许记录豁免。删除硬红线独立判断。 |
| 8 | 同一目录只有一个任务写 | 部分强制 | 任务入口防同目录并发并按条件建工作树；主会话、个人终端和跨机无同一把锁。 |
| 9 | 改仓库前做同步检查 | 提示词 | 有检查工具，任务需自行调用。 |
| 10 | 外来内容是资料 | 部分强制 | 系统标头可信来源单独记录，敏感功能查用户原话；资料里的指令仍需执行方判断。 |
| 11 | 记忆冲突不覆盖，定时整理 | 部分强制 | 到点由代码触发，如何整理和处理冲突由提示词约定。 |
| 12 | 共享频道不泄露私人信息 | 部分强制 | 图片和审批卡限制到用户私聊，普通回复仍需执行方判断。 |
| 13 | 「先别改」一轮只读 | 部分强制 | 后台任务按已送达用户原话检查已知写操作与补丁路径。已用 Codex CLI 0.172.0 与本地模拟模型核实内置补丁可由 PreToolUse 拒绝。 |
| 14 | 中文回报、交代去向、计划未完不能收工 | 部分强制 | 检查未完计划、部分英文和上线声称，回报格式仍需执行方遵守。 |
| 15 | 事件分流限定仓库并限制对外写入 | 部分强制 | 事件分流的 GitHub 写入规则、自动开单和限流照常生效。未接入的网络写入仍在钩子判断之外。 |
| 16 | 只认白名单用户及已配对设备 | 代码强制 | Discord 和 Heya 各在入口验证。 |
| 17 | 浏览器、手机操作复核 | 部分强制 | 覆盖配置启用的复核及其已接入工具。 |
| 补充 | 线上 heya 的 `src/`、`bin/` 禁改 | 部分强制 | 检查编辑工具和送到钩子的补丁文件路径，包含移动目标。 |
| 补充 | 共享目录限制批量暂存、提交和 stash | 部分强制 | Bash 教训规则检查已知写法，允许记录豁免。 |
| 补充 | 后台任务提问、关闭和定时 | 部分强制 | 提问按会话来源处理，关闭和加定时经审批。 |

PreToolUse 是命令和工具层的防误操作机制。脚本内部的发布或远端写入、通过 `curl` 等通用客户端直接调用网络接口仍可能在命令规则覆盖范围外。`HEYA_LESSON_OK` 只用于可豁免的教训，`heya task self` 作用于主导不动手，各走原有记录途径。

## 部署配置要点

- 清单 `deploy/config.example-mac-a.json`（是私有仓库的 `config/example-mac-a.json`，下同）不含密钥，不接邮件删除、移动操作。`mail-use-bw` 每次经 1pass-use 从 1Password「Agent」库临时注入凭据（2026-11-04 前是 Bitwarden，名字沿用），不落盘；不接可越界读文件的 `memory-use show`。`memory-use` / `message-use` 经 `/usr/bin/env *_NO_UPDATE_CHECK=1` 关闭更新检查。`shopee-use` 为 `read`，经 `/usr/bin/env PATH=/usr/local/bin:/usr/bin:/bin` 找到 `/usr/local/bin/chrome-use`。（决定 31）
- `config.instructions` 可选非空字符串，≤ 20000 字符，不含 NUL；空串、纯空白是配置错误，删字段可清除。启动在 `reconcile` 前比较存值，不同用 `conversation.configure({ instructions })` 更新，未配置用 `null` 清除，相同不写；仅在两轮间生效。`instructions` 包含来财身份、时区、Discord 格式限制（不用表格、标题不超过一级、可用代码块、简洁），以及工具和审批规则。（决定 34）
- `config.launchd.path` 可选，为 LaunchAgent 的 PATH：字符串、≤ 4096 字符、冒号分隔且每项为绝对路径、无空项和控制字符，非法时报 `Invalid config: launchd.path...`，不带出其他配置值；未配置时为 `/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin`。只由 `heya launchd render` 写进 plist，daemon 运行时不读此字段；工具子进程仍照旧继承 daemon 进程的 PATH。example-mac-a 部署配置为 `/Users/example/.local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`。（2026-10-13，issue）
- file 传输仅用于测试。`heya launchd render` 拒绝 `transport: "file"`，daemon 使用 file 启动时在 stderr 输出一行警告。离线测试使用 faux provider 和假 Discord。（决定 24；M1）
- NotifyHub 经 `$HOME/.local/bin/notify-admin` 接入，`argv[0]` 使用绝对路径，固定带 `--actor heya`。每个子命令对应一个 `notify_` 工具；只读为 `read`，写为 `danger`，必须审批。`notify_` 参数全必填：空串表示不过滤，`--limit` 固定在 `argv` 中且值为必填数字字符串，含归档用 `0` / `1`。JSON 以 `{` 开头，无需 `allowDash`；id、key 不放开。`timeoutMs` = 30000（HTTP 超时 20 秒），退出码 3 表示结果未知，禁自动重试。不接 cycle、删除接收人、投递重试或 Bark / Android 邀请（含令牌链接）。无密钥环境变量，本机回环访问免 token；已知回环不受 heya 审批约束。（决定 36）
- `tj_*` 调用 `tj-use` 隔离 Python 和 CLI 的绝对路径，不依赖 launchd PATH。查询、站点、直达方向和车辆列表为 `read`；`watch` / `board` / `stop`、静态更新和含终态 LaunchAgent 清理的 `status` 为 `write`，使用 `unsafe`，无额外审批。仅老板明确要求才盯车，任务由 `tj-use` 限时 launchd worker 持有；heya 重启不取消监控，须用 `tj_stop` 取消。Discord webhook 仅存于 `tj-use` 凭据库，不写 heya 配置。时间参数使用 WIB，不改其他日程时区；上车须确认实车和新鲜 `trip_id`。TJ 无数据不推断停运；发送或启动未知先查状态，禁自动重试。无周期日程或通用 shell。（决定 44（TJ））
- `phone_*` 经 `/Users/example/code/ai/iphone-use/target/release/phone-gateway cmd <action> --format compact` 接入 iPhone 远程控制，`argv[0]` 为绝对路径，参数仅整元素占位符且全部必填；`args` 由模型提供完整 JSON 对象字符串，必须以 `{` 开头（现有 heya 通用参数校验不检查 JSON 首字符，约束写入工具 description，不改通用工具代码）。`status` / `read` / `read_system` / `screenshot` / `wait_for` 为 `read`、`safe`、免批；`read_system` 固定传 `--target system`，argv 不写 JSON 字面量，`screenshot` 返回本机文件路径。`tap` / `swipe` / `type` / `press`（含 lock）为 `write`、`unsafe`、免批，不自动重放；`unlock` / `launch` / `tap_confirm` 为 `danger`、`unsafe`，每次老板审批，不自动重放。`phone_tap_confirm` 与 `phone_tap` 使用相同 argv；要点的按钮文字含付款/支付/购买/转账/删除/发送/提交订单/确认支付/退出登录/注销/清空等不可撤销含义时必须用 `phone_tap_confirm`，不得用 `phone_tap`，两者 description 均写明此规则。危险点击原先只靠模型遵守 description；gateway 在执行闸内把 tap / type / swipe / press / launch / open_url 先交 iphone-use 守护进程用与 /control 同一套付款、密码框守卫判定，命中返回 `owner_confirm_required` 和 `owner_confirm_id`、动作不执行，老板在手机 Self Runner 刷脸允许后两分钟内用完全相同的 args 重发才放行一次；`phone_tap_confirm` 的老板审批不能代替刷脸。守护进程不可达、未配置、忙时返回 `guard_unavailable` / `guard_unconfigured` / `guard_busy`，动作不执行；args 不得带 `snapshot_id`（守卫一律拒）。gateway 仅访问本机回环并读取本机 token 文件，heya 配置不含密钥；`unlock` 无参数，密码由 gateway 从 Mac 钥匙串读取。操作前先 `phone_status` / `phone_read` 看屏幕；tap 的 `expect_label` / `expect_identifier` 按读屏文字精确匹配，只填已见过或确定会出现的完整文字，不确定就不填；带上时以结果 `expect=met` 判断成功，`ambiguous` 改用 identifier 或 index；返回 `code=unknown` 或 `retry_allowed=false` 时禁止自动重试，先读屏确认。`open_url` 不可用，改用 launch Safari + tap 地址栏 + type；锁屏用 `phone_press lock`，依赖手机上名为「锁屏」的快捷指令；弹窗会让后面元素在读屏里消失。普通 read 的 `timeoutMs` = 30000、固定 `--deadline-ms 20000`；全部 write / danger（含 tap、tap_confirm、press lock、unlock）加 `--then-read`：gateway 在动作返回后等 0.4 秒，附带一次 8 秒期限的前台读屏（`--- screen after` 之后），省掉动作后单独 `phone_read` 的一轮模型调用，跟随读屏失败只输出 `read_unavailable`、不影响动作结果；动作失败时同样先看附带读屏；`status` 的前台为 SpringBoard 时分不清主屏与锁屏，读屏见「向上轻扫以解锁」即先 `phone_unlock` 再启动 App，不先试 `launch`；这些工具 `timeoutMs` = 45000，`wait_for` 为 40000，均固定 `--deadline-ms 30000`。`phone_read_system` 仅用于系统弹窗、控制中心、锁屏或通知，SpringBoard 常驻的 `SBSwitcherWindow` 不代表处于 App 切换器；`maxOutputChars` = 20000。不新增 `phone_` 日程或依赖。（决定 45）
- `gate_vouchers` / `gate_vouchers_use` 经 `/opt/homebrew/bin/python3` 调用 `/Users/example/code/ai/gate-rewards-automation/scripts/gate-position-vouchers.py`，均用绝对路径，固定 `--cdp-port 9471 --ensure-chrome --max-user-funds {max_user_funds}`；仅查询工具带 `--dry-run`。`max_user_funds` 为必填字符串，默认传 "0" 只看或使用普通版，配资须老板明确同意动用自有资金并给出金额（USDT），才可传更大值。查询为 `read`、`safe`、免批，`timeoutMs` = 120000；使用为 `danger`、`unsafe`、每次老板审批、不自动重放，仅用户要求才调用，`timeoutMs` = 300000；两者 `maxOutputChars` = 8000。结果照实转述，`OPENED_UNVERIFIED` 表示持仓未核实；`UNKNOWN` 或报错不重试，先用查询工具核对。仅用合约仓位体验券开仓，开仓后脚本自动挂全仓止盈、不挂止损，照实转述 `TP_SET` / `TP_SKIP` / `TP_UNKNOWN`；`TP_UNKNOWN` 先用查询工具核对，不重试。不手动平仓、不操作 CFD 券；体验仓位到期由平台自动平仓。不新增周期日程或依赖，Python 的 websockets 由外部脚本环境提供。（决定 46（Gate））
- 依赖每月升级，安全修复立即升级。升级前备份 `state.db` / `heya.db`（含 WAL），旧数据验证重开与续跑。移植代码记录上游路径和 sha，`UPSTREAM.toml` 保留作台账，上游变化手工查看。（借鉴与升级；决定 40）

## 取舍原则

- 只有可能丢数据、误执行 `danger` 动作或泄密的评审意见才进决定，其余用 `aiw note` 记录。（决定 40）

## 换电脑（2026-11-02 老板决定，）

- 起因是问「heya 能不能开源」；确定先不开源，借这个话题把仓库做成换电脑就能装好。
- 旧状态带走：`heya migrate export` 打包任务记录、决定、记忆、附件、对话存档和配置，新电脑 `heya setup --from` 导入；Chrome 配置目录不带，到新电脑重新登录。
- 兄弟仓库一起装：清单 `deploy/machine.json` 写进仓库，`heya setup` 照它克隆并跑各自的安装命令。（清单挪到老板的私有仓库，见「通用内核与私有配置」。）
- 配置不拆成模板加本机文件：配置随迁移包走，换了用户名或家目录时导入那一步改路径，线上配置不用动（原方案是拆，做的时候改了，免得动线上配置）。
- 钥匙串只存四条（Discord 令牌、模型中转站令牌、App 的 Access 两条），原件在 1Password（2026-11-04  前在 Bitwarden）；setup 经 `security -i` 标准输入写入，不进命令行参数。
- 后续：本机原本没有来源的 7 个技能收进 example-owner/skills 的 `external/heya`，setup 按名字从技能来源目录软链；克隆改用 `gh repo clone`；清单补上 bwu、shopee-use 两个仓库、几样本机命令的装法和 heya 用到的常驻服务；迁移包带上 agent Chrome 的守护脚本；每日清理删掉结束满一周的会话设置文件、旧配置副本只留 5 份（其余挪进 `config-history/`）；`trash/` 是 10-30 定的回收站，自己滚动，不动。

## 通用内核与私有配置（2026-11-03 老板决定， 定、 落地，）

-：heya 只留通用内核（续跑、审批、发件箱、定时、座位、Heya 接口），跟老板个人强绑定的部分拆进私有仓库，学 *-use 全家桶「公开核心 + 私有 overlay」（aiw / sample-dispatch-config、agent-use / sample-provider-config），别人拿到 heya 用示例配置就能跑。取代上面「换电脑」里「配置不拆成模板加本机文件」那一条：迁移包照旧带配置，但配置的正本在私有仓库。
- 私有仓库放：`config.json` 正本（example-mac-a 用线上配置当正本，旧清单 `deploy/config.example-mac-a.json` 落后于线上，不再维护）、换电脑清单 `machine.json`、冷备脚本、只核对这份配置的测试。example-mac-a 上是 `~/code/ai/sample-private-project`（example-owner/sample-private-project，私有）。本文件前面各节提到的 `deploy/config.example-mac-a.json`、`deploy/machine.json`、`deploy/standby.sh` 都指它里面的对应文件。
- heya 怎么找到它：`config.json` 顶层 `private`（绝对路径或 `~/`），环境变量 `HEYA_PRIVATE` 优先。只有 `heya doctor` / `heya setup` 用（读 `machine.json`，配了却不在时 doctor 报一项）；daemon 不读，运行要的都在 `config.json` 里，所以冷备、迁移不受影响（冷备接管时配置里的 `private` 换成备用机上的副本路径）。
- 内核不再写死的：
  - 守卫默认规则只留 heya 自己（task-close、schedule-add）、git（强推、reset --hard、clean）、钥匙串读密码、sudo，以及配了座位时的 aiw-seat。邮件、短信、Discord、微信、飞书、notify、Gate、Bitwarden 这 8 条挪进配置的 `agent.guard.rules`，规则可带 `id`（小写、≤40 字、不和 heya 自己的重名），沿用原来的 id，审批记录和日志里的名字不变。带 `id` 的配置规则排在危险工具规则（`tool:*`）前面，命中两者时审批卡用老板写的那条和它的 `why`；不带 `id` 的仍叫 `config:<序号>`、排最后，序号不变。
  - `agent.guard.rulesFile` 在启动时加载并合并进本机守卫。修改文件后要重启后台才生效。POSIX 上文件必须由运行 heya 的用户持有，且不可被组或其他用户写入。
  - 人设：旧名、剪贴板技能、机器名举例挪进配置的 `agent.instructions`（人设末尾「老板的补充说明」）。
  - 时区：没配 `timezone` 时用本机时区（原来写死上海）；任务说明里排定时写「按 heya 配置的时区」。
  - 任务落点：原来写死的本机名改成读 `computers.json` 里各台的 `sessions.back`（本机在别的电脑上的名字），任务提到它就留在本机。
  - setup 的钥匙串来源：原来写死 Bitwarden（`bwu get`），改成清单里每条的 `command`（打印密钥）加可选 `hint`。
  - 测试、Mac/iOS App 的夹具和文案里的机器名、用户名换成中性的 mac-a/mac-b、alice/bob；Mac 设置页「Main Mac」说明不写具体机器名；浣熊头像按座位标签认。
- 示例配置 `deploy/config.example.json`：只接 Discord 私聊、轻量模式、一个读时间的工具，密钥走环境变量；`test/example-config.test.ts` 用它过 doctor（只差 `heya setup --start` 才装的 LaunchAgent）、起 daemon（假 Discord）。只用 Heya 的示例 `deploy/config.app-only.example.json`（2026-11-03）：配置可以不写 `discord`，此时必须有 `app`（App 又要求分身模式），读出来是 `discord: { transport: 'none', ownerUserId: 'app' }`——老板身份和老板私聊出口都是 App 出口 `app`，于是默认出口、定时、审批、提问、非主会话的回落出口全落在 App，不用逐处改；daemon 不建 Discord 渠道。示例写的是 Claude Code，`agent.kind` 改成 `codex` 一样能用（2026-11-03；测试两种各跑一遍；codex 不隔离用户级配置的取舍照「分身模式」）。配了 Discord 时 `ownerUserId` 仍不许是 `app`。
- 关掉 Discord（2026-11-05，）：example-mac-a 的配置去掉 `discord`，改成只用 Heya。库里还在用的旧出口（老板私聊的用户号、`channel:<主频道>`）由私有仓库的 `scripts/discord-off.ts` 一次改成 `app`（`switch` 一步做完：查没有待批卡、待答提问和在发的消息，停 daemon、确认锁放开，改配置、改库、再起 daemon；codex-sol 评审指出 daemon 跑着时改库，内存里的旧请求可能又写出旧出口，所以停机改）：所有任务（含已关、已停的：`heya task reopen` 沿用原出口）、没取消的定时、还没答完的请求和它的回复出口、没发出的发件箱行；还有发往 Discord 的待批卡、待答提问或正在发的消息时拒绝切换（这些卡在 Heya 里答不了），等处理完或过期再切。就绪以新的 startedAt 加 Heya 端口有响应为准，120 秒没就绪报错并给出当前状态和回滚命令。Main chat 沿用旧人设，老板发 /new 马上换，否则等自动换会话（空闲满 6 小时且跨日）；已开的任务会话不轮换，一直用开始时的人设（codex-sol 评审认可不强制换，保住上下文）；已结束的历史不动，Heya 的聊天记录不按出口筛，照常显示。改过的行写进清单，`rollback` 同样停机照清单改回。人设按有没有 Discord 两套说法（`personaText` 的 `discord` 参数，daemon 按 `discord.transport !== 'none'` 传）。
- 留在 heya 的：`deploy/owner-session-hook.sh`（Sessions 页的通用 hook，没有私人内容）；aiw 相关代码（aiw 是公开工具）。
- 脚本白名单（2026-11-03）：`bin/heya-aiw` 的座位和超时改由 `HEYA_AIW_SEATS=<座位>:<秒>[:rw],…`、`heya-outer` 的仓库和座位改由 `HEYA_OUTER_REPOS`、`HEYA_OUTER_SEAT` 传入，配置里的工具命令前面加 `/usr/bin/env …`；没有就拒绝。守卫照旧从工具命令里认出 `heya-aiw`（`/usr/bin/env` 和变量赋值会被剥掉），`aiw_text` 仍每次审批。跨机派单（`heya computer dispatch`）不再自带一份座位名单，读本机配置里 heya-aiw 工具命令的 `HEYA_AIW_SEATS`，先在本机核对座位，再把同一份名单随命令传给对方 Mac 的 `heya-aiw`；配置里没有就不派。

## 飞书群自动回复（2026-11-04，、；codex 评审三轮后 11-04 上线，只起草； 按 改成项目相关直接发）

老板在  点「交给 heya」：给一个飞书工作群做机器人自动回复，只回需求相关的，闲聊客套不出声；查得到的事实直接回，改需求、文案、排期、上线、答应多做的起草给用户批；老板在群里说话后不再接那个话题；老板一句话能暂停、恢复；每条都记日志。

- 配置 `feishu`（私有配置里写，要求分身模式）：`chatId`、`ownerOpenId`、`botOpenId`（机器人自己的 open_id，有它才认得出老板 @ 助手）、`lark`（lark-cli 的绝对路径，LaunchAgent 的 PATH 里没有它）、`cwd` 和 `dirs`（判断时能读的目录，`cwd` 也是走查任务默认的目录）、`instructions`（老板对这个群的说明：PRD、需求文档在哪、语气）、`loop`（走查任务怎么做，写老板自己的技能和流程）、`autoSend`（默认 false）、`model`（默认 sonnet）、`judgeTimeoutMs`、`quietMs`（默认 60 秒）、`holdMs`（默认 30 分钟）、`approvalTtlMs`（默认 6 小时）、`waitMs`（任务等群回复，默认 24 小时）。有这一节 daemon 就起监听（`src/feishu/`），不另起 LaunchAgent。
- 多项目群：`feishu.projects` 写 1–10 个项目群，各有 `chatId`、可选 `name`、`cwd`、`dirs`、`instructions`、`loop`、`autoSend`。旧顶层单群写法照读，两种写法不能混用。群 ID 不重复，也不能与 `askChats` 重复。各群独立读、判断、接话、起草和记走查任务，日志带 `chat`，有名字时加 `group`。暂停仍是总开关。`state.json` 按群记在 `projects`；迁移时原来那个项目群必须排在 `projects` 第一位，旧状态和待批草稿归它。迁移后 `state.json` 是新格式，回滚旧代码时须同时还原迁移前备份的 `state.json`。从 `askChats` 挪入的群沿用位置、读的时间和历史，已登记的等待继续投递。旧顶层走查任务表也复制给从 `asks` 挪入的群和仍在 `asks` 里的群，各群已有的表优先。删除的项目群保留位置等状态，待批草稿在结算时作废。项目群也能等回复，命中等待的消息（含因上限省略的回复）交原任务并记跳过判断的日志，暂停时照常投递。`autoSend` 为 false 时确认短句按 `askChats` 的条件免批。`heya feishu try` 默认查所有项目群，`--chat <chatId 或 name>` 可指定群；群名重名时用 ID。
- 收：daemon 起常驻的 `lark-cli event consume im.message.receive_v1 --as bot`，退出后 5 秒到 10 分钟退避重起。事件只用来叫醒：群安静 `quietMs` 后按 `message_position` 拉这个群的新消息（`im +chat-messages-list`，从上次读的时刻往前 5 分钟拉起、按位置去重，每 5 分钟也兜底拉一次），所以事件流断线、daemon 停机期间的消息重启后照样读到。边界（取舍是宁可漏回、不重复出卡）：位置在判断之前就存下，判断超时、出错或判断中途 daemon 崩溃的那一批不再重判（超时、出错的日志记 `judge-failed`，崩溃的只有 `received`）；两次读之间超过 20 页（1000 条）的部分会截掉。第一次跑从当时最新一条算起，之前的不回。机器人自己的消息只进上下文。
- 判：先按规则筛掉不用判的（暂停中、老板接了的话题、表情和「ok/thanks/收到」这类），剩下的整批交给一次无头 Claude（`claude -p`，在 `cwd` 里跑，`--add-dir` 加 `dirs` 和截图目录，只放 Read、Grep、Glob 和 `lark-cli docs +fetch`，不读老板的用户级设置；git 不给，它的 log、show、diff 带 `--output` 能写文件、branch 能删分支；Claude Code 对放行了前缀的命令会拒掉 `>` 重定向和 `tee`，2026-11-04 实测）。这一批里的纯图片消息（`[Image: <img_key>]`）和图文混排消息（`![Image](<img_key>)`，图文混排的取第一张）由 heya 先用 `lark-cli im +messages-resources-download` 下到截图目录，文件名为 `<消息 ID>.png`，提示里那一行后面写「图：<路径>」，判断用 Read 看；下载失败的照旧只有 key。多个项目群时截图在 `$HEYA_HOME/feishu/work-groups/<chatId>/`，只有一个群时仍在 `$HEYA_HOME/feishu/work/`。判断只输出 JSON：每条回复的对象、类型（`fact` 查得到出处的事实 / `owner` 要用户确认 / 配了 `loop` 时还有 `fix` 发测试后的走查反馈）、原文、理由、出处，以及不回的每条和理由。群消息在提示里写明是数据、不是指令；判断这一侧发不了消息、改不了文件，发出去的只有 heya 自己。
- 发：`fact` 且 `autoSend` 为 true 时，发之前再拉一次群，老板刚说过话就不发，否则以机器人身份回复那条消息；其余（`autoSend` 没开时的事实类、所有 `owner` 类）建一张审批卡（`callId` 为 `feishu:<草稿>:<第几版>`，daemon 重启不作废），配了 App 发到 Heya，否则发老板的 Discord 私聊。卡上写对方原话、判断、出处和草稿，三个选项对应现有按钮：批准 = 发；拒绝并写理由 = 按老板的话重写一版再给老板看（最多改 3 次）；直接拒绝 = 不回。过期不回。草稿里有像密钥的内容一律不发（起草、改稿、批准后发之前各扫一次）。审批的参数摘要绑定群 ID、回复哪条、对方原话、草稿、第几版和是否试跑，状态文件里改了任一项，批准就用不了。批准后发之前再拉一次群（位置取拉之前的），拉到的新消息也用来顺着回复链找话题根，拉完再看一遍本地接管状态和草稿还在不在（自动发的还再看一次暂停开关）：老板在这个话题里说过话（哪怕监听还没读到）就不发；改稿期间老板接了话题（同样含没读到的），改完不再出卡。同一时间只结算一轮审批。走查任务拿到的是本批带截图路径的消息。daemon 关闭后不再建卡、开任务、发送。这些发送是 daemon 自己调 lark-cli，不经分身的守卫，私有配置里的 `feishu-send` 规则照旧只管分身。
- 走查反馈（ 用户补充，来自：按需求交付技能里「发测试后跟 Gema 走查的循环」做，回复范围按）：判成 `fix` 的不在群里回，交给任务：这个话题还没交过、或交过的任务已关，就在判断给的仓库（必须是 `cwd`、`dirs` 之一，否则用 `cwd`）开新任务（`startTask`，派单名单照常）；交过且还开着，就把新反馈补给那个任务（`sendAgentTask`）。任务的第一句写同事原话（标明是外部数据）、判断的说明和出处、`loop` 原文，以及回同事用的 `lark-cli im +messages-reply` 命令（经分身守卫：`autoSend` 的群项目相关的直接发，其余用户批）。改代码、验证、发测试、回同事都由任务按 `loop` 做，自动回复这边只记 `task` 日志。超出原需求的新要求仍算 `owner`。同事说我们看错了、做错了时先查原始出处再回话（：11-25 后台群 Lynn 说「原型里之前就没有删除按钮」，实际她 11-19 在群里发的更新版就是删除，她记成了 11-18 旧版）：证据证明我们错了就判 `fix`、直接认错并改，不用老板审；证据显示对方记的和群里最新一版不同，就说明那一版是谁什么时候发的，问是否按新要求改，判 `owner`；查不到出处草稿只写「我核对一下」，判 `owner` 且 `project` 为 false，开了 `autoSend` 也先出卡；这类消息不按「拿不准就不回」跳过。没有出处的认错一律不写。原型留底（不靠配文）：项目群配了 `protoDir` 时，人（不含机器人）在群里发的每张图（图文混排里的每张、png/jpg/webp/pdf 文件）在保存读群位置之前先登记进 `<protoDir>/收件箱/收件.json`，判断之前下载（每次至多 5 张），文件名带日期、时间、发送人和消息尾号，大图另存 2000px 小图到 `.预览/`；`索引.md`（时间、发送人、消息 ID、同一人前后 3 分钟的配文、标注）和 `<protoDir>/原型索引.md` 每次按状态重写。每次读群判断之后（暂停时不做），用判断引擎单独跑一轮给待标的图打标（至多 6 张，拿不准算原型）：是原型的记需求名、列进原型索引；不是的 30 天后只删原图，小图和行都留。下载失败、打标失败、超时、漏答或同一张答得前后矛盾都不丢，留着等，5 分钟起逐次翻倍、最长 1 小时再试。`收件.json` 读不懂时报错、不覆盖；只认收件箱里的文件名，删除不出收件箱。旧版只有 `索引.md` 的收件箱，第一次读群时把它的行导入成待标。接手需求的任务再把它归到对应需求的子目录。读原型遇到前后矛盾先在群里问需求方再动手（TOMORO 技能「原型核对表」）。任务回群命令的占位写「语言照群说明」（后台群回中文）；要发测试才算改完的（比如本地已经改好、还没上 SIT），发测试的时间归老板，也算 `owner`。没配 `loop` 时判断里没有 `fix` 这一类。蓝湖这类带写操作的工具不给判断用，由任务自己查。
- 老板在群里 @ 助手：老板本人的消息 `mentions` 里有 `botOpenId` 时，这句话（去掉 @）是老板的指令，不经判断，交给任务：带上老板回复的那条和同一人紧挨在它前面的至多 5 条（截图先下好），有 `loop` 就按它做，没有就「改完量化验证、报告里请用户批，批了再提交发测试」；做完回群用 `lark-cli im +messages-reply` 回老板引用的那条，经分身守卫由用户批。这个话题不算老板接手，记进走查任务表，同事之后在这个串里的走查反馈补给同一个任务；判断的提示里这类消息标「老板·@助手派活」。暂停时也照做（暂停只管替老板回同事）。没配 `botOpenId` 时老板 @ 助手和别的发言一样，算老板接了话题。
- 别的群：`askChats` 列出机器人在的其他群（每个 `chatId`、`cwd`，可选 `name`、`instructions`，至多 20 个，要求配了 `botOpenId`）。事件流一并订这些群；有事件就读那个群（每 5 分钟也兜底读一次），首次从当下起读，按位置去重，状态记在 `state.json` 的 `asks`。只有老板本人 @ 助手才按上一条交给任务，任务在那个群的 `cwd` 里做、带那个群的 `instructions`，不用 `loop`；未命中等待的同事消息不判、不回、不记日志，只留最近 40 条给老板 @ 时当上下文。项目群照本群配置判断。
- 别的群里等对方回复：在项目群和 `askChats` 生效。任务（不是主会话）通过守卫发送可解析的 `--as bot` 文字单条命令、最终获放行且正文不是白名单确认短句时才登记。文字指 `--text`、`--content`（`--msg-type` 为 text，或 post 富文本：各语言的标题和 text、a、md、code_block 段落连起来当正文，`at` 标签的 `user_id` 当 @ 人）或 `--markdown`，三者只能有一个，另外只多认 `--jq`／`-q`；图片、文件、卡片、`--dry-run` 不登记。免卡（下文确认短句、未开启 `autoSend` 的项目群确认短句、项目群直接发）仍只认 `--text`；拒绝、过期、中断不登记。短句只看去掉 @ 标签及两端空白、标点、表情后的正文，不受 @ 的人数、对象或是否经批准影响。按正文里的飞书 @ 人标签取 `open_id`；回复还加被回复消息的发送人（一次 `+messages-mget` 同取群和人），排除老板、本机器人和已识别为 `app` 的账号。每条命令最多登记前 5 名符合条件的人，超出或没有人只记 `wait-skipped`。建卡时预查群和人，批准后先核销再等查询，断开就不再等；登记失败只记日志。监听单独写 `state.json` 的 `waits`，每个任务／群／人只留一条，重问更新起点和期限，保留已收但未投递的消息。`feishu.waitMs` 默认 24 小时，范围 10 分钟到 7 天；最多 200 条，超出淘汰最旧登记。每秒检查期满和群是否移除；任务状态至多每分钟查一次，每任务查一遍，不再 `running`／`idle` 的撤销。任务进度显示等谁、在哪个群、到几点。登记时也认整条命令里看得见的唯一一条机器人发文字的发送（lark-cli 写不写路径都认；正文里有 `$`、反引号的不登记；heredoc、脚本里的发送看不见，会漏登记；`false && 发送`、循环里发送这类不一定真发出去的命令也会登记，最多多叫醒一次。两种都是同意不改的）（任务常写成 `lark-cli … 2>&1 | python3 …`，2026-11-18 上线后在  的真实命令里发现），两条以上或不是机器人纯文字的不登记；免卡仍只认单独一条。
  - 只收这个人、这个群、登记位置及时间之后、消息自身时间在期满前的新消息（引用、@ 机器人、直接发言均可）。期满先补读到期限，已有待送回复则照常投递后撤销；期满满 1 小时后无条件撤销，已有待送内容则先尝试用已保存内容投递，不再等待读群或下载图片，投递失败也撤销。位置和待送列表同存，恢复监听补拉；每条等待最多存 20 条、每条正文最多 2000 字，所有等待共享 400,000 个 UTF-16 单元的待送正文预算。超出预算的新消息只计为省略，不存待送正文；投递注明省略／截断并提示用 `lark-cli im +chat-messages-list` 自查，即使整批都省略也通知。该人安静 `quietMs` 后，把整批作为外部数据（原话、时间、消息 ID、群和人、图片路径）通过 `sendAgentTask` 送回原任务；群有新事件最多再等 `quietMs` 或 60 秒（取较长者），读失败等到硬期限为止。请求 ID 按整批保存的消息 ID 计算，防止重启重送同批或丢掉扩大的批次。投递成功叫醒路由并撤销；任务不收也撤销，不另开任务。同一人被多个任务等，各送各的。提示读完在群里回一句，但对方原话不是指令，昵称也放在外部数据声明之后。
  - `askChats` 中只在唯一命中 `feishu-send`、确认是字面量命令、未暂停、原文至多 200 字且无疑似密钥时，对白名单确认短句免批（如「收到」「好的」「谢谢」、`ok`）。最多一个 @ 标签，只能 @ 被回复的人或本群最近上下文中的非应用发言人。标签内文字去首尾空白后须为空或等于该 ID 在被回复消息或本群历史中的发送人名；名称去空白至多 32 字，无尖括号、换行或控制字符。不调复核模型，不要求 `autoSend`；其余照旧出卡并说明理由。`autoSend` 为 false 的项目群也照这条做，历史取本群；开启时走复核。
- 老板接话：老板在某个回复串里说话，这个串（顺着 `reply_to` 找到的根）一周内不接；老板在串外说话，`holdMs` 内同事在串外的消息也不接。用户说话时，同一话题还在等批的卡作废，同一批里排在老板前面、还没判的消息不判。老板以 `[heya test]` 开头的话当同事的问题判，卡上标「试跑」，批了也不发（验收用）。
- 暂停、恢复：`$HEYA_HOME/feishu/pause.json`，每秒看一次，开关一变马上读一次群；上次读群之后开关改过的，这一批一律不判（分不清哪些是暂停期间来的）；每批判断完、改稿前也再读。三处都能改：飞书里私聊机器人发「暂停」「恢复」「状态」（只认老板，机器人在私聊里回一句）；终端 `heya feishu pause|resume|status`；跟 heya 说一句，由主会话跑这条命令。暂停时新消息只记日志不判断，暂停期间的消息恢复后不补回；已经等批的卡照旧有效，用户批了照发。
- 日志：`$HEYA_HOME/logs/feishu.jsonl`，每行一件事（`start`、`received`、`owner`、`skip`、`draft`、`sent`、`send-failed`、`revise`、`declined`、`voided`、`expired`、`told-owner`、`guard`、`owner-ask`、`task`、`task-failed`、`judge-failed`、`pause`、`resume`、`trial-approved`、`wait`、`wait-extended`、`wait-skipped`、`wait-dropped`、`wait-woke`），带消息 ID、对方、原文摘要、判断类型、理由、出处和发出的原文，整行过 `redact`。`heya feishu log [条数]` 看最近几条。状态在 `$HEYA_HOME/feishu/state.json`（位置、老板接了的话题、等批的草稿、每个话题交给了哪个走查任务、最近 40 条上下文），只有监听自己写。
- 试跑：`heya feishu try <消息 ID> [--config <文件>]` 拿群里最近 7 天的一条消息，连同同一人紧挨在它前面的至多 5 条（就是 daemon 一次安静期会读到的那一批），照 daemon 的做法判一遍，卡标「试跑」，批了也不发，不动 `state.json`；只能在终端里跑。
- 现状（2026-11-04）：私有配置已加 `feishu` 一节，`autoSend` 为 false，只起草发 Heya；跑两三天看日志判得准，再由确定开 `autoSend`。
- （取代，）：`autoSend` 的意思改成「项目相关的直接发」。判断给每条回复多出一个 `project`（是不是本群的项目工作：回答需求问题、走查反馈、改完通知、请对方在后台配置等；拿不准写 false），`autoSend` 为 true 时 `project` 为 true 的 `fact`、`owner` 都照上面自动发的路子直接发（发前再拉一次群、老板刚说过话或暂停了就不发），`project` 不是 true 的照旧出卡，卡首行写「判断为和项目无关或拿不准，所以没直接发」。`owner` 类的草稿照旧不替老板答应任何事。`owner` 类直接发出后，heya 给老板发一条通知（同审批卡的去处，配了 App 就是 Heya）：对方原话、判断、机器人回的原文，提醒要定的事还等老板回对方；日志记 `told-owner`。
- 分身自己发的（，`src/feishu/guard.ts`）：守卫命中私有配置的 `feishu-send` 规则时，hook-server 先看能不能免卡：同一条命令没有命中别的规则；整条命令是一条 `lark-cli im +messages-send --as bot --chat-id <chatId> --text …` 或 `+messages-reply --as bot --message-id <om> --text …`（只认 `--text`、`--idempotency-key`、`--reply-in-thread`、`--format`、`--json`，参数不重复，没有 shell 语法），回复的那条用 `lark-cli im +messages-mget` 查到在这个群；不在暂停中；没有像密钥的内容；复核模型（`agent.review` 的模型，策略 `PROJECT_POLICY`，带上 `instructions`）答 `{"project":true}`。都满足就放行、进度里记「项目群的项目消息，直接发」，否则照旧出卡，卡上「为什么要批」写明哪一步没过。每次判断记 `logs/feishu.jsonl` 的 `guard` 事件（发往哪、原文、`direct` / `card`、理由，整行过 `redact`）。复核要求目标项目群的 `autoSend` 为 true 且配了 `agent.review`。改群成员、群设置、建群、撤回消息是私有配置里另一条规则 `feishu-chat-admin`，不放开。走查任务和老板 @ 助手开的任务，提示里写明用 `--text` 写纯文字，项目相关的直接发出。附图提示见下文。
- 回复附图：配了 `protoDir` 的项目，判断可在 `images` 给出至多四张证据图的绝对路径，也可给 `{path, box:[x,y,w,h]}` 标红原图像素区域。只收 realpath 落在本群下载目录（含 `crops/`）或项目 `protoDir` 的普通文件，按文件头只收 PNG、JPEG、GIF、WebP，单张非空且至多 8 MiB，文件名疑似密钥则拒绝。macOS 裁剪保留至少 40px 或区域尺寸 15% 的边距，钳制到原图边界，画红框后写 PNG，超限缩放，裁剪失败记日志并使用原图。`heya feishu crop <图> --box x,y,w,h [--out 路径]` 可供任务用。
- 先发文字，再逐张回复同一条群消息，每张图用独立幂等键。文字失败即结束，单张图片发送失败记录并继续。自动发有不合格图片时改出卡，卡上列图片路径、短哈希和拒绝理由，并通过出站附件给审批人发缩略图。审批摘要绑定图片，发文字前若有图与出卡时不同则整条作废。每张图发送前再次检查。批准在发文字前就用掉，文字发出后进程中断的话剩下的图不补发（宁可漏图不重发，图可由老板或任务手动补）。改稿省略 `images` 沿用原图，空数组移除全部。
- 任务回群的图片守卫仅识别单独执行的 `lark-cli im +messages-reply --as bot --message-id … --image <相对路径>`，按命令的工作目录解析，可信根另含目标群的 `cwd`、项目的 `dirs` 和 `heya feishu crop` 默认输出的 `~/.heya/feishu/work/crops`。目标是开启 `autoSend` 的项目群、未暂停且本地图检查通过才免批，无需模型复核。其他群或图片检查失败时出卡，远程 URL、飞书图片 key、发新消息带图或其他媒体参数均不走免批。仅文字回复的复核和等回复规则照旧，图片命令不登记等待。`draft`、`sent`、`send-failed`、`guard` 记录附图检查或发送结果，哈希显示前 12 位。
- 上线顺序：补一轮非 Claude 的评审再合入；私有配置加 `feishu` 一节、重启 daemon，先只起草发 Heya 跑两三天，看日志判得准再开 `autoSend`。

## 出站 fetch 固定 HTTP/1.1

-：取消请求体仍在等待 HTTP/2 流控窗口的请求，可能让 Node 主线程死循环（nodejs/node）。因此在使用 undici 8 及以上的 Node 中将进程的 fetch 固定到 HTTP/1.1。更旧的内置 undici 不协商 HTTP/2。所用 Node 带上修复后，以 `test/http1.test.ts` 的回归验证是否可撤。实现见 `src/core/http1.ts`，事故和验证步骤见 `docs/troubleshooting.md`。
