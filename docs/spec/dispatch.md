# 派单与工作单

Windows 朋友版能派单（ 第 4 步）：派活组件装 Windows 版 Python，aiw 走 `aiw_windows.py`，入口有 `runtime/bin/aiw`（Git Bash）和 `aiw.cmd`（cmd、PowerShell）两份；只在前台派，不支持 `--background`、`--deliver`、`--verify`，也没有主导不动手模式。外接工具只接 WorkBuddy 国内版。

## 模块与入口

| 位置 | 作用 |
| --- | --- |
| `src/core/` | 包装 pi-ai / pi-durable 的 Harness、模型和工具适配；唯一能 import `@earendil-works/*` 的地方 |
| `src/skills/` | Heya 技能页和技能商店（见 design/app.md 同名一节）：`bundle.ts` 三种来源共用的包和检查；`catalog.ts` 商店目录的取、验签、缓存（公钥表在这里，验签只在这里）；`github.ts` 链接导入；`home.ts` `<HEYA_HOME>/skills` 的清单、计划、安装、开关、卸载，唯一写这个目录的地方；老板的 heya 也管（11-12 起）：`home.ts` 的 `adopt` 启动时把白名单 `agent.skills` 里的技能以链接交接进来、记进 `.adopted`，会话对交接过的名字只认这里；`cli.ts` 是 `heya skills`。技能页是 Heya 用到的全部技能的入口：`view()` 只在会话真会拿到时列出 Heya 自带的（`Home.builtin`，`group:"builtin"`，不能卸、不能关），并扫 `Home.elsewhere` 给的三处其它程序技能目录（默认 `~/.claude/skills`、`~/.codex/skills`、`~/.agents/skills`，名字合法、有 SKILL.md、不与 Heya 目录同名（大小写不敏感）、不在 `_待删` 里，同名按这个顺序先到先得）；`borrow`/`unborrow` 在 `<HEYA_HOME>/skills` 建或删指向真实文件夹的链接、记进 `.borrowed`（名字→程序），走 `locked()` 和 100 个上限，原文件夹不动。App 接口在 `src/channels/app/skill-routes.ts`（含 `/api/skills/borrow`、`/unborrow`）。老板上架：`store/shelf.json`、`store/skills/`（正本）、`store/packages/`（打过的包）、`scripts/skill-store.ts check\|build`、`apps/desktop/scripts/publish-skills.sh`。测试 `test/skills-store.test.ts`、`test/skills-cli.test.ts`、`test/skills-borrow.test.ts`。 |

- 任务忙着就插话、有后台活不休眠（见 design.md「任务会话起不来」「任务忙时插话」「待命任务的进程休眠」）：`ensureSession` 对已 active、herdr 报 working 的会话返回 `busy`，路由器不把这段时间算进起不来的 10 分钟，也不放弃、不重启；本机 Claude 任务会话加订 PostToolUse、PostToolUseFailure、SubagentStop，有排着的消息时由主线程的 PostToolUse 或这一轮的 Stop 用 `additionalContext` 交进去（`hook-deliver.ts` 的标记文件 `$HEYA_HOME/agent/deliver/<令牌哈希>` 决定 hook 问不问 daemon，目录为空时 `bin/heya-hook` 不起 node；交出由 hook socket 的 `deliver` 操作在 `Store.deliverAgentRequests` 的同一事务里记成 sent、写 `agent_hook_deliveries`，每条只交一次；Stop 交出后 90 秒没有主线程 PostToolUse 且会话空闲，`revertHookDelivery` 退回队列走终端输入）；主线程已停在输入框、只剩最近一次 Stop 记下的后台子代理或后台命令（如 `run_in_background` 的 aiw 派单，按 `background.ts` 的 `holdsSession` 算，Artifact 同步不算）在跑时（Stop 之后没有新的 UserPromptSubmit，`agent_sessions.promptAt`），`AgentRouter.parked` 不当它忙、照常经终端送；交不进去的（子代理的工具事件、被中断的、跨机任务、太长）照旧排着，排着的第一条满 10 分钟时给主会话排一条 `[heya 任务 #N 还在忙]`（每批一次，之后不再提醒）。会话已经 active、卡在 Claude 自己的弹窗上时也不算起不来，不放弃、不重启；一轮结束后还有后台活或它自己开了一轮时，路由器每 30 秒看一次屏，有弹窗马上报 `[heya 任务 #N 卡住了]`（`src/agent/task-popups.ts` 的 `TaskPopups`；重启停掉后台子代理时 `[heya 任务 #N 出错]` 写明是哪几个，`lostAgents`）。待命任务休眠前，working 不休眠，Claude 会话再看主线程 Stop 的 `background_tasks` 记下的后台命令和子代理（`agent_sessions.background`，SubagentStop 划掉，`background.ts` 的 `stopBackground`；不再读转录），还没有记录或记录为空时看进程下面自成进程组的 shell（`shellsUnder`，进程号来自 hc 的 `terminal.get`，daemon 注入 `listProcesses`），判断不了就不休眠，还有后台活时每分钟复查一次；codex 会话进程结构没实测，一律不休眠（`awake:unmeasured`）。查不到 agent 的待命任务（休眠后 daemon 重启）不调 `restart`，只调 `AgentSessionManager.park` 重新记入 `parked`、按需卸载本地模型，不记 `slept`。插话不放宽：Claude 的 `additionalContext` 上限约 1 万字，现有一次累计 8000 字已接近，不为了插话或启动参数调高。

- 派单新流程第一步，先只记不拦（见 design/tasks.md 同名一节）：`heya shadow on` 写标记文件 `$HEYA_HOME/agent/shadow-on` 后，钩子进程（`src/agent/shadow-act.ts`）认出每次工具调用的动作类别，只把类别随进度或审批请求带给后台；后台在钩子入口外套一层（`src/agent/shadow-hook.ts` 的 `shadowed`，轻量模式是 `core/tools.ts` 的 `beforeTool` 里的 `lightShadow`），答复之后把「谁在动、什么动作、按新规矩怎么判、用户说过没有」记进 `shadow_calls` 表（`src/store/shadow.ts`，首次用时建）。不拦任何调用，出错只写一行日志；关着时请求、答复、表都和原来一样。`heya shadow summary|list|status|drop`（`src/agent/shadow-report.ts`）只读汇总，连同从现有记录算的两个基线（问老板的次数和等待、一件改动从开口到做完的时长）。一件改动的切分在 `src/agent/shadow-changes.ts`，汇总和返工率共用。`heya shadow rework`（`src/agent/shadow-rework.ts`）把交回后老板在同一单里的下一句话交给本机 Claude 命令行的 Haiku（`aiOnce`）归类，类别按请求编号缓存在 `$HEYA_HOME/agent/rework-labels.json`，按自己做、派出去、有没有评审分组出返工率。测试 `test/shadow-act.test.ts`、`test/shadow-hook.test.ts`、`test/shadow-rework.test.ts`。
- 派单总开关：老板用 `aiw off` 或 Heya 关派单（aiw `state/dispatch.json`，配置 `app.aiwState`），heya 现读（`src/seats/dispatch.ts` 的 `readDispatch`）：关着时新任务没写的角色都「不用」，`heya task allow` 照常；主会话不拦，开关变了在下一批消息前附一行 `[heya 设置]`（`dispatch_notice` 表记每个主会话已告知的状态）。
- 会话派单：`GET /api/seats/status` 同次读取 aiw 在途和账本，按全部 agent_sessions（含旧会话）或本机 owner-sessions 目录归属到主会话、任务、Sessions；只列本机活进程和 6 小时内每会话最多 5 条结束记录，repo 脱敏。另给每个会话今天结束的单数和失败数（`dispatchToday`）。在途项另带可选 `activity`（最近 5 步短人话：从在途 pid 的子孙进程里认 `claude --session-id` 再读那份会话记录，找不到再按 workdir 和开始时间找 codex rollout；转发到别的电脑的单不给；见 `docs/app-api.md`「座位状态」）。Mac 在每个会话输入框下方只显示主会话主导和派单总开关；侧栏显示在途数。未配置座位表也返回派单。`started` 认 aiw 写的 ISO 时间后，在跑的单会进 `team-routes.ts` 的「最近工作」。

- 少轮询：对话接口回 `ETag`，带 `If-None-Match` 且没变时回 304（`session-messages.ts` 的 `messagesTag`，跟着缓存算）；SSE 加 `sessions`、`seat-status` 两种实时帧，只推给读过对应 GET 的设备，有这样的连接时 AppChannel 每 15 秒（`sessionsMs`）自己读、变了才推，`seen` 之后马上推。Mac 收到帧后这条连接上不再拉这两个接口，没收到（旧 daemon）照旧拉。

## 派单按风险分级定评审

用户亲开或亲自发过话的普通任务，点名派单不再受任务初始 allow 或默认角色顺序限制，也不为名单外重复请求批准。仍检查已登记、暂停、锁定、说明文件及其他操作审批；主会话与没有用户来源的任务沿用原规则。`owner-seats` 归核心规则，私人层的旧审批文案不再覆盖，旧段落 id 仍可读。

跨机通过可信信封的严格布尔值 `ownerDispatch` 传递历史派单授权，首次开单、后续消息和搬家均携带；旧发起端的 `owner: true` 回复也可建立授权。执行端将授权存于 `task_owner_dispatch`，`taskOwnerDispatch`（`src/store/task-owner-dispatch.ts`）合并本机用户来源与此标记，只供派单及继续转发使用；历史标记不改变消息来源或增加其他权限。当前用户回复保留  已有的 origin/provenance 行为，转发原话单独携带并保留执行端请求号，避免二次添加标头。部署需两端更新；旧信封无标记时按原名单，新版下一条消息携带当前授权，不从旧正文猜测身份。

的高风险评审与确认继续生效。任务开工自报小改动、简单或复杂档，按 [任务工作档位](../design/tasks.md#任务工作档位1307) 执行；工作单的 low/medium/high 与「换一家检查」派单配置仍按工作单规则执行。

任务回报交接：`src/store/task-handoff-reports.ts` 保存回报 ref 到首次主会话请求的映射；服务端重复点击复用请求，任务详情只在请求已受理后隐藏按钮。旧记录没有 ref，不自动推断回填。

## 派活钩子整链准入

- 显式 `--chain` 同样检查：只允许一份有效名单，链首必须和点名座位一致，其余成员逐个检查；`--no-fallback` 只保留链首。不能用显式链把已检查的点名替换成另一个实际接收方。

- `src/agent/hook-dispatch.ts` 从 `hook-server.ts` 接管派活准入，复用 `agents/aiw-input.ts` 读取公共表与 `config.aiwConfig` 合并后的有效表；没带 `--no-fallback` 的每次 aiw 调用展开 `[点名座位,...fallback]`，去重保序，不递归。静态 `disabled` 备用跳过，临时熔断不豁免；其余逐个走现有 `seatAdmission` 和 allow 检查。aiw 独有座位的准入可接收有效定义，公共 base 的来源也能检查暂停与锁定。
- 老板发过话的任务仍只放宽 allow 到全部分工座位。跨厂商守卫打开时，仅对 `--ro` 且在当前 review 名单里的候选复查，用 `modelMaker` 比较任务主导，厂商同家或不明拒绝；锁定许可仍用配置 maker。`--no-fallback` 只查点名座位，但不免除该复查。
- 有效表读不到（坏 JSON、运行表校验不过）时，`--no-fallback` 的派单「尽量读、读不到不拦」：能读到就照旧用别名、只读/纯文本行模式，读不到不因此拒绝，仍走 allow 名单、暂停、隐私和说明扫描。这时不检查行上的停用（`disabled`/`disabled_by_user`）和只读/纯文本上限提示，因为行本身没读到；跨厂商复查打开时仍必须读表，坏表照样拒绝。实际执行时 aiw 读同一张坏表也会失败，所以这只是把拒绝点提前与否，不是放行。交接任务（`handsoff`）仍强制读表。
- 说明文件按整链隐私要求扫描，每份只扫一次；审批后沿用原链核对文件摘要。`heya-outer` 直接起 aiw 固定加 `--no-fallback`。aiw 转发带链留第三步，不改 App 或名录迁移数据层。设计依据：`docs/design/agent-catalog.md` §2.1 第 1、3、4 条；验收含 `test/hook-fallback-chain.test.ts`、现有钩子/准入及 `test/heya-outer.test.ts`。

## 送出前隐私处理（默认关闭）

`heya privacy-mask on|off|status` 独立于 handsoff。 shape 写法限制适用范围与关开关时相同，私有座位只增加内容遮罩。URL 查询参数只在开启遮罩的 prepareOutbound 中遮住：参数名按 `_ -. [ ]` 和驼峰边界拆成小写单词，任一单词恰好是密钥词（token key apikey secret sig signature pass passwd password pwd auth authorization session sessionid sid credential credentials ticket jwt cookie code otp）才遮，viewkey、keyword 这类不遮；不进入 secretSpans/守卫判定，redact 保持 main 的 maskQuery 行为。残缺私钥遮到末尾，UUID 形状标识不遮。工作单校验接受原文和遮后版本，关开关不使其失效。阻塞批次按任务、最新请求号、附件集合和隐私配置缓存扫描结果；换来源和同意仍即时判断。`src/security/outbound.ts` 复用密钥规则，以 `[密钥已遮住#N]` 替换，同一批内容同值同编号；`privacy.allow` 不豁免密钥。派单说明、附件、流水线/schema 原文件在检查时改成遮后版本；任务每批转发、忙碌 hook 投递、跨机文字、标题和灰字共用处理。老板自接 AI 的 Main chat 保留原文。

 起账号隐私不再参与准入：默认所有来源允许私人内容，账号 `private` 和来源 `trusted` 都不再是派单、挑人或分类条件。`heya ai private-off <来源>` / `private-on <来源>`、`heya ai trust <来源> on|off` 和 `heya team guard private-to-trusted on|off` 已无作用，只提示「账号隐私已取消，密钥仍会遮罩」，不再写库；旧的 `privacy_sources.noPrivate`、`source_prefs.trusted` 和策略里的 `private-to-trusted` 数据仍可读取，但旧的选人/分类侧也不再按它筛掉候选。个人信息和自定义词、显式 privateWork、锁定任务决定私密，密钥本身不再将任务分级。免费来源首次说明未同意或被拒时先换可用来源，主会话和任务无可换来源时均明确写等待/拒绝原因；主会话拒绝后提示具体 reset 命令，有可用来源走已有 fallback 换会话，不再向拒绝的来源请求交接；`heya privacy-mask consent reset <来源>` 可重置。`privacy.localOnly` 目录限制不变。批准免费说明前检查 privacy_consents 表是否存在，缺表不回滚批准；后续使用按已批准卡片补回持久同意记录。

遮罩开启时，普通/跨机派单的 UTF-8 文本说明及附件读取上限为 20 MiB，派单文件原地遮罩；会话的文本附件嵌入遮后内容，原上传文件不改。图片、PDF、Office、超 20 MiB 文本和读取失败等未扫描附件沿用原路径及传输，不阻止开单、转消息和 `--attach` 派单，事件记「附件未扫描：<文件名>」，任务页时间线显示最近 100 条未扫描记录。显式 noPrivate 来源不接未扫描附件，挑人和发送换可用来源；自接 Main chat 保留原附件。二进制提取及图像遮罩未实现，不能说扫描通过。

灰字 `POST /api/suggest` 支持可选 `taskId`，Mac 任务输入框传当前任务号；当前任务私密/锁定或草稿含个人信息（含自定义词）时不调模型。未传任务、找不到任务不额外停灰字，只送遮过密钥的文本。跨机来源选择仍由接收端检查，接收端也须开启新开关。Claude Code/Codex 自行读取工具输出不在本功能控制范围。

验收：`test/privacy-mask.test.ts`、`dispatch-scan.test.ts`、`hook-fallback-chain.test.ts`、`task-pick.test.ts`、`task-title.test.ts`、`app-suggest.test.ts`、`app-tasks.test.ts`、`agent-tasks.test.ts`、`agent-router.test.ts`、`computers-handoff.test.ts`。没有新增依赖；关闭时保留旧扫描、审批和来源默认值。router 的交接正文组装独立到 `router-rebrief.ts`，保持原语义和文件行数上限。

## 派单可靠性

验收与边界见 [dispatch-reliability.md](../dispatch-reliability.md)。`aiw-command.ts` 统一查询、内置管理、点名、流程与包装分类；前置参数和内层调用可见，version 不冒充查询。`hook-dispatch.ts` 按有效配置展开接收者，检查停用、授权、锁定及非私密接收者内容。显式链首项不得替换点名。无法确认配置来源的环境或 shell 包装明确拒绝；内嵌 --verify 需改为单独验收命令。普通会话显式继承 aiwConfig；旧会话须新开后验证环境。跨机旧会话未绑定配置时默认备用拒绝。

审批后重核接收者、配置、暂停和锁定；扫描为 pass 的说明也重读。派单拒绝返回稳定 result 并携带 executed=false，dispatch-shape（含已核验附件复制后的路径修正）/dispatch-spec 给出一次限定修正范围。它是调用方规则，不是自动重试或权限放行。跨机命令先确认 heya-aiw 的 named-receiver-v1 能力，对端固定 no-fallback/no-findings；旧包装不执行。

任务 idle 且计划未完时显示 waiting、incomplete=true；没有待老板回答时放等待组。晚于计划的明确末行收工可解除漏勾，不自动补勾；旧收工不能覆盖新计划，不改变任务生命周期与自动重跑。

## 工作单与主导不动手

`pick` 从工作单 doing/context/acceptance 的明确动作识别环境需求，规则表在 `team/work-preflight.ts`（不扫描 notDoing；否定、历史失败和仅提到代码路径不作要求）。`preflight` 为候选的 `{seat, unmet}` 数组，无环境要求或只读评审时为 `[]`。硬过滤与失败后只往后换不变；在剩余顺序中把全部满足的放前面，再取最多三个。未知能力列为未满足，不因预检删除候选。

预检识别到 git 提交需求且为写单时，按候选座位决定 `--worktree`：`kind=agent_use` 不支持此参数，始终不加。每次 pick 只探测一次 Git 状态，比较 `git rev-parse --git-dir` 和 `--git-common-dir` 的绝对路径来识别已有工作树（含任意位置、子目录和软链），已有树不再创建。非仓库、HEAD 无提交、Git 失败或超时都不加，并把 git 提交列为 unmet 交主导补做；主目录有未提交改动（含未跟踪文件）或工作单指定提交分支时不加，preflight 说明原因。探测至多两条 Git 命令，每条 250ms 超时后 SIGKILL，不刷新索引；无 git 需求、只读和评审不探测、不带参数。此标志不代替座位的 git 能力声明，不改变守卫或批准条件。健康读取优先使用 `app.aiwState`；未配置先认 `AIW_STATE` 环境变量，再按显式 `aiwBin` 的真实安装位置、安装根目录内的 `aiwConfig`、未指定 bin 时找到的 aiw 程序依次定位 `<aiw>/state`，核对 `bin/aiw`、`seats.json` 和状态目录，避免把 HEYA_HOME 下运行表旁的目录误认作安装。显式 bin 无法定位时不换另一套程序；显式 state 或环境目录不回落。pick 返回 `healthSource`，message 写明配置、环境或自动定位来源，找不到注明未核实。

aiw 接口按本单约定接入：默认联网，`pick --no-net` 透传并覆盖座位联网声明；`$AIW_SCRATCH` 是可写临时目录；显式工作区外成果目标用 `--deliver <目录>`，执行方在工作区或 scratch 生成，由 aiw 复制。多个目标只为第一个通过检查的工作区外目录生成 deliver，其余按座位能力检查；不把任意读文件路径当交付目标。无完全满足的候选时，低/中风险用已有 saveOrder 版本机制追加「以下验收项执行方做不到，由主导补做：…」，保留旧导出、不改验收字段及风险，相同说明幂等。能力变化后同样用新版本更新或撤掉过时说明。返回新 `order` 的 id/version/path，commands 引用新文件。高风险（含风险下调待批准）保留原版文件和批准身份，仅在 preflight 各候选的 message 中提示补做，不自动升版。缺项合并按规则表顺序，不随候选顺序升版；环境换人理由追加到原失败理由，并写明被换候选缺项。新协议不代表 aiw 已部署，也不豁免审批或守卫。

交付目标由 `team/work-paths.ts` 检查请求路径与真实路径（未建目录检查最近已有祖先）：与 pick --dir 共用 HEYA_HOME 检查，拒绝 home 本身、home 外、/dev、borrow.PRIVATE/SENSITIVE 清单及自动执行位置（LaunchAgents、autostart、.local/bin、shell rc）。保留原输出文件路径，避免取父目录后漏掉敏感文件；拒绝项不生成 deliver，始终列为 unmet，交主导补做。文件末段含点即取父目录，明确尾斜线保留目录；否定含不需/无需/不用/不必/不要求/禁止；git 提交号引用不算提交动作。

预检复用 workCapability：`screenshot/browser/ios/build/git/socket/outside` 只认有效运行行的同名 capabilities（outside 指工作区外直接写入）；默认网络还要求 shell 或显式 network，`--no-net` 一律不满足。directory 要有 write，再由工作区、scratch、deliver 或 outside 满足。命令解析只把 deliver 登记为带值参数，仍是派单且完整走原有守卫；协议夹具按现行工作单协议更新，不作为已部署能力证据。回归为 `work-preflight`、`task-pick`、`task-orders`、`aiw-command`、`handsoff-guard`、`dispatch-refusal`。

高风险工作单同版批准复用（评审修正）：批准绑定任务、工作单号、版本、风险、正文内容摘要与派单工作目录真实路径，换目录出卡；换座位、超时或其他派单参数不因工作单重新问，附件照常扫描（私有座位也扫密钥）。只读评审不用批：解析出的单条派单带 `--ro`/`--text`，或点名座位在生效派单表的行是 `force_mode` ro/text、`ro_only`、`require_no_tools`，高风险工作单不出卡，也不绑定或消耗工作单批准，时间线记「只读评审，不用批」并写 `order-readonly-skip` 日志；说明文件路径或附件名里的 `--ro` 字样不算，多座位、flow、子 shell、解析不出的命令按写派单处理，隐私/附件扫描、锁定、暂停、准入（含评审须异厂商）及其他守卫仍先照常生效。只读派单后面只接一段 `| tail`（程序名须是字面的 `tail` 或 `/usr/bin/tail`，可带 aiw 自身的 `2>&1`）也算只读；带路径的其他 tail、接别的程序或命令、写文件的重定向仍按写派单出卡（上一句「管道不沿用」说的是写派单的批准复用，不是这条只读豁免）。残留边界：字面 `tail` 实际跑哪个程序取决于会话的 PATH，守卫不核验，只靠已有的形状门禁拒绝命令前的变量赋值和包装。仅整条命令就是一条顶层简单 aiw 派单时沿用，`aiwCalls.commands` 必须为 1；`;`、`&&`、管道（包括 `| tail`）、子 shell 等不沿用，按原审批路径出卡，原形状门禁拒绝的仍拒绝。绑定工作单的形状与导出内容检查不受私有座位、隐私遮罩开关影响；命中 aiw 的私有守卫规则每次仍出卡。改版、内容变化、升风险须重批，high 下调为 medium/low 仍按 high 出卡并注明「风险被下调，按原等级」，用户批准降级且复核通过后才按新等级。`src/store/task-order-approvals.ts` 懒建表保存含 cwd 的审批关联，`task_orders.riskFloor` 保存风险下限；旧记录不补推目录许可。批准消费且复核通过后才生效，最近同版审批拒绝、过期或未完成不沿用旧批准。批准到任务关闭/停止为止，状态触发器同步删除关联，重开不继承（挂起旧卡也不能恢复）；仍开放任务可跨 daemon 重启及命令审批历史清理沿用。每次仍校验导出文件、目录和派单准入，其他守卫/隐私审批不豁免。时间线明确写「沿用工作单 #N 的批准（vV）」与「沿用的是工作单正文和目录」；审批卡正文只说关键话：派给谁和目录一行、做什么（约 80 字）、不做什么（约 60 字）、风险被下调单独一行（有才写），不写工作单头、从哪下手、验收和批准沿用说明，摘要不重复「做什么」；完整四节留在导出文件与任务详情（App 的 `detail` 与卡正文同处显示，不另塞全文）。关闭 handsoff 时完全跳过工作单批准；回退旧代码前应先关闭开关。验收：`test/task-orders.test.ts`。

版本管理动作不拦（commit/add/merge/cherry-pick/pull/fetch、切分支、reset/rebase/stash/tag/revert、gh pr merge），仍拦 git apply/am/rm/mv/clean/restore 路径及 checkout 的路径恢复（带或不带 `--`）、`checkout.`、强制 checkout/switch。影子中原有 edit 统计保留，merge 恢复只记 merge；同次调用混有文件写入时仍拦。

第三步：开启时的新任务跳过开单分类和三线预选，只保存显式点名。`heya task pick [--order N] [--dir <派单工作目录绝对路径>] [--need write,image,shell,socket,screenshot] [--review]` 按唯一选择器（任务名单 → 规则 → Agent 页该栏的顺序）给第一推荐和最多两个备选；只按能力、启停、锁定、座位健康往下换，风险不再决定选谁。评审候选来自 check 栏；底线开时评审与工作单实际执行异厂商。无可用别家输出 `heya task self`。关闭或旧任务保留旧分工/守卫；新任务守卫不再依赖预选名单，整条备用链仍过准入。座位健康：pick 读 aiw 状态目录的 `breaker.json` 和 `seat-ledger.jsonl`，熔断中、本机所有任务里最近连续 ≥2 次没做成且最后一次在 30 分钟内的座位跳过到失败后 30 分钟（一次 `ok` 恢复），同一 provider 的不同座位连续失败合计 ≥3 次时整个来源跳过；结果带 `excluded`（顺序里每个被跳过座位的原因，名单里未登记的名字也在内），空结果按原因归并写座位数和前几个「标签（座位）」，非空只写计数摘要；底线开而评审缺执行记录时提示用 `--order <执行单号> --review`。image 在 codex/claude CLI 且厂商为 openai/anthropic 时未声明也视为具备；socket、screenshot 只认显式 `capabilities`。

pick 与派单闸门共用 `store/task-pick-intents.ts` 的 `dispatchNeedsReview`，显式 `payload.review` 表示评审；shell-only 调查的 `--ro` 不表示评审。生成命令前在独立懒建表 `task_pick_intents` 登记意图（增量 CREATE TABLE，旧库无记录不补猜），绑定任务、工作单号/版本、真实派单目录、精确座位、有效运行表摘要及生成 argv 摘要。每次成功生成推荐前撤销同单同目录的旧推荐；评审 pick 在检查执行记录之前就撤销，空推荐也不遗留调查豁免。写入失败不返回 commands，推荐不写入执行记录。perWork 且找到当前工作单、命令完整匹配时，只有登记为评审才查实际执行厂商；真评审不依赖当前 review 名单，缺执行记录、厂商不明或同厂商仍拒。未登记、版本/目录/座位/运行表/argv 改变、flow 或旧任务沿用旧模式与名单判断。登记不是授权，不跳过隐私、暂停、锁定或工作单内容检查；能写 heya.db 的会话仍在原信任边界外。验收见 `test/task-pick.test.ts` 的 1136 联合用例。

`order --run N --seat <实际座位> --run-id <绝对运行目录> [--review]` 登记实际运行；`order --result N pass|fail [哪条没过]` 登记最近一次非评审运行验收；评审结果显式加 `--review`。每运行一个不可覆盖的结果，重发幂等。同一执行同一条验收两次不过换到顺序里的下一个，pass/换执行/改验收契约重算。追加回原座位并附上输出；额度或运行错误也往下换。当前 aiw 未提供点名执行会话续接，见 `docs/proposals/aiw-resume-949.md`。`src/team/pick-work.ts` 纯选择与参数解析，`task-pick.ts` 绑定准入与命令，`src/store/task-order-runs.ts` 保存运行和验收，独立懒建表不改变旧库迁移。

同一工作单在当前验收契约下累计 6 次执行验收 fail 后，`pick --order N` 停止推荐执行座位和派单命令，列出各次失败的实际座位及未过验收项，并要求主导报 `heya task end ask --item`，进入「需要你」。换执行座位继续累计，执行 pass 或修改验收契约后重新计数，评审运行及未登记结果的运行不计入。

运行登记新增 `[--dir <派单工作目录绝对路径>]`，缺省用任务 `cwd`。新运行懒存 `artifactVersion`/`artifactReason`：Git HEAD、限额内非 Git 目录的 SHA-256，或「无法绑定」及原因；重发及 `--result` 不变更快照，旧记录不补。CLI 列表带完整版本，Heya 任务详情展开工作单显示短版本。任务主线程守卫在 merge/cherry-pick（含 `gh pr merge`）、push、deploy 前比对：优先最近通过评审，无则最近通过执行；merge 查来源引用，push/deploy 查当前 HEAD。无可核版本则静默，各自相对 main 合并基的 diff 都非空且 `git patch-id --stable` 相同则静默；不同只附加「评审过的不是这一版」，列短号、多出提交数、最多 5 条脱敏标题，不拦截。原审批流程不变；详见 `docs/design/tasks.md`「工作单与主导不动手」。

验收入口：`test/task-pick.test.ts`、`task-orders.test.ts`、`handsoff-guard.test.ts`、`team.test.ts`、`hook-fallback-chain.test.ts`。不新增依赖，不改 aiw，不读取真实会话数据跑测试。

跨工作区附件修正：`pick --dir` 指定已有绝对目录，显式指定时拒绝 HEYA_HOME 及其下目录（含链接别名），未传仍用 `task.cwd`。写单目录被其他开放且非自由任务占用时，pick 提示任务编号、工作树或只读建议；与守卫共用 `src/agent/dispatch-directory.ts` 判断。附件导出失败仍返回 candidates 和不带 `--attach` 的 commands，用 `attachmentError` / `note` 说明原因。导出向 Git common dir 的 `info/exclude` 幂等追加 `.heya-order-*`；工作树检查、清理最终检查及 repo-sync 也不把未跟踪导出算作改动，已跟踪修改仍保留。

`src/store/order-attachments.ts` 懒建导出记录，绑定任务、orderId、runId、规范化路径和摘要；旧表自动加可空编号列，旧记录重新导出后才能修复。守卫核对工作单/运行归属和精确导出路径，把本任务登记且内容未改的目录外附件复制进新目录；相对路径按派单工作目录解析。原命令未执行，返回 `dispatch-shape`、路径表及一次仅修附件路径的 repair，重派仍完整检查。HANDSOFF_DENY 与开单提示均提 `--dir`；提示用「内容未改」，能写 heya.db 的会话不在此保护范围内。文本须为 UTF-8、无 NUL，附件上限合计 200,000 字节。详情见设计文档「跨工作区派单」；回归覆盖 `task-pick`、`dispatch-refusal`、`handsoff-guard`、`task-worktree`、`repo-sync`，本轮验收见 `docs/verification-949-attachments.md`。

`heya handsoff on|off|status` 默认关闭，无需重启，只登记开启时新建的本机任务；跨机任务不拼 HANDSOFF_PROMPT，由执行机器自己的开关决定。`heya task order` 创建/修改/列出自己的工作单并打印 aiw 说明文件路径；高风险派单复用审批，重核版本和正文。高风险（按生效风险，含 `riskFloor` 下限）的工作单正文在验收之后、结果行之前自动加「反方审视（评审时做）」一节，中低风险不加，见 `docs/design/tasks.md`「工作单与主导不动手」。`heya task self <原因>` 声明本单自己做。无可用别家自动放开；任务详情和 `heya shadow summary` 显示原因/计数。独立附加表兼容回退。细节见 `docs/design/tasks.md`「工作单与主导不动手」。

评审修正：已知文件写入与嵌套 shell 重定向纳入 edit；未知命令每次记 unknown 后放行，判断异常记 error 后放行。AI 会话切换开关须用户批准，标记文件写入/删除始终拒绝并记 protected；开关变化有全局事件。笔记豁免收窄到记忆/计划目录和指定 Markdown 文件名；授权只取最近轮次的用户原话。可用别家问同一个选择器（change 栏有非 self 的可用项），no-other 优先。开关关闭完全跳过工作单逻辑，原派单准入和个人内容复核保留。CLI 输出编号版本路径，列表不带正文，更新删除旧导出；任务列表只带工作单摘要，详情带全文。高风险审批卡写座位和目录、做什么、不做什么，风险被下调单独一行，两端折叠行带风险；首条时间线剥内部说明。验收补充见 `docs/verification-949-review.md`。

第二轮修正：
- 版本管理动作不拦；checkout 带路径（包括无 `--` 写法）、`checkout.`、`checkout -f/--force`、`switch -f/--force/--discard-changes` 算改文件。
- `~`、`$HOME`、`$HEYA_HOME` 展开后检查保护路径，删除父目录和 mv 源路径也检查。任务内包装的 `heya handsoff on|off` 仍标 protected；CLI 尽力核验祖先进程身份。
- hook 问不到 daemon 时，只有 handsoff 判断的文件修改放行并尽力写全局 error 日志；protected 仍拒绝，原审批、个人内容和锁定门禁不放宽。开关关闭或任务未参加时 protected 只写全局日志，不写任务页事件。
- 子代理改文件与主导同等处理，老板授权、self、无别家等放开条件相同，不依赖 `agent_id` 是否存在。
- pick、运行登记与 handsoff 共用有效派单名录和同一个挑人顺序，包含 aiw 表独有座位。附件由 daemon 导出到工作目录 `.heya-order-*.md`（工作单豁免）；只接受不超过 200,000 字节的 UTF-8 普通文本文件（无 NUL），同名已有文件须内容一致，不覆盖符号链接或不同内容。
- `--result` 只找最近一次非评审运行；`--result N pass|fail [哪条没过] --review` 只记最近一次评审，互不覆盖。

## Heya 派单总开关

Mac 设置 → 通用 → 派单，iPhone 设置 → 派单，提供「主导不动手」「隐私遮罩」两项及中英文说明。只控制当前连接电脑，显示「这台电脑」和服务端 machine；shadow 为接口只读状态。两端直接发送配对设备签名请求，不交给主聊天代执行。接口见 docs/app-api.md 的 GET/POST /api/settings/switches；拒绝任务 token、hook 消息、未配对、未激活和撤销设备。成功写入递增 settings_rev，实际变化逐项记全局 switch-on/off 事件；隐私遮罩事件仅供全局审计，不混入主导不动手的任务提示和计数；无变化不重复记事件。Mac 随 settings 帧重读，两端每次进入重读，等待或失败时禁用开关、失败显示重试。CLI 的开关授权见下段，跨机设置转发未实现。

验收：test/app-switches.test.ts（内存调用真实 HTTP/hook handler，不监听端口）、apps/desktop/switches_test.go、apps/desktop/internal/heyaapi/switches_test.go、apps/ios/Tests/SettingsSwitchesTests.swift。

开关授权：主聊天和任务的 `heya handsoff on|off`、`heya privacy-mask on|off` 统一经守卫批准，不依赖当前开关状态。主聊天用真实入站 provenance 认老板，任务用 origin/originalText；当前最新原话点名开关及目标方向才授权，泛同意词（含「按建议做」）须对应本会话上一条助手回报中明确提出的同一开关和方向。后一句或同条消息内否定撤销授权，排队新消息使旧许可失效，不复用已结束轮次。审批卡按两种开关分别命名；「交给 Heya」原样一次性转交仍可放行。`src/agent/switch-control.ts` 管 daemon 内存许可（会话、开关及目标、轮次绑定，120 秒有效），CLI 经 `switch` hook 消费后由 daemon 修改并记「用户批准」事件、刷新设置版本。无 token 时仍检查活动 AI 祖先进程；`src/agent/switch-paths.ts` 只核对已识别写入、删除、移动、建链接及 Write/Edit/补丁的目标：标记文件和 handsoff-sessions 子树拒绝，祖先目录仅删除、移动、改名时拒绝（含 `~`、`$HOME`、`$HEYA_HOME` 写法）。读、列目录、普通 heya 命令及 HEYA_HOME 下其他文件不受路径保护影响；不扫描正文或本地脚本，未知脚本沿用 unknown 放行并记事件。包装的开关切换命令仍拒绝；离线拒绝记本地日志。设置唯一清单写明「AI 要你批准才代拨」。隐私遮罩审计不进入 handsoff 计数。见 `test/switch-approval.test.ts`、`test/switch-review.test.ts`、`test/handsoff-hook-cli.test.ts`。

- 任务的派单名单：开任务时按 `--allow` 或当时的派单顺序定下，存在 `agent_tasks.allow`；主会话可用 `heya task allow <编号> <角色=座位,…>` 改正在跑的任务的名单（`src/agent/hook-server.ts` 的 `task` 动作 `allow`，解析复用 `parseAllow`），守卫每次派单都读这一列。
- 派单守卫还拦「往未关闭任务的目录里派会改文件的单」（`hook-server.ts` 的 `busyDir`，目录解析在 `dispatch-scan.ts` 的 `dispatchWorkdirs`）；开单时标了 `--ro` / `--worktree` 的任务不算。

## 自动驾驶评审回执

每次 Bash 只派一单评审。前台评审由 daemon 在同一工具调用的 PostToolUse 读取 aiw 输出定位的运行元数据，把账本字段、开始时间和任务说明摘要快照绑定到派单。后台评审在 PostToolUse 持久登记待捕获，daemon 重启时及每 30 秒检查，最多等到准入后 3 小时。只为唯一匹配且账本通过校验的运行保存快照。登记和验收从 daemon 库读取快照。找不到可信快照时返回 `review-unverified`。见 [自动驾驶设计](../design/autopilot.md)。


## 合入主线

任务在工作树里完成提交和评审后，单独运行 `heya merge`。可指定分支或工作树，并用 `--from <任务号>` 指定回报对象。老板批准的合入卡是唯一许可来源。CLI 在推中转分支前向本机 daemon 取一次性许可。任务会话使用对应的守卫批准，符合身份检查的独立交互终端由 daemon 当场发卡。拒绝、超时或 daemon 不可达均停止。卡上显示仓库、分支、提交号、patch-id、发起任务（如可识别）和工作树目录，评审版本提醒也适用于此入口。跨机排队前由编排机回查发起机 daemon 的许可。此流程防误用，能够读取或修改同一用户本机 daemon 数据、代码或凭据的程序超出防护范围。队列服务快进推送前会验证变基后的 patch-id。补丁变化或变基冲突时停止并回报，发起任务同步主线后重新提交审批。`heya merge status` 和 `heya merge --local` 免审批，后者只推校验用的中转分支。服务故障的应急步骤见 [合入主线](../deploy.md#合入主线)。

提交入口凭主导会话的审批许可判断。无会话令牌时须从独立的交互终端提交，当前目录不能在链接工作树或任务目录内，父进程链也不能有 Claude、Codex 或 aiw。现有执行座位和代理环境标记同样适用。守卫检查伪终端包装和命令文本里的提交调用，任务会话可单独运行 `heya merge`，或用 `cd <目录> && heya merge` 提交审批。合入命令可带字面的 `PATH` 与 `HEYA_HOME` 前缀，守卫在出卡前核对可执行文件。这些检查用于防止误用，无法约束蓄意规避。

许可在提交期间记录持有者进程号和锁定时刻，编排机确认排队后消耗。持有者退出后可重新审批。提交失败并归还许可时，从归还时刻起可重试 60 秒，最迟到原批准时刻后 20 分钟。中转分支推送或提交状态无法确认时，发起机在 `$HEYA_HOME/merge-submissions/` 保留仓库标识、提交号和中转分支。人读版 `heya merge status` 同时显示这些记录和核对后的清理命令。

### 查看执行过程

工作单运行记录通过已登记的 aiw 目录绑定执行方会话。读取 Claude 转录或 Codex rollout 时沿用历史记录的解析规则，输出先脱敏，只保留发言和命令。会话缺失时显示任务说明摘要、进程结果和诊断计数。旧记录及远端记录允许缺少会话和运行时间。
