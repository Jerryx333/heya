# 设计骨架：老板换话题时自动分流到新子任务

## 选型（design twice 结论）

两份整体形状不同的骨架，三家模型（Claude / Codex / SenseNova 盲评）**一致选 B 做底子**：

- **A（撤回重投）**：消息先进原任务 `agent_requests` 队列（queued），后台判「新话题」后把仍排队的消息撤回、改投子任务。致命伤：任务空闲秒回时，消息一进 queued 就被 busy hook / 终端启动 / 跨机转发取走，撤回抢不到 → **在最常见场景（老板痛点  正是任务空闲时接连发话）按设计漏分**。A 把这包装成「保守闸」，实则是漏分，架构层无法靠实现弥补。
- **B（落盘待判）**：消息先落到独立收件表 `task_topic_routes`，**判定前完全不进投递队列**，判完才在一个 SQLite 事务里结算归属（原任务或子任务）。消息不和投递队列抢，空闲秒回也能分流。

**从 A 补两处**（评委建议，已并入）：
1. 把不分流条件收敛成 A 的「单一前置闸纯函数」形态——`readTopicGate` 里五类 + 等回话 + 锁/停/隐私收成一段顺序短路，`TopicBypass` 枚举保留，判断逻辑不散落在多个调用点。
2. 留 A 的「连发同一新话题合并到一个子任务」接口占位——避免「判第一条时来第二条就整体留原任务」过于保守，或连发被拆成多个子任务。先占位、首版不实现。

**否掉**：A 的撤回重投架构（第 2 条验收失效）；A 的内存去重（改用表，崩溃语义更稳）。

## 验收五条（老板已确认）

1. 换明显无关话题 → 自动新分一路（子任务）处理，原任务不被污染，本单告知老板。
2. 同一件事（追问/补充/纠错/「继续」）不误分；拿不准一律不分。
3. 判断走便宜小模型、有超时；超时/判不准不分。
4. 回报引用、按钮、审批卡、问题卡、斜杠命令一律不分流。
5. 锁定、暂停、隐私任务不分流，判断时照旧遮蔽。

## 1. 用法即规格

```http
POST /api/tasks/1200/messages
{"clientId":"<UUID>","text":"帮 FlowGuard 演示视频写一版中文配音稿","source":"composer"}
200 OK  {"requestId":"app:<UUID>"}   # 200 = 消息已持久接收（落到收件表），不代表已送原任务
```

- 判为新话题：新建 `parent=1200` 的子任务，首条消息是用户原话；原任务页显示「这件事我新分一路去做了」；原任务模型收不到这条。
- 老板发「刚那个函数名拼错了」或「继续」→ 判 same / 直通，进。
-  正等老板选测试环境，老板在输入框回「用 staging」→ 即使 `source:composer`，等回话闸直接交给，分类器零调用。
- 回报引用、选中文字、点「照建议做」、审批/问题卡 → 各走原路径，不进分类。

## 2. 核心类型与签名

```ts
// ── src/channels/app/task-routes.ts：task-message 增加可选 source ──
type TaskMessageSource = 'composer' | 'action' | 'legacy';
// 普通输入框声明 composer，按钮(「继续」「怎么样了」等)声明 action，旧客户端无字段按 legacy。
// 只有 composer 有资格进分类；action/legacy/带 reply/首字符为 '/' 一律直通原任务。

type OwnerTaskMessage = {
  requestId: string; taskId: number; deviceId: string; text: string;
  source: TaskMessageSource; attachments?: string[];
  reply?: string; quote?: string; quoted?: string;
};

// ── 不分流的全部理由，一处枚举 ──
type TopicBypass =
  | 'reply-or-action' | 'slash-command' | 'continuation'
  | 'owner-wait' | 'locked' | 'paused' | 'private'
  | 'remote' | 'disabled' | 'missing-context' | 'unavailable';

// 补 A 的单一前置闸：一段顺序短路，命中任一 bypass 立即 keep，不散落。
type TopicGate =
  | { kind: 'keep'; reason: TopicBypass }
  | { kind: 'eligible'; taskId: number; revision: number };
declare function readTopicGate(store: Store, m: OwnerTaskMessage, now: number): TopicGate;

type TopicInput = {           // 各字段已过隐私门禁、遮蔽、分字段限长
  message: string; title?: string; taskStart?: string;
  recentReport?: string; recentOwnerTurn?: string;
};
type TopicVerdict = 'same-topic' | 'clear-new-topic' | 'unsure';
// 超时/不可用/暂停/歧义 → 'unsure' → 留原任务（唯一默认）。
declare function classifyTaskTopic(
  input: TopicInput, opts: { classifier?: Classifier; timeoutMs: number }): Promise<TopicVerdict>;

type TopicAttempt = { requestId: string; taskId: number; revision: number; deadlineAt: number; attemptId: string };
type TopicResolution =
  | { kind: 'original'; requestId: string }
  | { kind: 'child'; childId: number; firstRequestId: string }
  | { kind: 'withdrawn' };

// 入站：在一个事务里登记到收件表（不进 agent_requests 投递队列）。
declare function acceptOwnerTaskMessage(
  store: Store, m: OwnerTaskMessage, now: number,
): { requestId: string } | { error: 'not-found' | 'task-state' | 'attachment' };

// 结算：BEGIN IMMEDIATE，重校验任务/代次/截止/等待闸，决定归属。
// 只有 clear-new-topic + 本事务内新生成的 split 凭证才走建子任务；凭证不能跨 await。
declare function settleTaskTopic(
  store: Store, attempt: TopicAttempt, verdict: TopicVerdict, now: number): TopicResolution;

// 建子任务，复用普通开单准入；留合并接口占位（补 A）：
//   recentSibling?: 最近 N 秒内同父任务因换话题刚建的子任务，命中则并入而非新建。首版传 undefined。
declare function createTopicChild(
  store: Store, permit: CurrentSplitPermit, plan: PreparedTaskStart, now: number,
  recentSibling?: number): { childId: number; firstRequestId: string };
```

**等老板闸（最关键）**：写等待状态（问题/审批卡出现、本轮报 ask/do）的那个事务，在同一事务内让当前待判记录**永久失去分流资格**；卡后来被回答/撤销/过期也不复活。ask/do 用原始去向+轮次判断，不只看 UI 分栏，兼容「没写 --item 被降级的 ask/do」。结算时再读一次当前等待事实。分类器硬回「新话题」也绕不过这道闸。

## 3. 模块与存储

| 位置 | 职责 |
|---|---|
| `channels/app/task-routes.ts` | task-message 加 `source`；reply/引用/首字符 `/` 优先直通；入站改调 `acceptOwnerTaskMessage`（登记收件表），HTTP 合同不变 |
| 新 `store/task-topic-routes.ts` | 收件表读写、requestId 去重、任务内顺序、失效、最终归属；`readTopicGate` 收敛闸 |
| 新 `agent/task-topic-routing.ts` | daemon 唤醒、启动恢复未决、备主题材料、调分类器、`settleTaskTopic` |
| `team/classify.ts` | 提取允许值校验/暂停检查/超时中止共用调用；话题用独立提示词和标签 |
| `agent/tasks.ts`、`store/agent-tasks.ts` | `createAgentTask` 写入部分提取成可加入外层事务的内部函数；公开入口仍自提交 |
| `channels/app/tasks.ts` | 待判消息投影为原页排队项（复用撤回/立即发送）；渲染「开了子任务」提示 |
| `apps/desktop`、`apps/ios` | 发送调用加 `source` 字段（composer / action） |

**新表 `task_topic_routes`**：主键 `app:<clientId>`，存源任务、入站序号、截止时间、尝试号、状态、最终请求号、子任务号。待判期间唯一正文只在此表，**不进** `agent_requests` 的 queued（那里已有投递语义，busy hook 和跨机转发直接读 queued，待判正文不该进）。原任务派发入口以待判序号为屏障，防后到请求越过待判消息；同任务入站排序由同一写事务分配（不能拿两表 rowid 直接比）。结算后清正文，留引用和展示字段。旧任务/旧请求不回填。带附件的消息首版直接进原任务。

结算事务写 `agent_tasks.parent` + 标准首条请求 `task:<子任务>:1` + 用户原话 + 归属记录。沿用标准首条 ID 保住时间线/撤销/跨机启动约定。**父任务的仓库、派单权限、工作单批准、会话上下文都不随分流传给子任务**；首条 prompt 按老板开单构建，工作目录按新请求正常规则选。子任务后续结果/问题沿用 `tellParent`、`askParent`、子任务卡。

## 4. 并发与崩溃

| 时点 | 行为 |
|---|---|
| 判第一条时同任务来第二条 | 第二条入站事务里先让第一条失去资格，两条都按原顺序留原任务（别把「再补一句」拆给不同会话）；不同任务并行判 |
| 判定期间开始等老板 / 按「立即发送」 | 结算到原任务；正等本轮卡则复用 `sendAgentTask` 待卡路径；旧判定晚到只读到已结算记录 |
| 判定期间暂停/锁定/变私密/切执行机/主题事实变 | 自写入变化起作废旧资格；任务仍可收则走原路径 |
| 关闭/停止先提交 | 关单/停止的事务里先把该任务的待判消息按原路径结算进原任务（等同于开关关闭时的行为），再走现有关单逻辑；不加新界面、不另开任务。晚到的判定只读到已结算记录 |
| 崩在持久接收前后 | 未提交则客户端同 clientId 重试；已提交则重复请求回原 requestId；重启扫待判行，未提交归属的旧尝试按 `unsure` 结算 |
| 判成新话题后建子任务/入队崩溃 | 子任务+首条请求+归属一起回滚或一起提交；重启看未决走原任务兜底，看已分流只唤醒子任务队列，同一请求不会重复建子任务 |

保证：**已接收的原话不丢（最坏按老路进原任务），归属只提交一次，不错分到已关闭任务**。

> 修订（实现前）：原稿要求关单后在原页显示「没送出」并可取回原文，但 Mac/iOS 关闭任务不显示输入框和排队栏，要新做界面；这只发生在 ≤5 秒的判定窗口里，改为按老路结算到原任务，行为与功能上线前一致。

## 5. 配置、部署、跨机

- 开关 `app.taskTopicRouting.enabled`，**缺省关闭**，验收部署时开启；关开关时释放未决消息，回退旧版本前先关并确认未决数为零。
- 复用现有 `app.suggest.model` 小模型 / `teamClassifier`；从接收起总预算 **5000ms**（含等 worker；实现后实测 2000ms 时约三分之一真实消息超时，改 5000ms），全局最多两个在途判断。没配置/暂停/不获准/超时/报错/歧义一律留原任务。
- 隐私：读主题材料先过私密标记、锁、`localOnly`、敏感扫描、来源准入；新消息或候选材料命中隐私即跳过；每字段先遮罩再 `redact()` 再分配字符额度（防长回报挤掉新消息）；无有效同意的托管免费来源不可用于分类，也不触发新同意卡；日志只记判定原因和耗时。
- **跨机缺口（明确列出）**：首版只在「能同库读到执行端等待事实」的本地任务启用；跨机占位任务、代其他机器执行的任务**直接走原路径不分流**（异步快照无法保证远端此刻没有新卡，不能用它生成分流凭证）。要覆盖「父任务在另一台电脑运行」需让执行端参与裁决并经交接协议把归属可靠提交回来——留作后续。

## 6. 写代码时注意（Codex 核出的事实，合同的一部分）

- `latestAppTaskReport(id)` 返回回报**请求 ID**，正文要按该 ID 再读（`src/store/app.ts:93`）。
- 部分按钮确实经 `task-message` 且请求体现无来源字段，硬约束需升级 Mac/iOS 发送调用加 `source`；旧客户端消息保持直通（`legacy`）。
- 仓库里停止自动关单记在；老板决定「不自动关闭」是。两者不影响本设计。


##  修订（11-22）

- 带附件不再一律直通：有文字就按文字判，附件随消息进子任务；只有附件才直通。待判期间附件预留给这条消息，撤回还回，失效时只送文字并注明。
- 等老板闸只认开着未答的问题卡、审批卡。收消息前已有的 ask/do 去向或回报里的「要你定」不再直通，照常判；待判期间新写入的 ask/do 仍按原触发器取消分流资格。
- 子任务开单补上普通开单的同步隐私判定。

## 复查修订（11-22 晚）

- 跨机缺口补上：老板只能回答 Heya 显示的卡片，而 Heya 显示的是本机后台的副本，所以「执行端此刻有无新卡」不必由执行端裁决。本机同步来的替身审批卡（`peer:` callId）计入等老板闸，建卡时已按 `taskOfCall` 取消待判资格。代另一台执行的任务仍直通。
- 上线后 8 次判断 6 次超时，原因是后台事件循环被 Heya 推送重算任务列表卡住（每个任务都同步解析整份 config.json）；已缓存，判话题日志加 waitedMs/modelMs/lagMs/settleMs。
