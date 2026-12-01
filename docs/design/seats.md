# heya 设计：座位、模型与额度

按领域从 `docs/design.md` 拆出（2026-11-04），内容原样搬来；章节索引在 `docs/design.md`。

## 分工与暂停统一（2026-11-10，，服务端第一段）

 第四步：下文旧隐私默认值仅在 `privacy-mask` 关闭时适用。开启后自接来源默认 trusted，现有 `heya ai trust <来源> on|off` 仍写同一偏好；只有一个自接来源不分级。多个来源的私密任务按该偏好绕开不给的来源，锁定同时保留厂商边界；密钥先遮住，不作为分级理由。免费提供来源在首次同意第三方说明后才能送出。公司目录 `privacy.localOnly` 按模型 endpoint 判本地，不能按整个来源推断。完整边界及未实现的二进制附件提取见 `tasks.md`「送出前隐私处理」。

合同是 `docs/proposals/division.md`；本段只改 TypeScript，Mac/iOS 分工、AI、设备页留下一段。下文旧座位开关关于 aiw 真相、不能暂停聊天、文件写失败回滚的描述由本节替代。

- `src/team/`：`policy.ts` 管建表、迁移、策略/规则/暂停；`pick.ts` 是纯选择器和 GUARDS；`admission.ts` 是所有入口的准入；`roster.ts` 从座位、账号、aiw provider、状态与额度拼快照；`classify.ts` 复用 `core/review.ts` 的便宜模型边界；`context.ts` 将快照绑定 Store；`service.ts` 管变更和 aiw 派生写；`config.ts` 在迁移后屏蔽历史 disabled 输入。
- heya.db 新增 `team_policy` 单行、`team_rules`（`revision`、唯一 `(kind,lane)`、排序 `position`）、`pauses`、`source_prefs`，任务新增 `pick` JSON。Store 用原有建表/加列方式初始化；首次迁移必须读到配置指定的旧 aiw 表，否则报错、下次重试，不把空暂停名单标成成功。业务迁移 `migrateTeam` 在一个事务内检查 `migrated`，重复跑不改结果、不改已有任务、聊天模型或档位。
- 历史：已被  取代，见 agent-catalog.md 第 5 节：迁移把当前 `seat_roles` 顺序原样放进 fallback，管理权按 `ownership.ts` 的 `planned` 各角色记录。只从账号 disabled、aiw disabled 和 `.off` 导入暂停；没在派单顺序里不等于暂停。`planSeats` 保留停用账号的模型身份。底线默认关着，fallback 原顺序选第一个可用项；删除 fallback 后才自动评分（ 已删除这条自动评分）。旧角色接口仍能编辑 fallback，推荐管理权仍保留。
- `startTask` 改成 Promise：先分类，最多等 5 秒，随后重读策略与暂停、选好 allow 和理由，再建任务。分类来自 `app.suggest.model`（和起标题同一条 core 路径）；没有、超时、失败或结果不在候选种类内均为 null，理由「没判出是什么活，用默认分工」。晚到结果不写任务。分类用不上时不等：没有一条规则落在没点名的分工上（没写规则、那一格点了名、互相交活关着、锁定任务），kind 改不了名单，任务先按 null 建好，后台再分类；判出来且任务的 allow 和 pick 都没变，只把 kind 和理由补进 pick（供「为什么这样派」和习惯建议用），名单不动。匹配规则的使用次数和任务创建同事务提交。有规则用得上分类时所有开单入口等待这一步，已有任务不重算名单。
- 隐私按现有 scanText（含配置规则）、用户 `privateWork:true` 和附件判断；扫描失败或材料未知按含隐私。打开隐私底线后，含隐私任务的分类来源也须受信任，否则跳过分类；来源未知不能视为可信，暂停来源不调用。分类前脱敏。锁定任务不分类，不走便宜模型起标题。派活、聊天、换人、重开拿不到完整上下文时按含隐私检查。
- `pickTeam` 的 `writeSeat` 补充骨架缺少的上下文；账号隐私（`privateWork`）自 起不再参与挑人。另一家按模型名字判断 maker，未知 null；锁定任务仍按已有配置 maker 判断许可（两个概念不能互换）。检查名额只能选与写代码一方不同且已知的厂商，多写作方时逐家检查；找不到写「找不到另一家能检查的 AI」。第一期只保证开单的检查名额，不保证检查完成。
- 来源 ID 是 `account:<账号名>` 或 `tool:<aiw provider/适配器>`，不加 config.sources。计费为 free/subscription/credits/metered，无法证实为 null（未核实）。 删掉自动挑选后，free-only 不再过滤 heya 的挑人；生成的运行表 `fallback` 全空、钩子又只收点名的 `aiw <座位>`，`free_only` 已经没有实际派活路径（手写表也从不由这个开关写入），来源的「只用免费 / 可以用积分」开关、`source_prefs.creditsMode` 和两端的设置一起删除（2026-11-17）。旧迁徙来的 `account.freeOnly` 仍参与账号身份摘要并写进运行表，但不再由这个开关改变。额度只在能唯一对应来源时挂上去，未知不填 0。单订阅无派单组件时也生成可展示的账号模型身份。
- 暂停真相只有 pauses；来源暂停取并集覆盖它的全部模型，来源未恢复时不能切子模型开关。开单、hook 派活（含老板单全局放行支路）、`/seat` / App 用作聊天、换人、重开均调 `admitAi`；下一批消息只查暂停，使用注册配置时保存的座位—来源映射和实时 pauses，不重建 roster、不读 seatStatus/账本；已在跑的一轮不打断。admitAi 删除未参与判断的 use 参数，其他准入仍保守检查。旧状态 API 同时返回 disabled 和 paused 状态，任务卡有 pausedAis。
- 朋友版生成的 aiw 表由 writeAiwSeatTable 整表派生 disabled/roles；老板手写的 config.aiwConfig 只原子局部编辑 disabled，roles（按 agent 种类定的顺序）和其余键、布局不动。写失败只记脱敏日志，暂停准入仍生效，下次启动重写。历史 accounts.disabled 在迁移后不再参与 readConfig。手写表的 `free_only` 逐字保留，heya 的「只用免费 / 可以用积分」开关已删除（不影响任何派活路径）；**不改 `expects_credits`**：已对照 aiw 代码核实该字段要求回报数字积分，不是许可使用积分（骨架 §4 的转述不符）。不改 aiw 仓库。
- 新 HTTP 接口见 `docs/app-api.md`「分工与 AI」；与 accounts 一样签名、本机限定并登记路由。规则写入必须 expectedRevision；旧版本 409 返回最新规则。策略写入比较 expectedUpdatedAt；改设置沿用座位通知机制。账号增删仍按现有空闲重启；暂停立即生效。

## 座位：主会话、任务和派单用同一张表（草并实现第 1–4 步，待老板审和部署）

- 用户可为主会话和任务选择模型，并可配置各任务可用的派单座位。
- 老板已定（2026-10-25）：本地模型按需开，切过去才加载、切走就卸载；座位表由 heya 单独配一份，名字和 aiw 对齐，不读 aiw 的 `seats.local.json`；免费座位可以当任务主导。
- 叫法：座位是一个固定的干活位置，一个工具（Claude Code、Codex，或经 aiw 接的免费模型）配上模型、思考档位和读写权限。座位名不变，上面的模型可以换（见「座位模型」，换模型只改显示名）；同一个模型也能占几个座位（`codex` / `codex-sol` 同一工具不同模型，aiw 的 `claude` / `claude-write` 同一模型不同权限）。所以不叫「模型」。名字沿用 aiw 的 seat。解释写在人设「派单用哪个座位」开头和 Heya Mac 座位页标题下；iOS 没改。
- 改掉的旧决定：`/model` 只在 Claude 家族内换、跨家族不做（「分身模式」第三期和 codex 对齐 B3 两处）。换成下面的 `/seat`。轻量模式的 `aiw_review` / `aiw_text`（决定 30、43）不动：分身模式下主会话用 Bash 直接调 `aiw`，不经 `config.tools`。

### 座位表

- 配置新增顶层 `seats`，一个座位一行，名字只允许小写字母、数字和 `-`：
  - `adapter`：`claude`（Claude Code）、`codex`（Codex CLI）或 `aiw`（只能被派单，heya 不为它开会话）。
  - `label`：给人看的名字，如「Opus 5.5」。
  - `model`、`effort`：启动时传的模型和档位，可省略，省略时用工具自己的默认。
  - `endpoint`（仅 `claude`）：模型服务不在 Anthropic 时填，见「本地模型」。
  - `contextWindow`：上下文窗口，换会话的阈值按它算，覆盖 `agent.rotate.windowTokens`；没填时沿用 `windowTokens`。
  - `private`：能不能收私密内容（记忆、私聊）。`claude`、`codex`（老板自己的付费订阅和中转站）、本地模型为 true；第三方免费座位一律 false。配置校验：`cost` 为 free 且 `private` 为 true 时，必须带 `endpoint`（跑在老板自己的机器上），否则报错。
  - `cost`：`free` 或 `paid`，只用于显示。
  - `maker`（2026-11-09，可省略）：谁在提供这个模型，如 `deepseek`、`openai`、`anthropic`、`qwen`（小写字母、数字、`-`）。只给锁定任务用：锁定单只用锁内厂商的座位，没写 `maker` 的座位一律算锁外。见 `docs/design/tasks.md`「锁定任务」。
- 能当主会话 = `adapter` 是 `claude` 或 `codex`，并且 `private` 为 true。能当任务主导 = `adapter` 是 `claude` 或 `codex`，`private` 不要求（老板决定 3）。`aiw` 座位只能被派单。
- `agent.seat` 取代 `agent.kind` / `agent.model` / `agent.effort`，指主会话的默认座位。没配 `seats` 时照旧读这三项，旧配置不用改。
- `agent_sessions` 新增 `seat` 列，记这一行会话坐的座位；`model`、`effort` 仍只存老板用命令改过的值。新会话沿用上一行的 `seat`。
- 起草时的座位表（模型名照 aiw 座位表和现在的部署清单，部署前逐个核对）：`claude-opus`、`claude-sonnet`（claude）；`codex`、`codex-sol`（codex，gpt-6.1-sol）；`local-qwen`（claude，example-mac-b ollama）；`workbuddy`、`workbuddy-cn`、`qoder`、`opencode`、`doubao`、`qianwen`（aiw，免费）。

### 主会话换座位

- 命令：`/seat` 不带参数时列出能当主会话的座位和当前座位；`/seat <名>` 换座位。`/model`、`/effort` 保留，只在当前座位内换；当前座位带 `endpoint` 时 `/model` 拒绝，回「这个座位的模型在配置里改」。Discord 斜杠命令从 6 个（含 `/tasks`）变 7 个，加 `/seat [name]`。
- 同一座位内换模型或档位：照旧用 `pendingAction=restart`，原会话重启，上下文保留。
- 换到另一个座位：一律按 `/new` 的流程走，旧会话先写交接摘要，再用新座位开新会话，带上这份摘要。会话行记下目标座位，等这一轮、待批审批和待答提问都结束才换，和 `/new` 一样。不用 `--resume` 跨后端续会话：Anthropic 的思考块带签名，换到别的后端或换回来能不能续，待核实，开新会话最稳。
- 记忆只注入能收私密内容的座位：`sessionContext`（`src/agent/persona.ts:77`）在主会话的座位 `private` 为 false 时不给 `memory`。按上面的规则主会话不会落到这种座位，这一条是兜底。
- 进度、状态（`/status`、`GET /api/status`）多显示一行座位名。

### 本地模型

- `local-qwen` 用 `claude` 适配，主会话仍是 Claude Code，钩子、审批、提问、进度都照旧。`endpoint` 写 `{ "sshHost": "example-mac-b", "remotePort": 11434, "localPort": 11435 }`，heya 生成会话设置时在 `env` 里加 `ANTHROPIC_BASE_URL=http://127.0.0.1:11435` 和一个占位的 `ANTHROPIC_AUTH_TOKEN`（ollama 不校验，值不是密钥），模型名走 `--model`。
- 本地会话的主模型、三档默认模型、小模型和子代理都指向本地，并关掉非必要的后台请求；Claude Code 还有没有别的外发路径，待核实。
- 依据：example-mac-b 的 ollama 0.34.4 有 `/v1/messages`（GET 返回 405，不存在的路径返回 404，2026-10-25 实测），只监听 `127.0.0.1:11434`；heya 生成的会话设置已经会带 `env`（`src/agent/session.ts:51`、`:127`）。
- 连接：切到这个座位时，heya 在 example-mac-a 起一个 `ssh -N -L 11435:127.0.0.1:11434 example-mac-b`，子进程归 daemon 管，切走或 daemon 退出就关。ollama 不对局域网开放，不改 example-mac-b 上 ollama 的配置。
- 按需开（老板决定 1）：开新会话前，经隧道发一次只加载、不生成的请求（`/api/generate`，只带 `model` 和 `keep_alive`），确认模型已加载；连不上、加载失败或超过 5 分钟（试跑时首次加载约 3 分钟），就不换，留在原座位，告诉老板原因。换走、旧会话结束后发 `keep_alive: 0` 卸载，再关隧道。仍有未结束的主会话或任务使用旧座位时不卸载，但进程已经关掉的任务（休眠、起不来放弃）不算在用：任务关进程时，座位上没有别的会话在跑就卸载，下一条消息开新会话时再加载（用户提出：资源吃紧，一切占资源的都要顾及占用率）；已经卸载过的，daemon 这次运行里不再重复卸载；prepare 不卸载其他本地座位，目标准备失败时原座位保持不动。
- 按电脑区分：每台电脑的 heya 只登记自己能用的本地模型，选单名字写明模型在哪台。模型就在本机的，`endpoint` 只写 `{ "localPort": 11434 }`（ollama 自己的端口），不开隧道，连不上就报「本机的本地模型没在运行」；在别的电脑上的照旧写三项、走隧道。走隧道或用本机账号的座位只在本机跑：不会被自动挪到别的电脑，别的电脑上的任务也换不过去（`boundHere`，`src/agent/remote-task.ts`）。
- 影响：本地模型开着时，aiw 往 example-mac-b 派写单会被拒（rc 75，见 personal-memory `tools/example-mac-b.md`），派单方要能接受这个结果。
- 待核实（用户批准后在 example-mac-b 做一次 ≤10 分钟的单任务试跑）：Claude Code 经 ollama 的工具调用、多轮、子代理是不是都正常；转录里的用量字段能不能用来算上下文；Claude Code 带的系统提示加 heya 人设、工具有多少 token，128K 里还剩多少。以前的记录里这个 qwen36 新会话不派单、续会话照抄旧命令，所以它更适合闲聊、私密内容和额度用完时兜底。

### 任务自选座位

- `heya task start --seat <名> [--allow write=<座位>,review=<座位>,draft=<座位>|none] …`。`--seat` 必须能当任务主导；`--kind` 保留为旧写法，照旧逻辑起会话，任务行的 seat 为空；`--seat` 和 `--kind` 不能同时给。没写 `--seat`、`--kind`、`--model` 时由 Main chat 的座位主导，只写了 `--effort` 的用这个档位（2026-10-31，见「任务看得出换了模型、只想不写」）。`--allow` 只写了部分角色时，没写的角色取当时派单顺序里的第一个座位。`--model`、`--effort` 在所选座位内覆盖。
- `--allow` 写进任务记录（`agent_tasks` 加一列 JSON）。没写时用主会话当时的派单顺序（见下一节）。
- 一个角色可以放行多个座位，用 `+` 连起来，例如 `--allow write=codex+qoder+workbuddy`；任务记录里原样存这串，守卫按 `+` 拆开放行，任务指令里显示成「写代码 codex、qoder、workbuddy」。给 one shot 用：同一份规格派给所有能写代码的座位并行做，再挑一版（老板决定，2026-10-30）。App 的 `POST /api/tasks` 仍是一个角色一个座位。
- 任务的第一条指令末尾，由 heya 附上「这一单可以派给：写代码 codex；评审 qoder；起草不用。点名座位，用 `aiw <座位> …`」。
- 硬限制：守卫拦下直接写出的名单外座位、角色写法和目标不明的 `xargs aiw`；用变量当程序名等动态写法拦不住，这是兜底，主要靠人设。只在配了座位表时启用，命中后直接拒绝，不发审批：
  - 点名写法 `aiw <座位> …`，座位不在名单里，拒绝，回「这一单不能派给 X，能用的是 …」；
  - 角色写法 `aiw write|review|draft|panel …` 一律拒绝，因为 aiw 按它自己的 `seats.local.json` 选座位，heya 控制不了。待核实：aiw 有没有按环境变量限定可用座位的开关，有的话改用它，不再拒绝角色写法。
- 免费座位当任务主导时不注入记忆（任务会话本来就没有）；人设里「任务说明要带齐背景」后补一句：主导座位是免费座位时，说明里不写私人内容。
- 部署前开的任务没有 allow，按主会话的派单顺序放行。
- 同一目录不并行写：派单守卫在名单检查后再看目标目录。会改文件的派单（座位在写代码的派单顺序或本任务的写代码名单里，且没带 `--ro`、`--text`、`--worktree`），工作目录和某个未关闭任务（running/idle）的目录重合（相同或互相包含），就拒绝，理由点名那个任务，结果记 `dispatch-busy`。共享的默认任务目录不算；任务往自己目录派不拦。起因：主会话往第 50 单正在写的 tiktok-print-live 派了 codex，两边互相覆盖、半成品被误提交；人设里「同一个目录不要同时派两个会改文件的任务」没守住。
- 改正在跑的任务的名单：`heya task allow <编号> write=<座位>[+<座位>…],review=<座位>|none,draft=…`，只有主会话能用，任务改不了自己的名单。只改写到的角色，其余照旧；任务须是 running 或 idle；名单写进 `agent_tasks.allow`，守卫下一次派单就按新名单放行，heya 再以「heya 补充」把新名单转告任务。起因：任务开的时候座位全被停用，名单存成全「不用」；座位重新打开后，这个任务仍派不了单。
- 老板停用的座位仍放不进任何任务的名单（`seat-disabled`）：aiw 自己按 `seats.<名>.disabled` 拒绝点名派单，heya 放行也派不出去。全局停用时还要让个别任务用某个座位：先不做；要「当天都不派、个别任务派」用派单总开关加 `heya task allow`（见「派单总开关」），要「当天只用某个座位」把它排到派单顺序第一、不停用别的。

### 主会话的派单顺序

- 历史：已被  取代，见 agent-catalog.md 第 5 节：配置新增 `seatRoles: { write: [...]: [...], draft: [...] }`，列的是 `seats` 里的名字，顺序就是先用谁。App 改的顺序存在 `heya.db` 的新表 `seat_roles`，覆盖配置的默认值。
- 人设（`src/agent/persona.ts`）按这份顺序生成一段「派单用哪个座位」，主会话启动时写进 `CLAUDE.md` / `AGENTS.md`。顺序改了以后，守卫立即按新名单拦；人设下次启动才更新。若顺序在当前主会话启动后改过，下一批非交接消息会在第一条请求的 `content` 开头附一行 `[heya 设置]` 告知当前顺序（通知行、空行、原正文）。进入 `sending` 前，在同一事务里确认仍有待告知顺序、请求仍为 `queued`，写正文并按会话记录已附通知；发送失败重排队时沿用正文，不重复附加，结果不确定时也保留正文和标记。发送和 UserPromptSubmit 比对都用这份正文；再改顺序会对下一批新请求重新附一次，任务会话不附。
- 主会话也受同一条守卫限制：只能点名表里列出的座位。「摘要不交给 aiw」那条兜底规则不变。

### App

- `GET /api/seats`：形状以 `docs/app-api.md`「座位」为准（比这里多 `effort`、`local`、`main.label`）。不包含本地模型是否已加载，那要连 example-mac-b；App 打开选择面板时另调 `GET /api/seats/local-status`，服务端缓存 60 秒。
- 换主会话照旧发命令：`POST /api/messages` 正文 `/seat <名>`、`/model …`、`/effort …`。
- `PUT /api/seats/roles`：整份替换派单顺序，名字必须在 `seats` 里，免费座位不能出现在要处理私密内容的角色里（目前没有这种角色，留着校验位）。
- `POST /api/tasks`：老板直接开任务，字段同 `heya task start`。现在任务只能由主会话派，这是给老板的新入口，校验复用 `src/agent/tasks.ts:80` 的 `TaskStart`；任务的回报照旧进主会话。
- 界面按效果图四屏：聊天页标题下的座位和档位，点开是弹层；设置里的「模型与座位」；某一类座位的顺序和开关；任务页的「新任务」。

### 以后再接的座位（第 5 步，2026-10-25 核实，不在本期）

- workbuddy：aiw 的 workbuddy 座位走 WorkBuddy App 的桥接，不经命令行。本机另装的 `codebuddy` 2.161.1（`@tencent-ai/codebuddy-code`）是 Claude Code 的同类：有 `--settings`、`--setting-sources`、`--plugin-dir`、`-r/--resume`、`--session-id`；钩子事件名和负载格式与 Claude Code 一致（实测 SessionStart、UserPromptSubmit、Stop 触发，Stop 负载有 `session_id`、`transcript_path`、`last_assistant_message`）。命令行没登录（报「Authentication required」），PreToolUse 能不能拦下工具没测到；登录要老板在官方渠道自己做。另外 `-y` 下「HIGH/CRITICAL 仍会询问」，会弹 herdr 认不出的确认框，待核实。
- qoder：aiw 的 qoder 座位调的是 Qoder.app 里打包的 agent SDK 工作进程（混淆过的 `qoder-worker-runtime.obf.mjs`），没有交互终端，heya 开不了会话。只能被派单。
- 接进来也只能当任务主导，`private` 为 false，不能当主会话。

### 分步

1. 座位表和主会话换座位（服务端）：`seats`、`agent.seat`、`agent_sessions.seat`、`/seat`、换座位走交接、按座位注入记忆和算阈值。验收：离线测试覆盖同座位重启、跨座位交接、非私密座位不注入记忆、旧配置照旧能跑。
2. 本地模型：隧道、加载和卸载、失败留在原座位。验收：离线测试用假的 ssh 和假的 ollama；用户批准后在 example-mac-b 试跑一次。
3. 任务自选座位和派单限制：`--seat`、`--allow`、拒绝类守卫规则、派单顺序进人设。验收：守卫的离线测试覆盖点名、角色写法、名单外座位。
4. App：四个接口和四屏界面。
5. 更多座位接成会话，等核实以后另开一节。

### 一处更正（2026-10-25 已处理）

- 「长期记忆」一节原来说分身会话经 `~/.claude/CLAUDE.md` 已加载 personal-memory 的 `rules/core.md`，和用户配置隔离不符，已改正；personal-memory `architecture.md` 同步改了。按主会话的建议定为不接进 heya：core.md 是给终端主会话写的（aiw 派单、机器负载等），heya 有自己的人设。

### 部署前要做（2026-10-25，代码已在 feat/seats 分支，未部署）

- 部署清单 `deploy/config.example-mac-a.json` 已加 `seats`、`agent.seat`、`seatRoles`，并去掉 `agent.kind`（配了 seats 就不能再写）。起草如下，模型名部署前逐个核对：
  - `claude-opus`：claude，`claude-opus-5-5`，low（沿用 example-mac-a 用户设置里原来的 opus / low），private，paid；`claude-sonnet`：claude，`claude-sonnet-5-5`，medium，private，paid。
  - `codex`：codex，`gpt-6.1-sol`，medium，private，paid；`codex-sol`：codex，`gpt-6.1-sol`，low，private，paid。
  - `local-qwen`：claude，`qwen36-heretic-heya`，`contextWindow` 131072，`endpoint` `{ sshHost: "example-mac-b", remotePort: 11434, localPort: 11435 }`，private，free（带 endpoint 的免费座位可以 private）。
  - `workbuddy`、`workbuddy-cn`、`qoder`、`opencode`、`doubao`、`qianwen`：aiw，free，不 private。
  - `agent.seat`：`claude-opus`。`seatRoles`：write `["codex"]`，review `["codex-sol","qoder"]`，draft `["workbuddy","opencode","qoder"]`（照 aiw 现在的角色顺序）。
- 部署后主会话只能点名座位派单，`aiw write/review/draft` 的写法会被拒，人设里会写明。
- 试跑（2026-10-25，用户批准，example-mac-b 上一次单任务）：原来的 `qwen36-heretic-omp-64k` 用 GGUF 自带的 Jinja 模板，Claude Code 的请求里有不在开头的 system 消息，ollama 报 500「System message must be at the beginning」。用同一份模型文件另建 `qwen36-heretic-heya`，换成 ollama 的 `RENDERER qwen3.5` / `PARSER qwen3.5`（官方 qwen3.6 的写法），参数照官方加 `num_ctx 131072`、`num_predict 16384`，原模型不动。新模型下 Bash、读写文件、子代理三步都对，只用了这一个模型；Claude Code 系统提示约 15K token；转录用量里 `input_tokens` 加 `cache_read_input_tokens` 才是上下文（heya 已经是三项相加）。首次加载约 3 分钟。
- 部署前已核实：example-mac-a 在没有 ssh-agent 的干净环境里能 `ssh -o BatchMode=yes example-mac-b`（`~/.ssh/config` 指定 `IdentityFile`）。

## 额度（heya）

- 起因：用户要在一个地方看 Claude Code 和 Codex 的用量。原来只在各自终端里看得到（Claude Code 状态栏的 ccstatusline、Codex 底栏经 `aiw tui` 跑的 `quota checker`），不开那个 CLI 就看不到，也没法一起看。
- 放在 Heya Mac 的 Seats 页顶部「Usage」一节。看额度就是为了决定派给谁，和座位放在一起。iOS 不做：确定过「Heya 只做 Mac，没明说做 iOS 就不改、不测」；iOS 首页的「额度」行另放在 `feat/quota-ios` 分支，没测、没合。额度跟着账号走，不属于某个座位（几个 codex 座位和 pi、omp 都走 sample-provider），所以单独一行，不分到每张座位卡片上。终端里原有的显示不动；托盘、Discord 不放；先不做「快用完」提醒，等数据确认一直新鲜再说。
- 显示：Claude、Codex 都只显示每周（heya，；sample-provider 的 5 小时窗口常年接近 0，aiw 底栏也默认只显示 7 天）。每个窗口显示已用百分比和重置时间。
- 数据：daemon 只读另两个工具已有的缓存，不碰凭据。Claude 读 ccstatusline 的 `~/.cache/ccstatusline/usage.json`（没有抓取时间，取文件修改时间）；Codex 读 sample-dispatch-config `quota checker` 的 `~/.cache/aiw/<quota-cache>.json`（`fetched_at`），后面挂几个上游账号就取每周用得最多的那个。超过 12 小时的缓存不显示；超过 30 分钟的照常显示，Mac 在重置时间后面标「as of 15:08」（2026-11-07，，：Anthropic 限流 ccstatusline 一小时，原来 30 分钟就藏掉 Claude 那行，老板以为坏了）；重置时间已过的窗口记 0%、不带重置时间。
- Claude 的第二个来源（2026-11-08）：ccstatusline 去查 Anthropic 的用量接口，常被限流一小时，一整天都拿不到新数。Claude Code 每次拿到 API 回复后，会把本周用量放进状态栏输入的 `rate_limits`，不用另外发请求。所以 heya 自己的 Claude 会话（只限本机）挂了状态栏 `bin/heya-statusline`：它什么都不显示，只把 `seven_day` 写进 `$HEYA_HOME/claude-rate-limits.json`，数变了或文件满一分钟才写。daemon 两份都读，取新的那份；这份够新时就不再跑 ccstatusline 去查。
- 刷新：缓存只在老板开着对应 CLI 时才更新，heya 自己起的会话不加载用户设置，也不跑老板的状态栏（只跑上面的 `heya-statusline`，它不写 ccstatusline 的缓存）。所以 App 来读座位状态时，缓存超过 3 分钟就跑配置里那个工具自己的命令（ccstatusline 从 stdin 读到 `{}`，过期就自己去抓；`quota checker` 不带参数时过期会自己在后台刷新），每个来源一分钟最多起一次，30 秒杀掉，输出丢弃，环境同工具（只有 `PATH`、`HOME`、`LANG`、`HEYA_HOME`）。Key 由这两个工具自己从钥匙串或 Codex 配置读，heya 不经手。在 example-mac-a 实测两条命令都能把缓存刷新；`quota checker` 要 Python 3.11+，系统自带的 `/usr/bin/python3` 是 3.9 跑不了，配置写 `/opt/homebrew/bin/python3`。
- 配置 `app.quota.claude` / `app.quota.codex`：`file`（缓存绝对路径）、可选 `refresh`（argv，首项绝对路径）；没配的来源不显示。接口见 `docs/app-api.md`「座位状态」的 `quota`。
- 只看得到 example-mac-a 这台的账号；example-mac-b 是不是同一套账号没核实。
- 设置 → AI → 用量（2026-11-21  第⑤步，需求屏 9）：另一个地方看全的额度和余额，不取代上面座位处只写每周的规矩（ 仍管座位和 Agent 页）。按号一张卡：Claude 订阅给 5 小时、每周和分模型的每周窗口，ChatGPT 每个号给 5 小时和每周（从 heya 自己跑的 Codex 会话记录里读，带套餐名），每行写读取时间，读不到的窗口不写、不按套餐估；按量付费的供应商另列「余额」，由 Heya 的供应商模块读取，查不了余额或读取失败分别写原因。只在打开这一段时读一次，不轮询；第一次打开时余额还在读，5 秒后再读，同一次打开最多补 2 次，之后写「余额还没读到」并给「重试」。接口见 `docs/app-api.md`「用量：`GET /app/usage`」。

## 座位开关（2026-10-28 heya  起草并实现，seat-toggle 分支，待老板审）

- 起因：老板有时要自己用某个座位的账号（如 codex），想先停掉、用完再开；停用的座位不再被派单，开回来照旧。是老板自己的设置，不要审批，但要记日志。
- 改掉的旧决定：「座位：主会话、任务和派单用同一张表」里「不读 aiw 的 `seats.local.json`」。座位表（有哪些座位、名字、label）仍由 heya 单独配；只多读写一个键 `seats.<名>.disabled`，因为 aiw 已经按它跳过停用座位，一处开关两边都生效，不另存一份会对不上的状态。**待用户确认。**
- 存哪：aiw 的本地覆盖文件，heya 配置新增顶层 `aiwConfig`（绝对路径，要求同时配了 `seats`）；example-mac-a 上是 `~/.config/aiw/seats.local.json`，它是指向 `~/code/ai/sample-dispatch-config/config/seats.local.json` 的软链。没配 `aiwConfig` 时开关不可用，也不读任何东西。
- 写法（`src/seats/aiw.ts`）：停用写 `"disabled": true`，启用删掉这个键（回到公开配置的默认）；只改这一个键，文件其余内容和排版原样保留，改完 `JSON.parse` 对比一遍，对不上（如有重复的键）就不改、报错让老板手改；不按解析结果整份重写，那会把超出 JS 精度的数字改掉。跟着软链写到目标文件，同目录临时文件加 rename，保留原权限。只能开关 heya 座位表里有、且这个文件 `seats` 里已经列着的座位：新加一条没有 `kind` 的座位会让 aiw 整个配置校验失败。并发写没有加锁，后写的覆盖先写的（老板一个人点，够用）。
- 入口：终端 `heya seat list [--json] | off <座位> | on <座位>`，heya 的会话里（带 `HEYA_AGENT_TOKEN`）也能开关（2026-11-11  取代原先「只能 list」：，暂停能撤回、不卡）；heya 首页座位卡片长按，或 iOS 的「座位」页（2026-10-31，见「Heya iOS 座位页」），经 `PUT /api/seats/disabled`（`docs/app-api.md`）。每次开关记一行 `logs/seats.log`。
- 停用后的效果：
  - aiw：选座位、顶替链跳过（aiw 原有行为）。本机开着派单转发时，aiw 原来在本机检查停用之前就转发出去，执行端只看它自己的配置；所以在 aiw 另开分支 `forward-skip-disabled`：点名的停用座位不转发，rc=2。角色写法照旧转发、由执行端选座位（heya 本来就拒绝角色写法）。
  - heya 守卫：`aiw <停用座位> …` 直接拒绝，回「X 已被老板停用，这一单不能派给它，能用的是：…」；每次检查现读文件，开关立即生效。
  - 任务：`--seat`、`--allow` 选停用座位报 `seat-disabled`；`--allow` 没写的角色取派单顺序里第一个在用的座位。已经开出的任务的名单不改，但守卫照样拦。
  - 人设：「派单用哪个座位」去掉停用座位，另列一行「已停用：…不要派」；新会话启动时生效。正在跑的主会话下一批消息前附一行「[heya 设置] 老板改了座位开关：…已停用、不要派：…」（机制同派单顺序的通知，`seat_switch` 表记时间和已告知的会话）。
  - `/api/seats/status` 每个座位多 `disabled`、`switchable`；heya 显示「已停用」加停用图标，不只靠颜色。
- 主会话 `/seat` 和「用作聊天」也拒绝暂停模型；暂停不中断正在跑的一轮，但不再接下一轮。见本文件「分工与暂停统一」。

## 座位选模型（确定，heya）

用户追加：所有座位都要能选模型。现在免费派单座位在各自行右侧选，Claude/Codex 与本地座位在 Models 选。`seats.<名>.models` 是已核实的模型白名单（id/label）；`GET /api/seats.models.seats` 按座位给清单，优先于旧 adapter 清单。只有一个兼容模型也显示菜单并说明限制；无档位能力的模型发空 effort，不虚构档位。免费座位名称保留供应商前缀。

派单座位可配 `modelSyncCommand`（JSON stdin：name/model/allowed），确认实际执行端同步后才存数据库；同座位保存串行。WorkBuddy 要同时调整 aiw 的 models 首项，其他免费候选保留为兜底；执行端收费保护不改。`scripts/sync-seat-model.py` 先更新远端、再本机，冲突拒绝，本机失败时按旧值比较回滚远端；网络结果不确定时回同步未确认，重试幂等。当前 aiw-example-user 不传模型选择，所以部署清单为六个免费远端座位配置同步命令。小浣熊走本机入口，不转发。

本地座位只列经过 Claude 协议/模板验证的模型；当前只有 qwen36-heretic-heya。只看 Ollama 已安装清单不足以证明其他模板能用，不自动加载模型。

- 起因：；方案经确认。
- 在哪选：Heya Mac 座位页新的「Models」一节，每个 Claude Code、Codex 座位一个「模型 · 档位」菜单，先选模型，再从这个模型支持的档位里选。换模型时档位能保留就保留，否则用模型自己的默认档位。
- 列哪些模型：Codex 用它自己的 `codex debug models`（Codex 的 /model 选择也读这份），取 `visibility` 为 list、按 `priority` 排前 4 个，每天取一次，低优先级跑；`~/.codex/models_cache.json` 会过期（实测停在 10-15，没有 gpt-6.1-sol），不用。Claude Code 没有列模型的命令，但它的简称 opus、sonnet、fable、haiku 指向各系列最新版：每天挨个问一次（`claude -p --model <简称> --output-format stream-json`，读到第一行 init 里的 `model` 就停；请求地址指到本机关着的端口，停之前也问不到模型、不花额度；不读设置文件、低优先级；哪天没问到，之前问到的较新型号照样留着），和 heya 自己写的一份（`src/seats/models.ts`，Opus 5.5、Sonnet 5.5、Fable 5.2、Haiku 5.5）按系列取较新的，名字从型号来（claude-fable-5-2 是 Fable 5.2）。2026-11-10：Claude Code 座位停在某系列旧版本的（带日期的型号如 claude-opus-4-20250514、带 [1m] 的不算，那是特意写定的），自动换到这个系列最新版，档位不变、名字跟着换，存进名录的账号模型和 `agent_choice` 的 `default:` 行（ 后不再写 `seat_models`）、记 `logs/seats.log`（`by: newest`）；daemon 启动时按 heya 自己那份跟一次，App 读到 Claude Code 说出更新的时再跟一次。所以没法固定在旧版本；新系列（四个以外）仍要改代码；费用表 `src/agent/pricing.ts` 不猜价，新型号不算钱，要手动补。参照：vibe-kanban 的「每个 agent 几个命名配置，各自写定模型和强度」。
- 历史：已被  取代，见 agent-catalog.md 第 5 节。原文「存哪、管什么」：`heya.db` 的 `seat_models` 表，daemon 启动时盖到配置的座位表上，所以主会话新会话、任务开工、App 显示读到的都是它；正在跑的会话不变。aiw 本地配置里列着的座位（example-mac-a 上是 `codex`、`codex-sol`）同时写 `seats.<名>.model/effort`，派单也跟着变；heya 的 `claude-opus`、`claude-sonnet` 在 aiw 里叫 `claude`、`claude-write`，不同名，不写。
- 档位：加 `ultra`。Codex 现在的主力模型支持到 max、ultra（`codex debug models`，2026-10-30），原来「codex 没有 max、给 xhigh」的降级去掉，原样传；Claude Code 最高 max，给 ultra 时用 max。
- 显示：主会话、任务详情输入框下只读写「模型名 · 档位」，如 Opus 5.5 · high。
- 开新任务时单选模型（2026-11-10）：Heya Mac 新任务页座位 chip 旁加 `Model` chip，列所选座位（Default 时是主会话座位）那个工具的模型和档位（同座位页菜单的清单），选了只给这一单：`POST /api/tasks` 带 `model`、`effort`，Default 时同时写明主会话座位（只写 model 不写 seat 的不会落到主会话座位）；座位自己的模型不改。每个能主导的座位都列：座位配置的 `models[]` 可写每个模型的 `efforts`、`defaultEffort`（DeepSeek 主导：V4 Pro、V4.1 Flash，low/high/max，按 DeepSeek `/models` 报的），座位页和开任务照它校验，重启恢复时清单外的档位丢掉；带 `modelSyncCommand` 的座位不许写档位（同步只传模型）；本地座位列它自己的模型、不列档位；锁着照样能选（锁跟着座位的厂商，同一座位换模型不换厂商， 改成一个开关以后）；不带档位的模型只在座位本身没档位时列（接口没法说「不要档位」，会沿用座位的档位，codex-sol 评审）。选的和座位自己的一样时不带。和座位一起记在 `~/.config/heya/seat`（第二到四行：对哪个座位、模型、档位），座位换了或清单里没了这个模型就回到座位自己的。
- 座位名跟着模型走：选了清单里的模型后，`label` 带「 · 」的保留前面一段、后面换成模型名（「Codex 只读 · GPT-6-Astra」，`short` 不变）；不带的整个换成模型名，`short` 取模型名第一个词（claude-opus 选 Sonnet 后叫「Sonnet 5.5」「Sonnet」）。模型名记在名录的账号模型清单里（ 前是 `seat_models.label`），重启后照样。座位的内部名字（`claude-opus`）不改，派单、`--seat` 仍用它。
- 不管：heya 的 `claude-opus`、`claude-sonnet` 和 aiw 的 `claude`、`claude-write` 不同名，改 Claude 座位的模型不影响派过去的单。

## Heya Mac 座位页

- 起因：「经常关闭座位，经常指定要用哪个座位，比如关闭某几个座位，开个新任务」；「有时候要不走座位；有时候要关闭指定座位」。所以要三样东西：派单总开关、逐个座位的开关、开新任务时指定这一单派给谁。
- 已有的（2026-10-29 核对代码）：逐个座位开关的服务端「座位开关」一节已经做完（`PUT /api/seats/disabled`，`src/seats/aiw.ts` 读写 aiw 的 `seats.local.json`），但线上 `~/.heya/config.json` 还没配 `aiwConfig`，开关现在不能用；`GET /api/seats/status` 已经返回 `dispatch`（读 aiw `state/dispatch.json`）和每个座位的 `disabled`、`switchable`；`POST /api/tasks` 已经支持 `allow`（每类活派给哪个座位，或 null 表示不派）。Mac App 现在只用到了 `seat`（Agent 菜单）。
- 效果图：`seats-page.png`、`seats-new-task.png`（原型 `apps/desktop/zz_seats_proto_test.go`，不提交）。

### 派单总开关（「不走座位」）

- 新接口 `PUT /api/dispatch`，正文 `{"off":true,"for":"midnight"|"2h"|"forever"}` 或 `{"off":false}`，不需要审批，记一行 `logs/seats.log`。daemon 直接写 aiw 的 `state/dispatch.json`（目录取已有的 `app.aiwState`），格式照 aiw `dispatch.py:93`：`{"off":true,"until":<秒或 null>,"since":<秒>,"host":<主机名>}`，同目录临时文件加 rename；开回来就删掉这个文件。没配 `aiwState` 时返回 503 `{"error":"aiw-state"}`。不调用 `aiw off` 命令：daemon 已经在读这个文件，写也放在同一处，测试不用起外部进程。
- 效果：和老板在终端打 `aiw off` 一样。本机终端会话的 aiw 钩子每条消息都会注入「[派单已关闭]」，主会话自己做（`route.py:41`）；这个开关只管这台 Mac 的会话，example-mac-b 上的会话不受影响。heya 自己的主会话和任务不经 aiw 的钩子，改由 heya 自己读这个文件，见下一条。
- heya 跟着总开关走（确定，heya）：场景是「当天关掉所有会话的派单，由指定的座位自己干；干到一半，某个会话又要派给某个座位」。daemon 每次要用时现读 `dispatch.json`，判断照 aiw `dispatch.py` 的 `is_off`（读不了、不是小文件、到期都算开着，`src/seats/dispatch.ts` 的 `readDispatch`），所以终端 `aiw off` 和 Heya 开关都算。
  - 新任务：关着时 `--allow` 没写的角色一律「不用」（`startTask` 的 `dispatchOff`），App 的 Dispatch 选 Default 也是一样；写了的角色照放行。正在跑的任务名单不动，中途要让某个任务派单，主会话用 `heya task allow`，不受总开关限制。
  - 用户亲开或发过话的普通任务（2026-11-13  修订 /）：已登记且未停用的座位可直接点名派单，不受初始 allow 或默认角色顺序限制，不再为名单外请求批准。`taskOwnerDispatch` 合并本机真实用户来源和跨机持久化的 `task_owner_dispatch`；锁定、暂停、隐私和其他操作审批不变。初始派单行仅为默认，核心文案不允许私人层覆盖。

  - 主会话：守卫不拦，用户点名派单时照做（同 aiw 的提示「用户点名派单时照做」）。开关变了以后，下一批非交接消息前附一行 `[heya 设置]`：关了说「自己做，不要主动派单；用户点名派给某个座位时照做；新开的任务默认不派单，要派就用 --allow / heya task allow」，带到期时间；开回来说「照派单顺序点名座位」。每个主会话按 `dispatch_notice` 表记已告知的状态（`on` 或 `off:<到期>`），新会话当作「开着」，所以开着时不附，关着时第一条附一次。
  - 仍是这台 Mac 的开关：example-mac-b 上的会话不受影响。
- 界面：座位页顶部「Send work to seats」开关，关着时写到期时间；关的时候选「Until midnight / 2 hours / Until I turn it on」。

### 逐个座位开关（「关闭指定座位」）

- 部署：线上配置加 `aiwConfig: ~/.config/aiw/seats.local.json`（部署清单里已经有）。也就是确认「座位开关」一节里那条「待用户确认」：开关写进 aiw 的本地配置，两边一起生效。
- 转发：本机派单默认转发到 example-mac-b，执行端按它自己的配置选座位，所以按角色的派单（如 `aiw write`）原本照样可能选到 example-mac-a 关掉的座位。现在 aiw 转发前把本机停用的座位合进环境变量 `AIW_SKIP_SEATS`，sample-dispatch-config 的 `aiw_remote.py` 写进 job 的 `skip`，执行器校验后设回 `AIW_SKIP_SEATS`，example-mac-b 的 aiw 把它们当停用：点名拒绝，选角色和顶替都跳过。点名派单停用的座位在本机就拒绝，不转发（rc=2）。对应 aiw 3f8ed86（PR）、sample-dispatch-config 8018d3d。
- 界面：座位页按 Paid / Free 分组，每行是首字母头像、名字、在派单顺序里的位置（如「Review 2nd」）、状态（Idle / Working · N / Error 503 · 2h ago / Off），右边一个开关。只列 `switchable` 的座位。Opus、Sonnet、本地 Qwen 是主会话座位，不在 aiw 里，不列，页脚写一句去 Main chat 换。关掉的座位整行变淡，前面加停用图标，不只靠颜色区分。
- 左栏在 Main chat 下面加一行「Seats」，第二行写现状（如「Dispatch off until 00:00 · 2 seats off」）。

### 开新任务时指定座位

- New task 输入框下在 Agent 后面加一个「Dispatch」按钮：Default（照派单顺序，跳过关掉的座位）、None（三类活都不派，任务自己做），或者分别给 Write / Review / Draft 指定一个座位，或者选 None；点某一类就在同一个弹层里换成座位列表，关掉的座位变灰、不能选。按钮上的字写选了什么（如「Dispatch · Write Codex, no draft」）。
  - 派单总开关关着时（确定，heya）：Default 等于不派，按钮写「Dispatch · Default (off)」，菜单里 Default 的说明写「dispatch is off」；只给某一类指定座位时，其余留 Default 的类发 null，和服务端「没写的角色一律不用」一致（之前 App 会把它们填成派单顺序里的座位，等于关着也放行）。
- 发 `POST /api/tasks` 的 `allow`：Default 不带 `allow`；None 是三类都为 null；分别指定的就照选的写。服务端不用改。

### 分步

1. 服务端：`PUT /api/dispatch` 和测试，`docs/app-api.md` 写清接口；线上配置加 `aiwConfig`。
2. App：座位页、左栏入口、New task 的 Dispatch 菜单；heyaapi 加 `SeatStatus`、`SetSeatDisabled`、`SetDispatch`。验收：离线测试覆盖开关请求、菜单选什么就发什么 `allow`、关掉的座位不能选。
3. aiw 转发带上本机停用座位：已上线（aiw 3f8ed86、sample-dispatch-config 8018d3d），example-mac-b 两个仓库已同步，执行器已重启。

## Heya iOS 座位页与新任务默认派单（2026-10-31 用户要求，heya）

- 起因：在 iPhone 上开新任务，派单总开关关着（首页的座位都写「暂停派单」），「它能派给谁」却默认填着 Codex、Codex 只读、WorkBuddy，开出来的任务照样能派。原话：「这里可以按照配置去走，都关了就默认为都关闭，然后需要一个关闭座位的页面，归拢配置页」。
- 原因：iOS 新任务页把三类默认值填成派单顺序的第一个，不看座位开关和派单总开关，而且三类总是都发给服务端；服务端对写明的角色照放行（见「派单总开关」），所以关着也放行了。Mac 的 Dispatch 菜单选 Default 时不带 `allow`，没有这个问题。服务端不用改。
- 新任务「它能派给谁」：
  - 默认值同服务端 `defaultTaskAllow`：每类取派单顺序里第一个没停用的座位；派单总开关关着时三类都「不用」（`SeatsModel.defaultSeat`）。打开新任务时先读一次座位状态。
  - 只发老板动过的类（`TaskSeatAllow.picked`）：没动过的类不写进 `allow`，由 heya 开任务那一刻按 Mac 上的设置定；一类都没动就不带 `allow`。所以手机读状态失败或开着页面时设置变了，结果仍跟着设置走。选「不用」发 null。
  - 选项只列 aiw 列着的座位（有开关的）和这一类派单顺序里的座位，去掉停用的；还没读到状态时同 Mac，列除 Claude Code 以外的座位。主导座位也去掉停用的（服务端会报 `seat-disabled`），默认取 Main chat 的座位。
  - 分组下面一行写现状：「派单关着，默认都不用；要派就在这里点名座位。」/「默认按派单顺序，跳过停用的座位。」/ 没读到时「没读到派单开关；没改的按 Mac 上的设置来。」
- 座位页（`SeatsView`，设置里原「模型与座位」改名「座位」，归拢座位相关的设置）：
  - 页头一句座位的解释，同 Mac 座位页。
  - 「派单」：「派单给座位」开关（`PUT /api/dispatch`）。关之前问关多久：到今晚 12 点 / 2 小时 / 直到我再打开；关着时多一行「关多久」可以改，页脚写到什么时候、关着意味着什么。
  - 「座位开关」：只列 aiw 列着的座位，每行首字母、名字、状态（同首页的写法）和在派单顺序里的位置（「写代码第 1」），右边开关（`PUT /api/seats/disabled`）。停用的整行变淡、加停用图标和「已停用」。页脚写停用的效果，并点名没有开关的座位（Opus、Sonnet、本地 Qwen），Main chat 用哪个在下面换。
  - 「Main chat」座位和档位、「派单顺序」三类，沿用原来的页；顺序页里停用的座位标「已停用」，页脚说停用的会跳过。
  - 入口：设置的「座位」一行（第二行写现状，如「派单关着 · 1 个座位停用」），首页座位表标题右边「设置 ›」。首页长按开关照旧。开关都在设置里，首页只留这个入口：同意保留。
- 不做：iOS 上给座位选模型（Mac 座位页有；同意先不做，在 Mac 上换）、额度；首页不另写派单开关的现状（每个座位已写「暂停派单」）。

## 会话里看得到派单（heya  起草，dispatch-view 分支，待老板审）

- 起因：。 回报「已派给 codex 在分支 daemon-sql 上做」后任务就停了，Heya 里只剩这段文字，看不出 codex 还在不在做、做了多久、做完没有；座位页只给每个座位一个「干活中」计数，不知道是哪个会话派的。
- 数据来源（example-mac-a 核实）：aiw 每派一单写 `inflight/<pid>.json`，带 `session`（派单方的 `CLAUDE_CODE_SESSION_ID`，没有时 `CODEX_THREAD_ID`，`aiw/env_compat.py` 的 `session_id()`）、`seat`/`actual`、`workdir`、`ro`、`timeout`、`started`、`pid`、`host`；做完往 `seat-ledger.jsonl` 追加一行，同样带 `session`，另有 `kind`、`secs`、`ts`、`repo`（转发到另一台 Mac 时 `workdir` 为 null）。heya 的主会话和任务会话的 ID 在 `agent_sessions.sessionId`（`logical` 为 `main` 或 `task:<N>`）；老板手开的会话 ID 就是 `~/.heya/owner-sessions/<session_id>` 的目录名。核实时 8 个在途单里 4 个对上了任务（ 两单、、/），其余是老板终端会话或已死进程的残留。
- 不改 aiw（共享仓库），只读这两处，和「Heya 首页」读座位状态同一套规则：只认本机 `host`、pid 还活着才算在途；不读说明文件、`run_dir`、出错原文。 起，App 的座位状态接口另读本机进程表和干活那边的会话记录末尾，只为给在跑的单出最近 5 步短句；仍不改 aiw，也不读说明文件和出错原文。
- 接口：`GET /api/seats/status` 加 `dispatches` 数组和 `dispatchToday`（每个会话今天结束的单数和失败数，见 `docs/app-api.md`）（同一次读取，不另开接口，Mac 已按 15 秒刷新它）。每项：`{ "owner": {"kind":"main"} | {"kind":"task","task":47} | {"kind":"session","session":"<GET /api/sessions 的 id>"}, "seat", "repo", "ro", "state": "running"|"done"|"error", "startedAt", "timeout"（秒，仅 running）, "endedAt"（仅结束的）, "error"（短标签，同座位状态的 `errorLabel`）}`。`repo` 取 `workdir` 最后一段，没有时取账本 `repo` 最后一段，经 `redact`。对不上任何会话的单不列（座位卡片的计数照旧算它们）。结束的单只列 6 小时内的，每个会话最多 5 条，按时间倒序；`interrupted`、`skipped_breaker`、`locked` 不列。没配 `app.aiwState` 时为空数组；没配 `seats` 时也照样给。
- Mac App（iOS 不在本期）：
  - 「派单情况是对应的会话自己看自己的」，样子照老板终端里 aiw 的状态栏（`aiw-board` 的 `statusline`）。任务详情、主会话、Mac 会话详情的输入框下方各一行，只显示这个会话自己派的单：「● 派单中 2 单：codex 12:03/40:00 · codex-sol 1:20/20:00 │ 刚完成 workbuddy ✓ qoder ✗（3 分钟前） │ 今日 5 单 ✗1」；没有在做的写「○ 派单空闲 │ 今日 0 单」。时长是「分:秒」，「刚完成」是 10 分钟内结束的最后 4 单，「今日」来自接口的 `dispatchToday`。任务已停（idle）时这行照样显示，这正是起因里的情况。（初版是每单一行的列表，已撤掉。）
  - 底栏只展示「主会话：<当前会话主导> │ 允许派单／禁止派单」（改成「座位：<主导>」，见「对老板的概念」），替代上面的活动和今日单数。主会话取 main seat，任务取自己的 seat（旧任务回退 kind），Sessions取 agent；开关取现有 dispatch.off，未取得时明确未知。2026-11-23  细节普查：这一行改写「由 <主导> 回答 · 允许派单」，不再写「座位」，主导未知时只写开关，朋友版不显示。侧栏在途计数保留。
  - 侧栏的任务行、会话行：有在做的单时在行尾加「派单 N」小字（ink2，不用颜色块），没有就不显示。
- 主会话（AI）这一侧不在本期：任务会话的派单要不要注入给主会话，见 报告里的待决事项。
- 测试（离线）：服务端在 `test/` 里照座位状态的测试写法，用临时 aiw 状态目录、假 `alive`、临时 `heya.db`：按 `session` 对到主会话、任务（含已轮换的旧会话行）、Sessions；别的 host、死 pid、6 小时外、中性结果不列；`redact` 后假密钥不出现在 `repo`；没配 aiwState 为空。Mac 端照 `seats_test.go` 写 heyaapi 解析和派单行文字的测试。

## 座位优先级与会话入口（2026-10-30）

用户要求调整优先级，并让座位与 Main chat 互通。Mac Seats 页提供写代码、评审、起草各自的有序列表，可上移、下移、移除和添加已接入 aiw 的座位；第一项优先，停用项跳过，空列表表示不用。沿用 PUT /api/seats/roles，成功后采用服务端返回的顺序，不改派单总开关，不追改已创建任务的 allow；失败显示错误并保留服务端顺序。

有 canMain 能力的座位在模型行提供“用作 Main chat”，发送既有 /seat 命令并打开聊天查看交接结果，不提前标成切换成功。有 canLead 能力的座位可用“新建任务”预选为任务主导；两种用途不互斥，主会话座位不会从列表消失。真正的 aiw 派单仍只列 switchable 座位（Codex 已同时支持两边）；Claude 的主会话名与 aiw 名不同，不伪造可派单能力。本地座位可接主会话和任务主导，但没有 aiw 接入时不能加入派单顺序。免费文本座位没有会话适配/私密上下文授权，仍只能被派单，页面明确说明。

验收：离线 UI 测试操作排序/增删并核对默认派单；请求失败不改顺序；签名 API 合同与空列表编码；Main chat 入口发送正确命令、任务入口预选正确座位，文本座位没有主会话入口。低优先级、单并行执行相关测试，安装版再看页面。

## 一件活交给谁只有一处（2026-11-17）

- 以 Agent 页的分工为准。解析顺序：任务自己写明的名单（`task.allow` 该栏）→ 命中的派单规则（`team_rules`，种类 + 栏）→ Agent 页该栏的 primary → backups（`agent_choice` 的 `lane:change|check|research`）。那一栏是「主 Agent 自己做」或没有可用项时，回「没有可用的别家座位，按 heya task self 自己做」。
- 同一处分叉给 `heya task pick`、评审候选和 `handsoff` 的「有没有别家可交」；开始任务时写进 `allow` 的也是这一栏的整份顺序，所以 pick 能按顺序往下换、守卫也放行同一个顺序。往下换只在座位不可用或同一条验收两次不过；追加仍回同一执行。
- 删掉 `team_policy.preference`（省钱/均衡/效果）、`src/team/pick.ts` 的权重和自动评分、`heya team prefer`、`POST /app/team/preference`、Mac/iPhone 的三个按钮和「现在不起作用」提示；`planSeats` 不再按模型强度排，`task_order_runs.strength` 和 `STRENGTHS` 一并删除（旧库打开时幂等删列）。
- 代价：不再自动给低风险的活挑便宜座位；想省钱就把便宜的 Agent 排进那一栏，或写一条派单规则。

## 账号（2026-11-07 heya  阶段 1，）

方案见 `docs/proposals/friend-multi-ai.md`。账号管「以谁的身份跑」，座位管「怎么干活」；没写 `accounts` 的配置（老板这台）一切照旧。

来源归类：
- 没写 `account` 的 Claude Code / Codex 座位跑的就是这台自己的登录。账号表里有且只有一个对应账号时（`claude`；或没有自己 `home` 的 `chatgpt`），分工名单把它列在这个账号来源下（`src/config/accounts.ts` 的 `seatAccount`），计费按订阅；本地模型（`endpoint`）、`cost: free`、别家模型（借 Claude Code 跑的 Qwen）不算，仍在 `tool:<provider>`。只改归类：不写配置、不换登录，会话照旧续。账号来源的暂停、「可以碰隐私」从此管到这些座位。删掉这个账号不拦，座位回到 `tool:<provider>` 下。
- 某个账号第一次接进这种座位时迁一次（`migrateOwnSources`，`metadata.team_own_sources` 记做过的账号名；没有 `accounts` 或没接进座位的那次启动不记）。原则是迁移前后停着的座位一个不多一个不少、隐私许可只收紧不放宽（codex-sol 评审）：账号来源上原有的暂停删掉，原先点名这个账号的座位改成各自暂停（没人点名时它本来就没停任何座位）；原工具来源暂停着的，并过来的座位各自暂停；「可以碰隐私」按来源存、没法逐座位保留，所以只有并过来的座位原来的工具来源都勾了（有座位点名账号时账号自己也勾了）才保留，否则账号来源变成没勾。
- 额度：工具来源和账号来源同时存在时（工具下只剩本地模型），工具读到的额度记在接了本机登录座位的那个账号来源上（`Source.own`）；别的登录的账号不认。
- 已知边界：删掉这个账号后座位回到工具来源，账号上的暂停不再管它们；没注册名单时的 `currentPausedSeats` 兜底分支仍按旧办法推来源（daemon 正常路径先注册，不走这里）。
- 历史：已被  取代，见 agent-catalog.md 第 5 节：用 API 密钥账号的座位，模型不是它那个工具本家的（经 Claude Code 跑 DeepSeek），启动时钉成只有这一个模型可选（`pinKeyModels`，等同写了 `models`），不给 Claude / Codex 的模型单和思考强度；之前在这种座位上选过的别家模型（`seat_models`）启动时不再套用，回到配置里的模型。密钥上跑的就是本家模型（中转站）时照旧给模型单。

- 配置 `accounts.<名字>`：`claude`（这台 Claude Code 自己的登录，一台最多一个，）、`chatgpt`（不写 `home` 就是这台 Codex 自己的登录（heya 带着 `CODEX_HOME` 就是那个目录，否则 `~/.codex`）；写了就是那个目录里一份自己的登录，会话起时带 `CODEX_HOME`；几个账号的目录按真实路径不能相同，也不能一个套在另一个或这台 `~/.codex` 里面，这样会话记录在哪个目录下就是哪个账号的，换了账号的座位不续旧会话、新开并交接）、`api`（中转站或国产模型，`agent` 写给 Claude Code 还是 Codex，`baseUrl`、`apiKeyCommand`、`smallModel` 同原来的 `agent.api`）。都可带 `disabled: true`。
- 座位写 `account: <名字>`，账号种类要对得上座位（Claude 座位配 `claude` 或给 Claude Code 的 `api`，Codex 座位配 `chatgpt` 或给 Codex 的 `api`）；aiw 座位、本地模型座位不能写（aiw 按账号目录跑是 aiw 仓库另一单）。没座位表时主会话写 `agent.account`。原来的 `agent.api` 不再认（：还没人用，不做兼容），`heya init` 直接写成一个账号 `main`。
- 停用的账号：用它的座位当停用座位处理（不接新任务、不进派单顺序）；主会话用的账号不能停用。用了中转站账号的座位只能跑在 herdr-core，也不算老板的 Claude 账号（不挂登录失效红条、不走  备用）。
- `heya account`：`add <名字> chatgpt` 在 `~/.heya/accounts/<名字>/codex`（0700）建登录目录，`login`/`logout` 用这个目录跑 `codex login`/`codex logout`；`add <名字> api … --key-stdin` 密钥写进 `~/.heya/agent-api-key-<12 位随机>`（0600），配置只记读它的命令，输出里不出现；`use <座位> <名字>|none` 改座位的账号；`rename <名字> <叫法>` 改叫法（一行、最多 40 字，不用重启；不写叫法时按种类叫，重名的往后编号：ChatGPT 订阅、ChatGPT 订阅 2…，）；`remove` 有座位或主会话在用时拒绝，删掉时只删 heya 自己建的登录目录和密钥文件。每次改动先整份校验，过了才写进 `config.json`（写到旁边再改名），守护进程下次启动生效。
- Heya 设置页 Accounts 分页：账号卡片、座位列在卡里，加 ChatGPT（浏览器登录，登完才加）、Claude（一台一个）、中转站或国产模型（先用首次引导的检查试连接）；停用、删除、重新登录先确认；接口见 `docs/app-api.md`「AI 账号」。重新登录用账号自己的登录目录（没写 `home` 就是这台 Codex 自己的登录（heya 带着 `CODEX_HOME` 就是那个目录，否则 `~/.codex`））；登录进行中不能删它，守护进程等登录完才自己重启，停下时登录随之结束、没加成的不留目录。
- 还没做：aiw 按账号目录（aiw 仓库另一单，）、按账号冷却和切换（阶段 5）；`heya history` 读旧会话只看 `~/.codex/sessions`，读不到另开目录的账号的旧会话。

## 自动排座位和派单组件（2026-11-07 heya  阶段 1.5、2，，///）

方案见 `docs/proposals/friend-multi-ai.md` 第 1、2 节。朋友的 Mac 只有账号、没写 `seats`；有了两个以上座位、装好派单组件后，座位和派单顺序由账号算出来。写了 `seats` 的配置一律不动，即使跑在引擎里、派单组件已装好，也不写 runtime 表或包装命令，不改会话的 AIW_CONFIG、AIW_STATE、PATH 等环境。是否接管只认自动排座位时留下的内存标记（`Config.plannedSeats`，不从 config.json 读取），手写配置继续用自己的 `aiwConfig` 和 PATH 上的 aiw。

- 算法（`src/seats/plan.ts` 的 `planSeats`，同样的账号永远算出同样的结果，只在内存里，不写 `config.json`）：每个账号一个座位（停用账号也保留身份，暂停从 pauses 读取），名字就是账号名；Claude 订阅再加一个小模型座位 `<账号>-small`（Haiku），中转站写了 `smallModel` 也加一个。主会话坐主账号的座位，原来 `agent.model`、`agent.effort` 搬到这个座位上。派单顺序不再按模型打分：写代码只排大模型；评审先排另一家（中转站背后是谁说不清，不算另一家），不排主会话自己；起草先排小模型。同级时主账号在前，再按账号加入的先后。
- 历史：原来的擅长表（`STRENGTHS`，/）给每个模型系列写 1–3 分，`planSeats` 按分数排、`heya task pick` 按风险和「省钱/均衡/效果」选档。 把挑人收成一处、以 Agent 页的分工为准，分数和偏好一起删除。代价：不再自动给低风险的活挑便宜座位；想省钱就把便宜的 Agent 排进那一栏，或写一条派单规则。
- 只算出一个座位时什么都不变：不出派单入口、不下载。
- 派单组件（`src/seats/runtime.ts`）：Heya 引擎带精简的 aiw（`scripts/engine.ts` 钉提交，约 0.5 MB），Python 不带，等账号算得出两个座位、朋友在设置页点了才从下载站（`https://relay.example.com/dl/heya/runtime/`，`HEYA_RUNTIME_URL` 可改）下载固定版本（python-build-standalone 3.11.13，17 MB，解开 53 MB），核对 SHA-256，解到 `~/.heya/runtime/python-3.11.13`，用引擎里的 aiw 试跑过才写 `~/.heya/runtime/dispatch.json`。下载、校验、试跑哪一步不对都不留东西，只有派单用不了，可以重试。不碰电脑上原有的 Python。只认 Heya 引擎（有 `engine.json`）里的 aiw：老板这台 heya 旁边的 aiw 仓库不算。
- 装好之后（`readConfig` 每次看）：座位按上面的算法排出，`aiwConfig` 指 `~/.heya/runtime/aiw-seats.json`，`app.aiwState` 指 `~/.heya/runtime/aiw-state`。守护进程每次启动重写这份 aiw 座位表（原 `src/seats/aiw-table.ts`，现为 `src/agents/aiw-table.ts`：每个座位是 aiw 自己的 `claude-write` 或 `codex` 定义，换上座位的叫法、模型和账号；aiw 自带的座位都停用；朋友关掉的座位保持关着）和 `~/.heya/runtime/bin/aiw`（带上 Python、状态目录、座位表、不写字节码，再跑引擎里的 aiw）；座位名和 aiw 自带座位同名时 aiw 会把两份合并，所以没有模型时写空串，不沿用 aiw 那个座位的模型。朋友关掉的座位记在旁边的 `aiw-seats.json.off`（只有表里 heya 写的完整座位的「关」算朋友关的，aiw 自带座位只写 `{disabled: true}`，不算），账号停用、座位暂时不在表里，再启用时仍是关的。主会话的补充说明里写明派单用 `~/.heya/runtime/bin/aiw` 的完整路径（登录 shell 可能重设 `PATH`），会话环境也带这几项、`PATH` 前面加 `~/.heya/runtime/bin`。装好时开着的主会话在下一条消息前重开（带上派单环境和新人设）。小模型座位的名字被别的账号占了时不加，账号自己的座位优先。
- 历史：已被  取代，见 agent-catalog.md 第 5 节：管理权（2026-11-07，；方案第 5 节，`src/seats/ownership.ts`）：按角色记。朋友在座位页改了某个角色的派单顺序，这个角色归朋友，记下当时的推荐顺序；其余角色跟推荐走，新账号的座位直接进去。之后推荐顺序变了（加删账号）、又和朋友的不同，Heya 在那个角色上出「有新的分工建议：A → B」，点「用建议的顺序」才改，改回和推荐一样就交回推荐。「恢复推荐分工」先列出会改哪几类再确认。存法：`seat_roles` 那一行照旧存三份顺序，朋友的 Mac 多一个 `planned`（归朋友的角色 → 当时的推荐顺序）；没有 `planned` 的行（老板这台）整份照用，和以前一样。朋友的 Mac 启动时总存一份（第一次存时不算改动），跟推荐走的角色也写进去，推荐变了（加删账号）开着的主会话就会收到新顺序。每次启动把已经不在的座位从朋友的顺序里拿掉，拿空了或拿完正好等于推荐的交回推荐。座位模型本来就按座位存（`seat_models`），启动时先套上朋友选的模型和顺序再写 aiw 座位表，重启不会改回推荐。
- 还没做：aiw 按账号跑要等  合入后换钉的 aiw 提交；中转站账号不记模型，非主账号的中转站座位没有模型；下载站上的 Python 包要和 Heya 新版一起放上去。


## 小浣熊模型目录

老板明确要求自己和朋友均可选全部模型，标注倍率，与小浣熊相同。免费来源不再钉住单个 DeepSeek；官方 model_catalog 的 visible 模型和 default_model 推荐模型集进入现有模型菜单，显示有效倍率或限免说明。用户主动选积分模型可以消耗小浣熊积分，不自动替换模型。默认新初始化使用 SenseNova Flash，原有选择保留；来源凭据仍只在本机读取。目录失败保留模型名称但写倍率待同步。

## 小浣熊账号池能当任务主导

2026-11-16 确定：小浣熊要能当任务主导，不只是派单。做法是让 Claude Code 直接接本机小浣熊账号池的闸门（CPA，默认 `http://127.0.0.1:8329`，实测 `POST /v1/messages` 带 tools 能回 `tool_use`），不用 `src/free` 的桥，桥、向导和免费模型白名单都不动。入口是 `heya account add <名字> xhz-pool`（写法在 `src/setup/xhz-pool.ts`，写账号和名录卡片在 `src/setup/account.ts`）：`baseUrl` 只认 127.0.0.1 上的 http 地址（默认 8329，不带路径和参数），`apiKeyCommand` 只认 `['/bin/cat', <example-user_DSH_HOME 或 ~/.example-user-dsh>/cpa/client-key]` 这一种——账号池自己写的钥匙文件，运行时由 Claude Code 的 apiKeyHelper 现读，heya 不看内容、不进 config、不进日志；`smallModel` 用限免的 `sn-sensenova-6-8-flash`；名录卡片挂在 claude-code 下，`cost: credits`、`private: false`，模型来自官方目录、maker 写 `xhz`（厂商名「小浣熊」由 heya 的厂商名单 `lockChoices` 给 App，Mac App 不用改），账号池卡片的模型名保留倍率标注，随官方目录刷新（免费桥的卡片仍按  存稳定名称）。它本来就是 claude-code 的一种账号，`canMain`/`canLead` 照旧为真：能当主聊天和任务主导，credits 不触发按量付费确认、不自动换模型，默认主导也不会自动换成它。钥匙文件不在时加不进来，说明「账号池没起来/没有钥匙」。

2026-11-17：确定 DeepSeek 只走 pi，Claude Code 的账号池不再提供 DeepSeek（id 含 `deepseek` 的，如 `sn-deepseek-v4-1-flash-1017`）：`src/setup/xhz-pool.ts` 的 `poolServes` 写卡片时筛掉，目录刷新（`src/agents/model-refresh.ts`）也不给池子加回来，并把已保存的选择（主聊天、默认模型、分工、任务的座位与模型、会话的座位）迁到池子的默认模型 `sn-sensenova-6-8-flash`；官方目录、免费桥和 pi 的小浣熊座位照旧能选 DeepSeek。上线步骤：账号池起着、登录着，然后 `heya account add <名字> xhz-pool`，`heya daemon restart --if-idle`，再在 Heya 的 Agent 里把它选成主聊天或新任务的主导。

## API key 供应商

Heya 自己管理供应商、预设地址、密钥验证和余额；实现位于 `src/providers/`，完整合同见 `docs/spec/providers.md`「API key 供应商」及 [own-api-providers.md](own-api-providers.md)。

- 密钥只保存在本机钥匙串；配置、同步账本和界面只带打码。
- 旧 magpie 数据只读迁移；`heya magpie key <id>` 保留兼容读取，不安装或执行 magpie。
- 供应商迁移、旧钥匙串纳入共用启动 10 秒预算，失败保留原因并继续启动。
- 两台按预设或同组地址合并身份，保留各自本机 id；只有本机明确删除才发布墓碑，配置回滚缺失等待补回。
