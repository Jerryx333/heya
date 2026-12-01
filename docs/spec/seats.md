# 座位、分工与模型

## 模块与入口

| 位置 | 作用 |
| --- | --- |
| `src/config/` | 读取并校验 `config.json`、provider、座位表；账号（`accounts.ts`：座位跑在哪个登录或中转站上） |
| `src/seats/` | 座位开关：读写 aiw 本地覆盖里的 `seats.<名>.disabled`（`aiw.ts`），`heya seat list \| off \| on`（`cli.ts`，名录机型按目录里的座位列、不用旧座位表）；座位并发数：改 Agent 名录里那个账号的 `run.max_concurrency`，存好后从名录重写 aiw 运行时表并请 daemon 空闲时重启（`concurrency.ts`），命令 `heya seat concurrency <座位> <n>`；派单总开关：写或删 aiw 状态目录里的 `dispatch.json`（`dispatch.ts`）；座位模型：可选模型清单（Codex 用 `codex debug models`，Claude 写死四个）；已切换的名录里，App 选的模型和档位写账号默认（`agent_choice` 的 `default:` 行，`seats.models.ts`/`active-page`），再生成运行表；旧 App 的 `/api/seats/model` 仍可用（`models.ts`）；跨机派单 `heya computer …`（`remote.ts`），座位名单读配置里 heya-aiw 工具命令的 `HEYA_AIW_SEATS`，随命令传给对方的 `heya-aiw`；朋友版按账号自动排座位（`plan.ts`，内存标记 `plannedSeats` 控制引擎派单接管，手写座位表不接管）、派单组件的下载和环境（`runtime.ts`）、给引擎里的 aiw 生成座位表（`aiw-table.ts`）；旧座位顺序的 ownership/「有新的分工建议」已删除，见 `docs/design/seats.md`「自动排座位和派单组件」 |
| `src/setup/` | `heya account list\|add\|login\|logout\|disable\|enable\|remove\|use`（`account.ts`，管账号、座位用哪个账号）；`heya claude-token set\|status`（`claude-token.ts`，长期令牌进钥匙串、记到期日）；换电脑：`heya doctor`（照私有仓库的 `machine.json` 和 `config.json` 逐项检查）、`heya setup`（克隆安装兄弟仓库、跑清单里的命令补钥匙串、写 LaunchAgent）、`heya migrate export\|import`（打包、导入 `~/.heya`，换用户名时改配置里的路径）；Heya 体检 `heya-doctor.ts`（`heya doctor --heya`，和 `POST /api/doctor` 同一套十项检查） |

- API 账号可选 `webSearch: boolean`，未写或为 true 时保持原参数；仅 Codex 的 false 增加 `-c web_search="disabled"`，Claude 账号的 false 拒绝配置；派单运行表把 false 转成两份 argv 的同一覆盖，不扩展 aiw 的账号协议。

- 手机设置：规则起草/编辑、来源暂停、模型/思考强度、来源改名/删除、local:true CLI 加入，以及 `{kind:"api",agent,baseUrl,smallModel?,webSearch?,key,label?}` 添加中转站开放给签名 active 设备。账号按子路由和请求字段白名单；pending/revoked/账号锁不变；订阅登录/重新登录、登出路径、enable/disable 和派单安装仍本机限定。手机密钥发送即清空、不持久化，服务端沿用本机密钥文件保存路径、不回显/记日志；权限矩阵见 `docs/app-api.md`「手机来源管理权限」。

## 模型选择器

- 分工的数据包括清单来源、名字、派单工具灰掉、`contextWindow`、`sources`（`GET /api/task-options` 的数据层）。选择器支持（搜索、最近用过、收藏、全部/分组筛选、思考深度分段、管理模型…，`apps/desktop/ui_model_picker.go`）；本步做屏 10 其余部分。分组（老板选 1）：新任务一个模型一行、按厂商分组和筛选；任务页按「Agent · 供应商」分组。
- 后台：换模型前预告（`switchTaskSeat` 的 `preview` 参数，写库前返回，判定和真换一样，带 `selection` 的预告直接拒收）；停下任务的禁换名单（`src/agent/task-stop.ts` 出卡时记 `blocked`，`stopBlockedSeats` 给任务项的 `stopBlocked` 和换座位接口用；同一家按实际登录算，座位表每个座位带 `source`，别名只在 `activeSeats` 解析一次，`pickLogin` 按它算登录身份）；最近用过和收藏（`src/models/picks.ts`，`metadata` 的 `models:favorites`、`models:recent`，路由挂在 `agents-routes.ts`）。
- Mac：任务页 `taskModelChip` 灰掉额度用完时同一家的其他号并写原因，换过去会开新对话时先弹确认框（`PreviewTaskSeat`），接得上原对话的直接换；新任务每行小字写「一次能读 约 N 万字」（`contextWindow` 按 1 token≈0.75 字折算，null 写「一次能读多少：未知」）和能走的「Agent · 供应商（收费）」（两个以上时第一条写「先用」，超过两个写「等 N 个」，没有 `sources` 时只写收费），搜索也查全部供应商名；任务页座位行按模型 id 到选项表里查一次能读多少；暂停的模型写「模型已暂停」并给「去打开」到设置 → AI。
- 设计稿里弹层底部写「下一轮起由 X 接手…」，这里用确认框（只在会开新对话时问）；英文的一次能读多少写成「Reads about N0K characters at once」，没有按 token 说。
- 验收：`test/task-seat-switch.test.ts`、`test/task-stop.test.ts`、`test/model-picker.test.ts`；Mac `task_switch_preview_test.go`、`picker_screen10_test.go`、`task_handed_only_test.go`、`model_picker_test.go`。

## 所有座位选模型

座位配置可有 models 白名单和 modelSyncCommand；App 以 models.seats 为准，免费座位行内选择、本地座位也显示已验证模型。无档位的选择传空字符串。同步脚本先确认实际执行端的 model 和候选优先级，再写账号默认；同步失败不报保存成功。固定单模型明确提示限制；正在运行的会话不换模型。

## 座位优先级与会话入口

用户要求调整优先级，并让座位与 Main chat 互通。Mac Seats 页提供写代码、评审、起草各自的有序列表，可上移、下移、移除和添加已接入 aiw 的座位；第一项优先，停用项跳过，空列表表示不用。沿用 PUT /api/seats/roles，成功后采用服务端返回的顺序，不改派单总开关，不追改已创建任务的 allow；失败显示错误并保留服务端顺序。

有 canMain 能力的座位在模型行提供“用作 Main chat”，发送既有 /seat 命令并打开聊天查看交接结果，不提前标成切换成功。有 canLead 能力的座位可用“新建任务”预选为任务主导；两种用途不互斥，主会话座位不会从列表消失。真正的 aiw 派单仍只列 switchable 座位（Codex 已同时支持两边）；Claude 的主会话名与 aiw 名不同，不伪造可派单能力。本地座位可接主会话和任务主导，但没有 aiw 接入时不能加入派单顺序。免费文本座位没有会话适配/私密上下文授权，仍只能被派单，页面明确说明。

验收：离线 UI 测试操作排序/增删并核对默认派单；请求失败不改顺序；签名 API 合同与空列表编码；Main chat 入口发送正确命令、任务入口预选正确座位，文本座位没有主会话入口。低优先级、单并行执行相关测试，安装版再看页面。

## Agent 名录数据层

- 旧配置省略模型时保留「工具默认」语义：名录用 `@default` 表示未指定模型，只用于身份和展示，不写回真实模型参数，不借用同名 aiw 配方的模型。未知实际厂商不猜。原生单工具即使没有派单组件也能生成页面。
- 运行期未配置 aiwConfig、也未给预演显式路径时，不读取 shell 的 AIW_CONFIG 或用户目录里的无关派单账号；单工具新安装只展示自身账号。升级链（旧配置自己带着 seats、但没设 aiwConfig）例外：切换时仍按 main 的旧读法读 `AIW_CONFIG` 或 `~/.config/aiw/seats.local.json`，否则私有 aiw 座位会在名录里静默消失；只有没有 seats 的单工具配置不碰 shell 的无关配置。派单钩子另外实行拒绝默认放行：需要展开备用或检查把关厂商时，没有明确 aiwConfig 就拒绝，不能把空名录当成无备用。

- 主 Agent 备用：`Team.mainBackups` 存在 `agent_choice` 的 `main:backups`（Pick 的 JSON 数组，有序；老库没有这行读成 `[]`），`readTeam`/`change`/`activePage` 都带，`PUT /app/agents/team` 的 `mainBackups` 写（校验见 `docs/app-api.md`）；`account-use`、`account-migration`、`model-refresh` 同 lane 一样照顾这一行。旧配置的 `agent.fallbackSeat` 已废弃：`bindActiveConfig` 只在库里没迁过时读一次原始 config.json，经 `seat_alias`（main 或 *）或直接当 pickKey 换成 Pick，放到备用第一个（已在列表里不动），原值、换成的 pickKey（对不上为 null）和时间存 `metadata` 的 `migrated:fallbackSeat`，对不上或等于首选只记日志；之后不再读它，`config.agent.fallbackSeat` 清掉。配置校验照旧保留，老配置不报错；config.json 不改。
- `src/agents/`：`types` 定义工具/账号/模型、Pick 和 Team；`catalog` 校验可选 `config.agents`；`mode` 只提供权限取严、显式事实准入的纯函数；`team` 用 `agent_choice` 保存选择，共用 rev，`BEGIN IMMEDIATE` 内比对，不符抛 `Conflict(409)`。本步不接任何派活、任务或启动守卫。
- `migration-catalog` 以 heya adapter/account、aiw adapter/provider/kind 认工具与连接；同工具不同账号保留，不按模型、厂商或域名合并。`aiw-input` 按 aiw `seats_config.py` 递归合并对象、替换数组、先展开公共 `base`。只读能力来自有效定义的 `argv_ro` 或 `kind=agent_use`，无证据拒 check/research。
- `legacy.migrate(...,{dryRun:true})` 只算 catalog、按用途别名、分工、暂停、偏好、未解析和差异；`seat_models` 按原覆盖规则应用。`resolveName` 精确用途优先，再 `*`，也接受 pickKey。`planRun` 保留别名 ceiling，当前 transport 仍是旧名。
- `src/store/agents.ts` 只新增 `agent_choice`、`seat_alias`、`migration_state`。显式写入路径一个事务 `INSERT OR IGNORE`，同时保存报告与 `db-done`；随后备份、原子写 config，再标 done。中断后用已存报告补写。为本单「只加不改」，config 保留旧 seats，旧规则/交换/建议表不改写，换算结果暂存 `agent_choice` 的 `legacy:<表>:<身份>`，供下一步切换；未接 daemon 启动。
- `heya agents migrate --dry-run [--json] [--aiw-local <path>]`：当前 HEYA_HOME 配置，源库只读复制到内存预演；aiw 本地表沿用 `config.aiwConfig`（参数覆盖），公共表从相邻 `seats.json` 或安装的 aiw 找，缺公共 base 报错。输出旧名映射、三种活及备用、未解析和两边差异。`run` 白名单只保留环境变量引用、二进制环境变量名、额度/并发开关、aiw 原有账号的目录/API 取钥命令引用；不复制内联环境变量值。
- `/app/agents`（`src/channels/app/agents-routes.ts`，经 team 路由表注册）只服务已切换的库：名录和分工读 `agent_choice`/`seat_alias`，写入口是 `active-page`；未完成切换时回 503，由 daemon 在启动阶段停下。安装/登录状态暂为 null。旧 `/app/team`、`/app/ais` 的路径和返回形状不变。验收：`test/agents-*.test.ts`。
- 按「号」列账号（`src/agents/provider-accounts.ts`）：`GET /app/ais` 在原有 `sources`（一个名录条目一项）、`models`（一个座位一项）之外加 `accounts`，一个号一项，给设置 → AI → 供应商用；Agent 页、分工、座位页、iPhone 仍读 `sources`。号按 `accountIdentity` 分：订阅按登录（Claude 的登录目录、Codex 的 CODEX_HOME），API key 按 baseUrl 加取 key 的命令，同一身份的几个条目是一个号；有凭据的条目排第一、号用它的名字。模型按 `modelIdentity` 去重（别名 opus 并到 claude-opus-5-5，档位、条目都并掉）。付费方式按凭据种类、条目里写的 key、名录 cost 定（credits 算按量）。额度只挂本机 Claude 登录（`own`）；Codex 的中转缓存是上游最忙的那个号，不挂任何账号（需求五节）。登录状态只有 Codex 登录能说（auth.json 在不在，不读），别的为 null。名录之前每个账号来源一项。免费来源（名录 cost 为 free：小浣熊、OpenCode、Qwen Code、WorkBuddy）照样是号，`billing` 为 `free`，Mac 排在列表最后、标「免费」、能停用、没有新增入口和详情。验收：`test/agents-provider-accounts.test.ts`、`test/roster-quota.test.ts`。
- 选项取名（`src/agents/pick-label.ts`）：分工页选项（`labels`）、座位名（roster，和后台运行时座位表 `compat.ts` 的 `pickSeat`：失败通知、交接里用的名字）、供应商列表的号名和模型名都按「Agent · 供应商 · 模型」取名，Mac 再加「· 档位」。账号名里和 Agent 名相同的段、和本号某个模型名相同的段去掉；模型名是原始 id（小写无空格，带 `_`、`/` 或「- 加数字」）时先用名录里别处给同一 id 的可读名（`gpt-6.1-sol` → GPT-6.1-Sol）；查不到、号只有这一个模型且账号名不止一段时，账号名最后一段当模型名（Qwen 的 `qmodel_latest` → Qwen4 Max 预览）；供应商列表里「源/原始 id」和同号的同一模型只列一次；供应商段剩空时用 Agent 名；拼好后同一段只出现一次。名录本身不改。验收：`test/agents-pick-label.test.ts`。

## Agent 名录切换完成与旧表清理

- 过渡期的换算读写模块、`catalogActive()` 的未切换分支、旧账号停用字段的剔除辅助函数、旧 `seats.local.json` 的环境变量/默认路径读法已删除。运行期只认 `agent_choice`、`seat_alias`、`migration_state` 和生成运行表；`catalogRoles` 从 `agent_choice` 投影出旧角色名，继续服务历史任务显示和派单。
- `channels/app/agents-routes.ts` 的 GET/PUT 只走 `active-page`，签名/active 设备限制不变；`/app/team`、`/app/ais` 的路径不变，背后改读 `agent_choice`（守卫仍在 `team_policy`）； 起 `/app/team` 不再带 `preference`，`/app/ais` 不再带 `creditsMode`，`POST /app/team/preference`、`/app/team/fallback`、`/app/ais/preferences` 已删（404）。旧版 iPhone App 把 `preference` 当必填，解码失败后这两页都刷不出来，所以后台和 App 要同一轮上线。
- 切换完成（`migration_state` 的 `agent-catalog-cutover-v1` 为 `done`）后，`store/agents.ts` 的幂等清理删除 `seat_roles`、`seat_models` 整表，并删掉 `team_policy.fallback/fallbackOwned/migrated` 三列；`guards`、`updatedAt` 保留。未切换的库不删，升级链仍能读；全新库不建这些旧表/列。
- 旧版本（如朋友版 0.3.19）升级仍走 `startup.ts` 的 `resumeAgentCutover`/`activateAgentCatalog` → `cutover`/`prepare`/`runtime-compat`/`legacy.migrate`/`migration-catalog`，读旧配置和旧表完成切换后才删表。切换失败不再「继续用原配置」：daemon 停下并用中文报原因，不带着半旧状态运行。
- 切换后 `/api/seats` 不再带 `recommended`（daemon 只在旧配置仍有 `seats` 时给出 `recommendedRoles`）：两端 App 用它判断「朋友那台」的逻辑因此失效，新任务页的委派和只用一家两行会显示出来，待另行处理（ 评审 M5）。
- 测试：`test/agents-cutover.test.ts`、`test/agents-capability.test.ts`、`test/agents-migration.test.ts`、`test/agents-legacy-tables.test.ts`（已切换删表且重跑无害、未切换不删、全新库不建）。

## Agent 运行表（已接启动）

`agents/aiw-table.ts` 按 Pick 和执行模式生成稳定传输名字；旧名字按派单用途别名映射，保留只读上限。模板版本和能力必须明确匹配；文件 version 对全部内容做稳定哈希，读取校验内容，损坏或旧版本拒绝。当前只在离线数据验证，尚未更换真实运行表或配置正本。

运行表里 aiw 自己的设置（`roles`、`panel_default`、`panel_free`、`substitute_limit`、`map_default`）取自切换时存下的快照；生成时去掉其中已不在表里的座位名（账号从名录删掉后旧名字不再有行），因为 aiw 遇到一个不存在的名字就拒绝整张表（troubleshooting「引用悬空」）。

声明 `agent-runtime-v1` 的完整表读取时不再混入公共座位或备用配置，先校验内容版本。`planRun` 显式收到运行表路径和期望版本后使用生成行，校验 Pick、模式、停用状态和只读配方；不提供新表时保留旧别名路径。运行表的能力证据按完整 Pick 读取，不能借另一账号或模型的能力。

生成行完整展开，不再保存 template 引用，避免安装目录模板变化导致已校验内容漂移；保留免费限制，并用迁移后的暂停键输出 disabled。派单钩子同时识别 force_mode 和 ro_only。`runtime-compat.ts` 在切换前核对旧命令、账号引用、环境和停用状态；不一致就拒绝，不替换自定义启动方式。该门禁当前只有离线验证，未启用真实迁移。

生成器接受有效执行配置，保留转发、熔断、观察记录等非座位配置；座位、备用和内容版本由生成器重建。按 Pick 执行不借用任意同 Pick 别名的只读上限，点名旧名字由调用者传入该名字的 ceiling；旧传输路径仍保留原有行为。切换门禁另核对模型、强度默认语义、备用模型、预检查和模式上限。

账号执行模板：`AccountDef.run.template` 覆盖工具默认模板；迁移账号身份包含完整执行字段、连接端点和免费限制，不把不同执行方式或限制合并。运行表逐账号取模板，载入的只读能力以账号为单位，不能继承另一个账号的证据。

私有定制模板：`agents/private-tools.ts` 提取旧有效执行定义的白名单字段，用稳定内容哈希命名并去重，环境和账号凭据仍只保留引用。内联环境值拒绝迁移。停用且未指定模型的旧名字单独保留为停用记录。私有模板不覆盖同名安装模板，写盘权限为私有；迁移先核对实际执行等价。

## Agent 正本切换实现（已切换）

`prepare` 先提取私有模板并检查每个旧执行配方等价；`cutover` 持久化准备结果，事务写名录选择、用途别名、暂停、隐私及任务身份，备份旧配置与数据库，写模板和运行表后才移除活配置旧字段。三个中断点可继续执行。`cutover-records` 换算规则、交换和建议中的名字，合并相同新身份的计数；旧模型/角色表在切换完成前只读、完成后删除。回退旧版本需要同时恢复迁移前数据库和配置，但旧表已删，彻底回到切换前的路不再存在。旧格式配置落到已切换的库上时，启动把它另存、放回上次启动成功的配置（`backup/config.agents-last-good.json`，没有就把切换时准备的名录补进装上的那份）并提醒老板，不再停下循环重启；安装前可用 `catalogConfigMismatch` 查（`test/agents-capability.test.ts`）。

激活后 `agent_tasks.lead` 固定完整 Pick，Store 给旧会话调用者返回只读 seat 投影，创建/换人更新 lead；历史 seat 字段保留。`compat` 仅为会话内存适配，不作为配置正本；`roster` 按新暂停键及完整执行行提供准入。旧分工写入口经 `active-page` 共用校验和 rev；旧模型设置只写账号默认，不改其他用途。主 Agent 变更通知后台在空闲时重启，执行会话带明确 AIW_CONFIG。还没选过主 Agent 时（`heya init`、`readTeam` 读不到 main 行）由 `team.ts` 的 `defaultTeam` 挑默认主 Agent（需求屏 8）：跳过 aiw、每个账号取第一个模型且须能做主 Agent，先订阅，再本地模型（账号带 `endpoint`，本机或经 SSH 隧道，与名册的 `local` 同一判断），再其余免费/积分，最后按量付费；同一类按名录书写顺序（即加入顺序）。已存的 main 行不改，加账号也不改；旧配置迁移（`legacy` 没写主座位时的兜底，`cutover` 沿用其结果）仍按名录顺序取第一个，迁移结果不变（`test/agents-default-main.test.ts`）。

`runtime` 根据名录、私有模板和暂停重新生成完整运行表；表不可单独编辑。日常备份同时私有保存 config.json 与 agent-tools.json。尚待验收：启动能力门禁与恢复、朋友初始化、跨机路径映射、账号增删、两端完整操作。

首次切换先执行安装组件的只读 `capabilities`，同时确认 `tool-templates-v1`、`agent-runtime-v1`；旧组件或缺组件不再继续用原配置，daemon 停下并说明原因，不写迁移。新安装尚未安装派活运行环境时仍可聊天。朋友版用已安装的专用 Python 查询；数据库已提交的迁移中断在后台锁内恢复。

历史任务的已知主导保留单独模型和强度并加入名录；未指定座位或已经删去的名字保留原始会话语义，不借用今天主 Agent 的账号。分工规则存身份，在实际挑选时按用途投影到运行名字；推荐候选排除别名与传输行的重复项。派单权限逐个检查主选及整条备用链，不能将只读许可换成可写运行行。

切换前兼容检查或备份失败时 daemon 停下并报原因（旧运行分支已删，不能继续用原配置）；数据库已提交则必须恢复完成，不能继续混用旧配置。主会话和历史任务的独立模型、强度补入名录。旧账号 disabled 在已完成 Team 迁移后不再生效，暂停只读新正本；来源的「只用免费 / 可以用积分」偏好已删除。原样保存不增加 rev，规则及任务许可引用的账号不能删除。重新初始化遇到不属于新名录的旧选择时先保存选择与别名快照，重建初始化选择，保留任务历史。metadata 的运行路径按 JSON 字符串读写。

恢复时若数据库已经标记切换完成、配置却仍是旧格式，启动明确报错，不能将旧配置重新接到新分工数据库上。重新初始化除了检查主 Agent，也检查旧分工及默认模型是否仍属于新名录；失效时保留选择快照后重建。

安装标准模板与旧执行配方完全一致时，迁移保留安装模板引用，只有定制配方写入私有模板。运行表仍完整展开；后台在安装组件能力确认后更新标准模板缓存，定制模板不覆盖。新模型目录应沿用原工具和账号的模型边界，不能把第三方密钥限定模型扩成工具全部模型。

模型目录更新写入名录后同步重建运行表及当前进程的只读投影；旧任务保持固定模型，正在切备用的主会话不自动升级。Claude 当前选择延续跟随同系列新版的行为，旧别名保持原绑定。启动先更新工具模板再更新模型；页面触发目录缓存刷新，不新增轮询。已激活名录不再走旧座位模型回调。

模型刷新同时识别切备用中的pending状态和已启用备用的agentFallback记录，不抢回主会话。小浣熊倍率只在页面叠加显示，名录保存稳定名称（小浣熊账号池的卡片例外，倍率留在名字里，见上文）；只有主选择移动请求重启。每次尚未提交数据库的切换重新备份当前库，旧备份改名保留；安装模板先按完整运行表预验，不兼容时保留上一份可验证模板。

## 新建任务模型和设备

设计索引：[design/model-device.md](../design/model-device.md)。`src/models/identity.ts`、`bindings.ts`、`cells.ts` 负责通用身份、本机精确落座和双向格子（`bindings.ts` 的 `localShelf` 另列设置里有、本机跑不了的模型，只进本机菜单；`label.ts` 的 `modelLabel` 是设置页和选择器共用的模型显示名，`agents/page.ts` 的 `displayCatalog` 是两边共用的显示名目录）；`runtime.ts` 绑定 Store 的本机配置和暂停。App 选项路由在 `channels/app/task-options-routes.ts`，两端同读 cells；`agent_tasks.selection` 可空 JSON，仅新合同写入。电脑缓存 offers、状态只报 offerRev/features；新交接 start-exact 拒绝后停单。旧任务和 ingest fallback 不改。

- 新建任务按真实采样读数比较负载；本机不因负载缺失、不全或过期判离线，自动无可打分候选时落到本机 ready 格子，点名本机也可开；名额、已知内存压力、登录、密钥和模型等检查照旧。远端仍要求完整新鲜读数，不改打分公式。采样启动约 1 秒补采 CPU，常态每 15 秒；命令逐项发布，登录探测独立防重入，不拖住负载；重启沿用 metadata `computer-agents` 一小时内的有效登录快照，成功探测照实覆盖、抛错保留，内容未变不重复写库。无采样器仍检查工具登录。POST 的签名私钥需求、native 仅本机限制也进入 cells；旧 seats 配置回退旧菜单。exact 搬家/换模型保留并更新 Selection，搬家不继承按量同意；发送时复核对端版本。自动选择不记 pinned，拒收允许重开。拒收原因使用中英文词条。`Offer.localOnly` 标出 native-api 只能本机，跨机同型号仍可用 CLI binding。验收覆盖 `test/models-options.test.ts`、`test/computers-peer-agent.test.ts`、`test/computers-handoff.test.ts`、`test/computers-move.test.ts`、`test/app-tasks.test.ts`。

复评修正：`src/models/task-local.ts` 统一处理 selection 任务搬回本机、拒收及重开的精确落座；写回 seat/kind/model/effort/lead，不能落座时停单并记录中文原因。session 对无 seat 的 selection 再校验，绝不使用主会话默认座位。对端读数未知保留 outbox 重试，只在已知缺 exact-model-v1 时停单提示升级。新菜单要求本机 agents 目录；旧 seats 接口也刷新本机登录，无采样器的私钥探测复用采样器函数。

- 账号凭据身份、名录去重和旧账号兼容在 `src/agents/account-identity.ts`、`account-dedupe.ts`；同 runner/template 且无凭据或登录覆盖视为工具的同一默认登录，不同模板或身份不明不合。一次性副本迁移 `scripts/migrate-account-identity.ts --home <副本> [--dry-run]` 删除目标账号不存在且无任务引用的别名，有任务引用仅警告。设计与回退见 `docs/design/account-identity.md`。只读旧名沿用 `seat_alias.ceiling`，派单入口拒绝 rw。
- 派单点名的座位名格式只认字母数字开头、由字母数字和 `. _ - /: @ %` 组成、≤200 字（`src/agent/aiw-command.ts` 的 `SEAT_NAME`），空格、引号、`; | $ & () < >`、反引号一律拦。aiw 只认运行表里的行名（`agent-<hash>` 和别名），不认 heya 的选型键（`claude-code/claude:claude-opus-5-5@high`）：准入（`src/agent/hook-dispatch.ts` 的 `transportRepair`）按本条 rw/ro/text 模式用 `transportName` 换算出那一行，拒绝本条并给 dispatch-shape、repair={scope:seat-transport-name-only,maxRetries:1}，只许换座位名后完整重检一次；运行表里没有对应行的直接拒。放行名单写选型键或行名都行，准入按选型身份比对。
- 默认强度：具体模型 `allowDefaultEffort: true` 时，`localBindings` 除明确强度外也贡献同账号同计费的 null 绑定；`@default` 仍跳过。默认强度可走订阅，任务保留 null、Claude Code 不带 `--effort`；iOS 默认行文案与顺序对齐 Mac。回归见 `test/account-identity.test.ts`、`test/models-options.test.ts`、`test/app-tasks.test.ts`。

普通写配置不整体去重，仅新增同工具同身份复用；迁移计划校验名录和完整运行表，迁移暂停与来源偏好并报告冲突。默认工具身份包含非 template 的 run 字段、忽略执行进程环境。保留账号按凭据优先及 ID 字典序；跨机旧名和旧账号 key 均原样发（包括 Store 投影前的原始 seat），接收端解析后比较。`--live` 须先停后台并持有 daemon 锁，流程与回退见 account-identity 设计。

v2：keepWithoutCredential 记录挂到旧登录的凭据，删除仅摘引用；新任务在主聊天为直连时也优先 CLI，前后端派单保留各工具行。迁移事务内复核源状态，pending/db-done 拦 daemon 启动与账号写配置，已知错误码原样打印。恢复与回退见 account-identity 设计。

v3：主聊天可选集合独立于任务主选的身份合并，同身份 CLI/直连均保留 canMain，当前主聊天始终可选。凭据复用旧登录时 credentialFallback 记录原 label/cost，移除凭据恢复并清掉快照；迁移合并保留快照。迁移错误除已知代码外，放行 Invalid config: 后仅含字段路径的消息，其余仍遮盖。

任务撤销：撤销按钮打开「撤销上一步 / Undo last step」（只撤 AI 最后一步，原话回到输入框）和「撤销上一轮 / Undo last turn」（撤掉这一轮，原话回到输入框）菜单。POST undo 接受 mode=step|turn，默认 turn；详情 undo 保留旧整轮字段并新增 step/turn 两份可用性。Claude 一步是最后一条非 sidechain assistant（同 message.id 的多行一起）及后续行，从该步第一行截断；若是用户原话后的第一步，则从原话行截断；无论是否首步，均返回该轮用户原话（owner.originalText ?? owner.content）回填输入框，已有草稿时拼在草稿前面。非首步撤销仍保留会话和时间线里的用户原话。按被撤步的时间范围隐藏任务时间线、保留数据库历史；工具确认仅列被撤范围。其余整轮行为不变。

任务撤销原有机制：本机 Claude 任务可关闭旧进程、按 promptId 定位老板最后一句（type=user、content 为字符串），从该行起截断；此前 JSONL 行仅替换顶层 sessionId，临时文件原子改名后用新 UUID 普通 --resume，旧文件不动。撤第一句或截断后没有任何 type=user/assistant 对话行时，不写空的或只有元数据的分叉文件，也不带 --resume，走任务首次开工的正常新会话启动路径，人设和系统说明照常注入；原话仍回填输入框，被撤轮仍隐藏。task_undo_hidden/cuts 只控制任务页可见性，历史原样保留；有前文的新会话持久保存分叉文件路径和 UUID，task_undo_sessions 阻止续接时注入含撤回内容的摘要。接口和工具确认见 docs/app-api.md。离线回归：`test/task-undo.test.ts`、`test/app-tasks.test.ts`、`test/agent-session.test.ts`；原生端用例见两端功能地图。

- English 课程入口：两端按课程目录协议 v2 读取 `/api/packs`（courses/lessons、自己做的 packs、current）；初始选 current，每门课中 current 那课优先，其余按课号。四档为初级（单词、短语、整句）、中级（短语、整句）、高级（整句）、自定义（至少一种）。组大小 5/10/20/整课/自定义 1…本课句数，记在本机。练习前重读所选包 position，以 pack/from/limit 顺序取题；每句完成 POST `/api/lesson` position，课末 done，重新开始 restart；再来一组接下一句。`/api/session` 继续用于会话和每日统计，不再决定入口续练位置。打字页交互不变；后台在 sample-language-plugin 仓库实现。

## 账号删除状态

名录已启用时，`src/setup/account.ts` 的 `accountsView` 与 `removeAccount` 共用 `accountReferences`：main 表示主聊天，seats 返回其余阻止删除的分工、别名、任务和规则引用；工具名录成员关系只用于暂停状态，不计为占用。旧配置保留原 seat/main 语义。删除在用检查和最后一个凭据删除后的名录清理不变。离线回归：`test/account-delete-view.test.ts`。

- 额度：`GET /api/seats/status` 带 `quota`（Claude、Codex 都只给每周），daemon 只读 ccstatusline 和 sample-dispatch-config `额度读取脚本` 已有的缓存（配置 `app.quota`），过期时跑那个工具自己的命令刷新，heya 不碰凭据（`src/channels/app/quota.ts`）；Heya Mac 在 Seats 页顶部显示。

- 用量页：`GET /app/usage`（`src/channels/app/usage-routes.ts`，挂在 `team-routes.ts`）给每个订阅号读得到的全部窗口和 API 供应商余额，座位和 `/app/ais` 的 `quota` 仍只给每周。Claude 的读法和座位共用 `quota.ts` 的解析（`claudeCacheWindows`、`claudeLimitsWindows`，`claudeUsage` 两个来源同一窗口取较新的）；`bin/heya-statusline` 存 `{week, fiveHour}`（旧的 `{used, resetsAt}` 照读）。ChatGPT 每号：ingest 在 codex 会话的 Stop 上调 `src/agent/codex-limits.ts`，把 rollout 末尾默认桶的 `rate_limits` 按 `CODEX_HOME` 存进 `codex_quota`（`src/store/codex-quota.ts`，`Store` 构造时建，在 ingest 事务外），失败静默。余额：`ApiProviders.balances()` 经 `src/providers/balance.ts` 读官方余额（不支持时返回 `unsupported`），`usage-routes.ts` 的 `BalanceCache` 10 分钟过期后台重读、一次一个、30 秒超时，正在读时响应带 `balancesReading: true`，Mac 用量段据此补拉。Claude 用量行刷新 ccstatusline 只看它自身缓存的年龄。合同见 `docs/app-api.md`「用量」。

- 座位：主会话、任务主导和 aiw 派单共用一张座位表；派单要点名座位 `aiw <座位> …`，角色写法会被守卫拒绝；`aiw flow run <流程文件>` 按流程文件里写的每个座位照同样规矩查（见 design/tasks.md「派单前检查」），`aiw flow status` 不拦。派给非私密座位的说明先过派单前检查（派单要原样写成第一条命令，不接 `env`、`nice` 等包装；唯一例外是本机 `aiw <座位>` 只读派单（`--ro` 或 `--text`）可在最前面写固定、无引号的 `AIW_NO_FORWARD=1 `，只跳过转发，名单、停用、内容扫描、隐私审批及批准后复核不变；其他变量和包装仍拒绝；没有 `$(…)`、`<(…)`、反引号和反斜杠；有密钥直接拒，有个人信息先问老板）；主导座位非私密的任务，分身的 `heya task start/send` 有密钥或个人信息都拒，老板在 App 里写的只拒密钥（400 `prompt-secret`，`src/channels/app/index.ts` 的 `refusedSecret`）。派到有 `docs/spec.md` 的仓库时，说明里没写它的路径会被拒。
- Agent 页直接配置（改成分段与下钻）：设置 → Agent 顶上一排分段「Agent｜分工｜规则」（默认 Agent，记住上次选的）。「Agent」段是一张工具列表，一个工具一行（名字、`N 个账号 · 默认 <模型>`、能确定的问题、› 和开关），整行点进这个工具的详情，顶上「‹ Agent」返回；「分工」段放四行分工、转活开关和怎么分活，朋友版单订阅只有四行分工；「规则」段放我的规则和最近分得不一样的单，没内容时整段不显示。工具详情里每个账号一张圆角卡片，含账号「⋯」菜单（改名 / 重新登录 / 删除，没有 credential 配对时不出，删除仍确认、被使用不能删）和开关；每个模型一行，可选推理强度并成一行小字（被单独暂停的档灰显，`allowDefaultEffort` 不另列默认强度项），模型行的「⋯」菜单放换模型 / 用作聊天 / 新建任务；工具、账号、模型行各有开关，账号上只写费用类型，不再显示或勾选隐私。添加账号面板从列表标题的「＋ 添加账号」展开，账号池放进带 xhz 座位的工具详情底部。`PUT /app/agents/team` 新增可选 `pauses`（`agent:` / `account:` / `model:` 目标，复用 `setPause`），与 rev 检查同一事务，非法 400、旧 rev 409、整单回滚；旧的 `trusted` 写字段已移除。Mac 和 iPhone 同改，文案在中英词条里。

## 小浣熊座位与账号池

小浣熊文本座位 `xhz` 经 aiw CLI 入口调用本机账号池，`private: false`，只能派单，不能当 Main chat 或任务主导。入口和幂等安装脚本由 sample-exercises 维护，不改 aiw 共享代码；无仓库读取或工具执行能力，材料须明确附上。Seats 与模型列表使用图形头像。注册配置不会改变派单顺序或启用已关闭的派单总开关；daemon 重启后加载座位表。

小浣熊也要能当任务主导。除了上面的 aiw 座位，`heya account add <名字> xhz-pool` 写一个 Claude Code 账号（`src/setup/xhz-pool.ts` 给写法，`src/setup/account.ts` 写账号和名录）：账号 `baseUrl` 只认本机闸门 `http://127.0.0.1:<端口>`（默认 8329，CPA 自带 Anthropic⇄OpenAI 转换，不用 `src/free` 的桥），`apiKeyCommand` 只认 `['/bin/cat', <example-user_DSH_HOME 或 ~/.example-user-dsh>/cpa/client-key]`（运行时现读，密钥不进配置、不进日志），`smallModel` 是 `sn-sensenova-6-8-flash`；名录卡片挂在 claude-code 下，`cost: credits`、`private: false`，模型来自 `src/free/catalog.ts` 的官方目录并写 maker `xhz`（厂商名「小浣熊」由 heya 的厂商名单给 App，不改 App），名字里保留倍率。这样的账号能当 Main chat 和任务主导，`cost: credits` 不触发按量付费确认、不自动换模型；默认主导不会自动换成它。钥匙文件不在时直接说「账号池没起来/没有钥匙」。DeepSeek 只走 pi，Claude Code 的账号池不再提供 DeepSeek（id 含 `deepseek` 的），已保存的选择迁到池子默认模型 `sn-sensenova-6-8-flash`；官方目录、免费桥和 pi 的小浣熊座位照旧能选 DeepSeek。

## Antigravity 模型和额度

agy 用当前用户的 Google 登录，可以做主聊天和任务主导。名录不生成 aiw 运行行，派单分工拒绝 agy。模型清单读取 `agy models`，档位保留在模型 ID 里。Gemini、Claude、GPT-OSS 的厂商分别是 Google、Anthropic、OpenAI。

`agy_quota` 保存 `/usage` 返回的每周和 5 小时桶。探测禁用浏览器，按登录单飞。用量页最多每十分钟刷新一次，额度故障立即尝试刷新。任务在刷新完成后生成停下来问卡片，有可用的额度重置时间时一并显示。

### 异厂商把关建议（ 第 1 步）

新加 API 中转账号（Claude、Codex、pi）须提供 `smallModel` 作为名录模型名。读取已有账号仍允许省略。厂商先取名录的 `maker`，再按模型名称识别，空名和 `@default` 不视为厂商证据。做完把关交给主 Agent 自己时，Heya 可提示最近加入的可用异厂商候选。接受才设置把关首选和跨厂商守卫，拒绝按 pickKey 记住。接口见 [App API](../app-api.md)。

## 外接 CLI 本机接入

Mac 设置的 Agent 页可添加一个本机 Qwen Code 账号。名录用 `qwen-code-cli` 模板保存该连接，`@default` 由工具选模型，厂商记为 `qwen`。详见 [外接工具接法表](../design/agent-catalog.md#外接工具接法表1391)。派活版本范围为 `>=0.28.0 <1.0.0` 正式版。把关、查资料及异厂商把关建议须通过只读配方与精确版本检查。

Mac 设置的 Agent 页也可添加一个 OpenCode 本机账号，Linux 可用 `heya account add <名字> tool --tool opencode`。Windows 不支持 OpenCode 和 Qwen Code：添加面板列出它们并写「Windows 上暂不支持」，后台拒绝添加（`unsupported-platform`）。免费模型无需登录，加账号时读取 `opencode models opencode` 的 `-free` 模型，失败或没有免费模型时拒绝添加。账号挂在 `opencode` Agent 下，使用 `opencode-cli` 模板，已有自定义账号照原配方运行。派活支持 `>=1.19.0 <2.0.0` 正式版，把关和查资料同样需要核对只读配方和实测版本。

## macOS App 本机接入（ 第 3 步）

朋友版可在 Agent 页把本机 WorkBuddy AI、Qoder 和豆包加入名录。添加前需要派活组件和已登录的 App。点击添加后后台用 `access: none` 测试 PONG，成功才写入连接账号；失败显示已知的适配器原因。豆包会先检查本机中继，缺失时用引擎内 Node 注册。新连接使用 `agent-use-app` 模板，现存账号继续用自己的模板。朋友版在启动时按名录生成 App 注册表。

WorkBuddy AI 5.9.4 和 Qoder 0.5.7 具备核实过的仓库只读能力，其他版本只接派活。豆包只出文字，可查资料，把关不可用。Windows 只接 WorkBuddy 国内版（`%LOCALAPPDATA%\Programs\WorkBuddy`，agent-use 供应商 `workbuddy-cn`，模型 deepseek-v4.1-flash，版本取 `resources/app.asar` 里的 package.json）；5.11.3 实测只读，其余版本只接派活。Qoder、豆包在 Windows 上列出并写「Windows 上暂不支持」。
