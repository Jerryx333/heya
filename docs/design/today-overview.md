# 今天总览

/ 及之后在  里定稿；界面和文案以 `~/Downloads/1115-今天总览设计/C1.html`、`C1.png` 为准。只做 Mac。
两份骨架见同目录 `today-overview-A.md`（Codex）、`today-overview-B.md`（Claude）。本文以 B 为底子（电脑之间传每格汇总、合并就是相加），补进 A 的口径和防错。

## 验收

1. 左栏「今天」打开的页面和设计图一致；抽三格加顶部三卡，用原始记录另算一遍，结果一致。
2. 正在干的活 1 分钟内上图；页面开着每分钟刷新，「现在」指针跟着走。
3. 新用户只显示 Heya 一圈且不报错；只干几秒的家并进「其他」，圈名放大；跨午夜从 0 点算；同一台电脑两份 Heya 不重复算。
4. 打开 1 秒内出图；后台内存和 CPU 给改前改后实测，不明显变差。
5. 第二步：连着的那台能看到另一台的任务和主聊天；另一台断开时显示上次数据并写明时间；时钟差几分钟不错位。高风险，另一家模型评审后交用户确认再上线。

## 1. 模块

| 层 | 文件 | 做什么 |
|---|---|---|
| 读源 | `src/agent/usage.ts`（扩） | 账本行多留 `declared`、`kind`、`session`、`run_dir`，新读法不影响现有任务用量 |
| 读源 | `src/agent/today-turns.ts`（新） | 对话记录 → 每轮 `[start,end)`：Claude 从真实用户输入到本轮最后一条回复（排除 sidechain、isMeta、tool_result、压缩摘要）；有 `turn_duration` 时用它校准；Codex 用 `task_started`/`task_complete`/`turn_aborted`。正在进行的轮算到 now；会话已不活跃又没有结束标记的，停在最后一条记录 |
| 读源 | `src/agent/today-sources.ts`（新） | 只收**本实例**的会话：从本 HEYA_HOME 的 `agent_sessions` 建索引（含轮换前的会话、主聊天）；账本按 session 过滤；inflight（`state/inflight/*.json`，进程还活着才算）；approvals 按 callId `agent:<行号>:<会话UUID>:<tool_use>` 的第三段对会话 |
| 计算 | `src/agent/today.ts`（新，纯函数） | `machineDay(sources, window)`、`mergeDays(days)`；只吃数组，不碰文件 |
| App 接口 | `src/channels/app/today-routes.ts`（新） | `GET /app/today` → `TodayView`；30 秒缓存，并发请求共用一次计算 |
| 电脑接口 | `src/computers/routes.ts`（加一条） | `GET /api/computer/today?from&to` → 本机 `MachineDay`；只报本机，不再去问别的电脑 |
| Mac | `apps/desktop/ui_today.go`、`ui_today_clock.go`（新）、`internal/heyaapi` 加类型 | 左栏「要事」下加「今天」；三卡、表盘、排行；文案进 `locales/{zh-Hans,en}.json` |

改完同步 `docs/spec/app.md`、`docs/app-api.md`、`apps/desktop/docs/feature-map.md`。

## 2. 接口

时间是毫秒时间戳，时长是毫秒。家名由算的那台电脑解析好再给。

```jsonc
// MachineDay：一台电脑报自己的（第二步电脑之间传的就是它）
{ "schema": 1, "machine": "example-userdeMacBook-Pro", "clockAt": 0, "from": 0, "to": 0, "complete": true, "issues": [],
  "rings":   [ { "key": "heya", "name": "Heya", "cells": [/*96 个毫秒*/], "wait": [/*96，仅 heya：等你批准*/],
                 "tasks": [/*96 个请求方任务号数组*/], "otherTasks": [/*96 个其他电脑任务数*/] }, { "key": "codex", "name": "Codex", "cells": [...], "tasks": [...] } ],
  "heya":    { "workMs": 0, "waitAgentMs": 0, "waitApprovalMs": 0, "tasks": [1115, 1117], "otherTasks": 0, "main": true },
  "agents":  [ { "key": "codex", "name": "Codex", "ms": 0, "runs": 49 } ],
  "results": { "done": 23, "partial": 31, "notStarted": 19, "unknown": 6, "running": 1,
               "reasons": { "quota": 4, "network": 8, "other": 7 } } }

// TodayView：App 拿到的（合并后再算档位、其他、最忙）
{ "updatedAt": 0, "from": 0, "to": 0, "rings": [...], "levels": [q1, q2, q3], "busiest": { "cell": 44, "ms": 0 },
  "heya": {...}, "agents": [...], "results": {...}, "complete": true,
  "machines": [ { "name": "ExampleMacBook-Pro", "ok": true, "asOf": 0 }, { "name": "…", "ok": false, "asOf": 0, "why": "offline|unsupported|clock|pending" } ] }
```

电脑之间只传每格汇总，不传对话内容、命令、路径；包体约 8 圈 × 96 格。

`pending` 表示这台尚无当日缓存或失败记录，且本轮后台拉取中（含等待并发名额）；`ok=false`、`asOf=0`，不单独导致 `complete=false`。跨午夜旧轮仍在途时，在线且无缓存的电脑先 pending，旧轮结束立即拉新一轮；不把旧轮结果写回新日缓存。真实失败仍标 offline/unsupported/clock，后续重试不掩盖已知失败；已有缓存照旧展示。Mac 显示「正在取另一台电脑的数据…」，本次打开页面收到 pending 或请求失败后每隔 3.5 秒补拉，共用最多 3 次，成功且无 pending 后次数清零；只有到点发出才计数，激活窗口保留未到期的补拉，之后回到 60 秒刷新。

工作单 124 修正：tasks 仅含请求方命名空间的号，活动托管映射只取 epoch≥0，退役映射取 computer_retired（缺失则只保留时长）；其他电脑任务按原归属去重后只计 otherTasks（Heya 全天及每格）。Heya 标题数为合并去重后的 tasks.length + 各台 otherTasks；格子提示另写「另有 N 个其他电脑的任务」，0 不显示。旧包缺少 otherTasks 按 0 处理；非法任务号单独剔除、记 invalid-task/complete=false，不把电脑判为断连。

## 3. 口径

- **窗口**：发起方本地 0 点到现在，`from`/`to` 由发起方定，传给各台电脑。时段先裁到窗口再切格，边界不重复算。
- **各家 Agent**：每次派单 `[ts-secs, ts)`（开始时间是推算的），加上正在跑的 `[started, now)`；同家并发照加，一格可超过 15 分钟。账本里已有终态的，inflight 那条不再算（按 run_dir 对；对不上就只算账本那条）。熔断跳过、加锁跳过的行不算尝试。
- **Heya 三种时间**（A 的区间算法）：对每个会话，T=轮，A=等批准（`createdAt → decidedAt ?? expiresAt`，不超过 now），D=该会话派出的单。等你批准 `P=T∩A`；等 Agent 交活 `W=(T∩D)−P`；自己干 `H=T−(P∪W)`。三者加起来等于 T，测试要验守恒。Heya 格的颜色只看 H，P 画斜纹。
- **结果**：`declared=success` → 做完了；`declared=failure` → 没全做完；`kind≠ok` → 没跑起来（quota/ratelimit→额度，transient→网络，其余→其他）；`kind=ok` 但没声明 → 「没说结果」；正在跑 → 「还在跑」。结果卡的条只画前三类，后两类用小字写「另有 N 次没说结果、N 次还在跑」。
- **家名**：座位标签按 ` · ` 分段，通常取第一段；首段是运行程序名 `pi` 时取第二段账号名；第二段为空或仍是 `pi` 时取第三段的第一个词，没有第三段则归其他；key 按显示名生成，保留名 heya/other 归其他；认不出、已删的进「其他」。全局合并后，全天不到 1 分钟、又没在跑的家并进「其他」；最多显示 6 家加「其他」。
- **档位**：合并后所有圈的非零格（Heya 用 H）取四分位，线性插值；没有非零格时全灰、图例隐藏。分钟只在显示时取整。
- **最忙**：各圈相加最大的一格，同值取早的；全天没有记录时写「今天还没有工作记录」。
- **不重复**：每份 Heya 只报自己会话的派单、轮和审批卡。同一台电脑上两份 Heya 共用账本，也各算各的。发起方那份审批卡是镜像，callId 里的会话不在它的索引里，自然不算；测试要覆盖。
- **不完整**：读不全（文件读失败、对不上会话的行太多、超出上限）时 `complete=false`，页面右上角写「部分数据没读到」，不当成完整的一天。`unfinished-turn`（按最后记录截断）与 `transcript-missing`（本日读取器从未读到的对话文件 ENOENT，例如旧远程任务本机没有记录）只保留诊断，不单独使 `complete=false`；两处完整性判断共用诊断名单，本日读过后消失、权限等其他读失败仍为 `file-unreadable`，账本缺失处理不变；合并时仍兼容旧对端仅因 unfinished-turn 上报的 false；transcript-missing 是新诊断名，旧对端遇到缺记录仍报 file-unreadable/complete=false，要对端升级后才适用上述诊断豁免；空 issues 的 false 和真实错误仍不完整。

## 4. 刷新和开销

- App 页面可见时每 60 秒拉一次，窗口激活立即补一次；离开页面就停，不加常驻定时任务。
- daemon 与 App 兜底账本路径共用 `todayAiwState(config, home)`：plannedSeats 固定用 `dispatchPaths(home).state`，没有 app 配置也生效；其他情况用 `seatHealthSource(app.aiwState, { aiwBin: aiwProgram(), aiwConfig })`，顺序为显式 app.aiwState → AIW_STATE → aiw 程序所在安装 → aiwConfig 所在安装，与挑人传同一程序；只读定位，不写配置。
- 每次先读小的（inflight、未决审批），再增量读账本和对话记录（按文件大小、inode 续读，截断或换文件就重读）。
- 本页的缓存和现有任务用量的缓存分开，并设上限：解析缓存 16 MiB、打开的文件状态 256 个；超了就返回 `complete=false`，不悄悄丢。
- 目标：有缓存时 1 秒内出图；第一次打开冷读要在真实数据（这台的 1.7 MB 账本、百来份对话记录）上实测，结果写进证据页。

## 5. 第二步：多台电脑

- 发起方对每台在线电脑并发 `GET /api/computer/today`，走 `ComputerDirectory` 现成的签名会话（参照 `directory.ts` 查状态的写法），每台 3 秒超时，最多同时问 2 台；先画本机和缓存，回来后再刷新。首次无缓存且本轮拉取中回 pending，不误报离线；Mac 收到后每隔 3.5 秒补拉，仍有 pending 或请求失败就继续，同次打开共用最多 3 次，成功且无 pending 后次数清零，离开页面取消。窗口激活保留未到期补拉，只有到点发出才计数；没有补拉时照常激活刷新，次数耗尽回到每分钟刷新。
- 成功：按台缓存上一份 `MachineDay`（内存）。失败：用缓存，标「另一台 HH:MM 后没连上」；缓存不是今天的就不用；对方是旧版本（404）写「这台还不支持」。
- 时钟：记发出 t0、收到 t1、对方 `clockAt`，偏差 = clockAt − (t0+t1)/2；已有 offset（含 0）时先检查回差，测量值与 offset 相差不超过 1 秒就沿用、不重问，保持原点以复用增量缓存；否则绝对偏差小于 2 秒记 offset=0、不重问，达到 2 秒按 Math.round(measured) 保留到毫秒并校正窗口、重问一次，两次仍共用 3 秒期限；拿回来再整体平移回来（按格取整）。绝对偏差超过 5 分钟、本机时钟倒退，或需新校正时往返超过 2 秒（沿用已有偏差时不看往返），标 `clock`、用旧缓存。回答方同一天里因校时挪原点只丢解析缓存、保留「今天读过」的记录，读过后消失的对话记录仍判不完整；跨日才全清。
- 断开时不把对方「正在跑」的继续延长，停在上次读到的时刻。
- 合并：逐格相加，再统一算其他、档位、最忙、排行。

## 6. 测试

| 验收 | 测试 |
|---|---|
| 1 | `test/today.test.ts`：用手工样例，另写一个逐秒枚举的参考算法复算卡片、每格、排行、最忙，并验守恒（各圈格和=圈用时；H+W+P=T；结果各类之和=尝试数）。Mac `TestTodayShots` 截图，和 C1.png 对照 |
| 2 | 刷新后新建 inflight，推进假时钟 60 秒，页面数据里出现；终态落账本后不翻倍；进程已退出的 inflight 不算 |
| 3 | 空 HEYA_HOME：只有 Heya 圈、不报错；23:59–00:01 的单各算一分钟；昨天弹出、今天批的卡；两份 HEYA_HOME 共用一本账本，各认自己的会话，合计不翻倍；只干 2 秒的家进「其他」，正在跑的保留 |
| 4 | 用这台真实规模的数据测 `machineDay` 冷读、热读耗时；daemon 开页前后量内存和 CPU，写进证据页 |
| 5 | 假电脑：两台合并；超时走缓存并显示时间；404；时钟快 5 分钟被拉正；镜像审批卡不重复 |

后台：`npm run typecheck`、`npm test -- -j 2 test/today*.test.ts test/computers-today.test.ts`；Mac：`env -u GOROOT nice -n 10 go test -p 1 -run TestToday .`。

## 7. 已知限制

- 「做完了」是 Agent 自己报的，不等于验收通过。
- 「等 Agent 交活」是轮和派单的重叠，不能证明 Heya 真在空等。
- 派单开始时间是「结束 − 时长」推出来的。
- 夏令时不处理（一天按本地 0 点到下一个 0 点的真实毫秒切 96 格）。
- 原生 API 会话（非 Claude/Codex 对话记录）暂不分段，计入 `issues`。
- 只有 Mac；iPhone 不做。
