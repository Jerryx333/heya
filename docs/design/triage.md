# heya 设计：事件分流（GitHub issue / PR / CI 失败 → Jev → 开单或审批卡）

> （父，「借鉴 ikaga：Jev 事件分流」）。**已实现第一期，未上线。** 风险：高（会自动开单、有对外动作），实现完成后换家模型评审，合入上线前交用户确认。

## 来由与范围

老板看了朋友 ikaga 的设计（触发源 → Jev 快速分流 → 回复/关闭、修复、评审、忽略 → 结果进 Needs you 等 Allow/Deny），说「我们也做，我们也有 jev」。Heya 之前只有定时任务，没有「外面来了事件自动分类开单」的入口。

第一期只接老板自己 GitHub 账号（`example-owner`）名下仓库的三类事件：新 issue、新 PR、GitHub Actions 失败。以后再接 crash log、反馈、release，只加来源适配器。

## 怎么比出来的（design-twice）

- 设计 A（Claude，本单执行方）：daemon 里轮询 → 库里事件收件箱 → 规则闸 → Jev → 落地为「开任务」或「提议卡」，对 GitHub 的写只有提议卡一个出口。
- 设计 B（GPT-6.2-Sol）：GitHub App webhook → 公网持久收件服务 → example-mac-a 拉取；自动任务必须跑在隔离虚拟机里；发布分步骤带标记对账。
- 评分标准六条（对外动作单出口、幂等续跑、退路、改动面、上限与范围、扩展），A 14 / B 15；匿名评委（SenseNova）15 / 15，选 A 做底子：B 的公网收件服务和隔离 runner 都未核实，是上线前置，第一期落不了地。
- 从 B 补进来：①对外写分步骤、发前先记、正文带稳定标记、结果不明进 `uncertain` 只读对账；②开单前和执行前现查仓库归属/公开/fork；③CI 重跑先看最新一次是否已转好（`superseded`）；④Jev 鉴权故障熔断、尊重 `Retry-After`、调用次数持久化；⑤单仓库上限；⑥`createApproval` 抽出能参与外层事务的写入；审批卡归属任务要显式（现有 `taskOfCall` 只认 `agent:`/`peer:`）。
- 否掉 B 的：公网收件服务（要新部署和监控，第一期用 1–3 分钟轮询够用）、单独的 GitHub App 凭据和隔离虚拟机（见「提示注入」一节的取舍，第一期改为缩小自动开单的范围）、分流卡只认 App 按钮（沿用现有审批的入口）。

## 调用方怎么用

每台参与换班的电脑配置相同的 GitHub 账号和初始值班电脑名：

```jsonc
"triage": {
  "enabled": true,
  "duty": { "default": "example-mac-a", "staleMinutes": 120 },
  "github": {
    "owner": "example-owner",
    "pollSeconds": 60,               // 搜索接口：一次请求拿全部名下仓库的新 issue/PR
    "ciPollSeconds": 180,            // CI 失败：只查最近 ciActiveDays 天 push 过的仓库
    "ciActiveDays": 7,
    "ignoreAuthors": ["dependabot[bot]"],
    "ownerAuthored": "ignore",       // 老板自己（含 Heya 代记）的 issue/PR 不分流：老板用 issue 记待办
    "repos": { "example-owner/heya-triage-lab": { "ownerAuthored": "triage" } }  // 单仓库覆盖（验收用的测试仓库）
  },
  "jev": { "timeoutMs": 3000, "minConfidence": 0.8 },
  "limits": { "tasksPerHour": 3, "tasksPerDay": 10, "repoTasksPerHour": 1, "repoTasksPerDay": 4,
              "cardsPerHour": 6, "jevPerHour": 120, "burst": { "events": 5, "minutes": 10 } },
  "cardTtlHours": 168,
  "cwdRoot": "~/code"
}
```

```sh
heya triage status            # 开关、上次轮询（成功/失败原因）、各状态件数、今日开单/上限、Jev 今日次数和中位毫秒、熔断状态及下次重试时间
heya triage log [N]           # 最近 N 件：链接、分类、置信、Jev 毫秒、落地（任务 #/卡/忽略理由）
heya triage pause|resume      # 暂停只停落地，事件照收；恢复后照顺序处理，暂停期间超过 24 小时的合成一张汇总卡
heya triage try <链接>         # 现拉一件、真问 Jev、出「试跑」卡（批了也不发）、不开单
heya triage poll              # 下一秒轮询一次
heya triage duty <电脑名>       # 发给老板审批，确认后换班
# 只在分流开出的任务会话里能用（daemon 核对调用方就是这个事件的任务）：
heya triage propose merge  --pr 42 --why "<一句话>"
heya triage propose review --pr 17 --body-file review.md          # 第一期 GitHub 评审只发 COMMENT
heya triage propose reply  --body-file reply.md [--close]
```

一个私有仓库的 bug issue 从进来到「等你」：

```
GitHubSource.poll()        → RawEvent[]                       src/triage/github.ts
TriageWatcher.tick()       → triageReceive()                   INSERT OR IGNORE（键去重）+ 游标，同一事务
  process(row)             → screen(row, policy)               规则闸：bot/老板自己写的/公开/fork/非老板 → 忽略或只出卡
                           → classify(row)                     Jev：{category:'fix', confidence:.97, ms:312}
                           → repoMeta(repo) 现查               归属/私有/fork 变了 → 改按新范围
                           → decide(...)                       {kind:'start-task', role:'fix'}，过配额
                           → state→claimed 独立提交，再落地
                           → prepareTaskStart().write() + 事件 state→done(outcome task)  同一事务；提交后 afterCommit
任务修好、推分支开 PR       → heya triage propose merge --pr 42  hook-server op → proposalCreate()（同事务建卡）
Heya「等你」：Allow        → executeProposal()                 现查 → 记步骤 → gh pr merge → executed
             Deny          → rejected，任务时间线写一行
```

## 类型、模块与接线

- `src/triage/types.ts` 定义事件、分类、范围和落地结果。`config.ts` 解析开关、账号、轮询、Jev 和配额。
- `github.ts` 经注入的 `GhRun` 分页读取。issue 和 PR 按仓库及编号去重，CI 按仓库、工作流及 head SHA 去重。issue/PR 按创建时间搜索。CI 每轮读每个活跃仓库最近 20 个失败 run，以 `updated_at` 作为失败时间，并沿用稳定键去重。两个游标均记录最后成功轮询的起点，按事件时间重叠 10 分钟，故障后从保存的游标补读，CI 补读受每仓库 20 条上限约束。首次启动只接收当时及之后的事件。CI 最新一次重跑没有结论时等一分钟再查，成功才标为 superseded。
- `jev.ts` 用四选一请求分类，记录单调时钟耗时。Jev 鉴权问题持久化熔断，等 30 分钟再用下一件到期事件探测一次，成功复位。429/503 按 Retry-After 延长退避。低置信、失败或不合法的分类三次后走未分类卡。GitHub 403/429 次级限流按 Retry-After 退避，真实鉴权失败 30 分钟后重试。状态命令显示两条 GitHub 流的失败原因和下次读取时间，以及 Jev 熔断和下次探测时间。
- `policy.ts` 决定范围、分类与事件类型的配对、任务和卡配额。`watch.ts` 每轮最多推进 20 件，每件一格。开单、补入 CI 任务、建卡与更新事件在同一事务内提交。任务建立后通知路由取请求。
- `tasks.ts` 准备仓库目录、修复或只读评审任务说明。`proposals.ts` 起草、生成卡片文案、核对批准和发布结果。PR 合并和首期 COMMENT 评审都绑定卡上显示的提交。
- `start.ts` 组装 daemon 依赖和停机信号。`cli.ts` 提供状态、事件记录、暂停、恢复、试跑、立即轮询及任务提议。`triage.propose` 用任务会话 token 和事件落地任务号做身份核对。
- `store/triage.ts` 建表、存状态、算配额。提议与 `insertApproval` 在同一事务落库。现有 Heya「等你」与任务页用 `taskOfCall` 识别任务卡。拒绝和过期写入任务时间线。
- 审批结算由 watcher 轮询审批行（沿用飞书模式）。阶段为 open → executing → executed，发出前记每个步骤及标记。gh 明确非零退出时步骤和提议均记 failed，出一张带脱敏错误摘要的说明卡。进程中断或返回不明确时进入 uncertain，只读对账从一分钟起指数退避，最长一小时。确证未发布、原批准还有效且范围和目标仍匹配时，每个提议最多续做一次。对账还不确定时给一张说明卡。获批开单先检查暂停和配额，再读 GitHub。等待时保存下次重试时间，间隔至少一分钟。
- `scripts/triage-boundary.ts` 随 typecheck 扫描 GitHub 写命令字面量。白名单为发布模块及 `agent/guard.ts`、`agent/github-write-guard.ts`，测试在扫描目录外。

## 实现选择与骨架差异

- 以派单修订为准，daemon 轮询审批，复用 open → executing 条件更新，省去单独的 approved 中间写入和审批回调分发。
- 以派单验收为准，fork、非 owner、组织和归档仓库忽略，公开自有普通仓库走卡。骨架 screen 注释把 fork 和非 owner 写为 ask-first。
- 任务挂卡的 API 保持现有路径。时间线沿用系统通知，接受 `triage-decision` 事件。
- 组装时注入工作目录、时区、通知出口、轮询周期、发布函数与停机信号。提议写入可指定通知出口，计数可传时区和 burst 窗口。暂停起始记录在事件 JSON 里。
- Jev 逐个调用。试跑用单独事件键写审批卡，不推进生产游标。
- 无草稿时，老板可选择开任务、只关闭问题或略过。修复任务说明要求在工作树分支操作，启动沿用现有工作树和放置逻辑。

## 存储

```sql
CREATE TABLE triage_events (
  id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, source TEXT NOT NULL, kind TEXT NOT NULL,
  repo TEXT NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL, author TEXT NOT NULL,
  data TEXT NOT NULL,                       -- RawEvent 其余字段 JSON（body 已截断、已过 redact）
  state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, retryAt INTEGER,
  scope TEXT, scopeReason TEXT, category TEXT, confidence REAL, jevMs INTEGER,
  outcome TEXT, taskId INTEGER, receivedAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL
);
CREATE INDEX triage_events_due ON triage_events(state, retryAt) WHERE state <> 'done';
CREATE INDEX triage_events_task ON triage_events(taskId);
CREATE TABLE triage_cursors (stream TEXT PRIMARY KEY, since INTEGER NOT NULL, etag TEXT);
CREATE TABLE triage_jev_calls (at INTEGER NOT NULL, ms INTEGER NOT NULL, ok INTEGER NOT NULL);
CREATE TABLE triage_proposals (
  id INTEGER PRIMARY KEY, eventId INTEGER NOT NULL REFERENCES triage_events(id), taskId INTEGER,
  kind TEXT NOT NULL, args TEXT NOT NULL, digest TEXT NOT NULL, approvalId TEXT NOT NULL UNIQUE,
  trial INTEGER NOT NULL, state TEXT NOT NULL, createdAt INTEGER NOT NULL, settledAt INTEGER
);
CREATE TABLE triage_publish_steps (
  proposalId INTEGER NOT NULL REFERENCES triage_proposals(id), step INTEGER NOT NULL,
  state TEXT NOT NULL, marker TEXT NOT NULL UNIQUE, remoteId TEXT, PRIMARY KEY (proposalId, step)
);
```

另有 `$HEYA_HOME/logs/triage.jsonl`（每步一行、整行过 redact）、`$HEYA_HOME/triage/pause.json`。

## 部署

- 配置节缺省不存在时功能停用。启用需要 `agent.runtime: hc`。在参与换班的同账号电脑上启用相同的 triage 配置，且保留 GitHub 读取和 Jev 凭据。
- 无需公网入口或改 launchd。首次启用时从当前时间开始接收。已有游标时从上次记录补读，仍受 GitHub 搜索索引和接口可见范围约束。

## 多台电脑

- 只有当前值班电脑收件、分类、开单和出新的事件卡。已有的提议卡继续由出卡电脑结算。修复与评审任务沿用普通放置，收件电脑不指定执行电脑。任务在另一台运行时，提议经电脑账本回到任务发起电脑。
- `triage.duty.default` 设置 epoch 0 的电脑名。保存后的值班状态用电脑 ID 及单调递增的 epoch。签名状态交换传递 `triageDuty`，旧版缺这个字段时略过。启动时先等电脑目录中的对端完成一轮状态交换，最久 60 秒。
- 事件按稳定键去重，落地前先独立提交 `claimed`。重启后找已提交的任务关联，找不到就出「拿不准」卡。游标与已领取和已完成键的摘要通过签名接口推送，只有键、状态和结果编号。镜像按序号补发。对端没有待处理事件的正文，所以镜像游标最多推进到最早尚未领取的事件，接班时从那里补读。
- 老板用 `heya triage duty <电脑名>` 发起审批。在线交接时，旧机在事务里保存新 epoch 和新值班电脑，再返回完整游标和已领取、已完成名单。新机导入后才开始轮询。交接和镜像都以对端已领取或完成的摘要覆盖本地尚未处理的同键事件，保留本地已完成的结果。中途断开时旧机保留交接记录以便重发。
- 非值班机每 10 分钟查看联系时间。超过 `triage.duty.staleMinutes`（默认 120）时，向 GitHub 搜索接口读一次游标之后的 issue/PR 计数，出「换本机值班／先不换」卡。同次失联只出一张，旧机恢复后自动作废。旧机连接不上时，老板仍可决定由本机从镜像接班，结果提示最后同步时间及此后可能重复开单。旧机恢复时先学到新 epoch，再补发本机结果。网络分区内的冲突受最后同步点限制。中转没有租约，换班始终由老板发起。

## 设计理由与边界

- **轮询而不是 webhook**：webhook 要公网入口（App 接口在 Cloudflare Access 后面，GitHub 过不去）或新部署一个收件服务，还要给 390 个仓库各配 hook；断网期间仍要靠轮询补。搜索接口一次覆盖全部名下仓库的 issue/PR（实测可用），60 秒一次；CI 只查近 7 天活跃仓库，3 分钟一轮。延迟 1–3 分钟对分流够用。代价：创建后几分钟内就删掉的 issue 可能漏，可接受。
- **先进库再处理**：游标与事件同一事务写，游标不会越过没落库的事件；崩溃只停在某个状态，重启按状态续跑。
- **对外写只有提议卡一个出口**：守卫审批绑一次工具调用、1 小时过期、任务得挂着等；提议卡是 daemon 自己的卡（照飞书草稿卡），可挂 7 天，批准后 daemon 执行。内置 GitHub 写守卫仅适用 `triage_events.taskId` 对应的分流任务。hook 启动时带任务范围，daemon 验证任务身份，跨机放置和迁移携带该任务规则；普通任务和主会话沿用自身规则。GraphQL 识别 mutation，显式 REST GET 允许带字段。
- **修复结果怎么进「等你」**：任务递交 `propose merge` 后，待批的 Allow/Deny 卡自动让任务进入「需要你」。卡还在等时可报 `task end external`，沿用外部等待的定时或后台活规则。
- **提示注入**（B 提的真风险）：守卫不是沙箱，任务里的 agent 有本机 gh 登录，被注入的 agent 理论上能绕开卡直接写 GitHub。第一期不做隔离虚拟机，改为缩小自动开单的面：自动开单只限**老板名下、私有、非 fork**的仓库，那里能开 issue/PR 的只有老板和协作者，老板自己写的默认不分流，所以自动任务的输入实际只来自协作者和 CI 日志；公开仓库的外部 PR 要老板先在卡上点「开评审任务」才开；评审任务只读、不跑 PR 代码。以后放开公开仓库自动开单，先做隔离执行。
- **同时写**：事件状态只有 watcher 一个写者（daemon 单实例锁）；propose 只写提议表；两次批准点击由 `proposalSettle(from)` 条件更新挡住只执行一次。
- **崩溃恢复**：领取独立提交。开单、任务关联和结果同事务；提交后通知前崩溃时，路由会捡起已落库的任务。开单准备或写入事务失败时退回 classified，先后等 1 和 5 分钟，第三次失败出卡让老板决定是否再试。重启时只剩已落库的领取且找不到结果，才出「拿不准」卡。
- **B 对派单转述的修正（已核对）**：`createApproval` 不只绑工具 hook（飞书已用独立 callId），但它自己开事务；`afterCommit` 最后是 `poke()`，可恢复的依据是已提交的任务和请求；审批还接受 Discord 引用回复和 file inbox；`ask/do --item` 没有批准消费。
