# 排障索引

## 跨电脑任务换模型后仍报旧模型额度用完

- 症状：任务页显示新模型，继续消息仍收到原模型的额度错误。
- 快查：只读比较发起端任务和 `computer_away.remote` 对应执行端任务的 kind/seat/model；查看执行端当前会话的 pendingAction。
- 根因：后续 message 信封没有模型选择，发起端改了任务设置，执行端仍沿用旧设置。
- 修法：两端安装包含 selection 快照同步的版本。选择变化时执行端复用现有 switchTaskSeat，先切换再排队；切换拒绝返回失败回执，消息不执行且不阻塞关闭，用户重选可用模型后重发。选择未变时保留执行端自主回落。
- 验证：`npm test -- -j 1 test/computers-handoff.test.ts test/task-seat-switch.test.ts`；线上下一轮同时核对两端任务选择及实际新会话，不能只看任务页。

出了问题先按症状在这里找。每条写：症状、快查（先跑什么看什么）、根因、修法、验证。新踩的坑照这个格式加一条，放进对应分组；只是一次性的现场记录不写这里。部署和日常运维的步骤在 [`agent-notes.md`](agent-notes.md) 和 [`deploy.md`](deploy.md)，设计决定在 [`design.md`](design.md) 的索引里。

## 测试与开发

### 升级 claude / codex 后 `test/replay.test.ts` 挂了
- 症状：回放用例报「heya sent … differently」「heya never sent …」「hook N answered differently」，或落库比对 `$.outbox…` 不一致。
- 快查：看报错里的帧号和路径；`HEYA_REPLAY_TRACE=1` 跑 `test/replay/player.ts` 能看到每帧的时刻（用法见 `test/replay.test.ts` 的搭建）。
- 根因：两种。一是 heya 自己的适配层（`src/agent/hc.ts`、`session.ts` 的启动参数和 hook 配置、`ingest.ts`、`transcript.ts`）改了行为；二是录像带是旧 CLI 录的，新 CLI 的 hook 字段或会话记录格式变了，heya 跟着要改。
- 修法：前者按报错改代码。后者先用新 CLI 重录：`PATH=/opt/homebrew/bin:$PATH node scripts/replay-record.ts <claude-plain|claude-approval|claude-interrupt|codex-plain>`（会花几次很短的模型调用，起一个独立的 herdr-core 会话 `heyarec`，不碰线上 `heya`）；重录后的录像带能过、旧的不能过，说明格式真变了，再看 heya 的解析要不要改。
- 验证：`npm test -- test/replay.test.ts` 全过；`git diff test/cassettes/` 里看得出 CLI 变了什么。

### 在 fnm 的 Node 下部分测试失败
- 症状：launchd、heya-outer 相关测试失败，换台机器又好了。
- 快查：`which node`、`node -v`；终端默认是 fnm 的 Node。
- 根因：部署和测试用的是线上后台实际用的 Homebrew node（/opt/homebrew/bin/node，example-mac-b 上是 v24.22.2）；fnm Node 23 下这几项不成立。
- 修法：命令前加 `PATH=/opt/homebrew/bin:$PATH`。
- 验证：`PATH=/opt/homebrew/bin:$PATH npm test` 全过。

### 改了人设，`test/agent-seat-dispatch.test.ts` 挂了
- 症状：人设（`src/agent/persona.ts`）改完后这个文件里的哈希断言失败。
- 快查：报错里的期望哈希和实际哈希。
- 根因：测试写死了人设的哈希，防止无意改动人设（ 两次改人设都漏了更新）。
- 修法：确认是有意改的，就把测试里的哈希更新成新值，同一提交里写清改了什么。
- 验证：`npm test -- test/agent-seat-dispatch.test.ts` 过。

### 手工验收时 daemon 起不来、hook 连不上
- 症状：临时 `HEYA_HOME` 下 daemon 报 socket 错误，或 hook 一直连不上。
- 快查：`echo -n "$HEYA_HOME/agent/hook.sock" | wc -c`。
- 根因：macOS Unix socket 路径上限约 103 字节，会话 scratchpad 目录太深。
- 修法：用 `mktemp -d "${TMPDIR%/}/heya-accept.XXXXXX"`；模拟 launchd 时 daemon 用 `env -i … PATH=/usr/local/bin:…` 起。
- 验证：`$HEYA_HOME/agent/hook.sock` 出现，`heya status` 能连上。

### `npm ci` 提示 esbuild、protobufjs、@google/genai 的安装脚本没跑
- 症状：worktree 里 `npm ci` 打出警告。
- 根因：这些包的安装脚本被跳过，heya 用不到。
- 修法：不用处理。
- 验证：`npm test` 照过。

## 分身会话（Claude Code / codex）

### Codex 请求报错，却只显示「这一轮没有文字回复」和已完成
- 症状：会话没有助手正文或工具步骤，任务回报为空回复占位，任务页显示完成。
- 快查：按任务查原执行端转录，对齐本轮 `turn_id`；检查 `event_msg/task_complete` 的 `error`，不要只看 `last_agent_message`。日志 `watch` 的 `complete` 不代表模型调用成功。
- 根因：Codex 的 `task_complete` 也承载终态错误；旧解析忽略 `error`，把空 `last_agent_message` 当成功。实测两轮终态错误均为重试耗尽后的 HTTP 429。
- 修法：补收先判本轮终态错误，按 `uncertain` / `error` 收尾，展示脱敏后的原因，不自动重跑；与迟到 Stop 共用去重键。独立流式重试事件不当作终态失败。
- 验证：`npm test -- -j 1 test/codex-failure.test.ts test/agent-codex.test.ts test/agent-transcript.test.ts test/replay.test.ts test/app-task-error-said.test.ts`。

### 分身弹「Allow external CLAUDE.md file imports?」卡住
- 症状：会话起不来，屏幕停在外部 CLAUDE.md 引用的确认框。
- 快查：`hc read <会话>` 或 Heya 里看终端。
- 根因：Claude Code 2.1.308 沿 cwd 的祖先目录读到用户级 `~/.claude/CLAUDE.md` 的 `@` 引用。
- 修法：2026-10-25 已修：设置里用 `claudeMdExcludes` 排除用户 Claude 配置目录下的 `CLAUDE.md` 和 `rules/**`，并识别启动弹窗后经 herdr 按键（目录信任选 Yes，外部引用选 No；每次启动每种只处理一次）。自动处理不了的弹窗：任务会话回报主会话，主会话直接提醒老板。不写 `~/.claude.json`。
- 验证：新开会话不再停在弹窗；`test/agent-session.test.ts` 的弹窗用例过。

### 任务一直「启动中」，首条消息没送进去（登录 shell 等按键）
- 症状：新任务几分钟没动静；Heya 显示卡住，说明写「启动超过 1 分钟还没起来……屏幕停在：」后面跟屏幕最后几行（如 `[oh-my-zsh] Would you like to update? [Y/n]`）。
- 快查：那台的 `agent_sessions` 里 `status='starting'` 的行；用 `hc read <会话名>` 或 Heya 的终端看屏幕；daemon 日志里搜 `"result":"start-retry"`。
- 根因：hc 用登录 shell（`zsh -l -i -c 'exec <程序> <参数>…'`，程序名和参数用 `shellQuote` 内联）起 agent，shell 的启动脚本一旦等按键（oh-my-zsh 更新提问、钥匙串口令、某个工具的首次确认），agent 根本没起来，终端不上报状态。
- 修法： 起满 60 秒自动报出屏幕，满 10 分钟自动重启会话接着试，消息不作废、会话起来后照常送进去（直连另一台电脑的任务也一样，只有那台连不上才放弃并报「可能停电、断网或关机」）。要根治具体的提问：在终端里答掉，或改那台的 shell 配置；oh-my-zsh 的更新提问 heya 起会话时已带 `DISABLE_AUTO_UPDATE=true`。
- 验证：`npm test -- test/agent-session.test.ts test/agent-tasks.test.ts`；实机可临时造一个会等按键的 `ZSH_CACHE_DIR`（里面 `.zsh-update` 写 `LAST_EPOCH=1`）起登录 shell 看是否报出。

### 任务一直排队，日志刷 herdr agent start: agent_exited exit=0，屏幕全空
- 症状：任务一直排队、起不来；`~/.heya/logs/daemon.err.log` 里反复出现 `herdr agent start: agent_exited exit=0`，用 `hc read <会话名>` 看屏幕是空的。
- 快查：看那台的 zsh 启动文件（如 `~/.zshrc`）里有没有 `set --`；日志里有没有上面那种 `agent_exited exit=0`。
- 根因：hc 以前用登录 shell 的 `exec "$@"` 起程序，程序名和参数放在位置参数里；用户启动文件里的 `set --` 把它们清空，`exec` 没有命令可跑，退出码 0，屏幕全空。
- 修法： 已改为把程序和参数用 `shellQuote` 转义后直接写进 `-c`，不再用位置参数；启动文件里只有 `set --` 也不影响。
- 验证：启动文件里只有 `set --` 时新开会话仍能起来、找得到程序；`test/cli-watch.test.ts`、`test/ai-once.test.ts` 里标  的用例过。

### 新会话第一批没送到，或在 `ps` 里看到整段消息
- 症状：新开会话/轮换/`--resume` 醒来时消息没进去，任务一直排队；或本机 `ps` 看得到 agent 命令行里带着这段消息。
- 快查：`agent_requests` 里这一批的状态和 `batchId`；`agent_start_prompts` 有没有这批、`workspaceId`/`paneId` 是哪次启动的；daemon 日志里搜 `start-requeued`、`sending:start`；`agent_delivery_receipts` 里这批记号的 `sessionRow`、`startGen` 是否就是这次启动。
- 根因：新会话的首批现在随启动参数进去（`--` 加原文），消息就在进程参数里，本机 `ps` 能看到；这是 2026-10-21 老板接受的同类取舍。整条 `-c` 超过 256 KiB、或原文里有 NUL 时故意不带，等会话起来再打字。只有这几种情况算确定没送到、才退回队列（留一条 `start-requeued`）：`terminal.run` 明确没有执行（core 拒绝，或 run 之前的步骤失败，也就是起进程之前就失败），进程起来就退（`agent_exited`）后先补收钩子、回执仍是 pending，以及首句被丢（整条 `-c` 超过 256 KiB 或原文里有 NUL，进程没拿到这句）。`terminal.run` 返回之后的任何错误（轮询失败、连接中断、进程外异常，包括处理启动失败时自己再抛的错）都只说明「可能已带入」，`HerdrError.ran` 区分这两侧；这种批保持 sending，等这次启动的 SessionStart 报到后按 120 秒判。任务和主会话的启动批各有自己的 10 分钟启动期限，从这次启动自己的时间（`agent_start_prompts.at`）算起，卡在弹窗或登录 shell 上一直没报到时到点先关终端、补收钩子：主会话仍没认领就放回并提醒一次；任务仍没认领就放回（下次启动照常送），关不掉终端则判 `uncertain(delivery)`，按任务现有的出错回报报给主会话。
- 修法：启动期间不要按 120 秒判不确定：会话还在 starting 就交给启动卡住/弹窗处理；SessionStart 报到后从报到时刻起算。退回队列之前必须先关掉这次启动的终端并确认它已结束或不存在（`herdr.closeWorkspace`，`agent_start_prompts.workspaceId`/`paneId` 记着是哪个），因为进程可能还活着（停在弹窗或登录上）。关不掉或确认不了就不放回：批保持 sending，到期按 `uncertain(delivery)`（不确定 Heya 收到没有（2026-11-23 前写作「heya」），不自动重发）。进程已确认退出（`agent_exited`）的照旧先补收、回执仍 pending 才放回。换代时如果确认旧终端已经不在了（关完再查一次，没有这个终端），`session.ts` 会在开始下一代之前把这一行更早代次的启动记号标成已关闭（`agent_start_prompts.closed`），这一批直接按「进程已退」放回队列，不再去问同名的新终端。退回队列的下一批会带新记号重送，旧记号关联保留，但 queued 的请求不会被旧记号认领；启动带走的 rebrief 只在带记号认领时才清。不要手工改回执、启动记号或转录。
- 验证：`npm test -- test/agent-hc.test.ts test/agent-session.test.ts test/agent-router.test.ts test/agent-delivery.test.ts`；实机开一个新任务，`agent_requests` 变 sent、任务页出回复，`ps` 里那段首句在进程退出后消失。

### 消息打进会话后回车没生效，文字留在输入框（ 复评）
- 症状：消息显示 `sending`，但 Claude 的输入框里还留着 heya 打进去的文字（或折叠成 `[Pasted text #N +M lines]`），没有开这一轮；满 120 秒会报「不确定 Heya 收到没有（2026-11-23 前写作「heya」）」。
- 快查：daemon 日志里搜 `"event":"prompt"` 且 `"result":"enter"`（只记元数据，不记正文）；`agent_prompt_enters` 里这批的 `checks`（1 = 约 10 秒看过，2 = 120 秒前又看过）、`pressed`（1 = 补过回车）；用 `hc read <会话名>` 看屏幕，确认文字是不是在最后一个输入框（两条整行 `─` 横线之间，第一行以 `❯ ` 开头）。
- 根因：打字路径的 `herdr.prompt` 送出的文字偶尔没被 Claude 的 TUI 提交，字还在输入框里；以前只能等 120 秒报不确定，老板重发。
- 修法（取代  的「补按回车不做」）：只在打字路径、只对 Claude，送出后这批仍是 `sending` 时，在满约 10 秒和 120 秒判不确定之前各看一次；agent 必须报 idle/done，读屏认出最后一个输入框里是这一批的字（本批自己的记号独立成行，或整个输入框只是一个行数对得上的粘贴占位）才按一次 `sendKeys(['enter'])`。每批最多补一次并落库，daemon 重启后也不再补；识别不了（空输入框、示例提示、弹窗/菜单、占位后还有别的字、多个候选、收尾横线下不是状态行、本批文字以 `/` 开头）就什么都不做，绝不重打、绝不重发，状态也不改。补过之后仍要等带这笔记号的 UserPromptSubmit 才认领；到 120 秒还没认领照旧判 `uncertain(delivery)`（120 秒那次检查若刚补了回车，从按下起再等 10 秒，仍没认领才判），之后可按  回升。启动参数带入的批文字不在输入框，不走这条；codex 不做。

### 分身用后台跑命令，醒来那一轮的审批跑到老板频道
- 症状：真机测试时审批没出现在 App，而是到了老板频道。
- 根因：Claude Code 不许前台 `sleep N`，分身会把它放后台；后台命令醒来的那一轮不是 heya 发起的，走默认出口。
- 修法：测试里要等待时让它用 `python3 -c 'import time; time.sleep(20)'`。
- 验证：审批留在发起它的出口。

### 换会话后交接摘要丢了
- 症状：轮换后新会话没拿到交接摘要。
- 根因：多行提示被 Claude Code 包成 `<pasted_content>`。
- 修法：87bbfba 已修；再出现时先看交接提示是否又被包了。
- 验证：`heya history show <会话> 交接` 能看到摘要。

### 任务答完了老板没收到，Heya 一直显示 Running
- 症状：任务会话已经答完（转录里有最后一条回报），回报没发出来，任务一直 Running；`~/.heya/logs/daemon.err.log` 里这一单先有一条 `SessionStart … "result":"active"`，之后 Stop 是 `session-mismatch`。
- 快查：`grep '"task:<编号>"' ~/.heya/logs/daemon.err.log | tail`；`sqlite3 -readonly ~/.heya/heya.db "select sessionId, transcriptPath from agent_sessions where logical='task:<编号>'"`，看 sessionId 和 transcriptPath 是不是指到了别的目录（例如任务 scratchpad 下另起的 Claude）。
- 根因：任务会话在自己里面用同样的启动参数另起了一个 Claude（实测启动弹窗）。子 Claude 继承了令牌环境变量和带启动代次的设置文件，它的 SessionStart 被当成本会话的，ingest 把会话改绑到它的 session_id；真会话的 Stop 带原来的 session_id，被当成别人的丢掉。
- 修法： 已修（`src/agent/ingest.ts`）：Claude 会话已 active 时，带陌生 session_id 的 `startup`（或没有 source）的 SessionStart 记 `foreign-start`、不改绑（heya 自己的每次启动都先置 starting，`/clear`、`/resume` 照常改绑）；Stop / StopFailure / 空闲提醒的 prompt_id 对得上 heya 在等的那一轮时，不管 session_id 照收，并把会话改绑回去（日志结果带 `:rebound`），UserPromptSubmit 的提示词正是 heya 在送的那一批时也一样；对不上的 Stop 记 `session-mismatch:turn-end-dropped`。子 Claude 用 `--resume` 起的仍会改绑，但真会话这一轮的收尾照样按 prompt_id 收回。
- 验证：`npm test -- test/agent-ingest.test.ts` 里  的几条用例过；线上日志里不再有 Stop 的 `session-mismatch:turn-end-dropped` 却留着 Running 的任务。

### 收到「有一条会话事件处理了 10 次都出错，已经挪到一边」
- 症状：老板收到这条提醒；`~/.heya/logs/daemon.err.log` 里同一个事件先有十来行 `"result":"retry"`，最后一行 `"result":"gave-up"`。
- 快查：`ls -lt ~/.heya/agent/spool/bad | head`，最新那个就是被挪开的记录（内容带会话令牌，别贴进对话）；`grep '"result":"retry"' ~/.heya/logs/daemon.err.log | tail` 看是哪个会话、哪种事件。
- 根因：`src/agent/ingest.ts` 处理这条 hook 事件时每次都抛错（多半是库里的状态和它对不上，比如唯一索引冲突）。以前会一直退避重试并挡住后面所有事件，表现为所有回复都收不到、任务一直 Running。
- 修法：挪开后后面的事件已经照常收了。那一轮的回复可能没收到：看那个会话的转录最后一条，需要的话重发。想查原因，用同样的库状态在测试里重放那条记录（`test/agent-ingest.test.ts` 的夹具）。
- 验证：`ls ~/.heya/agent/spool/*.json` 不再堆积；之后的回复正常到达。

### 本地模型座位报 500「System message must be at the beginning」
- 症状：ollama 座位起的会话一发话就 500。
- 根因：GGUF 自带 Jinja 模板的模型拒绝不在开头的 system 消息。
- 修法：用 `RENDERER`/`PARSER` 另建模型名，见 `docs/design/seats.md`「座位」的试跑记录。
- 验证：同一座位能答完一轮。

### 换分身用的 Claude Code 版本又不想丢上下文
- 症状：要让分身用上新版本，但重启会丢会话。
- 修法：分身空闲、无待批审批和提问时 `herdr --session heya workspace close <w>`，下一条消息走 `--resume` 重启。
- 验证：新会话的版本是新的，`heya history` 里上下文连着。

### 停后台任务时误停了别的进程
- 症状：停掉的 shell 其实是 subagent 起的别的服务（曾误停 iOS 截图用的假服务端）。
- 快查：rtk 钩子会把 `ps` 输出截到 30 行，用 `rtk proxy ps -axww | grep …` 看完整命令行。
- 修法：停之前核对完整命令行。

### 任务的后台助手在主线程停下后断了
- 症状：任务主线程回完话停下，它开的后台助手（Agent 后台 / fork）最后一条是一条没有结果的命令，之后再没动；下次续上时 Claude 报「didn't finish before the previous session ended」。
- 快查：daemon.err.log 里这个任务紧跟着有 `gave-up`；主会话收过 `[heya 任务 #N 卡住了]`（看弹窗摘录）和 `[heya 任务 #N 出错] … 10 分钟都没能启动`。复现过：只是主线程停下，后台助手不会断。
- 根因：后台助手的命令弹了 Claude 自己的确认框（免确认挡不住），助手停在弹窗上；heya 当时只在有在途消息时看屏，没发现；下一条补充把「已经起来、卡在弹窗上」当成起不来，10 分钟后重启会话，助手随进程一起死（现场）。
- 修法： 起 active 会话卡弹窗不再放弃重启，一轮结束后还有后台活时每 30 秒看屏、有弹窗马上报主会话。看到卡住通知就去终端处理弹窗，消息会照常送进去。
- 验证：`npm test -- test/agent-tasks.test.ts`（ 的三条用例）。

### 任务换了模型，发的话却一直排着（旧会话停在额度框上）
- 症状：Claude 额度用完后，在 Heya 把任务换到别的座位并发了话，新会话一直不起，那条消息一直是排队；老板只收到「任务会话已暂停」的通知。
- 快查：`hc ls` 里这个任务的终端 status 是 `dialog open`、state `blocked`；`hc read <会话>` 末尾是「What do you want to do? 1. Stop and wait for limit to reset …」；`agent_sessions.pendingAction='new'`，`agent_requests` 里那条是 `queued`。
- 根因：换会话前要等旧会话空闲（怕杀掉后台活），停在额度框上的会话既不算忙完也永远不空闲；这个框额度恢复后也不会自己消失（现场）。
- 修法： 起 heya 认出这个框就按 Esc 关掉（不会选付费项）；要换会话而旧会话没有后台活的，直接结束旧会话。旧版本上手动处理：接入终端按 Esc。
- 验证：`npm test -- test/quota-menu.test.ts`。

### 在 Claude Code 二进制里查 hook 字段、弹窗文案很慢
- 症状：对二进制跑正则卡几分钟。
- 修法：`grep -a -b -o -F '<字符串>'` 拿偏移，再 `dd` 截取前后一段。

## 部署与 daemon

### 线上目录写不进 / Operation not permitted

- 症状：在 `heya-live` 或 `heya-ios-main` 下运行 `git checkout`、`sed -i`、`cp` 或写入文件失败。
- 快查：用 `readlink ~/code/ai/heya-live` 看当前版本，用 `ls -ldO ~/code/ai/heya-live/` 看权限和 `uchg`，用 `heya deploy status` 看清单状态。
- 根因：上线目录链接到只读、带 `uchg` 的版本目录。编译缓存和续签构建另有可写目录。
- 修法：在开发 worktree 修改和测试，经 `heya deploy` 换版。链接或文件被动过时由下一次上线按账本自愈。
- 验证：`heya deploy status` 显示目标提交和「清单完好」，后台报告的提交在空闲重启后与之相同。

### heya-live 不见了，后台和 `heya deploy` 都起不来

- 症状：`~/code/ai/heya-live` 不存在，旁边有 `heya-live.legacy`；launchd 起后台报找不到 `src/cli.ts`。
- 快查：`ls -ld ~/code/ai/heya-live ~/code/ai/heya-live.legacy`；`ls ~/.heya/deploy-host/ | tail` 看停在哪个部署编号的 switch 或 rollback。
- 根因：迁移或回到旧工作树时，两次 rename 之间进程被强杀（正常失败会自己换回）。
- 修法：`heya-live.legacy` 是完整的 git 工作树，改回原名即可恢复迁移前的样子：`mv ~/code/ai/heya-live.legacy ~/code/ai/heya-live && git -C ~/code/ai/heya worktree repair ~/code/ai/heya-live`；再删掉那单留下的 `~/.heya/deploy-host/pause-<编号>`，重新 `heya deploy`。
- 验证：`heya deploy status` 能出结果，下一次上线预检通过并重新迁移。

### 手动回滚到版本目录之前的提交后，手机续签记「目标版本目录缺失」

- 症状：`heya deploy rollback --to < 之前的提交>` 之后，`heya-live` 已是 git 工作树，但 `heya deploy status` 的手机一栏写「目标版本目录缺失或校验失败」，或续签日志报 `release-missing`。
- 快查：`ls -ld ~/code/ai/heya-ios-main ~/code/ai/heya-ios-main.legacy`：前者是链接、后者是目录就是这条。
- 根因：回滚只把 `heya-live` 换回工作树，不动 `heya-ios-main`（自动换回中途失败会把手机目录弄丢，还要和续签抢锁，评审后决定不自动做）。上线失败的自动回滚不会碰到这条：手机目录在后台核实通过后才迁。
- 修法：等续签空闲（`ls <续签状态目录>/lock.d` 不存在），`rm ~/code/ai/heya-ios-main && mv ~/code/ai/heya-ios-main.legacy ~/code/ai/heya-ios-main && git -C ~/code/ai/heya worktree repair ~/code/ai/heya-ios-main`，再把续签状态目录里的 `target` 改成回滚后的提交（或下次上线自然写入）。
- 验证：下一轮续签的 `last-run` 写回滚后的提交，`heya deploy status` 手机一栏不再写目录缺失。


### 上线的「清理版本」报 `EFAULT: bad address in system call argument, read`（#1429）

- 症状：上线报告里某台的「清理版本」一步失败，详情是 `node:fs` 的 `readFileSync` 报 `EFAULT`（偶尔是 `Bus error`），整单记「部分完成」；后台和换链接都正常，只是旧版本目录没删。2026-11-30 #36 在 example-mac-b 上出现。
- 快查：`ls ~/code/ai/heya-releases/` 看旧版本是不是比「链接目标外 5 个」多；报错栈里有 `readFileUtf8`、错误是 `EFAULT` 或进程 `Bus error`，多半是这条（`readFileUtf8` 的其他读错误也会出现这个栈帧）。
- 根因：Node 的缺陷（本机 v24.22.2、v26.12.1 都中）。`readFileSync(0, "utf8")` 从管道读时，第一次满 8 KiB 的读之前短读累计超过 56 KiB，就会把已读内容（连同这次满读）整个拷进 64 KiB 的堆缓冲；扩容只在长度正好等于容量时发生，越界后剩余容量相减下溢，之后的 `read` 写到未分配的内存上，报 EFAULT，或在拷贝、访问内存时崩溃。清理时要读整机 `lsof` 清单（几 MB，很多短行），由写入方的节奏决定中不中，所以是偶发。不带编码的 `readFileSync(0)` 走 JS 里的分块读，不受影响。
- 修法：清理改成 `lsof` 直接接管道给 node、按字节读再转文字，开 `pipefail`，lsof 失败照旧报「无法确认在用版本」、什么都不删。已经失败的那次不用手动处理，下次上线会再清。其他地方从标准输入读大段文字时也别用 `readFileSync(0, "utf8")`。
- 验证：`PATH=/opt/homebrew/bin:$PATH node --test test/deploy-release.test.ts`：假 `lsof` 先间隔写 100 行短行、再写 8 MB，最后一行是在用版本，清理后它仍在；假 `lsof` 写出部分清单后失败，清理停下、一个都不删。在现在的直连管道下，只把读法换回 `readFileSync(0, "utf8")`，这条测试 3 次都失败；旧实现先把清单存进变量再转写，写入节奏会变，这条测试不保证能抓到它。

### 在中文终端跑 `heya setup` 后，herdr 的 LANG 变成了 zh_CN（#1429）

- 症状：`ai.heya.hc.plist` 里的 `LANG=` 从 `en_US.UTF-8` 变成终端的 `zh_CN.UTF-8`。2026-11-30 example-mac-a 上出现。
- 快查：`plutil -extract ProgramArguments json -o - ~/Library/LaunchAgents/ai.heya.hc.plist | tr ',' '\n' | grep LANG`。
- 根因：setup 以前按运行它的终端的 `LANG` 渲染 herdr 配置。
- 修法：现在 setup 重写已装的 herdr 配置时沿用其中的 `LANG`，只有新装才取终端的。已经被改掉的要改回：复制一份 plist、只改 `LANG=` 那一项，`plutil -lint` 通过后替换文件；launchd 用的是加载时读进去的配置，herdr 崩溃自动拉起不会换，要等重新登录、重启电脑或 `bin/launchd-safe reload ai.heya.hc …` 重载后才生效（重载会重启 herdr-core，终端在 holder 进程里，会话不断）。
- 验证：herdr 配置其余内容和当前模板一致时，只换终端的 `LANG` 跑 `heya setup --dry-run`，不出现「写入 ~/Library/LaunchAgents/ai.heya.hc.plist」（配置是二进制格式或别处不同时仍会提示重写，重写时照样沿用原 `LANG`）。`heya launchd render hc` 不读已装配置，按终端 `LANG` 输出。

### 上线门槛里「Windows installer template renders a Unicode PE with makensis」失败，本机终端跑却通过（#1429）

- 症状：上线 #44、#45 被门槛挡下，详情里 makensis 输出 `libc++abi: terminating due to uncaught exception of type std::bad_alloc`；终端里单跑这条测试通过。
- 快查：`env -i HOME=$HOME PATH=/opt/homebrew/bin:/usr/bin:/bin node --test --test-name-pattern="Unicode PE" test/windows-installer.test.ts`：修复前在这样没有 LANG 的环境里复现；直接 `env -i PATH=/opt/homebrew/bin:/usr/bin:/bin makensis -INPUTCHARSET UTF8 <任一 Unicode 脚本>` 也崩，加 `LC_ALL=en_US.UTF-8` 就好。
- 根因：makensis 3.13 在 C locale 下写 Unicode 安装包会崩溃。门槛由 `ai.heya.deploy` 跑，launchd 任务不带 LANG。
- 修法：`apps/desktop/scripts/build-dist-windows.sh` 调 makensis 时固定 `LC_ALL=en_US.UTF-8`，测试照同样方式调用并断言脚本这样写。
- 验证：上面的测试命令通过，且结果是 pass 1、skipped 0（找不到 makensis 时这条用例会跳过，也会成功退出）。

### daemon 活着但不干活：日志停写、`heya` 命令全超时、内存几秒涨到几 GB
- 症状：`~/.heya/logs/daemon.err.log` 突然不再有新行，所有 `heya task …` 命令 30 秒超时，Heya 连不上；进程还在，CPU 一个核 100%，RSS 3–4 GB 还在涨。2026-11-17 example-mac-a 上卡死前最后几十行是连续的 `app http: POST /api/suggest closed`、`app suggest cancelled …ms`。
- 快查：`sample <pid> 1` 看主线程，全部采样都落在 `node::http2::Http2Session::SendPendingData → CopyDataIntoOutgoing → PushOutgoingBuffer`（vector 扩容）就是这条；`/opt/homebrew/bin/node -p process.versions.undici` 看内置 undici 版本。
- 根因：Node 的缺陷（nodejs/node，本机 v26.12.1 实测中招），由 undici 的取消方式触发（nodejs/undici）。Node 26 的 `fetch` 默认协商 HTTP/2；请求体还排在对端流控窗口后面时取消请求，undici 先 `close` 再 `destroy`，RST_STREAM 没发出去，nghttp2 里留下一条 Node 已经不认识的流。对端一放窗口，主线程就在原生代码里无限发空 DATA 帧，事件循环再也回不来，内存每秒涨约 1 GB。输入框灰字续写（`/api/suggest`）每敲几个字就取消上一问，是最容易撞上的地方，但任何被取消的模型请求都可能触发。
- 修法：本进程的 `fetch` 一律走 HTTP/1.1（`src/core/http1.ts` 的 `fetchOverHttp1`，daemon 启动时和每次建真实模型通道时调用）。Node 内置的 undici 从外面配不了，所以加了依赖 `undici`，锁在 Node 26.12 内置的同一版本 8.12.2，用它的 `Agent({ allowH2: false })` 换掉全局 dispatcher。已经卡住的进程只能重启：`launchctl kickstart -k gui/$(id -u)/ai.heya.daemon`。Node 修复（nodejs/node，2026-11-14 合入 main）随 26.x 发版后可以复查：`HEYA_TEST_HEAVY=1 npm test -- test/http1.test.ts` 里「without the pin」那条开始失败，说明所用 Node 已修好，这层规避和依赖可以撤。
- 验证：`PATH=/opt/homebrew/bin:$PATH npm test -- test/http1.test.ts`（本地起只给 1 KiB 窗口的 TLS 服务器，4 KB 请求体在 600 ms 取消，客户端事件循环照常转、只协商出 `http/1.1`）；加 `HEYA_TEST_HEAVY=1` 多跑一条不带规避的对照，能看到同样的取消在 HTTP/2 下把子进程卡死。

### 组件能力查询被当成派单，重复批准仍拒绝
- 症状：普通任务执行 `aiw capabilities` 或 `./bin/aiw capabilities` 时，被拒绝为「capabilities：没有这个 AI」，聊天里批准重试也不改变结果。
- 快查：用 `heya history trace <任务编号>` 找被拒的命令；在独立工作树跑 `npm test -- -j 1 test/agent-guard.test.ts test/agent-guard-hook.test.ts`，不执行被拒命令。
- 根因：`src/agent/guard.ts` 的 `AIW_SUBCOMMANDS` 漏了只读能力查询，hook 和 daemon 把它当成执行方，在生成审批卡前拒绝。
- 修法：只将 `capabilities` 登记为非派单子命令；逐条检查复合命令，真正派单、未知名称、停用、隐私和锁定限制保持原样。不通过修改任务名单或关闭守卫处理。
- 验证：离线回归覆盖实际 hook 入口、相对和绝对路径、shell 包装，以及查询连着派单或其他需审批操作。此修复只修识别；查询命令本身由组件提供，锁定任务仍照原有限制。

### brew 升级 node 后 daemon 一崩就拉不起来
- 症状：launchd 报找不到程序，daemon 不在。
- 快查：`plutil -p ~/Library/LaunchAgents/ai.heya.daemon.plist | grep node`。
- 根因：`heya launchd render` 用 `process.execPath`，写进的是 `/opt/homebrew/Cellar/node/<版本>/bin/node`，清理旧版后路径没了。
- 修法：升级前设 `HOMEBREW_NO_INSTALL_CLEANUP=1`，升完 bootout、重新 `heya launchd render`、bootstrap，再 cleanup；之后复查 heya 的 node 子进程仍能读 iCloud 资料（launchd 下 `/bin/sh` 当主程序读 iCloud 会被 TCC 拦）。
- 验证：`heya status --json` 的 `startedAt` 更新，plist 里是新路径。

### 装配置后别的会话改的线上配置不见了
- 症状：`scripts/install.sh --config example-mac-a` 之后某些配置被冲掉。
- 快查：比对 `~/.heya/config.json` 的 mtime 和 sample-private-project 里的正本。
- 根因：别的会话直接改了线上 `~/.heya/config.json`，没合回 sample-private-project。
- 修法：先把差异合回 `~/code/ai/sample-private-project/config/example-mac-a.json`、跑它的 `scripts/test.sh`、提交，再装。原文件安装时自动备份，可以从备份里找回。
- 验证：装完 diff keys 只有预期差异。

### 所有工具被挡，报守卫规则不可用
- 症状：连普通 Read 也被拒，提示「守卫规则不可用」。
- 快查：在该会话使用的 `HEYA_HOME` 下看 `agent/guard-denied.log` 是否有 `unavailable:no-file`（缺失、不可读、不是普通文件或超限）、`unavailable:bad-file`（JSON 解析或规则校验失败）或 `unjudged:daemon-unreachable`。老钩子没有这份日志。取会话设置里 `bin/heya-hook` 的代码目录和当前 daemon 的代码目录，分别用 `git -C <目录> rev-parse HEAD` 比对版本，同时核对该状态目录里 `agent/guard.json` 是否存在且可读。
- 根因：规则文件缺失、损坏或权限异常，或者已启动的会话仍指旧代码目录，钩子把新后台写入的内置名当作整份文件失效。
- 修法：文件异常时核对后台和钩子的状态目录与权限，由后台重新写出规则。版本不一致时同步钩子指向的代码，或用当前代码目录重新起会话。带  的钩子提示等待后台恢复时，等恢复后重试同一调用。
- 验证：普通 Read 放行且不出审批卡，命中危险规则的调用照常等待审批。新版钩子的故障日志只出现时间、原因代号和工具名。

### 加、删、挪守卫规则后别的规则编号变了
- 症状：审批卡上的规则编号（`config:N`）和以前对不上。
- 根因：不带 `id` 的配置规则按位置编号。
- 修法：规则都写 `id`；2026-11-03 从内核挪过来的 8 条带固定 `id`、放在末尾。
- 验证：`heya doctor` 过，审批卡编号符合预期。

### 后台重启后 Heya 全断几分钟，旧 daemon 停了服务却不退出
- 症状：日志有 `restart: restarting for …`，8790 不再监听、写了 `~/.heya/daemon-stopped-at`、`heya status` 显示 `running:false`，但旧 pid 还在，launchd 不拉新的；进程 CPU 0，调用栈空等在 kevent。
- 快查：`pgrep -fl 'cli.ts daemon'`、`lsof -nP -a -p <pid> -i TCP`（2026-11-12 那次还留着一条 TCP）；修好以后日志里找 `still running (open:`，看是哪类句柄。`lastError` 里的「daemon lock file replaced; stopping」是很久以前留下的旧值，启动时不清，和这次无关。
- 根因：`daemon()` 收尾全部做完、返回了（`daemon-stopped-at` 只在返回后写），之后有句柄没关，Node 事件循环不结束；当时收尾一做完就撤掉了 8 秒强退。留下的是什么没抓到；推断是跨机目录到中转的 WebSocket：停机时正在开的、或两处同时开的那条没人关（测试复现了这两种漏法）。另外实测过：Node 自带的 WebSocket 关的时候对方不回关闭握手，进程也会一直挂着（真中转在握手阶段实测会回，所以不像是这条，已建立的会话没测）。
- 修法：`cli.ts` 在 `daemon()` 之后 3 秒强退（`src/daemon/exit.ts`），出错的收尾也有 8 秒期限；跨机目录停后不开新连接、开好即关、同一台只开一条。
- 验证：`test/shutdown.test.ts` 里留着一条没关的 TCP 连接的那条（改之前 15 秒也不退）；上线后 `heya daemon restart --if-idle --wait`，几秒内 `heya status --json` 的 `running` 为 true、`startedAt` 是新的。

### 后台还在但不转了，两分钟没动静
- 症状：Heya、Discord 都不回应，`heya status --json` 仍显示 `running: true`，进程可能一直占着一核；launchd 没有拉起新的，因为旧进程没退出。
- 快查：`grep 'watchdog' ~/.heya/logs/daemon.err.log`，看到 `daemon: watchdog: main thread stuck for N s without a heartbeat; killing the process so it is restarted` 就是看门狗动手了；下一轮启动后 Heya 待处理里会有一条「Heya 后台卡住 X 秒，已自动重启」。标记文件是 `$HEYA_HOME/daemon-watchdog.json`，正常启动后应已被清掉。
- 根因：主线程卡在原生代码里（2026-11-17 是 HTTP/2 缺陷）时，主线程上的定时器、锁检查、优雅收尾都不执行；launchd 的 `KeepAlive SuccessfulExit=false` 只在进程退出后拉起，没有探活。
- 修法：默认 120 秒没心跳就写标记并 SIGKILL，让 launchd 拉起；重启后发一条本机告警。要关掉设 `HEYA_WATCHDOG=off`，要调阈值设 `HEYA_WATCHDOG_TIMEOUT_MS=<毫秒>`（≥1000）。正常的长同步操作必须短于阈值。daemon 打开数据库之后才开始计时（`arm()`），启动时的大库迁移不会被误杀。
- 验证：`test/daemon-watchdog.test.ts`（同步卡死被杀并留标记、健康不误杀、SIGSTOP 模拟睡眠不误杀、下次启动告警一次并清标记）。

### Heya 打开任务一直「读取中」，所有请求都慢（daemon CPU 吃满一核）
- 症状：Heya 点开任务停在「读取中…」；heya.log 里各种请求 4–30 秒或超时，daemon.err.log 不停出现 `app sse: dropped slow connection`。
- 快查：example-mac-a 上 `ps -o %cpu= -p $(pgrep -f "src/cli.ts daemon")` 持续 90% 以上；本机 `curl -m 40 http://127.0.0.1:8790/api/status` 都要好几秒。要看卡在哪段 JS：`kill -USR1 <pid>` 开调试口，用 CDP 的 Profiler 采几秒（采完 `inspector.close()`），不用重启。
- 根因：慢连接上的推送频繁暂停又 drain，`pump` 在没传入快照时直接调 `tasksJson()`，绕过 `pushFrames` 的缓存，每次 drain 都重算整张任务列表（含打码），单线程被占满。
- 修法：drain 和新连上的流也走 `pushFrames`（df237307）。
- 验证：`node --test --test-name-pattern="unchanged store gives" test/app-tasks.test.ts`；线上 daemon CPU 回到个位数，`/api/status` 几毫秒返回。

### 重启 daemon 后等着的审批和提问没了
- 症状：重启前挂着的审批、提问被拒绝。
- 根因：设计如此，hook 调用随旧 daemon 结束（`store.voidAgentApprovals`）。
- 修法：重启前确认三个数都是 0（命令见 `agent-notes.md`「部署」）；会话本身跑在 herdr 里不受影响，打断会话的是重启 herdr 本身。
- 验证：重启后 `heya status --json` 的 `startedAt` 已更新，任务照常回报。

### chrome-use 连不上 agent Chrome（9334）
- 症状：chrome-use 报连不上 `127.0.0.1:9334`，或连上后一直等不到页面。
- 快查：`launchctl print gui/$(id -u)/com.heya.agent-chrome-cdp | grep state`；`curl -s -m 30 http://127.0.0.1:9334/json/version`；看 `~/.heya/agent-chrome/cdp-gate.log` 和 `watchdog.log` 末尾。
- 根因： 起 agent Chrome 按需起停，平时不跑。9334 是 launchd `com.heya.agent-chrome-cdp` 在听，每个连接起一份 `~/.heya/agent-chrome/cdp-gate.py`：浏览器没在跑就 `agent-chrome start` 拉起，再转给浏览器的内部端口 9335；闲满 20 分钟（没有连接、网页没变、窗口不在最前）由 `com.heya.agent-chrome` 每分钟的 `watch` 正常关掉。套接字任务没加载、或 9335 被别的程序占了，就连不上。
- 修法：任务没加载就 `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.heya.agent-chrome-cdp.plist`；浏览器卡住就 `~/.heya/agent-chrome/agent-chrome stop`，下一个连接会重新拉起。整个撤回用 `~/.heya/agent-chrome/next-317/rollback.sh`，回到常驻。
- 验证：`curl` 返回的 `webSocketDebuggerUrl` 是 `ws://127.0.0.1:9334/…`；`chrome-use open` 能打开已登录的网站。

## 跨机与网络

### 转到另一台的任务报 Credit balance is too low（落到了按量账号）
- 症状：任务转到另一台后每轮都报余额不足，或悄悄用了按量计费的接口。
- 快查：那台 `agent_tasks` 里这单的 `seat`；`agent_choice` 表 `key='main'` 的值和配置里该账号的 `cost`；日志搜 `names an Agent not here`。
- 根因：发起方点名的 Agent 那台没有、同账号也对不上时，收单落到那台的主 Agent；主 Agent 是按量接口就变成按量任务。
- 修法： 起主 Agent 不是订阅或免费账号就不接（日志 `not taken`，回 `refused: no-agent`），发起方在本机从头跑；想让那台能兜底，就把它的主 Agent 设成订阅账号。
- 验证：`npm test -- test/computers-peer-agent.test.ts`。

### 服务刚重启就报告跨机任务已经失联数分钟
- 症状：重启几秒后，旧任务就出现「已经数分钟连不上」，随后又能收到远端消息。
- 快查：比较 daemon 的启动时间与失联回报时间；确认目录尚未完成第一次状态轮询，`lastOk` 为空。
- 根因：目录读数只在内存，重启后原来用任务 `updatedAt` 回填失联起点，把任务多久没更新误当成电脑多久没响应。
- 修法：没有成功读数时，从本次首次观察到该电脑无读数开始计时，同一电脑共享固定起点；有读数后清除，真正再次失联仍按最新 `lastOk` 计时。任务消息不改变失联起点，提醒不自动搬迁任务。
- 验证：`PATH=/opt/homebrew/bin:$PATH npm test -- -j 1 test/computers-move.test.ts test/computers-directory.test.ts`；覆盖目录无读数或尚无条目、旧任务、持续断线只报一次，以及恢复后再次失联。

### 跨机任务只显示还在做，没有最近步骤
- 症状：执行端持续调用工具，任务页面只有还在做。
- 快查：比较执行端 taskStep 与发起端任务详情的 step。
- 根因：旧状态信封只有状态、计划和标题，没有当前步骤。
- 修法：两端安装  的步骤同步，继续沿用已有客户端步骤展示。
- 验证：`npm test -- -j 1 test/computers-handoff.test.ts test/computers-move.test.ts test/app-tasks.test.ts`；两端在线后，任务列表和详情显示执行端最近步骤，结束后清空。

### 经 ssh 在 example-mac-a 上派 `aiw write`，codex 起不来
- 症状：codex 读不到中转站令牌，`security` 退出码 36。
- 根因：ssh 会话读不了登录钥匙串。
- 修法：在 example-mac-b 的 worktree 里写，再把补丁同步到 example-mac-a 跑测试；example-mac-b 开着本地模型时派单说明里写明「不要跑 npm test」。
- 验证：codex 正常起会话。

### example-mac-a 经 ssh 拉不了 GitHub
- 症状：`git fetch` 认证失败。
- 根因：HTTPS 凭据在钥匙串里，ssh 会话用不了。
- 修法：在 example-mac-a 上 `git fetch ssh://example-mac-b/<仓库路径> <分支>` 从 example-mac-b 取提交；iOS 强制重签要读签名钥匙串，用一次性 GUI LaunchAgent 跑 `autoresign.sh --force`。
- 验证：提交到了 example-mac-a。

### 上线后手机一直「待补装（离线）」，手机其实在线
- 症状：`heya deploy status` 手机行一直写离线或等候安装，续签日志里没有这次目标的换版记录。
- 快查：`plutil -p ~/Library/LaunchAgents/ai.heya.ios-autoresign.plist` 看 ProgramArguments 是不是 `~/code/ai/heya-live/apps/ios/scripts/autoresign.sh`；`launchctl print gui/$(id -u)/ai.heya.ios-autoresign` 看装没装。
- 根因：续签任务指向 heya-ios-main 里停在旧提交的脚本，旧脚本没有换版逻辑；没装任务的机器，上线时又从 ssh 硬跑签名，钥匙串报 errSecInternalComponent。
- 修法： 起上线会自动把任务换成线上脚本、没装的装上，状态写真实原因（原因表见 [deploy.md](deploy.md#手机补装)）。自动换不上时在那台 Mac 的图形会话里跑 `~/code/ai/heya-live/apps/ios/scripts/install-autoresign.sh --app-dir ~/code/ai/heya-ios-main/apps/ios`。
- 验证：再看 `heya deploy status`，手机行变成已装或写明具体原因。

### example-mac-b 上的 Heya 经 `heya.example.invalid` 被挡 403
- 症状：配对和请求都 403。
- 根因：Mac 版 Heya 不带 Cloudflare Access 头。
- 修法：走 ssh 隧道（`ai.heya.tunnel` 把本地 8790 转到 example-mac-a，Heya 当本机连），配对经 `heya-pair-example-mac-a` 转到 example-mac-a 跑；细节见 `agent-notes.md`。
- 验证：Heya 能连上，本机限定的页面也能用。

### 给 example-mac-b 换 Heya 新版总是「新版没能起来并连上线，换回旧版」
- 症状：换版每次回滚，那台 heya.log 里没有新版的 `msg=start`；旧版能照常起来；把新包在终端里直接执行却能起来（但读不到配对，显示「未配对」）。
- 快查：换版时那台 `pgrep -f Heya.app/Contents/MacOS` 的新进程 CPU 时间 0、`sample <pid> 1` 只停在 `_dyld_start + 0`；`/usr/bin/log show --last 1d --predicate 'process == "syspolicyd" AND eventMessage CONTAINS "Prompt shown"'` 有「Prompt shown (2, 0), waiting for response」而之后没有「error presenting prompt」。
- 根因：同一路径上曾放过一个 Gatekeeper 判为恶意软件的包（2026-11-17 是 Developer ID 签的 Heya，被挪进废纸篓），CoreServicesUIAgent 弹的提示框没人点，syspolicyd 对这个路径的评估一直等它回应；之后在这个路径第一次打开的程序都被挡在执行第一条指令之前。旧版以前放行过，不用再评估，所以能起来。ssh 下没有辅助功能权限，点不了这个框。
- 修法：在那台点掉提示框；人不在旁边时 `ssh example-mac-b 'killall -9 CoreServicesUIAgent'`（系统自动重新拉起，syspolicyd 记「error presenting prompt」后不再等），再重新换版。`update-peer.sh` 换版失败时会查这个并提示。
- 验证：`apps/desktop/scripts/update-local.sh origin/main` 输出「已换成 <提交> 的：ExampleMacBook-Pro、example-mac-b」，那台 heya.log 最后一条 `msg=start` 是该提交。

## App 与提醒

### 新任务页「Heya 没接住（400）」（2026-11-20）

- 症状：新任务页点发送，红字只有「Heya 没接住（400）」，换说明、去掉附件都一样。
- 快查：`grep 'POST /api/tasks 400' ~/.heya/logs/daemon.err.log | tail`，行尾就是拒绝码（旧版后台不带码）；再对照 `src/channels/app/task-routes.ts` 的 `task-start` 和 `src/agent/tasks.ts` 的 `startTask` 找是哪道检查。
- 根因：这次是 `seat-disabled`：「自动」把指定模型的任务派给另一台时，本机仍拿「AI」页登记的主会话座位做准入，主会话 Codex 暂停后全被拒；Heya 又不认识这个码，只显示状态码。
- 修法：指定模型的任务只认落座的那个座位（交给另一台时本机不做带队准入）；后台日志记 400 的码；Heya 认得 cells 的 why 和 `seat-disabled`、`metered-consent`，不认识的显示「没接住（400：码）」。
- 验证：`npm test -- -j 1 test/task-exact-lead.test.ts test/app-http.test.ts`；Mac `go test -run TestTaskCreateRefusalsSayWhy./internal/appstate/`；线上暂停主会话所在来源后，「自动」开一单 Opus 能建成。

### NotifyHub 返回 202 但 Bark 没收到
- 症状：heya 发提醒成功，手机上没有。
- 快查：`.backup` 一份 notify-hub.db 查 `notification_outbox`（含推送密钥，查完删）；`deliveries` 会把 sensitive 事件显示成 source=private，不准。
- 根因：收件人设了订阅时，订阅必须匹配 heya 的来源 / 事件类型（`heya/heya.*`）。
- 修法：`notify-admin recipient-update`（整体替换列表，带 If-Match revision）加订阅；后台保存会按预设重建订阅，前端也有 heya 预设。
- 验证：`notification_outbox` 里这条已投递。

### 真机测试时 Bark 不弹
- 症状：测试提醒没有横幅。
- 根因：Bark 只在没有活跃事件流时发；14 Pro 常开勿扰，Bark 收在「勿扰模式期间」那组。
- 修法：测试前把 App 切到后台（iphone-use 没有 Home 键，用 launch_app 打开「设置」）；iphone-use 点不了通知中心。手机走 Wi-Fi 时 phone_logs 抓不到系统日志。
- 验证：通知中心「勿扰模式期间」里有这条。

### devicectl 重装 heya 后 iphone-use 卡死
- 症状：第一次启动 heya 卡住，接着 Self Runner 断开。
- 修法：请老板在手机上重开 Self Runner，再 `phone_reconnect`。老板在用电脑时不要模拟点击界面自测。
- 验证：`phone_status` 的 `drivable=true`。

### Mac App 编译报 `encoding/json/v2 is not in std`
- 根因和修法见 `apps/desktop/AGENTS.md`「Go 版本与那个坑」（`env -u GOROOT`）。

### Heya（Mac）点「用 Google / GitHub 登录」浏览器没开，却显示「已在浏览器打开」
- 症状：Heya 账号页转圈写「已在浏览器打开 Google 登录页」，浏览器里没有这一页（2026-11-10 老板）。
- 快查：`go test -run TestCloudOAuthOpensAfterTheFrame./apps/desktop`。
- 根因：mygo 的 `c.OpenURL` 只在画界面的那一帧里有效，帧外调用直接丢掉；登录地址要等节点回话，回来时早已不在点击那一帧。测试里后台任务是同步跑的，所以老测试测不出。
- 修法：帧外要开网址用 `c.Services().OpenURL`（帧外也能用）。别处异步拿到网址再打开的，同样处理。
- 验证：上面那条测试；真机上点了浏览器会弹出登录页。

### 换装 Heya 后新版进程在，heya.log 却没有 msg=start（example-mac-b）
- 症状：`update-peer.sh` 报「新版没能起来并连上线，换回旧版」；换装期间 `pgrep` 看得到新版 Heya 进程，但 heya.log 没有它的 `msg=start`、没有窗口；旧版（签名记录里已放行过的）照样能开。同一个包在 example-mac-a 正常，直接执行 `Contents/MacOS/Heya` 也正常。
- 快查：趁新版进程还在，`sample <pid> 1` 看主线程：只有 `_dyld_start` 就是被系统挂起、从没放行。`/usr/bin/log show --last 10m --style compact | grep -E 'starting stopped process|GK performScan|GatekeeperPolicyScanError'`（example-mac-b 的 zsh 里 `log` 被占了，要写全路径）。再看屏幕上有没有挂着「已阻止恶意软件并移到废纸篓」的系统弹窗：截不了屏时把 `CGWindowListCopyWindowInfo` 的小脚本经 `hc exec "swift <脚本>"` 跑，看 `CoreServicesUIAgent` 有没有在屏上的窗口。
- 根因：LaunchServices 开 App 时先把进程挂起，新签名（新 cdhash）的包要先过一遍 Gatekeeper 评估、由 CoreServicesUIAgent 放行。之前有个包被 XProtect 判成恶意软件（ 在 example-mac-b 本机用吊销账号的证书打了包），那个弹窗在没人的电脑上一直没点「完成」，CoreServicesUIAgent 卡在它上面，之后要评估的新包就一直挂着；已放行过的旧版不用评估，所以能开。
- 修法：有人在那台电脑上就点掉弹窗；远程时 `kill -9` CoreServicesUIAgent（它不理 SIGTERM，`launchctl kickstart` 受 SIP 限制；系统按需会再拉起），再重跑 `update-peer.sh`。别在 example-mac-b 本机打包。
- 验证：example-mac-b 的 heya.log 出现新提交的 `msg=start` 和 `state=在线`，`~/Applications` 下只有一份 Heya.app。

### Heya 连不上：源码安装切换 Agent 名录后 daemon 反复退出

- 症状：daemon 日志反复出现 `app: listening`、`heya operation failed`，launchd 退出码 1；App 请求本地端口被拒绝。独立 relay 仍可在线。
- 根因：`prepareCatalogDispatch` 把使用外部 aiw 的名录也设为 `plannedSeats`；启动 hook server 时按内置组件计算路径，`bundledAiw` 返回 undefined，`path.resolve` 抛错。对应包装命令同样不存在。
- 修法：仅在 `dispatchReady` 确认引擎派单环境可用时设置 `plannedSeats`；外部 aiw 保留显式 `aiwConfig`，不使用内置路径。
- 验证：`test/daemon-channels.test.ts` 的 `owner catalog starts` 用例覆盖真实 daemon 启动；`test/agents-capability.test.ts` 同时覆盖外部组件和内置组件。

### 切换 Agent 名录失败后 daemon 停下，不再反复重启

- 症状：升级后 daemon 没起来，App 连不上；`heya status --json` 的 `running` 是 false。日志里有一行「Agent 名录尚未切换：…」和一行「Agent 名录切换没有完成：…」。以前这种失败会由 launchd 每 10 秒拉起一次，日志反复出现同一条。
- 快查：`grep 'Agent 名录' ~/.heya/logs/daemon.err.log | tail`；原因也写在库里：`sqlite3 -readonly ~/.heya/heya.db "SELECT value FROM metadata WHERE key='lastError'"`。看原因属于哪类：派活组件缺失/太旧，还是兼容检查、备份失败（括号里是固定的错误码）。
- 根因：切换失败时不能带着半旧的设置继续跑，daemon 必须停下；launchd 的 KeepAlive（`SuccessfulExit=false`，`ThrottleInterval` 10 秒）会把非零退出反复拉起，形成  那种循环。组件没装好、磁盘满或备份损坏这类原因不会自己消失。
- 修法：按原因修——组件缺失或太旧就重装/升级 Heya，或在本机跑 `heya setup` 装好派活组件；备份失败就看 `~/.heya/backup/` 和磁盘空间，修好后重启：`heya daemon restart --now`（不要在失败未修好时手工反复 kickstart）。这类失败现在以退出码 0 停下，launchd 不会自动拉起，先修再起。
- 验证：`npm test -- -j 1 test/agents-capability.test.ts test/agents-legacy-tables.test.ts`；线上 `heya status --json` 的 `running` 变 true、`startedAt` 更新，`lastError` 不再重复出现同一条切换失败。

### 所有任务派不出活：aiw 报「配置错误 … 引用悬空」

- 症状：任何 `aiw <座位> …` 立刻退出，只打一行「配置错误：~/.heya/runtime/aiw-seats.json: 引用悬空：roles.default.draft → workbuddy; …」，运行目录里没有 `output.md`。命令退出码经 `| tail` 看是 0，容易当成跑完了。
- 快查：`aiw <任一座位> <目录> 60 <文件> --no-fallback 2>&1 | head -1`；看缺的名字是不是名录里已删的账号：`python3 -c "import json,os;print({k:list(v['accounts']) for k,v in json.load(open(os.path.expanduser('~/.heya/config.json')))['agents'].items()})"`。
- 根因：运行表里 aiw 自己的设置（`roles`、`panel_default`、`panel_free`、`substitute_limit`、`map_default`）取自切换名录时存下的那份快照（`migration_state` 的 `agent-catalog-cutover-v1:prepared`），之后不再变；账号从名录删掉后它的旧名字不再生成行，快照里的名单却还点着它。aiw 对这几项逐个核对名字（`seats_config.py` 的 `validate`），一个不在就拒绝整张表。11-17 10:52 名录里删了 `workbuddy/workbuddy`、`qoder/*`，10:57 重启重写运行表后全部派单失败。
- 修法：`buildRuntimeTable`（`src/agents/aiw-table.ts` 的 `withoutGone`）生成时把这几项里不在表里的名字去掉；`map_default` 指向的座位没了就不写，aiw 用它自己的缺省。合入后重启 daemon 重写运行表。
- 验证：`node scripts/test.mjs test/agents-runtime.test.ts`；线上再派一单能拿到 `output.md`。

### 点名选型键派单被拦：「派单要直接写出有效座位名」

- 症状：`heya task allow` 放行的是 `claude-code/claude:claude-opus-5-5@high` 这类名字，拒绝提示里「能用的」也列着它，可 `aiw <这个名字> <目录> <超时> <说明> --ro` 被 `[dispatch-admission; executed=false] 派单要直接写出有效座位名` 拦下。
- 快查：`heya seat list` 里这类名字标「不归 aiw 派单」；`python3 -c "import json;d=json.load(open('$HOME/.heya/runtime/aiw-seats.json'))['seats'];print([k for k,v in d.items() if v.get('agent_pick')=='<选型键>'])"` 看到它在 aiw 表里对应三行 `agent-<hash>`（rw/ro/text 各一）。
- 根因：两层。`src/agent/aiw-command.ts` 的座位名正则只许 `[\w.-]`，不认 `/: @ %`；就算放过，aiw 自己也只认运行表里的行名，选型键会报「未知座位」退出。
- 修法：格式关放宽到 `SEAT_NAME`（仍拦空格、引号、shell 符号）；准入遇到选型键按本条模式换算成 aiw 行名，拒绝本条并提示只换座位名重试一次（repair `seat-transport-name-only`）。按提示把座位换成给出的 `agent-<hash>` 再派即可，放行名单不用改。
- 验证：`node scripts/test.mjs test/aiw-command.test.ts test/account-identity.test.ts`；线上用选型键派一单，应看到带 `agent-<hash>` 的换名提示，换名后派得出去。

### 朋友版打包在签名引擎 Node 时失败：「A timestamp was expected but was not found」

- 症状：`apps/desktop/scripts/build-dist.sh` 走到「Signing Heya.app」报 `codesign engine/node: exit status 1`，下一行是 `A timestamp was expected but was not found.`，打包失败。
- 快查：`nc -z -G 8 timestamp.apple.com 80`；不通时再看 `curl -s -o /dev/null -w '%{http_code}\n' --max-time 15 https://www.apple.com` 是不是通的。2026-11-18 这台 Mac 和 Oracle 都连不上 timestamp.apple.com，apple.com 正常。
- 根因：Developer ID 签名要苹果的时间戳服务器盖时间戳，它连不上 codesign 就失败；这次是苹果那边暂时不通，不是本机代理或证书的问题。
- 修法：等它恢复再打包，不要去掉 `--timestamp`（去掉以后公证不过）。可以后台轮询：`until nc -z -G 8 timestamp.apple.com 80; do sleep 60; done; apps/desktop/scripts/build-dist.sh`。这次等了约一小时恢复。
- 验证：打包输出「已公证并钉上票据」，`spctl -a -vv -t open --context context:primary-signature Heya-<版本>.dmg` 显示 `source=Notarized Developer ID`。

## 中转来的本机页面 403 / 专用口没开

- 症状：中转访问复盘等本机限定页面返回 403 `local-only`，或 daemon 日志出现 `app http: relay socket unavailable`。
- 快查：用手机经中转访问签名的 `GET /api/status`，并查看 daemon 的 `app http: relay socket listening` 或 `relay socket unavailable` 日志。用 `ls -ld "$HEYA_HOME/run" "$HEYA_HOME/run/app-relay.sock"` 核对类型、属主和权限。
- 根因：中转的来源是 `relay`，经 TCP 回退时是 `proxy`，本机页面都会拒绝。专用口不开常见于目录属主或权限不符、同名文件并非套接字、路径过长或监听失败。
- 修法：本机限定页面用 daemon 所在 Mac 直连。按日志核实目录归 daemon 用户且权限为 0700，同名文件先明确用途，过长时使用较短的 HEYA_HOME。专用口缺失或拒绝建连时，连接器可经主口保留中转服务。
- 验证：确认套接字权限为 0600，普通签名接口经手机中转成功，本机限定页面从本机直连可用。

## 旧版 Heya Mac 的本机页面消失，或配对显示失败（403）

- 症状：会话原文、复盘、成果等本机页面消失，或旧版 Heya Mac 显示通用「配对失败」，后台记录 `POST /api/pair 403`。
- 快查：运行 `heya doctor` 查看本机专用口权限、过渡期开关、截止日和最近七天经主口访问的设备。专用口不可用时，查 daemon 的 `app http: local socket unavailable` 日志，含 `(acl)` 时检查目录与套接字的 ACL。
- 根因：过渡期关闭后，TCP 主口上的回环请求也视为远程。新版已绑定专用口时，若 daemon 降回旧版或实例号不一致，连接会失败并保留绑定。
- 修法：旧版 Heya 升级后从本机配对。若必须使用降级后的 daemon，在 Heya 设置里解除配对，再重新配对。
- 验证：`heya doctor` 显示专用口及权限，升级后的 Heya 能在本机配对并打开本机页面。

## 全机过载时新任务会话排队

- 症状：本机新任务或已休眠任务的消息暂不启动进程，日志首次出现 `load-wait`。
- 快查：运行 `aiw slot --check --json`，查看 `overloaded` 和 `reason`。
- 根因：调度发送前用 `LoadGate` 读取全机负载；异步检查限时 5 秒，结果缓存 30 秒，同一时刻只有一次检查，刷新完成唤醒调度。首次尚无结果、命令缺失、失败、超时或坏 JSON 均按未过载处理。
- 修法：减少全机负载后自动继续；同一任务连续等满 15 分钟会放行一次，记录 `load-wait-expired` 并清零等待计时。负载等待期间不累计 10 分钟启动时钟，每分钟经既有调度唤醒复查；主会话、运行中会话、远端任务、关闭/停止和 restart 路径不受此闸门影响。需要关闭时给 daemon 设置 `HEYA_LOAD_GATE=0` 并重启后台。
- 验证：`node scripts/test.mjs test/load-gate.test.ts test/agent-router.test.ts test/dir-lock.test.ts`。
