# Heya 服务端与界面合同

：手机不推送任务待办、回报、卡片和告警。Mac 系统通知按任务和原因去重，首份快照作为基线。

## 模块与入口

| 位置 | 作用 |
| --- | --- |
| `src/channels/` | 前端适配：`discord/`（唯一能 import `discord.js`）、`app/`（heya 的 HTTP、验签、SSE；`index.ts` 是路由表（`Route`、`ROUTES`、`LOCAL_ROUTES`）和 `AppChannel` 主体，各组路由的处理按领域放在同目录的文件里：`input.ts` 请求体和参数校验，`event-json.ts` 对话事件 JSON 和审批、提问卡，`seat-routes.ts` 座位和派单开关，`task-routes.ts` 开任务、任务各路由、任务帧和排队，`session-routes.ts` 老板手开的会话列表、详情、消息、图片和已读，`page-routes.ts` 记忆、待办、工作记录检索、项目档案、⌘K 搜索、灰字补全和 Research 页，`pair-routes.ts` 配对邀请和认领，`message-routes.ts` 老板发的消息（含「交给 heya」）、审批和提问的回答、待处理卡片和历史；领域文件写成第一个参数为 `AppChannel` 的函数，互相调用的经 `AppChannel` 上的一行委托走，测试替身照样生效）、`file/`（测试用）；其余代码只面向 Channel 接口 |
| `src/tools/` | 轻量模式的 `config.tools` 执行：独立进程组、超时、输出截断和脱敏 |
| `src/app/cli.ts` | `heya app pair --local \| devices \| revoke \| relay \| cloud`（`pair` 只给本机 Mac App， 起手机用 Heya 账号） |
| `apps/ios/` | iOS App heya，见它自己的 spec |
| `apps/desktop/` | Mac App Heya（Go），输入框灰字补全（本地已加载的老板历史，没有时小模型续写），见 `apps/desktop/docs/spec/sessions.md` |
| `scripts/replay-record.ts`、`test/replay/`、`test/cassettes/` | 录制回放：见 docs/spec/operations.md「录制回放」 |
| `src/cloud/` | Heya 云账号（设计在 heya-relay 仓库 `docs/design/cloud-account.md`）：`identity.ts`（`$HEYA_HOME/cloud.json`，0600，有这个文件云账号这一层才开，备用机同步带走）、`connector.ts`（同时连账号下每个节点，各自重连；名单交给回调，不碰数据库）、`roster-inbox.ts`（daemon 读 `cloud-roster.json` 写库）、`roster.ts`（云端的设备名单并进 App 设备表：只有明说 revoked 才吊销，新设备直接能用、记下还没告诉老板）、`routes.ts`（`GET\|POST /api/cloud/pending`：新加入账号的设备，Mac 上的 Heya 提醒一次，留下或移除）、`cli.ts`（`heya app cloud join\|login\|status\|allow\|remove\|leave`） |

CLI 入网默认使用官方云账号节点 `cn=https://heya.hiyinni.cn,intl=https://relay.hiyinni.com`，可通过 `HEYA_CLOUD_NODES` 覆盖。桌面包随附引擎可在 `engine.json` 同目录的 `cloud-nodes.txt` 提供打包默认值。后台按已入网的 `cloud.json` 连接节点。`off` 停止云账号联网并保留本机账号记录。

## Heya 搜索旧关闭任务

`GET /api/search` 搜全部保留任务的「#编号 标题 目录名」和时间线，不受 `/api/tasks` 的最近 24 小时关闭窗口限制；任务命中自带 `status`、`dir`（同列表的末级目录名），标题命中用 `who=title`，另占一条、不挤掉每任务最多 10 条正文命中。总数包含标题，先按正文最新命中选取最多 200 个任务，标题独有命中只用剩余名额，主聊天仍最多 60 条。Mac 优先用实时列表或详情的状态和目录做已关闭筛选、开着的优先和目录计数，仅列表和详情外的任务用命中字段；closed 和 stopped 均算已关闭；当前正在看的关闭任务仍沿用原有显示规则。标题中的编号只作整词匹配（如 或 852），标题时间统一取 max(createdAt, reportedAt)，已加载任务保留实时列表或详情的时间；搜索跳过投影失败的单个任务。按编号打开任务详情不要求它在列表内。iOS 无已关闭筛选，接收旧任务标题命中、去重并直接打开任务；Android 当前没有对应搜索入口。接口细节见 `docs/app-api.md`「搜索」。验收：`test/app-search.test.ts`、Mac 的 `find_closed_test.go` 和既有搜索测试、iOS 的 `FindTests`。

## 今天总览后台（含多台电脑）

- `GET /app/today` 沿用 App 签名、设备和账号锁鉴权；本机 30 秒缓存，并发共用读源。首屏立即返回本机与各台当日缓存，后台经 `ComputerDirectory` 签名会话每次最多同时问两台，每台含建会话/校时重问共 3 秒；下一次页面拉取就包含已回来的结果；首次无当日缓存或失败记录且本轮拉取中为 pending（不单独使 complete=false），Mac 显示正在取另一台数据，每次开页收到 pending 或请求失败后每隔 3.5 秒补拉，共用最多 3 次，成功且无 pending 后次数清零；只有到点发出才计数，激活窗口保留未到期补拉，离开取消，页面照旧每分钟刷新。失败冻结旧格与运行计数，跨午夜清缓存；旧轮仍在途时在线且无缓存的电脑先 pending，旧轮结束立即拉当前日，不新增定时任务。
- `computers/today-local.ts` 的 `LocalToday` 为 App 与 peer 各保留一个有上限的增量读取器并串行保护，peer 窗口不清本机游标。`GET /api/computer/today?from=&to=` 只读本实例，沿用 peer 验签，不递归；本机设置关闭或请求设备 mode 非 peer 时返回 403。from 限制在 now−27h 至 now+5min，窗口最长 27h，否则 400。
- schema=1 的 `MachineDay` 只带请求方命名空间的任务号：活动托管按 `computer_hosted.epoch>=0` 映射，退役副本按 `computer_retired` 映射（记录缺失则只保留时长）；其他电脑任务只计 `heya.otherTasks` 和各格 `otherTasks`，不冒用本地号或主聊天。合并任务数为去重后的 tasks 个数加各台 otherTasks，Mac 格子另报其他电脑任务数。个别非法号剔除并记 `invalid-task`，不丢整台时长。`computers/today.ts` 保留未折叠各家、按设备 ID 缓存/校时，最后 `mergeDays` 统一相加、合并家名、算其他与档位。
- 汇总层用 `clockAt-(t0+t1)/2` 量偏差；已有 offset（含 0）时先检查回差，测量值与 offset 相差不超过 1 秒就沿用、不重问；否则绝对偏差小于 2 秒记 offset=0、不重问，达到 2 秒按 Math.round(measured) 保留到毫秒并重问一次；回来平移并按最近一格落点。绝对偏差超过 5 分钟、本机时钟倒退，或需校正时 RTT 超过 2 秒标 `clock`；404 标 `unsupported`，其他失败/离线标 `offline`。`asOf=0` 表示从未取得今天的数据，不能显示虚构时间。现有 peer 签名仅容许 60 秒时差（`peer.ts:CLOCK_SKEW_MS`），因此真实相差 5 分钟会先被验签拒绝并标 `clock`；本单不更改该约定。Mac 更新时刻下显示双语断连/旧版本/时钟提示。
- daemon 与 App 兜底读源共用 `todayAiwState(config, home)`：plannedSeats 固定用 `dispatchPaths(home).state`（没有 app 键也生效）；其他情况经 `seatHealthSource` 按显式目录 → AIW_STATE → `aiwProgram()` 安装 → aiwConfig 安装定位，与挑人时传入的程序一致，不写配置。`agent/today-sources.ts` 只读本库 `agent_sessions`（含轮换和主聊天），以 sessionId 和 transcript 文件名 UUID 建索引。账本、活进程 inflight、审批都依此过滤；审批取 callId 第三段，镜像不计。终态按 run_dir 覆盖在途，旧在途缺 run_dir 且有交叠终态时仅算终态并标歧义。家名取有效座位表标签的 ` · ` 第一段；首段是运行程序名 `pi` 时取第二段账号名；第二段为空或也是 pi 时取第三段第一个词，缺第三段归其他；key 按显示名生成，保留名 heya/other 归其他；旧/删掉的座位归其他。
- `usage.ts:todayLedgerRow` 是独立的新解析入口；现有 `ledgerRuns/sessionUsage/task-usage` 输出和缓存不变。`today-turns.ts` 分段 Claude/Codex 主导轮；`today.ts` 纯函数算 `P=T∩A`、`W=(T∩D)−P`、`H=T−(P∪W)`，同会话重叠取并集，同家并行派单累加。跨午夜只贡献窗口内时长，次数归开工日。结果分类以定稿 `docs/design/today-overview.md` 为准。
- `today-files.ts` 异步分块、按 inode/大小增量读取；换文件、截断重读，只缓存去正文时间数据。每个读取器解析缓存最多 16 MiB/256 文件状态（本机与 peer 共两个，合计上限 32 MiB/512 文件）；跨日清空，读完立即关文件。源查询最多 50,000 行、inflight 最多 256 个；读失败、坏/未完整行、超限、原生 API 未适配均带 issues/complete=false。unfinished-turn（按最后记录截断）与 transcript-missing（本日读取器从未读到的对话文件 ENOENT）共用诊断名单，保留 issues 但不单独使 complete=false；本日读过后消失、权限等其他读失败仍为 file-unreadable，账本规则不变；合并时仍兼容旧对端仅因 unfinished-turn 上报的 false；transcript-missing 是新诊断名，旧对端遇到缺记录仍报 file-unreadable/complete=false，要对端升级后才适用上述诊断豁免；空 issues 的 false 和真实错误仍不完整。其他实例合法 UUID 正常排除；无 session 的今日账本行超过 10 条且超过今日行数 10% 才报 unattributed-ledger。
- 验收：`test/today.test.ts` 用逐秒参考算法及确定性随机区间核对三条守恒、跨日、实例隔离、镜像卡、在途、读缓存和签名路由；回归 `test/task-usage.test.ts`。只读诊断：`HEYA_HOME=<实例> node scripts/today-snapshot.ts --aiw-state <aiw状态目录>`，打印卡片、各家、最忙及冷/热读 CPU、内存、耗时；`--at <ISO时间>` 仅供历史终态截点比较，不恢复已被删除的历史 inflight。运行环境要求 Node ≥22.19；真实数据验收证据不入库。

## Mac 快捷键设置

- 「设置 → 快捷键」在通用之后，管理原有八个文件菜单键和全局打开 Heya；默认按键不变。录键、Esc 取消、逐项和全部恢复默认；任何一项都至少带 ⌘、⌃、⌥ 其中一个（原为菜单必须带 ⌘/⌃、全局至少两个修饰键），全局键默认 ⌥A，⌘Q、⌘W、⌘H 等系统保留键不许设，九项按 Mac 别名归一化后不许重复。
- `~/.config/heya/shortcuts.json` 只存覆盖项（稳定 id → mygo accelerator），原子写入；不存在、坏文件或任一不合法项整体回退默认，日志只记固定文本。复用两秒本机设置监测。菜单原地 `SetAccelerator`，全局先注销再注册；失败恢复原注册与偏好，行内报告。录键临时停用八个菜单键，结束、切页、失焦或关窗恢复。
- `heya app shortcut list` 列 id、名称、当前键、默认键；`set <id> <按键>`、`reset [<id>]` 与 App 共用文件，CLI 校验同样规则。CLI 保存不代表 OS 注册成功；App 注册冲突时保留原键并恢复上次接受的偏好。菜单「打开 Heya」的全局提示随当前值更新。
- 代码：`apps/desktop/shortcuts.go`、`shortcuts_runtime.go`、`ui_settings_shortcuts.go`，`src/settings/mac-shortcuts.ts`；离线验收：`shortcuts_test.go`、`shortcuts_ui_test.go`、`test/mac-shortcuts.test.ts`。不涉及编辑菜单、系统关闭/全屏或界面内部按键。

## Mac 全局快捷键

- 原生 App 就绪后注册全局键（默认 `Alt+A`，；原为 `Ctrl+Alt+H`），Heya 在前台时再按一次就隐藏，在任意 App 中叫出、恢复并聚焦 Heya 主窗口；复用 `openMain`，mygo 的 macOS `Window.Focus` 同时激活 App。⌘0 和其他已有快捷键保持原样。
- 「文件 → 打开 Heya」的中英文菜单文字注明全局快捷键。注册失败只写一行固定日志，沿用 report 已允许的 `msg` 字段，不弹窗、不阻断启动。
- 离线验收：`apps/desktop/app_shortcut_test.go` 模拟按键、窗口恢复与聚焦、注册失败和菜单快捷键；report 测试核对日志白名单。

- Mac 子任务看板：任务页右侧 340 宽面板，四组固定为轮到你、在做、在等别的、做完了，空组不画，做完了默认收成一行；不管窗口多宽、有没有新卡都默认收起，只有老板点标题栏按钮或输入框上方的折叠条才打开，从等你、通知、查找点进子任务或新待批卡出现都不自动打开，点 › 收起；老板点过的开/关按任务记在 `~/.config/heya/task-page.json` 的 `boardOpenByOwner`（旧版自动写入的 `boardOpen` 不读）。顶上分段条和图例按四组计数；卡片写标题、状态、当前一步、进度 n/m、电脑名，只有在做组的卡写没动静时长（15 分钟起灰字「N 分钟没动静」，30 分钟起强调色「卡住 N 分钟」，满 60 分钟写「N 小时没动静」/「卡住 N 小时」；在等别的组不写、不显示卡住），不写座位名；轮到你那组只在卡上留状态词（等你批）和分组，不挂审批卡、不画按钮。子任务的审批卡和问话卡一律画在中间对话区输入框上方，卡上方写「子任务 #号「标题」的审批」，同一张卡只出现这一处；点卡展开沿用步骤、最新回报、看全部记录（含输入框）。看板开着时输入框上方不再列子任务；收起时标题栏「关闭」旁有「子任务 N · M 等你」，输入框上方只留一行折叠条，点哪个都开。子任务仍不进任务列表、不单独开页。后端子任务数据加 `lastActionAt`（ms，取该轮开始/结束、最新步骤、最新回报、计划写入的最晚值；只有在做组的子任务带，在等别的不给没动静时长），列表父任务行加 `childCounts`（you/running/waiting/done/total，done 含 closed，只数直接子任务）；Mac 和 iPhone 共用这两个字段。iPhone 的任务页把同一块看板做成第二页：标题下分段「对话 | 子任务 N」，系统翻页左右滑，对话页输入框上方只留一行折叠条；卡片占满宽，点卡从底部升起完整记录；首页父任务行底下加 3 像素分段条和「子任务 做完/总数」，见 `apps/ios/docs/spec/tasks.md`。测试 `apps/desktop/task_children_test.go`、`test/app-task-family.test.ts` 中的相关用例。 子任务 running 派单另显示最近动作和已跑时长，5 分钟未动改灰字没动静；有计划步骤时前缀为「派出的单：」，详情显示最近 5 步，全部记录顶行可展开同一组步骤并随最新座位状态重画（旧服务端仅时长）。

- Mac App 的 Research 页（sample-research-tool 的调研报告）同样只给本机：配了 `app.researchHome` 时 daemon 用自己的 Node 跑 `<researchHome>/bin/research list|show|edit|rm|ship --no-tweet|unpublish`（`src/channels/app/research.ts`，写操作排成一列，可能部署整站；发布、撤下、删已发布的会带回命令行对站点的核对结果），报告原样返回不脱敏；新开调研起一个工作目录在 sample-research-tool 的任务（`researchPrompt`，`src/agent/tasks.ts`），做到预览为止。接口细节见 `docs/app-api.md`「Research（仅本机）」。
- Heya 的 GitHub 页读 `GET /api/github-daily`：`Store.scheduleReplies('github_daily', 60)` 按批次把定时请求 `cron:github_daily:<日期>` 对到 heya 的回复事件（回复挂在这批最后一条请求上），不另存。接口见 `docs/app-api.md`「GitHub 每日精选」。

- 本机脚本告警（见 design.md「要事页」里「本机后台脚本的告警进待处理」）：`heya alert <类别键> <标题> (<正文>|-) [--task <n>] [--action open-task]` 由 CLI 直接写 `heya.db`（`src/store/local-alerts.ts`），不经 daemon、不要 `HEYA_AGENT_TOKEN`，鉴权靠 `~/.heya` 只有本人能写；来源 `local-alert:` 归告警、常驻待处理到「知道了」或 24 小时；同键挂着时去重，同键 10 分钟一条、全部一小时 20 条；状态目录不是本人独占（700）时拒收；退出码 0 收下/去重、2 daemon 没在跑（新存或去重）、3 太频繁、1 出错。

- AI 代提反馈（见 design.md「Heya 朋友版」里「AI 代提反馈」）：只有从 Heya 引擎跑的 daemon（朋友版，store 元数据 `engine` 非空）才有。daemon 启动时 `setFeedbackDrafts`（`src/agent/feedback.ts`）让主会话人设和任务提示多一段起草反馈的说明；`heya feedback draft --what <发生了什么> [--quote <原话>] [--task <编号>]` 由 CLI 直接写 `heya.db`（`src/store/feedback.ts`，自己的表 `feedback_drafts`，首次用时建），先脱敏（`redact`、主目录和 `/Users/名字`、本机用户名、邮箱、手机号、9 位以上数字），带任务标题和状态、heya 引擎版本，最多 3 份等着、一小时 6 份；不是朋友版拒绝。`GET /api/feedback` 和实时帧 `feedback` 给等着的草稿，`POST /api/feedback/<id>` 记 `sent`/`dismissed`（`src/channels/app/feedback.ts`）。heya 自己不往外发，发由 Heya 朋友版在用户点了以后走崩溃报告同一个中转站。

- 旧请求归档（见 design/core.md「备份与清理」）：`src/store/request-archive.ts`。`Store` 构造时给 `agent_requests` 加 `archivedAt` 列、在连接上注册 SQL 函数 `heya_request_content(requestId,content,archivedAt)`；每日备份之后 `archiveRequests` 把满 30 天的已完结请求正文压进 `heya-archive.db`，行本身留在 `heya.db`（`content=''`）。读正文的地方：`SELECT *` 读出的行过 `restoreRequest`，SQL 里直接选正文的用 `heya_request_content(...)`；新写读旧请求正文的查询也要这样，否则旧记录读到空串。

- 越用越了解老板（见 design.md「越用越了解老板」）：`src/store/profile.ts` 的 `memory_card_tags` 表（`Store` 构造时建，不动 `memory_cards`）给记忆卡标方面、来源（said / corrected / inferred）和上次确认日期；`heya memory add` 末尾可多给 `<方面> [来源]`，`heya memory tag` 补标，`list --json` / `search` 带 `area`、`origin`、`confirmedAt`，`heya memory profile` 打印开场要点；推断的不进 `memoryDigest`、30 天未确认由 `cleanup` 归档；`persona.ts` 的 `sessionContext` 给私密座位主导的任务注入 `profileDigest`（≤800 字：纠正过的、按任务标题搜到的、做事沟通、身份），任务座位按任务自己的算；`tasks.ts` 的 `correctionRule` 让任务在时记纠正。

- Heya 的 Toolkit 页（Mac、iPhone）读 `GET /api/toolkit`：daemon 每天 9:00 后查一次两台的 use-family 版本，页面并排显示、标落后和固定 fork，只查不升（`src/toolkit/`，读接口在 `src/channels/app/pages.ts`）。设计见 design.md「Heya 的全家桶页」，接口见 `docs/app-api.md`「全家桶」。

## App 入站附件

- `POST /api/attachments` 独立流式接收，必须 `Content-Length`，30 秒无新数据断开，无总期限；边写 0600 / `wx` 临时文件边算 SHA-256，结束验签，失败清理。其他接口读体方式不变。
- 文件头为 PNG/JPEG/GIF/WebP 且 ≤ 8 MiB 才算图片，其余为普通文件，不限 MIME / 大小。上传前按声明长度预判、完成后复核剩余至少 5 GiB，否则 `507 disk-full`；设备未使用附件只限 20 个，取消 64 MiB 总量限制。
- `app_attachments` 用 ALTER 加可空 `name` / `kind`，旧行为图片。原名去控制字符、换行，截 200 码点；随机落盘名只为普通文件保留安全扩展名。普通文件正文用 `[老板发来的文件] <经 neutralize 的原名> <路径>`。
- 任务回报写到的本机图片（`attachReportImages`）复制进 inbox，记成 `direction='out'`、`usedBy` 为回报请求 ID 的行；`taskDetail` 给 report 条目带上 `attachments`，正文去掉这些图片的路径（`withoutImagePaths`），下载走 `/api/attachments/<id>`，90 天过期，行删后文件由 inbox 清扫收走。
- 下载流式发送；普通文件 octet-stream、attachment 的 UTF-8 原名、nosniff，只核大小、普通文件和 O_NOFOLLOW；图片还核哈希。未用 1 天，已用图片 90 天、普通文件 14 天。
- 事件、任务时间线、queue、撤回的 `attachments` 只含图片，普通文件另在 `files: [{id,name,size}]`。输入仍共用附件 ID 字段，最多 20 个（原 4 个）。新任务可以只有附件，首个原名作临时标题，再走 titlePending。

## 本机私人说明（第一段）

主会话、任务和系统标记的称呼取 `agent.callName`，默认「用户」。`agent.personal` 默认 `<HEYA_HOME>/persona`，只读本机 `main.md` / `task.md` / `task-owner.md`；按段落 id 覆盖可改写内容，安全段锁定，坏文件回退默认，`heya doctor` 报被忽略的段落。Heya 引擎也加载，`agent.instructions` 仍在主会话最后。个人习惯从核心移到私人层；中性默认不带风险分级、异家评审和私人仓库推送授权。模块：`personal.ts` 读取与称呼、`paragraphs.ts` 段落权限、`main-paragraphs.ts` / `task-paragraphs.ts` 生成，旧 `persona.ts` / `tasks.ts` 保留出口。默认旧称呼兼容已按 2026-11-13 决定移除：「老板」「主人」仅在显式配置或本机实际记录的称呼中生效，旧记录正文不删，未配置旧称呼的解析不再兼容。两端建议按钮保留中性词，并接受服务端 decide。格式与边界见 [私人说明](proposals/personal-layer.md)，离线验收含 `test/personal.test.ts`。

## Heya Mac 分工与设置

Mac 设置固定为 AI、设备、权限、主题，朋友版另有反馈，打开默认 AI（ 起分工并进 AI 页：现在是这样分的、我的 AI、怎么分活、高级；手机端仍是分工、AI 两页）。`apps/desktop/ui_team.go` 和 `ui_team_rule.go` 负责底线、带版本的规则、待确认草稿；`ui_ais.go` 按来源列模型，复用账号添加和模型目录；添加来源顶部经 `src/setup/local-cli.ts` 发现本机已安装、已登录且版本达标的 Claude Code / Codex，一键共用 CLI 登录、不复制凭据；`ui_devices.go` 分 Heya 账号（含收起的批准新设备）、我的设备（顶上是主机）、这台的连接三块，始终显示设备名（ 去重复、并块）。`internal/appstate/team.go` 保存两份只读快照、串行写入并在 409 后刷新；`internal/heyaapi/team.go` 按 `/app/team`、`/app/ais` 合同签名请求。分工不随 sessions 的 15 秒轮询刷新；连接初始化、seat-status 帧、打开设置和写操作读取。来源暂停后账号/模型开关禁用，来源额度带读取时间。页面、测试及离线截图入口见 Mac 功能地图。

用户换人后由 Heya 主动问。`src/team/offers.ts` 通过 `team_swaps` 记 `(kind,lane,seat)` 次数，`team_offer_dismissed` 记永久「不用」，`team_task_offers` 保存每单尚未处理的建议；建表随 `ensureTeam`，与换人同事务。现有 `switchTaskSeat` 换任务主导，对应 write；pick.kind 为 null、不换 seat、只改档位或换人失败不记。第二次起且该 seat 未排规则第一、不曾拒绝，任务数据带 ruleOffer。接受按 revision upsert、origin task、保留原备选顺序，拒绝永久抑制同组合；原 rules/from-task 兼容保留，Mac 不再调用。任务卡只显示服务端建议「以后{kind}都交给 {label}？」和「好 / 不用」，失败保留问题及原因。分工无规则时只说明 Heya 会记住习惯再问；规则只给改/删，最近自动分配只读，手写规则入口放页底弱化显示（单订阅朋友版不显示底线和规则）。接口见 docs/app-api.md「分工与 AI」。

手机设置：iPhone 按分工、AI、设备对齐，细节见 `apps/ios/docs/spec/agents.md`。`src/channels/app/index.ts` 从 LOCAL_ROUTES 去掉 team，所有 `/app/team`、`/app/ais` 路由继续验签并要求 active 设备；accounts 保持本机限定。旧 `docs/design/seats.md`「分工与暂停统一」的 team 本机限定描述由本次明确授权替代。规则/策略版本字段保持原合同；暂停原本没有 revision。主机切换仍由 Mac 本机脚本执行，手机只显示连接主机及「在 Mac 上切换」。

## 本机做事习惯与称呼设置（ 第二段，未部署）

`src/agent/habits.ts` 读写 `<HEYA_HOME>/habits.md`（纯文本，4000 Unicode 码点，不跟随符号链接，生成说明时坏文件当没有、写入拒绝）；`src/habits-cli.ts` 提供 `heya habits show/add/rm/set -`，只在本机保存，原子替换，不写私人 Git 目录。主会话及全部任务说明追加经过 neutralize 的习惯补充；新可改写段 `remember-habits` 指导记做事方式，锁定任务禁止写出。App 的 GET/PUT `/api/settings/habits`、`/api/settings/call-name` 在 `channels/app/personal-routes.ts`，称呼通过 changeConfig 校验并原子写入后 configurePersonal。新说明立即生效，已运行会话不改写。Mac 设置通用页和可跳过首次引导页、iPhone 设置关于你页共用接口；格式见 personal-layer.md 与 app-api.md。验收：personal、habits、app-personal、agent-context/tasks/seat-dispatch、settings 测试，两个 App 的编译/离线测试及第一段三份快照。

第二段评审修复：`habits-hook.ts` 在 daemon 按本轮用户原话及付费/非锁定座位鉴权，`habits-change.ts` 共用变更逻辑，CLI 不再直接写文件；`habits-lock.ts` 持 pid 锁并接管已退出进程。坏文件只在说明里忽略，写入报 habits-invalid；stat 缓存和逐行引用保护补充边界。`past-call-names.ts` 保存至多 20 个旧称呼用于防伪/旧记录。App 习惯 PUT 必带 sha256 base，409 保留草稿、只更新 base；写成功更新 settings_rev。非 Heya 引擎的 App 称呼只读（callNameManaged），习惯仍可写。接口错误见 app-api.md。

第三轮：`habits-command.ts` 只解析顶层字面量命令（set - 用单引号 heredoc / 字面量 here-string）；`habits-permits.ts` 在 PreToolUse 核对本轮来源和座位，按会话、请求批次、规范化参数及 set 全文发 120 秒一次性许可，写入前消费。rm/set 必须点击确认；混合来源 add 也确认，卡显示句子或 set 前 200 码点。rm 绑定读取 base 防删错条目。主会话无座位表且无 seat 时允许本机会话。show 编号；日志记真实结果；daemon 不可用单独提示。heya-aiw 和内置派单包装脚本剥离 HEYA_AGENT_TOKEN（外部 aiw 不归本仓库控制）。Mac 分字段保留脏草稿和保存提示，settings_rev 更新 base、下次保存先提示核对；两端 409 保留草稿。两项加载失败互不影响；坏习惯仅 reset:true 能恢复，先移为 habits.md.broken-<时间>。锁定任务按 personalDirectory / HEYA_HOME 实际路径拒绝共享写入。

第四轮：Mac 重读仅在服务端字段与旧 base 不同时标冲突，无关版本变化不挡草稿保存。set 确认卡带完整逐行新旧对比（不变行省略，App detail 特例上限 24010 码点，Discord 沿用分段、末段带按钮）；直接放行 add 在成功落盘后向会话出口写现有 outbox notice，展示失败不改写入结果。习惯标题采用 callName，指导命令用单引号，免费座位及锁定任务不注入 remember-habits。iPhone 保存/清空重写直接采用 PUT 响应，不额外 GET。

## Heya iPhone 新 Agent 页

iPhone 设置里的 Agent 改用 `/app/agents` 和 `/app/agents/team`，四行分工与工具名录、只读账号/模型、备用排序、自己做及 409/422/404 行为对齐 Mac；旧设置和旧接口仍保留。iOS 的 API/状态/视图、离线演示及测试位置见 `apps/ios/docs/spec/agents.md`「新 Agent 页」。

小浣熊来源允许官方菜单全部模型（含默认推荐模型集），设置→Agent→换模型沿用现有菜单。模型名附官方 billing_effective_multiplier 或 limited_free/说明；页面打开和请求时按五分钟缓存刷新，无轮询。失败显示倍率待同步，不伪造免费。新初始化默认 SenseNova-6.8-Flash；已保存选择不覆盖，运行中任务保持原模型。

WorkBuddy 账号（执行连接 provider 为 workbuddy-cn 国内版 / workbuddy 国际版）的模型清单和倍率只取 WorkBuddy 应用自己缓存的产品配置（~/.workbuddy/cache、~/.workbuddy-ai/cache，含 conversation-product-spill，取最新且有 cli 下拉清单的那份），不调它的接口、不读它的登录。清单按它下拉（agents 里 cli 那项）的顺序补进目录，目录只存名称；选择器显示时叠加「N 倍」、modelTiers 标签（订阅优先）和此刻生效的 modelPromotions 标签与折后倍率（限时免费、夜间折扣，按 schedule 的时区、每日时段和起止时间）。缓存超过一天加「截至 月-日 时:分」；同名的模型名字后带编号（如 Hy4 flash（hy4flash-free）），下拉里已没有的模型排最后并写「WorkBuddy 下拉里已没有」；读不到缓存写倍率待同步。免费守卫照旧。

- 任务弹窗回报：只显示中文原因说明，不显示终端原文或操作命令；额度耗尽菜单说明暂停和不自动付费，未知弹窗不猜原因。仅修改回报文案，自动处理、排队与任务状态保持原逻辑。
- Claude 额度框：Claude 账号额度用完时，会话停在「You've hit your … limit / What do you want to do?」的选项框上，额度恢复后也不会自己消失，herdr 一直报 blocked。`src/agent/popup.ts` 的 `quotaMenu` 按屏幕文字认它（Claude Code 2.1.323 只有英文版）：屏幕最后是这个框，标题上方三行内有额度那一行，选项里有「Stop and wait for limit to reset」，光标停在其中一项；命令确认框、信任框、同标题的其他菜单都不算。认出后 `AgentSessionManager.handleBlocked` 按一次 Esc（等于取消，不选任何选项，所以不会选到付费的那一项），并照旧给主会话排一条「额度用完、已暂停」的说明（老板自己的话里带着额度那一行时，说明仍 不提额度，按键和结束不受影响）；框关掉后会话回到空闲，排着的消息照常送。Esc 没关掉的，和其他处理不了的弹窗一样留给老板。任务要换新会话（换了座位或目录）时，旧会话停在弹窗上原来一直算「还在忙」、切换永远不发生；现在由 `src/agent/task-popups.ts` 的 `oldSessionWorks` 判断：停在额度框上、上一轮 Stop 没列后台活、进程下面也没有活着的命令，就直接结束旧会话、新会话带 rebrief 收下排着的消息；有后台活的只按 Esc 关框，等它做完（老板点了立即送的先送进旧会话）；其他弹窗和等老板审批的照旧等着，弹窗报一次。测试 `test/quota-menu.test.ts`。

## Heya 控件动效

两端共用各自的按压反馈：iOS `ControlMotion.swift`（0.96）、Mac `ui_motion.go`（0.97），松手物理弹簧刚度 260、阻尼 20；只有 iOS 卡片 primary 按钮松手轻震。计划步骤新完成时 0.8 回弹和 300ms 描勾、文字淡化，初始完成及 Reduce Motion 直接显示；不改数据和系统 Toggle。两端 feature-map 与 iOS interaction 记录实现、回归和截图入口。

## HTTP 接口大版本

`GET /api/status` 在原有状态字段外返回 `apiMajor: 1`，常量位于 `src/channels/app/api-version.ts`。它独立于产品版本；Mac 仅支持同一个接口大版本，在初次载入和每次 SSE 重连前核对。缺字段或更低版本拒绝连接并提示更新后台，非整数视为坏响应；更高版本同样拒绝连接。鉴权、启动中与账号锁定错误保持原来的语义。

- 手机在哪（接口见 app-api.md「手机在哪」）：网段 + 试连家里/公司电脑（`app.places`）+ 设置 → Places 的地理围栏，结果进 `phone_fences` 表和内存，`heya where` 输出，不进提示词。
- Heya 中转（协议在 heya-relay 仓库 `docs/protocol.md`）：配了 `app.relay.url` 时 App 通道起来后 `src/channels/app/relay.ts` 的 `RelayConnector` 主动出站连中转（`/v1/host`），对每个 Heya 会话做 X25519 握手、AES-256-GCM 解密，把隧道里的请求原样转给本机 `127.0.0.1:<app.port>`，加 `X-Forwarded-For: heya-relay`，所以只限本机的路由经中转用不了，和走 Cloudflare 一样。身份在 `$HEYA_HOME/relay.json`（0600，`heya app relay` 生成，备用机同步带走，两台主机 ID 相同）；`GET /api/relay` 和配对串的 `relay` 字段把连接信息给 Heya。断线 1–30 秒退避重连，30 秒一次文本 ping，60 秒没动静重连；被同主机 ID 顶掉（`replaced`）后至少等 60 秒再连。重启不断（设计 `docs/design/relay-service.md`）：连中转和云账号各节点、手机会话和端到端密钥都在常驻进程 `heya relay`（launchd 的 `ai.heya.relay`，`src/relay/`）里，daemon 重启它不动，手机会话不断；本机端口还没监听时隧道里的请求遇 ECONNREFUSED 每 100 毫秒重发同样的字节，最多 15 秒（按请求进来时算，请求没到过 heya，重发安全），连上了 200 秒没回响应头也报 `upstream`（比 `/api/ai/once` 最长 180 秒长），其他错误不重发。谁连中转看 `$HEYA_HOME/relay.lock`：常驻进程持有；没装常驻进程（测试、手动跑、备用机的 `ai.heya.standby-daemon`）时 daemon 自己拿锁、一启动就连（`src/daemon/relay-fallback.ts`）。云端名单由连中转的一方写进 `$HEYA_HOME/cloud-roster.json`（每个节点最近一份全量和序号），daemon 的 `src/cloud/roster-inbox.ts` 监听前读一次、之后每秒看一次，用 `applyRoster` 写库，吊销最多晚约 1 秒；云账号 v2 连接收到 `revoked` 错误消息，或收到关闭码 4003 且原因为 `revoked` 时停止所有节点的重连。本机被移出账号由连中转的一方写 `cloud.json`，先重读、还是同一台设备才写。被顶掉（`replaced`）时所有节点一起停 60 秒（单独记，不受普通退避 30 秒上限截短），常驻进程同时在后台问备用机，标记在就让位、退出 0。daemon 作为 launchd 的 `ai.heya.daemon` 起来后装上或更新常驻进程（`src/relay/install.ts`）：plist 不在或不同就写好并加载，刚装上时 daemon 放开自己的连接交给它（这一次手机断一下）；常驻进程的代码指纹（它实际加载的十几个文件，`src/relay/owner.ts` 的 `relayCode`，朋友版引擎打包时写进 `relay-code.json`）变了才重启它，只改别处的代码不动它。常驻进程只读 config.json 的 `app.port`、`app.relay`，不加载数据库、内核、分身、完整配置，启动后不再动态加载模块，`scripts/relay-boundary.ts`（`npm run typecheck`）守着。

- 功能模块（设计见 design.md「功能模块」）：和 heya 本身无关的功能（先是 English 打字练习）不进 daemon 和 Heya 核心。数据和逻辑在功能自己仓库的本机服务里（English 是 sample-language-plugin 的 `serve.py`，127.0.0.1:8771），配置 `app.plugins` 登记名字和地址；daemon 只做 `GET /api/plugins` 和验签后的通用转发 `/api/plugins/<name>/…`（`src/channels/app/plugins.ts`，不带签名、Cookie、Access 头，回包只留三个头）。Heya 里每个功能是 `apps/ios/Features/<Name>/` 和 `apps/desktop/internal/features/<name>/` 的原生页面（不嵌网页），见 `apps/ios/docs/spec/architecture.md`、`apps/desktop/docs/spec/english.md`；功能可以自己选入口位置（iPhone 底栏一格、Mac 右栏）。以后的新功能照这个做；Research、GitHub、To-do 搬不搬另议。

「只限本机」使用本机 Unix 专用口 `$HEYA_HOME/run/app-local.sock`。中转使用独立的 `app-relay.sock`，固定按远程处理。两口共用安全绑定，目录 0700、套接字 0600，macOS 清除并核对 ACL。过渡期内 TCP 主口仅对回环且无代理头的请求沿用本机判法。每个 HEYA_HOME 的数据库保存实例号及设备迁移记录。默认到期日为 2026-12-31（UTC），或在至少一台设备经专用口验签，且最近七天经主口访问本机限定路由的设备都已迁移后提前关闭。`app.legacyLocalTcp` 可以即刻关闭或设定有上限的截止日。Windows 的回环无代理头判法默认一直有效，设置 `"off"` 即关闭。配对在验签和限流前检查来源。技能规划在设备验签后检查本机来源。字符串 `update` 优先于 `from`，`from.store` 键优先于 `from.path` 键，命中 `from.path` 时无论值的类型都要求本机来源。插件按代理头、中转来源和子进程令牌判断。详见[本机专用口与配对只限本机](../design/app.md#本机专用口与配对只限本机1379老板已定)。

任务详情的 `activity.kind=you` 提供原因、目标任务、操作列表。消息入队满 5 分钟仍未进入会话时，空闲任务会放开队列尝试自动重送。每个请求记一次重送时间，其后再等 5 分钟，期间留在「在等别的」。跨机仅对已被执行端收下的消息尝试，且执行端须支持无打断的重新投递。当前轮仍在执行、最近 30 分钟有新步骤或后台活动且投递没失联时，留在进行中（照常显示排队），安静下来后再按超时进需要你（#1448）。任务页可对超时的老板消息重新投递，并显示是在等执行电脑还是在等任务会话。详情和看板共用同一份分栏原因，动作合同见 [App API](../app-api.md)。

### 工作单运行记录

任务详情展开工作单后，Mac 通过只读接口按工作单读取每次派单的座位、开始与结束时间、运行状态和用时。展开运行后读取按时间排列的发言和命令。进行中的条目随展开的工作单刷新。找不到本机记录或旧工作单没有运行时显示原因，跨机记录显示归属提示。完整接口见 [App API](../app-api.md)。
