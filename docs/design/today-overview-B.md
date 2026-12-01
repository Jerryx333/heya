# 今天总览 · 设计骨架 B

，/ 一路定稿。界面和文案照 `~/Downloads/1115-今天总览设计/C1.html`（C1.png）。只做 Mac。

## 1. 模块和文件

| 层 | 文件 | 做什么 |
|---|---|---|
| 读源 | `src/agent/usage.ts`（扩） | `ledgerLine` 多留 `declared`、`kind`、`session`；新增 `turnSpans(path, from, to)`：从对话记录取每轮起止（Claude：`system`/`turn_duration` 的结束时刻和 `durationMs`；Codex：`task_started` 到 `task_complete`；没有这两种标记时，用「真实用户消息 → 本轮最后一条」兜底） |
| 读源 | `src/agent/inflight.ts`（新） | 读 aiw `state/inflight/*.json`（会话、座位、开始时间、pid 还活着），只读 |
| 计算 | `src/agent/today.ts`（新，纯函数） | `machineDay(sources, window)` → `MachineDay`；`mergeDays(days[])` → `TodayView`。不碰文件，只吃数组，好测 |
| 采集 | `src/agent/today-sources.ts`（新） | 把本机的任务会话、主会话、账本、正在跑的派单、approvals 表收成 `sources`；只收**本实例自己的会话** |
| App 接口 | `src/channels/app/today-routes.ts`（新） | `GET /app/today`：本机 `machineDay` + 各台电脑的结果合并；30 秒内存缓存 |
| 电脑接口 | `src/computers/routes.ts`（加一条） | `GET /api/computer/today?from=&to=`：只回本机 `MachineDay` |
| Mac | `apps/desktop/ui_today.go`（新）、`ui_today_clock.go`（新，画表盘和命中） | 左栏「今天」入口（放在「要事」下面），页面三卡 + 表盘 + 排行；文案进 `locales/*.json` |

## 2. 接口形状

时间一律毫秒时间戳，时长一律毫秒；家名由**算的那台电脑**解析好再给。

```jsonc
// MachineDay：一台电脑报自己的
{ "machine": "example-userdeMacBook-Pro", "now": 1794990000000, "from": 1794934800000, "to": 1794990000000,
  "rings": [ { "key": "heya", "name": "Heya", "cells": [ /* 96 个数，每格毫秒 */ ],
               "wait": [ /* 96 个数，Heya 圈专有：等你批准的毫秒 */ ],
               "tasks": [ /* 96 个数组，每格涉及的任务号 */ ] },
             { "key": "codex", "name": "Codex", "cells": [...], "tasks": [...] } ],
  "heya":   { "workMs": 0, "waitAgentMs": 0, "waitApprovalMs": 0, "tasks": 20 },
  "agents": [ { "key": "codex", "name": "Codex", "ms": 0, "runs": 49 } ],
  "results": { "done": 23, "partial": 31, "failed": 19, "quota": 4, "network": 8, "other": 7 },
  "running": [ { "key": "codex", "task": 1124, "since": 0 } ] }

// TodayView：App 拿到的
{ "updatedAt": 0, "from": 0, "to": 0, "rings": [...合并后...], "levels": [a, b, c],  // 1–4 档分界
  "busiest": { "cell": 44, "ms": 0 }, "heya": {...}, "agents": [...], "results": {...},
  "machines": [ { "name": "ExampleMacBook-Pro", "ok": true, "asOf": 0 },
                { "name": "example-userdeMacBook-Pro", "ok": false, "asOf": 1794980000000 } ] }
```

为什么电脑之间传「每格毫秒」而不是原始时段：合并只是逐格相加；不把对话记录的细节传到别的电脑；包体固定在约 8 圈 × 96 格。

## 3. 计算口径

- 窗口：发起方本地 0 点到现在（`from`、`to` 由发起方定，传给各台电脑，免得各自算时区）。跨午夜的时段截到 `from`。
- 各家 Agent 格：每次派单 `[end-secs, end]`，加上正在跑的 `[since, now]`；按格切开相加，同家并发照加。
- Heya 格 = 本实例任务会话和主会话的「轮」，减去「等 Agent 交活」（同会话派出的单的时段）和「等你批准」（approvals 表 `createdAt → decidedAt/expiresAt`，callId 里的会话对上本实例）。等批准另记进 `wait`，表盘画斜纹，不改底色。
- 结果：`declared=success` 或（`kind=ok` 且没声明）→ 做完了；`declared=failure` → 没全做完；`kind≠ok` → 没跑起来，按 `quota`/`transient`/其他分原因。
- 其他：全天合计不到 1 分钟的家并进「其他」；最多显示 6 家 + 其他；认不出家名的座位进「其他」。
- 档位：合并后所有圈的非零格取四分位，四舍五入到分钟给图例；全天都是 0 时只画浅灰、图例隐藏。
- 只算自己：账本按 `session` 过滤，只留本实例 store 里的会话（任务会话、主会话）。同一台电脑两份 heya 共用账本，各报各的，不重复。没会话的行不计入，诊断里记个数。

## 4. 刷新和开销

- App 页面开着时每 60 秒拉一次；后台 30 秒缓存，多个窗口共用。
- 账本、对话记录都按文件大小增量读（沿用 `ledgers`、`readFile` 的缓存）；`turnSpans` 只保留当天的轮。
- 预算：打开到出图 < 1 秒（本机算 < 200 ms，问别的电脑并发、各限 3 秒）；后台常驻内存增量 < 20 MB。

## 5. 第二步：多台电脑

- 发起方对每台在线电脑并发 `GET /api/computer/today?from&to`，3 秒超时。
- 成功：缓存这台的 `MachineDay`（内存 + `heya.db` 一行，重启不丢）。失败：用缓存，`machines[].ok=false`，页面写「另一台 HH:MM 后没连上」；缓存不是今天的就当没有。
- 时钟偏差：电脑回 `now`，和发起方收到时的时间差超过 1 分钟，就整体平移它的格子（按格取整）；参照 `task-progress.ts` 把未来时间拉回现在的做法。
- 去重：每台只报自己实例的会话，所以不会重复。任务被搬走的，原电脑上没有它的对话记录和派单，自然不计。

## 6. 测试（对应五条验收）

1. `today.test.ts`：用今天真实数据脱敏后的样例（73 条派单 + 20 个任务的轮 + 23 张卡），断言顶部三卡、排行、抽查三格和设计稿一致；Mac 截图测试 `TestTodayShots` 出明暗两张，和 C1.png 对照。
2. 正在跑：造一个 inflight 文件，60 秒内页面上出现那一格（单测 + 实机）。
3. 边界：空账本空记录 → 只画 Heya 圈、不报错；跨午夜一条；两个实例共用一本账本时各算各的、总数不翻倍；只干 2 秒的家进「其他」。
4. 性能：用 1.7 MB 账本 + 100 份记录测 `machineDay` 耗时；daemon 打开页面前后各量一次内存和 CPU，写进证据页。
5. 多台：假电脑路由返回 `MachineDay` 后合并；超时走缓存并显示时间；时钟快 5 分钟的电脑格子被拉正。

## 7. 没把握的

- Codex 当主导时对话记录的轮标记，要拿真样本确认。
- 主会话的会话号怎么从 store 拿全（会轮换），可能要读 `owner-sessions`。
- mygo 的 Tooltip 能不能跟着鼠标在同一块画布里换内容；不行就用自绘浮层。
- 审批卡 callId 的格式（`agent:<n>:<会话>:<tool_use>`）是不是所有来源都一样。
