# 今天总览 · 设计骨架 A

工作单 113 /  v2；2026-11-18，WIB（UTC+07:00）。状态：待实现、待验收。
只提出模块、合同和口径；本单只新增本文，不修改代码、既有规格或设计索引，不提交。
视觉基准：工作单附件 `1115-今天总览设计/C1.html`、`C1.png`；已经阅读 HTML 并查看 PNG。
假设：统计本实例管理的任务主导会话和主聊天，包含已关闭任务的今日活动，不含用户手开的外部会话；不对就说。
第一步单机；第二步打开页面时向各台询问，再由 App 所连的发起方合并。两步共用事实模型。

## 1. 模块划分、接线和界面

以下文件名除注明现有者外均为拟新增，实现时再同步 spec、App API 合同和 Mac 功能地图。

| 位置 | 职责和边界 |
| --- | --- |
| `src/agent/today-types.ts` | 时间窗、来源、任务引用、事实、快照类型；协议版本 1 |
| `src/agent/today-sources.ts` | 只读本实例会话、账本、inflight、审批；归属及来源完整性检查 |
| `src/agent/today-turns.ts` | Claude/Codex 对话适配器：真实输入、回复、轮终止和分段起止 |
| `src/agent/today-calculate.ts` | 纯函数裁切、区间运算、分桶、分类、排行、四分位 |
| `src/agent/today-service.ts` | 增量扫描、快照版本、单次计算复用、预算和缓存淘汰 |
| `src/store/today.ts` | 本地日事实与读取游标的持久缓存，独立表，缓存故障可重建 |
| `src/channels/app/today.ts` | `GET /api/today`、格子详情；使用现有 App 签名认证 |
| `src/computers/today.ts` | 第二步按需拉取、来源校验、版本替换、跨机合并和陈旧标识 |
| `src/computers/routes.ts`（现有） | 固定 peer 路由表新增 `GET /api/computer/today` |
| `src/computers/index.ts`、`src/daemon/index.ts`（现有） | 注入本地服务及 directory；peer 接口只能返回本地事实，禁止递归询问 |
| `src/channels/app/index.ts`（现有） | 登记 App 路由及依赖，不把计算写进 HTTP handler |
| `apps/desktop/internal/heyaapi/today.go` | JSON 类型与请求；不读日志、SQLite 或文件系统 |
| `apps/desktop/internal/appstate/today.go` | 当前日快照、请求取消、可见时刷新、防旧回包覆盖 |
| `apps/desktop/ui_today.go`、`ui_today_clock.go` | 三卡和排行；环形几何、命中检测、悬停与键盘详情 |
| `apps/desktop/ui_nav.go`、`ui_main.go`（现有） | 要事下新增「今天 / 跨任务的工作全貌」，`sel="today"` 打开页面 |
| `apps/desktop/locales/{zh-Hans,en}.json`、`internal/demo/` | 实现时登记中英文词条与离线演示接口；本文不改它们 |

现有依据：`usage.ts:44–58,102–126,187–237` 有增量读，但账本没有 inode 检测、容量上限；不能宣称已满足本页预算。
`task-usage.ts:60–111` 按任务逐会话算累计并缓存，不能循环调用它来拼一天，也不能从累计数恢复时段。
`ui_task_usage.go:17–65,223–234` 提供原生视图和时长格式写法；保留任务页现有 token/费用口径。
`apps/desktop/docs/feature-map.md:17–32,313–320` 是导航、无窗口截图和用量浮层的接线依据。

界面按 C1：1440×1000 校准，左栏约 280，正文左右留白 32；顶部三卡宽度比例 1:1:2。
标题「今天总览」、日期/星期、右上「更新于 HH:mm / 今天」；下方左表盘右排行，间距 18。
三卡文案：「交出去的活 / N 次 / N 个 Agent 接过活」「干活时间 / Agent… / Heya…」「结果」。
保留「几家同时干，时间各算各的」「没做完的也算进用时」「认不出是哪家的，算在『其他』里」。
表盘 00 在上、06 右、12 下、18 左；最外圈 Heya，内圈按用时降序，同值按家名稳定排序。
中心显示「最忙 / HH:mm–HH:mm / 几家加起来干了 N 分」，现在指针为强调色虚线。
零档 `#e5e5e5`，四个非零档 `hsl(13 63% 90%/75%/60%/45%)`，不为各家另分颜色。
斜纹裁在格内且不截获鼠标；鼠标悬停和 Tab 聚焦均显示家名、时段、分钟、任务号；Esc 关闭。
C1 的秒级小家仍各占一圈、图例为示例数值；本单明确要求短时家并入其他、四分位动态档界，以本单为准。

## 2. 接口 JSON 与字段单位

所有 `*At`、`*Ms` 是安全整数毫秒；绝对时间为 Unix 毫秒，时长非负；次数整数；未知为 `null`，不用 0 代替。
所有区间左闭右开。接口只给统计字段、匿名事实 ID、任务引用；不给正文、命令、路径、审批预览或错误原文。
`GET /api/today?date=2026-11-18&timeZone=Asia%2FJakarta`，时区取 App 当前时区并显式展示；服务器验证 IANA 名称和日期。
第一步 `scope=local`，第二步 `scope=account`（响应字段）；接口限今天，保留昨日日缓存只为跨午夜续算和在途回包。
响应示例（数组仅展示一个元素，实际每圈 `bins` 固定 96 个）：

```json
{
  "schema": 1, "scope": "local", "revision": "snapshot-1",
  "window": {"date":"2026-11-18","timeZone":"Asia/Jakarta","startAt":1794934800000,"endAt":1795021200000,"asOfAt":1794935700000,"binMs":900000},
  "generatedAt":1794935700000,"complete":true,"refreshing":false,
  "sources":[{"sourceId":"host-a/instance-a","computer":"电脑 A","observedAt":1794935700000,"receivedAt":1794935700000,"state":"fresh","clockOffsetMs":0,"clockUncertaintyMs":0,"issues":[]}],
  "summary":{"dispatches":1,"agentFamilies":1,"agentMs":300000,"heyaWorkMs":600000,
    "results":{"done":1,"incomplete":0,"notStarted":0,"running":0,"unknown":0,"reasons":[]}},
  "heya":{"taskCount":1,"mainIncluded":false,"workMs":600000,"agentWaitMs":300000,"approvalWaitMs":0},
  "families":[{"id":"codex","name":"Codex","members":["codex"],"workMs":300000,"runs":1}],
  "scale":{"thresholdsMs":[375000,450000,525000],"colors":["#e5e5e5","hsl(13 63% 90%)","hsl(13 63% 75%)","hsl(13 63% 60%)","hsl(13 63% 45%)"]},
  "rings":[{"id":"heya","name":"Heya","workMs":600000,"bins":[{"index":0,"workMs":600000,"approvalMs":0,"level":4,"taskCount":1,"detailKey":"snapshot-1/heya/0"}]}],
  "busiest":{"index":0,"workMs":900000},
  "coverage":{"unknownSessions":0,"unknownRuns":0,"ambiguousRuns":0,"omittedFacts":0,"issues":[]}
}
```

`results.reasons` 每项 `{"code":"quota","count":2}`，只解释 `notStarted`；未知码保留为 `other`，不显示原始报错。
`state` 为 `fresh|stale|loading|unavailable|unsupported`；`issues` 为固定代码数组，如 `missing-transcript`、`clock-skew`、`limit`。
`complete=false` 表示读不全/来源缺失；`refreshing` 表示刷新进行中，正常缓存刷新不必把 complete 改成 false。
`agentFamilies` 数合并「其他」前的已识别家数；无法识别的座位不冒充一家，副文案另提示未知数量。
`GET /api/today/cell?revision=…&ring=…&index=0&cursor=…` 返回同一版本格子详情：

```json
{"revision":"snapshot-1","ring":"heya","index":0,"workMs":600000,"approvalMs":0,
 "tasks":[{"origin":"host-a/instance-a","taskId":80,"kind":"task","workMs":600000,"approvalMs":0}],
 "nextCursor":null}
```

任务引用固定 `{origin:string,taskId:number|null,kind:"task"|"main"}`；主聊天 taskId=null，不伪造任务号。
详情每页最多 100 个任务；快照过期返回 409 `snapshot-expired`，App 重取总览，不混入新版本详情。
第二步 peer：`GET /api/computer/today?startAt=…&endAt=…&asOfAt=…&timeZone=…&cursor=…`。
查询时间由发起方决定，跨度最多 27 小时（兼容 DST）；时钟换算见第 5 节。响应是可重算的最小事实，不是已上色格子：

```json
{
 "schema":1,"sourceId":"host-b/instance-b","revision":"local-8","observedAt":1794935700000,"clockAt":1794935700000,
 "window":{"startAt":1794934800000,"endAt":1795021200000,"asOfAt":1794935700000},
 "complete":true,"issues":[],"families":[{"id":"codex","name":"Codex"}],
 "facts":[{"id":"opaque-run-hash","type":"dispatch","sessionKey":"opaque-session-hash",
   "task":{"origin":"host-a/instance-a","taskId":80,"kind":"task"},"epoch":0,
   "familyId":"codex","startAt":1794934800000,"endAt":1794935100000,"observedAt":1794935700000,
   "state":"finished","result":"done","reason":null,"quality":"exact","replaces":[]}],
 "nextCursor":null
}
```

事实 `type=turn|dispatch|approval`；turn/approval 的 familyId、result、reason 为 null；`state=open|finished|unknown`。
dispatch 的 result 为 `done|incomplete|notStarted|running|unknown`；reason 为 `quota|network|other|null`；clockAt 是发送响应时的对端时钟，不能用陈旧的 observedAt 替代。
`endAt=null` 仅用于 open/unknown；open 按 observedAt 延展，unknown 只能算上次已证实的部分。
`quality=exact|derived|unknown`：账本用结束时间减 secs 反推开始为 derived；不冒充原始开工时间。
`replaces` 为已确认被此终态替换的在途事实 ID；epoch 为托管纪元，本机非托管为 null。
每页最多 500 条且编码后不超过 256 KiB，cursor 绑定来源、窗口、revision、偏移；版本变动重开整份拉取。
400 参数不合法；401/403 沿现有认证；404 不支持；429 带 Retry-After；读取缺口用 200 + complete=false，不伪装空日。

## 3. 计算口径与单机去重

**来源归属。** 先从本 HEYA_HOME 的 `agent_sessions` 建索引，包含轮换前的 sessionId 及 transcript 文件名中的 UUID。
索引覆盖 `task:N` 与主聊天 logical；会话 UUID 规范为小写，只接受本实例实际主导过的会话。
不得扫描账本后按 workdir、任务标题、主机名猜任务，也不收其他实例或手开会话的派单。
当前已搬走的任务在本机发生过的历史仍算；远端代办行、镜像记录不作为本地执行来源。
归属冲突（同 UUID 对应不同实例/任务）进 `ambiguousRuns`，停止重复计入，等待明确归属，不随便选第一行。

**主导轮。** 扩展读取器输出区间，保留 `sessionUsage()` 原返回合同；不要用 `activeMs` 均匀摊到一天。
Claude 从真实 user prompt 起，到该轮最后一条 assistant 回复结束；排除 sidechain、isMeta、tool_result、压缩摘要和重复消息块。
Codex 真实 user message 开轮，结合 turn_id、task_started/task_complete/turn_aborted 判定边界；不能把工具输出当新轮。
这里「真实用户消息」指送入主导的一条实际请求，包含有来源记录的定时/系统补话，不是仅凭 role=user 判断老板本人。
相同 prompt/turn ID 的分块合并；新输入打断旧轮时，旧轮最多到新输入时刻，不能延到下一轮回复。
已结束轮取最后回复时间；被停止且无回复取明确终止时间，缺少两者则标未知，不从会话创建时间补算。
正在跑的轮有运行态、当前轮绑定且未停止时取 now；会话不活跃而缺终止时冻结在最后证据时间并标缺口。
原生 API 会话的现有 nativeUsage 仅提供累计；第一步未适配分段前标缺失，不能声称覆盖所有 Agent 类型。

**派单。** 账本 `ts` 是写入完成记录的时间，`secs` 是秒，归一化 `endAt=Date.parse(ts)`、`startAt=endAt-round(secs*1000)`。
依据外部写入端 `ai_worker.py:839–845,3585–3591`；它可能包含收尾耗时，精确开工时间未记录的条目标 derived。
inflight 的 `started` 支持 ISO 和旧秒时间；`actual ?? seat` 选实际接活方；活进程检查复用 `seat-status.ts:146–181`。
优先使用 run_dir 对账；旧 inflight 缺 run_dir 时，用本地观察保存的 session、actual、prompt、开始时间与终态时间区间唯一匹配。
只在唯一候选且时间交叠时建立 replaces；多候选不猜，只计已明确终态，歧义在途暂不加入次数和用时、计入 ambiguousRuns 并显示缺口。
账本终态优先，读取顺序为账本后 inflight，期间结束的单下一次再对账；同一 run_dir 重复行只更新同一事实。
没有 run_dir 的终态用源账本命名空间加规范行内容哈希去重；完全同内容的两个独立尝试不可区分，列为已知限制。
inflight ID 用源命名空间、session、pid、started、actual；pid 复用、重启、备用座位重试不合成同一单。
失活且未落终态的派单冻结到最后观测时刻，result=unknown；不能仅凭 timeout 字段判定它完成。

**次数与结果。** 交出去次数是今日开始的独立执行尝试数，备用重试各算一次；跨午夜带入的单只贡献今日时长。
结果三组也是上述尝试的终态；另列「N 次还在跑 / N 次结果未记录」，不把它们塞进失败，三组条形分母只用已知终态。
done：`kind=ok && declared=success`；incomplete：`declared=failure` 或 `kind=format|empty|timeout|interrupted`。
notStarted：已知启动/接入失败 `auth|account|quota|ratelimit|transient|not_installed|invalid_argv|locked|skipped_breaker|skipped_disabled`。
`kind=ok` 但 declared 缺失/undeclared，或 kind=other/未知新增值，都归 unknown，不能由 rc=0 推断做完。
额度原因 quota/ratelimit→quota，transient→network，其余→other；有失败正文但无结构化原因时仅显示「其他」。
这三组是账本执行结果标签；notStarted 也可能耗费登录/重试时间，所有已知 secs 都算用时，不宣称 CPU 实际工作时长。
`ledgerRuns` 现过滤 skipped_breaker/locked 且要求 run_dir；新读取需保留这些事实，旧任务用量调用维持原过滤行为。
有记录但无法得出开始时间的零执行失败按记录时间计次数、时长为 0；若仅缺少 secs 则标未知时长，不能填 0。

**Heya 三种时间。** 对每会话逐轮做区间运算，T=轮区间，A=该会话审批等待并集，D=该会话派单区间并集。
等你批准 `P=T∩A`；等 Agent 交活 `W=(T∩D)−P`；自己干 `H=T−(P∪W)`；三者互斥且 `|H|+|W|+|P|=|T|`。
同会话重叠轮先合并，多个任务各算各的；多个并行派单的 Agent 用时相加，Heya 等待只计并集，不随 Agent 数翻倍。
后台派单超出主导轮的部分仍算 Agent 用时，不凭它延长 Heya 的轮；主导一边派单一边工作时上述 W 是占用口径，不证明实际空等。
审批区间 `[createdAt,min(decidedAt ?? expiresAt,expiresAt,now))`，无效倒序丢弃并报缺口；待批到过期立即停止。
按 `agent:<数据库会话行号>:<会话UUID>:<tool_use id>` 关联，不把第二段当 UUID（`store/approval.ts:12–13`、`hook-server.ts:648`）。
审批自身可保留完整事实用于追溯；排行和斜纹只用与轮相交部分；同会话多卡重叠取并集，拒绝、作废同样截止决定时刻。
斜纹放 Heya 圈，因为现有审批归属是主导会话；没有明确执行方关联时不把它复制到每个 Agent 圈。

**跨午夜、分桶、分家。** 先裁 `[dayStart,min(now,nextDayStart))`，再与每个桶求交；开始或结束恰在边界不重复算。
一天按显示时区的 00:00–24:00，普通日 96×15 分钟；DST 重复时刻合并到同一墙钟格、缺失时刻为 0 并提示日长。
DST 格的 tooltip 列两个真实时间范围及 UTC 偏移；实际毫秒时长照加，不能强行把 23/25 小时拉伸成 24 小时。
Heya 圈的颜色只由 H 决定，P 仅叠斜纹；Agent 圈是各次派单时长相加，一格可超过 15 分钟。
座位名录 label 取 ` · ` 分隔的首段，trim/NFC 归一；明确同家标签统一 familyId，未知/已删座位归 other，禁止按模型猜家名。
先按原家汇总：今日已知时长严格小于 60 秒且无在途的家并入「其他」；60 秒保留，在途家即使只有几秒也保留便于观察。
「其他」保留 members、次数与任务详情；家数先算后合并。跨机在全局合并后才执行阈值，不能各机先删小家。
非零格集合 S 取最终全部圈的 workMs，包括 Heya、合并后的其他，不含 approvalMs；排序后 Q(p) 用线性插值 `(n−1)p`。
`x=0→0`，`0<x≤Q1→1`，`Q1<x≤Q2→2`，`Q2<x≤Q3→3`，其余→4；相等档界允许空档，不强凑颜色。
S 空时 thresholdsMs=[]，全灰；单值落第一非零档；图例随阈值生成，分钟仅显示时舍入，计算一直用毫秒。
最忙格按所有圈 workMs 相加取最大，同值取较早；全零显示「今天还没有工作记录」，不编造最忙时段。
右侧 Heya taskCount 按有轮交集的逻辑任务去重，主聊天另提示；Agent 排行与内圈同顺序，条宽相对最大值。

## 4. 刷新、增量与资源上限

打开页立即取本地/合并缓存并触发更新；页面可见时每 60 秒一次，窗口重新激活立即补一次，离页取消专用轮询。
单次计算与同窗口请求共享进行中的 Promise；刷新完成通知 App 立即重取，不把「再等下一分钟」叠加在扫描后。
要满足新在途 60 秒内出现：每次刷新先扫小体量 inflight 和 pending 审批，发布快照，再分批补历史。
App 页面持有前台租约 75 秒；有租约后台最多每 50 秒采集一次并发完成事件，保证采集与显示预算共不超过 60 秒。
刷新计时只在有页面需求时存在；多客户端共用一份，按 12 个页面估开销，退出后租约到期停止，不新增永久采样任务。
文件游标存 dev/ino/size/mtime、字节 offset、UTF-8 未完整行；截断/换 inode 重建该来源，完成后替换，不叠加旧事实。
账本只解析追加部分；首次历史读取异步分片每批 ≤256 KiB、单次调度 ≤8ms 后让出事件循环；并发读文件最多 2。
会话扫描仅索引本实例所属路径，已关闭且无变更的不重读；仍读跨午夜未完轮起点，不只搜今天时间戳。
审批按今日相交条件加 pending 集读取，不能仅按 createdAt>午夜；决议变更替换原事实，已有索引不足时再评估加索引。
日缓存存去正文的事实、所有权和游标，持久化按变化合并写最多每分钟一次；跨日写入时淘汰前日之外内容，不设清理定时器。
建议硬限：每实例今日/昨日合计 50,000 事实、256 个打开文件状态、未完成行每文件 256 KiB、解析缓存总字节 16 MiB。
本地与 peer 快照共用总 32 MiB 内存预算；持久缓存 64 MiB；最多 16 来源、每来源保留最近两个快照版本，LRU 受总预算约束。
超过容量暂停低优先历史装载并返回 limit/omittedFacts；不得悄悄丢后继续 complete=true；异常超长行跳过且记计数。
不能只限制 Map 个数：`usage.ts` 的 messages/bySession 可无限长，复用解析逻辑时必须隔离本页有界缓存，不继承无限状态。
断连缓存保留 last observedAt，今天内可显示；跨日没有今日快照时显示「这台今天还没读到」，不把昨日图当今日。
1 秒目标：有缓存首图 ≤1 秒；无缓存先画空框及读取状态、异步扫描，真实完整首图仍须在代表性冷启动样本中测到 ≤1 秒。
冷启动大日志无索引时无法保证完整首图 1 秒，列为交付门禁风险；骨架屏出现快不能充当该条验收通过。

## 5. 第二步：逐台询问、合并、断连与时钟

复用 `ComputerDirectory.session(id)` 的签名 peer 会话；调用写法参照 `directory.ts:407–415`，不由 Mac App 连各台。
路由沿 `routes.ts:30–47` 的固定表和 verifyPeer 校验，仅同账号未吊销 host；不复用或放宽 App 普通设备权限。
首次 GET 返回缓存；同时向目录中 mode=peer 的每台和本机计算器取数，网络并发最多 2，单台 3 秒超时，不阻塞已有图。
分页后台取完、校验同 revision 后原子替换该来源；失败保留上一完整快照，不能把半份分页与旧份相加。
页面可见时随同一分钟刷新重取；404 显示「这台还不支持今天总览」，断连显示「上次读到 HH:mm」，从未成功显示缺失。
不把本页成功/失败写成目录 status 的 lastOk，不改变已有失联与放置策略；吊销或退出账号立即清对应缓存。
各台只报本地执行事实；发起方按 fact.id/replaces 去重后重算全部卡片、时长、排行、阈值和最忙格，不相加各机摘要。
`sourceId` 是已认证 host 加稳定 HEYA_HOME 实例 ID；实例 ID 用本地 metadata 的随机 UUID，不发送 HEYA_HOME 路径。
事实 ID 独立于 sourceId：账本以 hash(host、规范账本位置、session、run_dir)；轮以原会话 UUID+轮 ID；审批以原执行端实例+审批 ID。
同机两个 HEYA_HOME 共享账本时，各自先按所属会话过滤；相同原始单的 hash 一致，再防一次重复，不以两个数据库行号当不同单。
规范账本位置仅本地参与哈希，不出接口；文件复制/主机改名会改变命名空间，需显式别名或报冲突，不能声称哈希解决所有迁移。
托管任务通过 `computer_hosted(origin,originTask,epoch)` 映射回发起任务引用（`handoff-tables.ts:5–9`）；本地任务用本实例 origin。
发起端 `computer_asks` 的镜像审批不再统计；只接受执行端原始审批事实，避免等待在两台各算一次。
人工搬机的真实不同轮仍各算，只去同一原事实的镜像；旧 epoch 的有效历史保留，旧 epoch 声称还在跑的尾段截止已知移交时刻。
未获停机证明而两台真同时执行时，分别算实际耗时并标任务可能重复执行；不能为了数字好看把真实消耗去重掉。

时钟：记录发出 t0、收到 t1、对端响应 clockAt=r；估算 offset=r−(t0+t1)/2，uncertainty=(t1−t0)/2；observedAt 只表示数据新鲜度。
首轮用宽至两端各 ±5 分钟的窗口探测，再按 offset 换算统一窗取本地事实；超出允许范围不把窗口默默拓宽。
后续请求将发起方窗口整体加 offset，对端按自己的时间裁切，接收后各端点减 offset，再裁到统一当天与 asOfAt。
同一快照整段平移，保持区间长度；缓存保存该次 offset，不用新的偏差重新平移旧快照。
对端时钟快导致未来开始时，借鉴 `task-progress.ts:13–30` 的未来时间钳到 now；端点反序或不可用则记 unknown，不造负时长。
该现有代码仅钳未来时间，并未实现时钟同步；这里的偏差估计是新增设计，不宣称已可复用完整实现。
RTT>2 秒、|offset|>5 分钟或偏差突跳>60 秒，标 clock-skew，保留旧可信缓存；首次无可信样本则缺失。
签名协议在验证前拒绝的时钟偏差无法靠此接口修正，沿原错误显示「时钟不同步，暂时没读到」，不得绕过验签。
断连时不把上次 open 事实继续加到现在，仅算到它的 observedAt；重连用新完整快照替换，一次性补齐。

## 6. 五条验收对应的测试清单

全部用临时 HEYA_HOME、人工 transcript/ledger/审批、假时钟、假 peer；不读真实账号数据、不调真实模型、不跑全量测试。

| 验收 | 测试与可审证据 |
| --- | --- |
| ① 页面与设计一致，数字能独立重算 | `test/today-calculate.test.ts`：手工区间 fixture，另用逐秒枚举参考算法复算卡片、每格、排行、最忙；核对总量守恒。Mac `today_ui_test.go` 固定时钟 1440×1000 截图对 C1，另验窄窗口、深浅色、空态、悬停和键盘；动态阈值与小家合并差异按本文标注 |
| ② 正在跑的 1 分钟内上图 | `test/today-refresh.test.ts`：在刷新后 1ms 新建 inflight/轮/审批，推进假时钟至 60 秒，断言 App 已收到更新；终态先落账本、在途后删不翻倍；锁失效、PID 复用、读取失败冻结而非无限增长 |
| ③ 新用户、跨午夜、双实例 | `test/today-sources.test.ts`：无 aiw 无任务全灰；缺日志是未知；23:59–00:01 各日一分钟；审批昨日创建今日决定；轮换、闭单、主聊天、重复消息、tool_result、DST；两个 HEYA_HOME 共一账本，各只认自己 UUID，合计不重复 |
| ④ 1 秒及 CPU/内存 | `test/today-performance.test.ts`：代表性 256 会话、50,000 事实，缓存命中与进程冷启分别记录首张完整图 p95；刷新只读新增字节，恒定 96 格；开/关页与 12 客户端单请求复用。记录 RSS 增量目标≤32 MiB、平均 CPU 增量≤单核 1%、空闲无本页采集；有界试验≤60 秒、低优先级、并发≤2，未达标不得只报类型检查通过 |
| ⑤ 跨电脑合并与断连 | `test/computers-today.test.ts`：两台不同任务/同家、同任务搬机、审批镜像、双实例、跨机短家合并后达阈值；分页乱序、版本变化、重放、旧协议、吊销、断连冻结、重连替换、无缓存缺失；±时钟差、长 RTT、跨午夜、不合法负数/超长 payload、签名被拒均离线覆盖 |

其他守恒：结果三类+running+unknown=今日尝试数；家用时和=Agent 总用时；Heya 三类和=轮并集逐会话总和；各圈格和=圈用时。
四分位另验空集合、一个值、重复阈值、恰在档界、同家并行单格>15 分、仅有审批的零色斜纹格。
运行时要求 Node ≥22.19，运行相关 `npm test -- -j 2 test/today-*.test.ts test/computers-today.test.ts` 和 `npm run typecheck`；实际文件落地后展开文件名。
Mac 相关测试用 `env -u GOROOT nice -n 10 go test -p 1 -run TestToday .`；截图按现有 HEYA_SHOT 流程，不启动用户日常 App。
本文验收仅查文件、150–300 行、七部分、JSON 可解析、五条映射及引用路径；上述功能测试是实现阶段清单，尚未执行。

## 7. 风险、未核实项与原文差异

- 结果标签不等于人验收：declared=success 是执行方自报；设计保留「做完了」但不说「已通过验收」。失败原因只信结构化 kind。
- `C1.html:1119` 的示例有秒级独立圈和固定图例；按本单 60 秒阈值和动态四分位实施，布局、色阶、文案保持 C1。
- 附件《能不能做-逐项核对.md》第二节建议随回报推送；本单已定按需 GET，采用后者；不把“回传已存在”写成事实。
- `usage.ts:63–99,147–166` 主要读取累计/轮事件，不是完整真实输入分段解析；新增过滤器和 native 适配覆盖度未核实。
- `ai_worker.py:3488–3500` 普通 inflight 没有 run_dir，而 `3083–3092` 另一条路径有；模糊配对只能报缺口。补稳定执行 ID 需另单改 aiw，本单不动共享设施。
- label 首段作为家名的全名录一致性未核实；需要脱敏 fixture 核对已删、改名、别名，不能按未知产品名推断不存在。
- “等 Agent 交活”是轮与派单的重叠，不能精确证明人在等；轮内思考、网络等待也包含在“自己干”，不是 CPU 采样。
- 时钟估计受网络不对称影响；未来钳位是防御，不是准确同步。默认超限门槛和 DST 展示需实现时用 fixture 验证。
- 冷首图性能、mygo 环路径命中和大圈数文字布局尚未实测；数据齐全前不承诺五条功能验收已过。小家合并后仍圈数过多时允许图卡滚动/放大，不藏数据。
- 检查时工作区已有未跟踪的 B 稿；未读、未改。`task-worktree check` 命令不可用，当前已是指定 linked worktree，无切分支动作。
