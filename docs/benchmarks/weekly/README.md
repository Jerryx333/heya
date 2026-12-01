# 每周性能与架构体检记录

定时  每周日 10:00（北京时间）跑一次，结果按日期追加在这里，和上一次比，变差超过 20% 的单独标出。

## 2026-11-03 首次基线（提交 2abb610）

| 项 | 数值 | 量法 |
| --- | ---: | --- |
| daemon 离线空闲基准 CPU | 901 ms / 60 s（约 1.5% 单核），10-30 为 1296 ms | `nice -n 15 node scripts/bench-daemon-idle.mjs`，完整输出见 2026-11-03-daemon-idle.json |
| 语句编译次数 | 83 | 同上 |
| 线上 daemon CPU | 2.3 s / 60 s（约 3.8%），RSS 约 165 MB | `ps -o cputime=` 隔 60 秒相减；量时 daemon 刚启动 13 分钟 |
| Heya Mac footprint | 159 MB，后台 CPU 0.0–0.3% | `footprint -p`、`ps -o pcpu`；Heya 不在前台 |
| heya.db / state.db | 11.3 MB / 3.6 MB | |

机器负载当时约 12（15 分钟均值 28），绝对值偏大，比例可信。

离线基准里最热的方法：latestAppTaskReport 365 ms（5400 次）、inFlightAgentRequests 150 ms（780 次）、openAgentTasks 109 ms（87 次）；都已有索引，单次不到 1 ms，暂不用动。

架构：src 共约 2 万行，最大也改得最勤的是 src/store/index.ts（2595 行，一周 52 次提交碰到）和 src/channels/app/index.ts（1653 行，57 次）。

## 2026-11-08（提交 94428b3，对比 11-03 的 2abb610）

| 项 | 本次 | 11-03 | 变化 | 量法 |
| --- | ---: | ---: | ---: | --- |
| daemon 离线空闲基准 CPU（同时段交替跑，各 2 次取均值） | 1261 ms / 60 s | 1117 ms / 60 s | +13% | 在 2abb610 的临时工作树和 HEAD 上交替跑 `nice -n 19 node scripts/bench-daemon-idle.mjs`；单独跑 4 次 HEAD 为 1221–1557 ms，波动约 ±12% |
| 语句编译次数 | 100 | 83 | **+20%** | 同上；多出的 17 次是测量窗口内首次用到的懒建语句，编译总耗时 3.7 ms，可忽略 |
| 线上 daemon CPU | 3.7 s / 60 s（约 6.2%） | 2.3 s / 60 s | **+61%** | `ps -o cputime=` 隔 60 秒相减；本次 daemon 已跑 10 小时、6 个 codex 任务在跑，上次刚启动 13 分钟，条件不同 |
| 线上 daemon RSS | 约 190 MB | 约 165 MB | +15% | `ps -o rss` |
| Heya Mac footprint | 69 MB | 159 MB | −57% | `footprint -p`，Heya 不在前台 |
| Heya 后台 CPU | 60 ms / 60 s（0.1%） | 0.0–0.3% | 持平 | `ps -o cputime=` 隔 60 秒 |
| heya.db / state.db | 21.8 MB / 4.5 MB | 11.3 MB / 3.6 MB | **+93% / +24%** | 文件大小；heya.db 的 12 MB 是 agent_requests（6685 行，正文约 4 百万字，每单派单说明重复带着须知），没有清理，近一周每天涨约 0.5–0.7 MB |

离线基准里调用量变化最大的：`currentAgentSession` 1104 → 2604 次（11-03 之后新加的 `TaskPopups.check`、`hook-deliver.deliverWanted` 各每秒每个空闲任务查一次，原有的 `AgentRouter.sleepIdle` 也是），`latestAppTaskReport` 5400 → 6120 次（`auto-close.dueReport` 每秒每任务一次）。单次都不到 0.1 ms，合计约 +150 ms / 60 s，就是 +13% 的来源。

架构：11-01 起一周 505 次提交；src 从约 1.8 万行涨到 2.9 万行（+63%），apps/desktop 非测试 Go 约 3.5 万行。改得最勤的：apps/desktop/main.go 60 次、src/channels/app/index.ts 52 次、src/agent/tasks.ts 52 次、apps/desktop/ui_tasks.go 50 次、src/daemon/index.ts 49 次、src/store/index.ts 44 次。涨得最快的老文件：ui_tasks.go 943 → 1454、router.ts 906 → 1197、store/index.ts 2400 → 2702、daemon/index.ts 399 → 626、cli.ts 231 → 415。行数基线本周有一次被调高（router.ts 1193 → 1197），和「只许变短」不符。

行数上限检查：store/index.ts、actions.go 已修回基线以下（删掉  停用巡检后没人调用的 `lastAgentDecisionAt`；Mac 审批和提问卡片挪到 cards.go、合并重复写法）。TasksView.swift（已提交版本 814 行）没动：主目录里有另一单对它的未提交改动，拆分会撞上，留给那一单或下次。

##  合并每秒逐任务查库（对比 c14026c）

同时段在 c14026c 的临时副本和改后代码上交替跑 `nice -n 19 node scripts/bench-daemon-idle.mjs` 各 2 次（机器负载约 16），完整输出见 2026-11-08-daemon-idle-531.json。

| 项 | 改前（2 次） | 改后（2 次） | 变化 |
| --- | ---: | ---: | ---: |
| CPU 合计 / 60 s | 538、513 ms（均 526） | 357、407 ms（均 382） | **−27%** |
| latestAppTaskReport 次数 / ms | 6120 / 约 132 | 412 / 约 9 | −93% |
| currentAgentSession 次数 | 2604 | 156 | −94% |
| agentTask 次数 | 6120 | 412 | −93% |
| agentQueueHeld 次数 | 6531 | 约 840 | −87% |
| changeToken 次数 / ms | 120 | 约 5300 / 约 27 | 新增开销 |
| 语句编译次数 | 100 | 100 | 持平 |

做法：`src/store/task-memo.ts` 把只看库的逐任务读按 `Store.changeToken()` 缓存（事务里不缓存，返回副本），Heya 任务帧整帧只取一次令牌。第一版每次读都取令牌，changeToken 涨到约 2.2 万次、约 200 ms，只降了约 20%；整帧共用一次令牌后达标。改前单独另跑的两次是 694、1065 ms，负载波动大，只用同时段交替的四次比。

## 2026-11-09 凌晨加跑（提交 4064ae8，对比 11-03 的 2abb610、11-08 的 94428b3）

 要求加跑。完整输出见 2026-11-09-daemon-idle-4064ae8.json。

| 项 | 本次 | 11-08 | 11-03 | 变化（对 11-08 / 11-03） | 量法 |
| --- | ---: | ---: | ---: | ---: | --- |
| daemon 离线空闲基准 CPU（三版本同时段交替，各 2 次取均值） | 717 ms / 60 s | 1073 ms | 1088 ms | −33% / −34% | `nice -n 19 node scripts/bench-daemon-idle.mjs`，在 94428b3、2abb610 的临时工作树和 HEAD 上交替；负载 3.7–8.5，CPU 空闲 68–75% |
| 语句编译次数 | 95 | 100 | 83 | −5% / +14% | 同上 |
| 线上 daemon CPU | 4.5 s / 60 s（约 7.5%，5 次 4.3–4.6） | 3.7 s | 2.3 s | **+22% / +97%** | `ps -o cputime=` 隔 60 秒；daemon 已跑约 3 小时，条件和前两次不同 |
| 线上 daemon RSS | 约 184 MB | 约 190 MB | 约 165 MB | −3% / +12% | `ps -o rss` |
| Heya Mac footprint（后台） | 70 MB | 69 MB | 159 MB | 持平 / −56% | `footprint -p`；在前台时 108 MB |
| Heya Mac 后台 CPU | 0.27 s / 60 s（0.45%） | 0.06 s | 0.0–0.3% | **+350%**（绝对值仍小） | Heya 原在前台，老板一小时没动电脑，临时切 Finder 到前台量 2 分钟后切回 |
| Heya Mac 前台空闲 CPU | 2.5 s / 60 s（约 4%） | 没量 | 没量 | 首次 | Heya 在前台、没人操作，3 次 2.1–2.7 s |
| heya.db / state.db | 22.8 MB（另有 WAL 3.9 MB）/ 4.6 MB | 21.8 / 4.5 | 11.3 / 3.6 | +5% / **+102%** | 文件大小 |

合进主线的上一轮修复：（每秒逐任务查库合并）、（store 拆分，store/index.ts 2694 → 735 行）、（旧请求归档）、（行数基线只降）已合；（TasksView.swift 拆分）还在自己的工作树没合，主线上该文件已是 796 行。 的效果在离线基准上看得到：latestAppTaskReport 不再进前五，最热的变成 changeToken（5306 次、约 80–100 ms，Heya 帧外每次逐任务读各取一次令牌）。 还没见效：最早的请求是 10-21，30 天门槛要到约 11-20 才有东西可归（推断），heya-archive.db 尚未生成。

线上 daemon 比离线基准高约 6 倍。对它 `sample` 10 秒：主线程 6071 个样本里约 440 个在干活，其中 HTTP 请求 113 个，SQL 自定义函数 `heya_request_content` 60 个（约占干活的 14%）。来源是  改的成果页查询：Heya Mac 每个任务帧后请求 /api/todos，里面 `hasOutputs` 全扫 task-report 正文，归档后每条正文都经 JS 函数再 LIKE。真实库副本上 14 ms 变 43 ms。已修（只有已归档的行走 JS 函数，回到约 15 ms）。

架构：11-02 起一周 572 次提交；src 从 18174 行涨到 30149 行（+66%），apps/desktop 非测试 Go 从 17444 行涨到 35901 行（+106%）。改得最勤的：apps/desktop/main.go 64 次、src/channels/app/index.ts 57 次、src/store/index.ts 56 次（多是  拆分）、src/agent/tasks.ts 53 次、apps/desktop/ui_tasks.go 52 次、src/daemon/index.ts 51 次、src/agent/router.ts 42 次、TasksView.swift 40 次。涨得最快的老文件：ui_tasks.go 943 → 1351（11-08 是 1454，已在缩）、ui_attach.go 476 → 731、HeyaApp.swift 155 → 390、daemon/index.ts 400 → 631、tasks.ts 500 → 730、ui_conversation.go 513 → 734、cli.ts 233 → 429、hook-server.ts 591 → 781（离上限 19 行）。

行数上限检查：apps/desktop/internal/appstate/actions.go 被  加到 863 行，检查没过。已把  的任务消息那组函数原样挪到 task_messages.go（actions.go 705 行），基线同时调低（ChatModel.swift 已不超标删掉，state.go 966，ui_tasks.go 1351）。 在  装好钩子之后才进主线却没被挡：作者时间和提交时间差 14 秒，像是在别处提交后拣进来的，`git cherry-pick` 不跑 pre-commit（推断）。

值得做的三项（已有任务在修的不列）：

1. Heya Mac 每个任务帧后都拉一次 /api/todos：daemon 每次全扫回报正文判断有没有成果、算待办。把 `hasOutputs` 和待办结果按 `changeToken` 缓存（同  的 task-memo），或改成任务帧里带待办版本号、变了才拉。收益：再去掉线上 daemon 约一成 CPU；改动 src/channels/app/pages.ts、apps/desktop 的 stream.go；风险低。
2. Heya Mac 前台没人操作时 2.5 s / 分钟，是后台的 9 倍。先查是哪块在持续重画（猜测是每个任务帧都整页重画，或运行中任务的计时、转圈），没变化时不重画。收益：前台 CPU 降到接近后台；改动 apps/desktop 的界面刷新；风险低到中。
3. src/channels/app/index.ts 1727 行、一周 57 次改动，是现在最大也最勤的业务文件。照  拆 store 的办法，按路由领域拆（路由表留在 index.ts，任务、待办与成果、会话、座位、配对各一个文件）。收益：改一个页面只碰一个小文件、冲突少；改动只搬代码不改行为；风险中（路由多，要跑 app 相关测试全套）。属于架构调整，待确定。

另：行数上限钩子挡不住拣进主线的提交，可在推送前（pre-push）对 main 跑一次全量 `scripts/line-limit.ts`，或把它放进部署脚本；待定。
