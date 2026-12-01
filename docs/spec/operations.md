# 后台运维与录制回放

Windows x64 在 `heya init` 后用同一 Windows 用户运行 `heya service install`。管理员令牌注册 S4U 开机任务，延迟 60 秒并要求批处理登录权。无法确认批处理登录权时提示「未能确认批处理登录权，按默认继续」。普通账号为本人注册 Interactive 登录任务，登录后启动；若任务计划程序拒绝访问，可在登录后手动启动。两种任务均使用 Limited、IgnoreNew 和无限执行时长，失败后每分钟重试，次数上限 255。每用户发行布局的任务指向固定的 `%LOCALAPPDATA%\Heya\HeyaHost.exe service <安装键>`，由 Host 校验当前 SID 和安装记录，再读 `active.json` 定位 Node 和 bootstrap。源码和手动安装保留 Node + bootstrap 任务动作。安装成功会立即启动并等待后台就绪。从非交互会话为普通用户登记 Interactive 任务时，注册后直接返回，下次登录时启动。Windows 朋友版在首次配置前可先注册任务，初始设置完成后才启动后台。`heya service uninstall` 停止并移除该安装的自启任务，独立运行的 hc 和终端会话保留。Heya 卸载程序调用时带 Windows 专用参数 `--stop-hc`，注销后按安装记录请求本安装的独立 hc 正常停止，失败只记诊断。未注册任务时可以用 `bin\heya.cmd daemon` 手动运行，用 Ctrl+C 退出。Windows 默认状态目录为 `%LOCALAPPDATA%\Heya\heya`，显式 `HEYA_HOME` 优先。launchd、冷备接管和 relay 服务安装属于 macOS，Windows 的 relay 继续由 daemon 进程内运行。

Windows `heya daemon restart --if-idle` 按统一重启窗口排队，`--now` 空闲时跳过窗口。`--if-idle` 写入请求后立即返回 0。`--if-idle --wait` 和 `--now` 等待请求生效且新的 daemon 代际就绪。监督器收到退出码 77 后，如固定 Host 的 active 版本已变化或有待试启动的更新，则退出 75 交还 Host，否则用自身版本起新后台。其他非零退出按 1、2、5、10、30 秒退避，30 秒封顶。启动准备也按同一规则重试。连续 8 次失败后改为每 5 分钟重试，后台连续就绪 60 秒会清零这份预算。`heya status --json` 和 `heya doctor` 显示任务、自启方式（`autostart` 为 `s4u` 或 `logon`）、监督器、hc 管道和 Tailscale 无人值守状态。`heya doctor` 另报当前令牌能否安装自启任务。

## 模块与入口

| 位置 | 作用 |
| --- | --- |
| `bin/heya-outer` → `src/outer/` | 对 `HEYA_OUTER_REPOS` 列出的仓库经 `HEYA_OUTER_SEAT` 做只读架构巡检，模板 `prompts/arch-review.md` |

## 守卫重启窗口

PreToolUse 的 `pretool` 请求遇到 socket 不存在、无人监听或连上后未收到任何应答字节即断开，每 400 ms 在 hook 剩余预算内重试，重试窗口最多约 8 秒。恢复则用 daemon 应答；已有审批不复用。重试后遇到已有审批记录（后台答 `replayed`）时提示「后台刚重启，这次的审批卡已作废」；没重试则保留后台原拒绝理由。超时仍走审批超时文案；坏应答、其他 socket 错误和明确拒绝不重试，需要因坏应答或其他 socket 错误拒绝时提示「后台应答异常」。

离线恢复命令必须在进度检查和每次守卫请求都未建立连接时才可放行，范围限定在本机 daemon 的恢复命令及只读诊断，且工具调用须低于 1 MiB。锁定会话的 `Read`、`Glob`、`Grep`、`LS` 在规则都能本地判断，且不命中守卫规则、浏览器评审、习惯检查、主导不动手或开关保护时无输出放行。遇到无法本地判断的新内置规则时，未命中的调用也要交后台，断连后提示等待后台恢复。替别的电脑运行的非锁定任务也带 `--locked`，并在命令末尾带 `--hosted`：其跨机守卫规则只有后台知道，不享受离线放行。agy 也不使用上述离线放行。其他原本需要拒绝的断连调用提示后台暂时连不上，而不是需要批准。其他 socket 操作和普通非锁定会话既有放行规则不变。`HEYA_TEST_PRETOOL_RESTART_MS` 仅测试用，可缩短窗口（0 禁用重试）。

## 数据库迁移、源码更新与 HTTP 故障

- 开库时退役清理（删列、删表、改名）只由持有 daemon 锁的正式 `new Store(path, { owner: true })` 执行；CLI、钩子和诊断开库默认非 owner，仅做增量迁移。既有显式迁移命令及同名整表重建保留。`test/schema-contraction-guard.test.ts` 逐行白名单拦截新增收缩式 SQL。残留旧列也必须可写：策略 INSERT 兼容无默认值的 `fallback`，工作单运行 INSERT 兼容无默认值的 `strength`，更新不覆盖旧策略值；owner 开库后的结构不变。
- `deploy/` 在主机图形会话下编排双机部署，用同一份 `bin/deploy-host` 驱动本机和 SSH 对端。部署、校验、各步骤和 App 状态写入主机 heya.db。冻结的源码提交由 `heya status --json` 的 `commit` 返回；部署核验新进程、提交和 90 秒稳定期。PID 一致且清理成功的同提交账号重启允许一次并重计观察期。自动回滚保留当前配置和数据库，只用旧版读取器在副本上验证并恢复不兼容的供应商文件。详见 [部署设计](../design/deploy.md)。
- `merge/` 在同一编排机处理合入队列，独立持有 `merge.lock`，与部署校验共用 `test-slot.lock`。等位与执行分别计时，重排时优先让已等位的部署取得测试位。发起方先推中转分支，编排机从自己的 origin 取得提交，再用单一主线租约发布快进结果。队列、步骤与回报状态记在编排机的 heya.db。服务启动时恢复中断单，并清理已合入或过期的中转分支。详见 [合入设计](../design/merge-queue.md)。
- `heya merge --local [<分支|worktree>]` 把已提交的输入推到 origin 的中转分支，在独立克隆变基并检查新增失败。本机校验独立持有 `merge-local.lock`，通过时报告候选提交。主线由合入队列推进。详见 [合入排队设计](../design/merge-queue.md)。
- `daemon/source-watch.ts` 启动记录自身源码仓库 HEAD，每 5 分钟异步检查（git 超时 5 秒、定时器 unref）。HEAD 变化且 `src`、`package.json`、`package-lock.json` 有差异时，本次启动只登记一次「代码更新」重启请求；沿用启动满 15 分钟且空闲的队列规则。启动读不到 git 则禁用，后续失败静默重试，重启后以新 HEAD 为基准。
- App HTTP 捕获异常时另记 `app http: <route> 500 cause=<error.name>[ at src/<文件>.ts:<行>]`；仅数字 `errcode` 允许追加 ` errcode=<n> <message 前 120 字符，换行变空格>`。route 沿用已知路由或 UNKNOWN_ROUTE。出错位置按以下规则记录：取调用栈里第一个 `.ts` 帧，在 `src/` 里且文件真实存在才写仓库内相对路径和行号（`channels/app/error-where.ts`），不在 `src/` 就不写；除此之外普通异常仍不记 message、其余堆栈、参数或请求内容。`GET /app/agents` 另按步骤记 `app agents: <config|model refresh|page> failed cause=<error.name>[ at src/<文件>.ts:<行>]`（同样不记 message）；其中顺带把新模型并进名录的 model refresh 失败不再让整页 500，照当前名录返回。
- UNKNOWN_ROUTE 的请求行末尾追加 ` <方法> /<段1>/<段2>/*`，只在这两段是某个已注册路由的前两段时才写（方法不在 GET/POST/PUT/PATCH/DELETE 里写 `*`），所以不会带出客户端自造的路径、ID 或查询（用来查另一台电脑打的未知接口）。

- 本机 LaunchAgent 自愈：独立 watchdog 登录时和每 30 秒巡检主 daemon 或 peer daemon。未注册时由 `launchd-safe ensure <标签> <plist> --automatic` 恢复，等旧 PID 退出后再尝试注册。已注册时同一 PID 连续 4 次失败才 kickstart，新进程有 5 分钟启动宽限，干净退出或冷备让位时不启动。分身模式探活使用独立的 socket 回应，不读取任务令牌或唤醒路由。每种动作在滚动 10 分钟内最多 3 轮，成功、失败与限流各用自己的告警键。daemon 启动时确认无需让位即清除残留的冷备让位标记。交还时，已注册的 daemon 由接管脚本 kickstart，未注册的由脚本经单标签 `launchd-safe ensure` 清除让位标记并尝试注册。本机 watchdog、跨机 `ensure-all` 和部署恢复未注册的 daemon 时保留并尊重让位标记。显式 `start` 对已有 PID 的 daemon 先启用再返回 `running`，需要启动时遇到有效暂停返回 75。`ensure` 对已注册的 daemon 直接报告 `running`。检查暂停文件时，格式无效由 `launchd-safe` 写入错误日志并返回 78。部署和巡检共用暂停文件与锁。需要恢复后台时，已注册的任务通过 kickstart 恢复，即使它还没有 PID。上次待生效且仍由原 PID 运行原提交的后台保持待生效。安装见 [部署文档](../deploy.md#本机后台自愈)。
- 后台卡住自愈（见 design/core.md「单实例与关闭」）：主线程每 1 秒往共享内存报一次心跳，独立 worker 线程每 5 秒检查；默认 120 秒没心跳就在 stderr 写一行 `daemon: watchdog: main thread stuck for …`，把卡了多久写进 `$HEYA_HOME/daemon-watchdog.json`，然后 SIGKILL（非 0 退出，launchd 的 `KeepAlive SuccessfulExit=false` 会拉起）。worker 自己两次检查之间的长间隔（Mac 睡眠）不计入。daemon 打开数据库之后才开始计时（`arm()`），启动时的大库迁移不会被误杀。`HEYA_WATCHDOG=off` 关闭，`HEYA_WATCHDOG_TIMEOUT_MS`（≥1000）调阈值。下次启动把标记换成一条本机告警「Heya 后台卡住 X 秒，已自动重启」后删掉，同一次只发一条。阈值依据：daemon 里实测最长的正常同步操作是 21 MB `VACUUM` 约 0.1 秒、1773 条归档约 0.4 秒，120 秒留了约三百倍余量。

## 录制回放

防 claude / codex 升级后输出格式变了、heya 悄悄出错（借鉴 tutti 的 Agent Session Replay）。

- 边界：只换掉 agent 进程那一侧，daemon、路由、hook server、审批、任务和发件箱都用真代码。heya 发出去的是对 hc 的 JSON-RPC 调用（`src/agent/hc.ts` 的 `HcCall`，`terminal.run` 另带它写给 Claude 的设置文件）；agent 发回来的是 heya-hook 的每次运行（参数、stdin、heya 的回答）和会话记录的增长。
- 录制：`PATH=/opt/homebrew/bin:$PATH node scripts/replay-record.ts <claude-plain|claude-approval|claude-interrupt|codex-plain>`。真 daemon 在临时 `HEYA_HOME`、临时 HOME 下跑，另起 herdr-core 会话 `heyarec`（不碰线上 `heya`），把 hc 调用包一层记下，heya-hook 换成记录用的垫片；会花几次很短的模型调用。审批用一条只回显的守卫规则 `replay-probe`（`test/replay/flow.ts`）。录完删掉 Claude 为这次建的项目目录和会话记录。
- 录像带 `test/cassettes/<场景>.json`（schema `heya.cassette.v1`，`test/replay/cassette.ts`）：只读，整份带 SHA-256，改一个字就失败；整份 ≤ 512 KiB、每帧 ≤ 64 KiB，键名白名单。机器相关的值换成占位（`<HEYA_HOME>`、`<HOME>`、`<REPO>`、`<NODE>`、`<TRANSCRIPTS>`、`<AGENTn>`），heya 每次新生成的值（令牌、哈希、时间）比对时抹掉；会话记录里 heya 不读的行（Claude 的附件、API 请求原文，codex 自带的指令和老板的 AGENTS.md）只留骨架；含 `/Users/`、临时目录、邮箱或密钥形状的一律拒写、拒读。
- 回放：`test/replay.test.ts` 在子进程里起真 daemon（`test/replay/player.ts`），HOME 为空、PATH 里没有 claude / codex、不连网。改终端的调用（`terminal.run/send/keys/kill/rm`）按顺序逐个比对，读状态的（`terminal.get/read`、`server.status`）按录到的最新状态回答；hook 照录到的参数跑真 `bin/heya-hook`，回答要和录的一样；老板的话等 heya 发出同样多的消息后才发（老板是看到审批卡才说话的）。最后比对 heya.db 的请求、发件箱、会话、审批、打断、任务和对话事件。`HEYA_REPLAY_TRACE=1` 打出每帧时刻。
- CLI 升级后用例挂了：先重录，见 `docs/troubleshooting.md`「升级 claude / codex 后 test/replay.test.ts 挂了」。

## CLI 升级检查

- `src/agent/cli-watch.ts`：daemon 启动 1 分钟后、之后每 6 小时，在交互登录 shell 里（和 hc 起会话一样）读 `claude --version`、`codex --version`，记在 `$HEYA_HOME/cli-versions.json`。第一次只记下；版本变了就无头试起一轮（claude 用 `claude-auth.ts` 的 `claudeProbe`，codex 用只读沙箱的 `codex exec`），没通过就推一条 Bark：配了 `agent.cliAlert`（`command` 是 NotifyHub 的 `notify-admin --actor heya message-send`，`recipients` 是收件人 key，都在私有配置）时，用后台单独发送只发给这几个收件人，不看订阅、不重试（`sendCliAlert`；老板 关了 Bark， 点名要这一种）；没配就退回 `app.notify`（`notifyCliProbe`）；都没有只记日志。没装的 CLI 不查。测试里用假运行时的 daemon 不查（`DaemonOptions.cliWatch` 可注入）。
- `heya doctor` 列出记下的版本和升级后试跑结果，没通过的一项不过。

## 文档索引

- `docs/design.md`：已定决策的章节索引，正文按领域在 `docs/design/`（`core`、`agent`、`tasks`、`seats`、`app`、`discord`、`memory`），设计变更以此为准；新开一节时在索引里加一行。
- `docs/troubleshooting.md`：排障索引，每条写症状、快查、根因、修法、验证。
- `docs/app-api.md`：heya 与 daemon 的接口合同。
- `docs/deploy.md`：LaunchAgent 部署、升级、备份、回滚，App 入口。
- `docs/agent-notes.md`：部署与线上运维步骤（坑在 troubleshooting.md）。
- `docs/discord-setup.md`：Discord 机器人与白名单。
- `AGENTS.md`：执行方须知；`src/agent/`、`src/channels/`、`src/seats/`、`src/store/`、`test/` 下另有就近的 `AGENTS.md`，指到该读的设计文件和测试。

- 合并重启：`heya daemon restart --if-idle` 不再马上重启，只在 `restart_requests` 表（`src/store/restart-requests.ts`，首次用时建）记一行（记下是哪个任务的令牌发的），回一句最早几点生效。daemon 每 30 秒看一次（`src/daemon/restart-queue.ts` 的 `RestartQueue`）：有请求、离这次启动满 15 分钟（`RESTART_GAP_MS`），且空闲（`restart.ts` 的 `busy`，和原来 `--if-idle` 同一个判断，ChatGPT 网页登录中也等；`tool='privacy-free'` 的免费来源同意卡不算，重启本来就不会作废它），就以 77（`RESTART_DUE`）退出，launchd 重新拉起；`cli.ts` 把 77 和 kickstart 一样记成正常退出，下次启动走快路径。新启动的 daemon 把启动前记下的请求都标成已生效（`doneAt`），日志行以 `restart:` 开头。`--if-idle --wait` 等到这一步再返回；`--now` 是旧的立即重启（先查空闲再 kickstart），只在事故时用，拦截 `daemon-restart-now`。`heya status --json` 的 `restart` 给出在等的请求数和 `dueAt`。
- 停机必退：`daemon()` 的收尾在 SIGTERM、合并重启、出错各条路上都有期限（`SHUTDOWN_TIMEOUT_MS` 8 秒）：停机从收到停机起算；出错先最多等 8 秒让在途发送收完、记下原因，余下的收尾再给 8 秒，超时就退出（出错路上退出码 1，launchd 才会再拉起）；`daemon()` 返回或抛错之后，`cli.ts` 再给 3 秒（`src/daemon/exit.ts` 的 `EXIT_GRACE_MS`），进程还在就把仍开着的句柄种类写进日志（`daemon: stopped 3000 ms ago but still running (open: …)`）然后退出，退出码照旧（77 合并重启、1 出错）。跨机目录（`src/computers/directory.ts`）停了就不再开到中转的连接，停时正在开的开好即关，同一台同时只开一条。
- daemon 空转少花 CPU：主循环（每 50 ms）只收消息、投递、reconcile；路由器靠事件戳（收下消息、hook socket、App 开任务和追发任务消息）加每秒 tick 兜底；没有事件能结束的等待（会话还没就绪、打断后下一次核对）由路由器自己定一次性唤醒（`pokeIn`）；会话没就绪后 1 秒内不再问，但等的是一行还在启动的会话、它已报到（SessionStart 收进来、active）时马上再试（叫醒睡着的任务少等约 0.3–1 秒；UserPromptSubmit 送达的日志带 `waitedMs`：这一批最早那条从排队到 Claude 收下的毫秒数），daemon 关闭时先 `router.close()`。`Core.reconcile` 只在 durable 有新提交（`harness.subscribeCommits`）后才扫提交记录。outbox 和 outbox_edits 有只含 pending 行的部分索引，`due`/`dueEdits` 用 `ORDER BY +id` 走它。App 每 500 ms 的推送里 tasks、queue 两帧按 `Store.changeToken()`（本连接改过的行数加 `data_version`）和等你处理的任务缓存，最多 2 秒重读一次（任务步骤、后台命令、时钟不在库里）。每秒逐任务的只看库的读（任务行、开着的任务、当前会话、在途和可发的请求、hook 待交接、最新回报、回报本身、队列 hold、已读）走 `src/store/task-memo.ts`：同一 `changeToken()` 下同一个读只查一次，事务里不缓存（回滚不让令牌倒退），每次返回副本；Heya 任务帧整帧包在 `memoScope` 里只取一次令牌（帧里不写这些表）；路由器 dispatch、弹窗检查、休眠检查、hook 插话和 Heya 任务帧共用。不只看库的（名单要读 aiw 运行文件和时钟）用 `memoInScope`，只在一次 `memoScope` 里算一次、出了就丢（：名单每次 2.5–4.5 毫秒、每个列出的任务算一次，一帧 80 个任务约 180 毫秒，堵住主循环，经中转的请求都排在后面；改后一帧约 7 毫秒）。依赖时间的（审批和提问过期、复盘、定时）不进缓存。

Windows 朋友版覆盖安装激活新版后，以新版 heya 发出一次空闲重启请求。受固定 Host 管理的后台也会在定时重启检查中读取 active，发现自身版本已被替换时，等发送、审批、提问和账号登录空闲后退出。固定 Host 收到交接码后，在原计划任务内重新读取 active 或试启动待更新版，独立的 hc 保持运行。快照预检会结束能够确认的旧版 Claude statusline，其他版本内 Node 进程每次最多等 15 秒，连续三次无法取快照则记更新失败。候选在预检后获准完成主聊天初始化，最终就绪前 `active` 仍指向稳定版并保留完整试运行快照。候选不健康、退出或试启动阶段中断时，Host 记录失败并继续启动旧版。分发和测试机的命令见 [Heya 连接分册](../../apps/desktop/docs/spec/connection.md#windows-朋友版整版更新)。

## Windows 首次引导

桌面端和 HeyaHost 使用引擎的 Node 和 bootstrap 调用 `heya setup windows <步骤> --json`。stdout 每次只有一个带 `schema: 1` 的 JSON 对象。成功退出码为 0，失败退出码为 1，错误对象含 `code` 和 `message`。

1. `check` 和 `status` 探测 Node、hc、Git、Codex、Claude Code，并返回 `tools`、`evidence`、`phase` 和首轮 `marker`。`bound` 表示四种工具均已写入绑定。各工具的 `path`、`version` 和 `usable` 可用于展示。
2. `ensure-tool hc|git|codex|claude [--path <现有 exe 的绝对路径>]` 绑定可用原生程序。旧版本或 shim 可改用受管版本。下载到 `%LOCALAPPDATA%\Heya\tools\<tool>\<version>`，校验固定制品的 SHA-256 后解包并验证版本。Git 用官方 PortableGit 自解压制品，受管版本目录以 `-portable` 结尾，Claude Code 用其中的 `bin\bash.exe`，Claude Code 和 Codex 共用 `cmd\git.exe`。其余制品用系统 tar。清单在 [windows-tool-releases.ts](../../src/setup/windows-tool-releases.ts)。
3. `init --agent claude|codex [--port <端口>]` 在 ACL 检查和回环端口预检后复用 `heya init`，默认先试 8790，被占用时由系统分配可用回环端口并写入配置。显式指定端口时按指定值预检，端口不可用则报错。已有有效配置会保留。调用方通过现有后台启动入口启动实例，通过 `heya app pair --local` 完成配对。
4. 调用方通过现有 account/provider 接口添加候选账号。用 `probe-account <选择键> --json` 试跑候选项，选择键使用账号目录的 `agent/account:编码后的模型[@档位]`，例如 `codex/example:deepseek-v4.1-flash`。Codex API 账号若拒绝联网搜索参数，关闭联网搜索重试一次。重试成功才保存该账号的设置，结果中 `webSearchDisabled` 为 `true`。然后用 `apply-account <同一选择键> --json` 显式切换主导。待后台应用配置后，通过已配对的聊天发消息，请主导原样回显返回的 `marker`。再次读取 `status` 时会比对主会话接收记录和已送出的回复。

阶段依次为 `check`、`tools-ready`、`initialized`、`background-ready`、`desktop-paired`、`account-ready`、`first-round-complete`。跨 HEYA_HOME 的写操作按 SID 加锁，绑定和恢复证据保存在 `HEYA_HOME/runtime/windows-setup.json`。主导、hc 和开机任务的监督器消费同一份工具绑定。应用已绑定的 Git Bash 配置写进 Heya 生成的 Claude Code 会话设置，源码安装/手动运行的 Node 仍使用入口的绝对路径，打包版的固定 Host 继续按激活版本定位 Node。

初始化或应用 Claude Code 主导时，引导先将用户的 `.claude.json` 中 `hasCompletedOnboarding` 设为 `true`，避免后台终端卡在主题和安全说明页。默认文件位于 `%USERPROFILE%`，也可用绝对路径 `CLAUDE_CONFIG_DIR` 指定所在目录。已有配置不可读或内容并非 JSON 对象时，步骤报错并保留原文件。

Windows 首次引导和 `heya doctor` 会拒绝相关路径中的 `%`。Windows 计划任务和命令包装器可能展开百分号变量，导致启动与回调使用不同的路径。

Windows 桌面启动时探测上述阶段，登录后显示向导。引导经固定 Host 启动计划任务并调用本机配对，新增供应商沿用签名的本机 API，验证候选账号后才通过 `apply-account` 切换主导。首次验证消息经主聊天发送，`status` 确认同一标记的回复后进入主窗口。

## 本机资源告警

macOS 后台启动 30 秒后异步采集一次本机资源，随后默认每 5 分钟采集。TCP 通过 `netstat` 统计连接、FIN_WAIT_2、CLOSE_WAIT 和无所属进程的 TIME_WAIT，用临时端口范围内的去重本地端口数估算占用，并用 `lsof` 列出进程连接数前三名（以后台运行用户可见范围为准）。heya 进程的句柄上限取软上限与 `kern.maxfilesperproc` 的较小值，软上限为 unlimited 时用内核值。内存以 `kern.memorystatus_vm_pressure_level` 判断（1 正常、2 警告、4 严重），可用内存百分比供参考。磁盘检查 HEYA_HOME 和根卷，设备或剩余字节相同只报 HEYA_HOME。系统句柄或内存压力越过告警阈值时额外采集进程排名。

资源告警写入 App 要事，并发本机 Mac 系统通知，每键间隔至少 10 分钟，独立限额每小时 20 条。确认恢复或 TCP 告警级别变化后结束旧告警，采集失败时保留对应告警。每个采集命令最多 5 秒，后台关闭时取消采集。

可在后台进程环境中设置 `HEYA_RESOURCE_INTERVAL_MS`（默认 300000，最小 1000），`HEYA_RESOURCE_TCP_WARN_PERCENT` / `HEYA_RESOURCE_TCP_CRITICAL_PERCENT`（默认 50 / 80，超过触发），`HEYA_RESOURCE_FILES_PERCENT`（默认 80，超过触发），以及 `HEYA_RESOURCE_DISK_PERCENT` / `HEYA_RESOURCE_DISK_GIB`（默认 10 / 5，均低于才触发）。`HEYA_RESOURCE_MONITOR=off` 关闭后台检查。macOS 的 `heya doctor [--json]` 额外显示本次采集结果和失败项，进程句柄对应 doctor 进程。TCP 严重、句柄或磁盘不足、内存压力严重时，doctor 返回非零。其他平台跳过资源采集。

## 源码部署目录

`heya-live` 是指向 `heya-releases/<sha>` 的稳定链接，launchd 和钩子配置保存稳定路径。部署先准备两台只读版本，再切换链接并请求空闲重启。预检对账本中的版本做深度校验，自愈记录进入部署报告。手机续签从只读版本克隆到状态目录构建。迁移和回滚细节见 [版本目录设计](../design/deploy-releases.md)。
