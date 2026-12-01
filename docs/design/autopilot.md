# 自动驾驶

本章记录 2026-11-27 确定的自动驾驶设计。自动驾驶由老板开启，初始默认关闭。开启后，明确列入白名单的低风险动作可由后台放行，验收通过后任务进入「已完成」。关单仍由老板操作。

- 2026-11-30老板决定：自动驾驶任务的「要你定」「要你做」照常进「需要你」。

## 1. 开关（验收 1、5）
- 2026-11-28：Mac 与 iPhone 的设置 → 派单提供「新任务默认开自动驾驶」。标志 `agent/autopilot-default-on` 缺省不存在，仅当前连接电脑的老板配对设备可通过设置接口修改。会话守卫保护标志。
- 开启后，Heya 新建任务及主会话按本轮用户原话新建的任务，在目标为本机且任务未锁定时默认打开自动驾驶。子任务、定时或系统触发、交接轮次、远端和锁定任务均保持关闭，已有任务沿用各自状态。
- `src/store/autopilot.ts`：惰性建表（照 `task-handsoff.ts`）。
  - `task_autopilot(taskId PK, enabled INT, changedAt INT, by TEXT)`，`task_autopilot_events(id, taskId, at, enabled, by)`。
  - `setAutopilot(db, taskId, on, by: 'owner'|'task', at)`；`autopilotOn(db, taskId): boolean`（无记录 = 关）。
- 只有老板能打开：Heya 新建任务表单勾选、Heya 任务页开关（`src/channels/app/task-routes.ts` 新路由，现有签名鉴权）、或主会话 `heya task start --autopilot`（主会话这条须经新的守卫规则 `autopilot-on` 弹卡，除非是老板在本轮原话要求——沿用 handoff/ownerWords 机制，拿不准就弹卡）。
- 任务自己只能关：`heya task autopilot off "<原因>"`，任何会话都可。`heya task autopilot log [<编号>]` 列开关事件和自动放行流水。
- 子任务（任务开的任务）默认关，不继承。
- 中途打开：从打开那一刻起生效；关掉后下一次调用即恢复弹卡（每次 pretool 现读旗，不缓存）。

## 2. 自动审批（验收 2）
- `src/agent/autopilot-policy.ts`，纯函数：
  ```ts
  export type GrantKind = 'schedule-add' | 'github-write-private' | 'repository-write-private' | 'browser-read';
  export const AUTO_RULES: Readonly<Record<string, GrantKind>>; // 白名单；不在表里 = 不放行
  export const NEVER_ACTS: readonly Act[];   // shadow-act 的 'pay','send','deploy','merge','delete'
  export const NEVER_RULES: readonly string[]; // task-close, git-force-push, keychain-read, sudo, remote-sudo, release, reset-hard, git-clean, unparseable, switch-change, autopilot-on
  export type GrantInput = { rules: readonly string[]; acts: readonly Act[]; personal: boolean; locked: boolean;
    highOrders: number; review: false|'review'|'delete'|'script'|'both'; reviewFailed: boolean; privateRepo: boolean; compound: boolean };
  export function autopilotGrant(i: GrantInput): { grant: true; kind: GrantKind } | { grant: false; why: string };
  export function autopilotHardStop(acts: readonly Act[], rules: readonly string[]): boolean; // 硬名单
  ```
  不变量：personal / locked / highOrders>0 / review∈{delete,both} / reviewFailed / compound（复合命令且有一段不在白名单）/ 任一命中规则不在 AUTO_RULES / 任一 act ∈ NEVER_ACTS → 不放行。
- 挂点（`src/agent/hook-server.ts` `pretool()`）：
  1. 所有「直接拒」检查（锁定、hands-off、派单准入、隐私、忙目录、spec）之后照旧。
  2. **在已有放行捷径（verifiedRepository、handoff、reuseOrderApprovals、飞书、模型审查放行）之前**：若任务开着自动驾驶且 `autopilotHardStop(...)` 为真 → 跳过这些捷径，直接走建卡（现有私库捷径会放行 `gh pr merge`，`src/agent/repository-guard.ts:87`；自动驾驶任务里合入必须弹卡）。默认分支、保护分支、目标不明确或保护状态查不到的 Git 推送按合入处理。远端尚无该分支时，须确认目标、默认分支和保护规则，再沿用开分支的私库核验和放行流水。任务会话直接写入 aiw 账本或运行目录也走硬名单。普通任务沿用现有私库核验。
  3. 在 `createApproval` 之前、interrupt 检查和模型审查之后：开着自动驾驶且 `autopilotGrant` 放行 → `recordGrant` 后 `return { decision: 'allow', via: 'autopilot' }`。schedule-add 放行时要像 handoff 分支那样写 `schedulePermits`。
- 流水：`autopilot_grants(id, taskId, at, kind, rule, summary, callId UNIQUE)`，summary 过 `redact`；重放同一 callId 不重复记。任务页「自动放行」小节显示。
- 已有的「中低风险派单不弹卡」「私库普通推送已核实放行」「未命中守卫的调用不进 daemon」保持原样，不算新放行，也不记流水。

## 3. 自动验收（验收 3）
- `src/agent/autopilot-accept.ts`：
  ```ts
  type ReviewFacts = { passed: boolean; reviewerVendor?: string; executorVendors: string[]; afterLastWrite: boolean; unverified?: boolean };
  export type AcceptanceFacts = { round: number; steps: { n: number; state: 'done'|'open'|'dropped'; proof?: 'check'|'evidence'|'unverified' }[];
    review: ReviewFacts; additionalReviews?: ReviewFacts[]; codeChanged: boolean; evidencePage?: string };
  export type Missing = `open-step:${number}` | `unverified-step:${number}` | 'no-plan' | 'no-review' | 'review-unverified' | 'acceptance-error' | 'review-not-independent' | 'review-stale' | 'evidence';
  export type Verdict = { passed: true } | { passed: false; missing: Missing[] };
  export function acceptanceFacts(db: DatabaseSync, taskId: number, reportText: string): AcceptanceFacts;
  export function judgeAcceptance(f: AcceptanceFacts): Verdict; // 纯函数
  ```
- daemon 在派单准入放行时按调用记录任务、当前轮、工作单版本、目录、点名与备用座位及时间。写派单从准入配置记录可能执行的厂商（含模型覆盖和备用），包括未登记写运行的派单。厂商未知时验收留待人工处理。
- 自动驾驶的评审须独立执行一条 aiw Bash 派单。前台评审由 daemon 在同一工具调用的 PostToolUse 从 aiw 诊断输出定位运行目录，核对其为配置的 runs 的直接子目录、创建时间晚于准入时间、账本行与派单匹配，并匹配运行内的说明和工作单正文。当场把账本字段、运行时间和说明的 SHA-256 摘要与派单一起存入 daemon 库。一次派单只能快照一次，一次运行只能归属一张派单。Claude 前台输出缺失或无法唯一定位时留待人工处理。
- 在单条只读评审获准时把待捕获记录写入 daemon 库。会话用 `$HEYA_HOME/agent/autopilot-review/<会话 token 的 SHA-256>` 作为 PostToolUse 开关，捕获、作废、过期或关闭自动驾驶后清除，daemon 重启按库重建。Claude 后台派单由同一调用的 PostToolUse 确认后转入扫描。Codex 0.172 的 Bash PostToolUse 提供字符串 `tool_response`，可从中提取 aiw 回执。Codex 评审从准入起同时进入扫描，覆盖回执被截断或回调未到的情况。
- daemon 启动时及每 30 秒扫描，准入满 3 小时退出周期扫描。候选必须在准入之后创建，座位与说明匹配。没有账本时也计入候选，两个候选即终止捕获。唯一候选经账本核验后可快照。登记评审前再扫一次，允许当前轮、当前工作单版本的已过期派单补捕获一次。仍须唯一匹配，登记路径须等于该候选路径，账本须有完成状态。已因歧义或无效前台输出终结的派单保持终结。
- 同一用户身份经多层间接手段仍可能伪造证据。这套检查针对 agent 的误操作和偷懒，无法抵御同一用户身份下的蓄意攻击。
- `--run --review` 和自动验收只认该快照。只读调查沿用原有意图判定。评审须由执行座位明确报成功，任务另登记检查结果。没有快照的回执（含旧绑定）判 `review-unverified`。
- 通过条件：计划非空，步骤完成并带 `check` 或 `evidence`（只有老板授权的 dropped 才排除）。每张发生写入的工作单均须由主导和所有写派单之外的厂商评审，并在本轮最后一次写入之后运行。代码改动要求工作目录摘要与准入时一致，并有「成果：…证据/index.html」且文件存在非空。回报时最多核对四个工作目录，同一次判定按实际目录复用摘要，摘要受文件数、字节数、层级和时间限制。验收异常记日志并记录失败结论，任务回报继续入库。
- 判定时机：自动驾驶任务 `heya task end done` 时（`reportTaskEnd`）判一次，存 `autopilot_verdicts(taskId, round, at, passed, missing JSON, PK(taskId, round))`。新一轮开始后旧结论失效（栏目按最新轮读）。daemon 重启不需补扫：结论随回报写入。
- 不关单：只改栏目。

## 4. 栏目与推送（验收 3、4）
- `task-columns.ts`：`TaskFacts` 加 `autopilot?: { verdict?: Verdict; current: boolean }`。`f.card` 判定之后：自动驾驶任务
  - 最新轮 verdict.passed → `done`，新理由 `accepted`；
  - 普通分栏判为 `you/decide` 或 `you/do` 的「要你定」「要你做」照常进「需要你」。老板已回复或任务正在执行时，旧回报不再触发这两个理由；
  - error / stuck / reopened / halfway / verdict 未通过 → `waiting`，新理由 `autopilot-held`（进日报「卡住」或「失败」栏，不进「需要你」）；
  -  的恢复例外沿用原分栏：未送达超时、消息投递丢失导致的 stuck、quiet-stuck 和 long-command 仍进「需要你」。
  - 审批卡（硬名单）仍 `you/card`。
  - Mac/iOS 两端识别新理由（文字：已自动验收 / 留给日报）。服务端为 `waiting/autopilot-held` 给出时钟图标与「留给日报」徽标，体检允许该状态长期存在。
- 任务回报沿用 App 的现行通知机制，自动驾驶任务的回报不单独推 Bark。审批卡照现状显示在 Heya/Discord。
- Heya 自动追问（task-halfway）对自动驾驶任务照旧问任务自己（不打扰老板）。

## 5. 日报（验收 4）
- `src/channels/app/autopilot-report.ts`：
  ```ts
  export type ReportItem = { taskId: number; title: string; why?: string; evidence?: string };
  export type DailyReport = { date: string; from: number; to: number; done: ReportItem[]; granted: GrantRow[]; held: ReportItem[]; failed: ReportItem[] };
  export function buildDailyReport(db: DatabaseSync, from: number, to: number): DailyReport;
  export class AutopilotReporter { check(): Promise<void>; view(date?: string): DailyReport | undefined }
  ```
- 配置 `app.autopilot.reportAt`（HH:MM，缺省 "21:00"，时区用现有 timezone），`src/settings/items.ts` 露出。
- 窗口：上一次截点到本次截点（第一次从 00:00）；跨半夜的任务按结束时间归日。21:00 之后的事进第二天。
- 发送：和 AppDigest 一样每 30s 检查、先 `claimReport(date)` 再发（宁漏不重）；**Heya 连着也发**；四栏全空不发。推送一条摘要（复用 `notifyDigest` 通道）+ Heya 日报页（Mac 必做，iOS 同步）。
- 「做完的」栏有「关闭所选」按钮：逐个走现有老板关单入口（`task-owner-close.ts`）；有新消息、新一轮、待处理卡或仍在跑的任务跳过并标原因。
- 「替你批了哪些」：动作摘要、对象、任务号；「卡住」：留给日报的任务及原因；「失败」：验收未过（列缺项）或报错。

## 文档与提示
- 新增 `docs/design/autopilot.md`，`docs/design.md` 索引加一行；`docs/design/agent.md` 钩子章节注明自动驾驶挂点。
- 自动驾驶任务的开场提示（`src/agent/task-paragraphs.ts`）加一段：本单开着自动驾驶，低风险动作自动放行；仍须报计划、逐步附 --check/--evidence、派另一家评审、附证据页才会自动验收；碰到要老板拿主意的事照常写「要你定」，会照常进「需要你」。

## 一致性与范围
- B 的模式版本号与事务内复查：每次 pretool 现读旗已满足「关掉立即生效」；版本号只解决毫秒级竞态，接口成本大。
- B 的日报事件键与重投：沿用 AppDigest 的「先占位再发」，宁漏不重；漏发可在 Heya 日报页随时看到。
- B 的跨机归并：日报只汇总本机 daemon 库里的任务；跨机执行的任务回报会镜像回来（待核实），实现方核实后在汇报写明。
- A 原有的「自动审批员会话点卡」「hook-cli 本地放行」：不安全或仍会推送。
</content>
