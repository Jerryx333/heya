# 分工和 AI 页重做：设计骨架

两份独立设计比过（design twice）：A 由 Claude 写，B 由 GPT（codex 座位）写，第三家（DeepSeek）匿名评分，A 17 / B 16。评委建议用 B 做底子（并发和崩溃考虑得更全），主会话用 A 做底子：A 接口小、不动 aiw 协议，迁移后行为不变容易证明；评委点出的 A 的两个漏洞（同一条规则后写赢、分类异步回来改 allow）都按 B 的做法补上，B 的整套版本号和操作账本没有搬过来，不然改动面会大好几倍。

## 合成时从 B 补进来的

1. **统一准入 `admitAi`**：开单、派活守卫（`hook-server.ts` 老板开的单按全局顺序放行那支）、`/seat` 和「用作聊天」（`router.ts:275` 现在不查停用，已核对）、换人、重开都调同一个函数；暂停、锁定、隐私来源、积分许可在这里一次判完。名单只是推荐，准入才是权限。
2. **分类同步，最多等 5 秒，开单前定好**：去掉 A 原来的「先用默认建、回来再改 allow」。超时、判错一律走默认分工，任务卡写明。晚到的结果丢掉。
3. **规则带 `revision`**：App 改、任务卡存同一条时，带上旧版本号，对不上返回 409 和最新的那条，不静默覆盖。只给规则加，策略单行用 updatedAt 比较即可。
4. **备用不能用 `+` 拼**：`+` 是同时派给多个（`tasks.ts:30`）。`allow` 每个名额只放选中的那一个；规则里的「不行再 Y」由选择器在开单时跳过不可用的项实现。
5. **「另一家」按模型厂商算**：来源或账号不同不算另一家；厂商未知不算。`ModelSeat` 加 `maker`。
6. **只用免费不靠 aiw 事后检查兜底**：来源是「只用免费」时，`cost` 不是 `free` 的模型（含未核实的）不进自动挑选。
7. **从派单顺序移除 ≠ 暂停**：迁移只把账号 `disabled` 和 aiw `disabled` 导入暂停；顺序里没有的只是「这条规则不选它」。
8. **迁移显示成一条「沿用原有分工」**：就是 A 的 `fallback`，在分工页可见，删掉它才交给自动挑。`planSeats` 派生时保留停用账号下模型的身份（现在整个跳过）。
9. **额度未知不显示 0**：Claude 5 小时窗口现在没有数据源（`quota.ts` 只有周窗口，已核对），先不显示。
10. **判断活的那个便宜模型也是出口**：勾了「含隐私只交给信得过的来源」时，分类器也必须来自信得过的来源；隐私以现有扫描和用户标记为准，分类结果只做提示，判不准按含隐私处理。

## 否掉的

- B 的 `division_operations` 操作账本、每个写入都带 `mutationId`：开单本来就是同步一个事务，规则有 revision 足够。
- B 的 `lead / primary` 两个新概念：谁跑任务会话照旧走 `withMainSeat`，不新加行为面。
- B 的 `config.json.sources`：来源由账号和 aiw provider 派生，不新增配置段。
- B 的「恢复暂停要等 aiw 确认」：评委指出会死锁；改为 heya 内部两个方向都立即生效，aiw 表派生写失败就记日志、下次启动重写，期间准入仍拦。
- B 的「保证另一家检查真的发生」（`ReviewEvidence`）：方向对，但范围大，放第二期；第一期勾上后只保证检查名额是另一家，任务卡写明「检查是否做完看回报」。
- 跨机：开单在主机挑好、准入在主机守卫判；远端执行端版本确认放第二期。

---


一句话：用户看到的规则、偏好、底线是一份**策略**（heya.db 一张表），开单时由一个**纯函数**把「这单的种类 + 策略 + 可用模型快照」编译成今天已有的 `TaskAllow {write, draft}` 加理由。任务提示词、aiw 协议、`allow` 列全不动。暂停只有一处真相：heya.db 的 `pauses` 表，其余三种旧停用都变成它的派生或只读输入。

## 1. 调用方怎么用

开单（`startTask` 里替换 `defaultTaskAllow(roles, disabled)` 那一行）：

```ts
const roster = deps.roster();                       // 可用模型快照：来源、计费、暂停、状态、擅长
const policy = deps.store.policy();                 // 偏好、底线、规则（有序）
const kind = await classifyWork(parsed.prompt, policy.kinds(), { timeoutMs: 5000, source: trustedClassifier }); // 判不出 → null，开单前定好
const pick = pickTeam({ kind, policy, roster, named: payload.allow });
// pick.allow 就是今天的 TaskAllow；pick.why 进任务记录和任务卡
store.createAgentTask({..., allow: JSON.stringify(pick.allow), pick: JSON.stringify(pick.why) });
```

任务卡「换人」后点「以后这类都这样」：

```ts
// App: POST /app/team/rules  { fromTask: 641, lane: 'review', seats: ['claude-api', 'codex-sol'] }
saveRuleFromTask(store, { taskId: 641, lane: 'review', seats: ['claude-api', 'codex-sol'] }, now);
// 用这单分类得到的种类名（例如「检查代码」）建一条规则；同名同名额已有 → 改那条，不重复
```

Mac App 读两份快照：

```go
team, _:= client.Team(ctx)   // 分工页：偏好、底线、规则（含用过次数）、最近自动分配、总开关
ais, _:= client.AIs(ctx)     // AI 页：来源 → 模型，计费、状态、暂停、用在哪些规则、额度
client.SetPause(ctx, heyaapi.PauseTarget{Source: "workbuddy"}, true)
client.SetPreference(ctx, "balanced")
client.SetGuard(ctx, "cross-vendor-review", true)
```

## 2. 类型和签名

```ts
// src/team/types.ts —— 用户看到的三样东西，和名额（aiw 协议）的关系
export type Lane = 'write' | 'review' | 'draft';           // 不在界面出现；规则必须落到一个名额上
export type Preference = 'thrifty' | 'balanced' | 'quality';
export type GuardId = 'cross-vendor-review' | 'private-to-trusted';   // 新底线只在 GUARDS 表加一项
export type Cost = 'free' | 'subscription' | 'credits' | 'metered';

// 一条规则：用户起名的一种活 → 一个名额上的有序模型。
// 不变量：seats 非空、无重复；同一 (kind, lane) 只有一条；kind 是用户写的原文（去首尾空白）。
export type Rule = { id: number; revision: number; kind: string; lane: Lane; seats: string[]; origin: 'migrated' | 'task' | 'typed' | 'recommended';
  uses: number; lastUsedAt: number | null; updatedAt: number };

export type Policy = { preference: Preference; guards: Record<GuardId, boolean>; rules: Rule[];
  // 没有任何规则命中时，每个名额的兜底顺序。老板迁移后 = 今天的 seat_roles；朋友 = 推荐（派生）。
  fallback: Record<Lane, string[]>; fallbackOwned: Record<Lane, boolean> };

// 来源和模型（AI 页）。来源由账号或 aiw provider 派生，不新存。
export type Source = { id: string; label: string; kind: 'account' | 'tool'; vendor: string; trusted: boolean;
  creditsMode?: 'free-only' | 'credits-ok'; quota?: QuotaLine[] };
export type ModelSeat = { seat: string; source: string; maker: string | null; label: string; cost: Cost; canWrite: boolean;
  strength: Record<Lane, number>; state: 'idle' | 'working' | 'error' | 'paused'; paused: boolean };
export type Roster = { sources: Source[]; models: ModelSeat[] };

// 唯一的准入判断（从 B 补）：开单、派活守卫、/seat、用作聊天、换人、重开都调它。
export function admitAi(seat: string, use: 'lead' | 'dispatch' | 'chat' | 'review', ctx: { store: Store; roster: Roster; lock?: unknown; privateWork: boolean }): { ok: true } | { ok: false; reason: string } { throw new Error('not implemented'); }

// 唯一的暂停判断。所有读暂停的地方（派单、/seat 聊天切换、App、写 aiw 表）都调它。
export function pausedSeats(store: Store, roster: Pick<Roster, 'models' | 'sources'>): Set<string> { throw new Error('not implemented'); }

// 挑选：纯函数，不读时钟、不读文件。
export type Pick = { allow: TaskAllow; why: PickWhy };
export type PickWhy = { kind: string | null; by: 'rule' | 'auto' | 'named' | 'off'; rule?: number;
  lanes: Record<Lane, { seat: string | null; reason: string }> };   // reason 是给人看的一句中文
export function pickTeam(input: { kind: string | null; policy: Policy; roster: Roster; named?: unknown; dispatchOff: boolean }): Pick {
  // 1. dispatchOff → 三个名额全 null，by:'off'（今天的行为）
  // 2. 每个名额：候选 = 命中 (kind, lane) 的规则 seats，否则 policy.fallback[lane]，否则 auto 排序
  //    auto 排序 = 擅长分 × 偏好权重（thrifty 先免费/积分已允许，quality 先订阅），并列按 fallback 次序
  // 3. 过滤：去掉暂停的；底线逐条过（GUARDS[g].allow(seat, lane, ctx)）；积分来源 free-only 时去掉 cost=credits
  // 4. 取第一个；全被滤掉 → null + reason 写「都暂停了」/「底线挡掉了 X」
  // 不变量：输出的 seat 一定在 roster 里且未暂停；同输入同输出。
  throw new Error('not implemented');
}

// 底线表：加一种底线只加一项。
export const GUARDS: Record<GuardId, { label: string; allow(seat: ModelSeat, lane: Lane, ctx: { write: ModelSeat | null; sources: Source[]; privateWork: boolean }): boolean }> = {} as never;

// 分类：便宜模型，在「已有规则的种类名 + 内置几种」里选一个，或 null。超时、出错、不认识的名字 → null。
export function classifyWork(prompt: string, kinds: string[], opts: { timeoutMs: number }): Promise<string | null> { throw new Error('not implemented'); }

// 规则写入（App 手写、任务卡存、迁移、推荐）都走这里，一个事务。
export function upsertRule(store: Store, rule: Omit<Rule, 'id' | 'revision' | 'uses' | 'lastUsedAt' | 'updatedAt'>, expectedRevision: number | null, now: number): Rule | { conflict: Rule } { throw new Error('not implemented'); }
export function saveRuleFromTask(store: Store, input: { taskId: number; lane: Lane; seats: string[]; kind: string; expectedRevision: number | null }, now: number): Rule | { conflict: Rule } { throw new Error('not implemented'); }
export function noteRuleUsed(store: Store, ruleId: number, now: number): void { throw new Error('not implemented'); }
// 一句话规则：「调研先用免费的」→ 由分类同一个便宜模型解析成 Rule 草稿，App 先给用户看再存。
export function draftRule(text: string, roster: Roster): Promise<Omit<Rule, 'id' | 'uses' | 'lastUsedAt' | 'updatedAt' | 'origin'> | { error: string }> { throw new Error('not implemented'); }

// 迁移：幂等。seat_roles → policy.fallback（owned=今天 ownership 的记录），不建任何 Rule；
// accounts.disabled 和 aiw disabled → pauses 表；记 migrated=1。
export function migrateTeam(store: Store, config: Config, aiw: AiwSeats, now: number): void { throw new Error('not implemented'); }
```

Go 端（`internal/heyaapi`）：

```go
type Team struct { DispatchOn bool; Preference string; Guards []Guard; Rules []Rule; Recent []RecentPick }
type Rule struct { ID int; Kind, Lane string; Seats []string; Uses int; LastUsedAt int64; Origin string }
type RecentPick struct { TaskID int; Title, Kind, Seat, Reason string }
type AIs struct { Sources []Source }
type Source struct { ID, Label, Kind string; Paused bool; CreditsMode string; Quota []QuotaLine; Models []Model; CanDelete bool; DeleteBlocked string }
type Model struct { Seat, Label, Cost, State string; Paused bool; UsedBy []string /* 规则种类名 + "聊天" */; Recent string }
type PauseTarget struct { Source, Seat string } // 恰好一个非空
```

## 3. 模块划分

- `src/team/`（新）：`types.ts`、`pick.ts`（pickTeam、GUARDS、偏好权重）、`policy.ts`（读写表、upsertRule、迁移）、`classify.ts`（便宜模型调用，带超时）、`roster.ts`（从 config 座位/账号、aiw 表、seat-status、额度拼 Roster；来源 = 账号或 aiw provider）。
- `src/agent/tasks.ts`：`startTask` 用 pickTeam 替换 `defaultTaskAllow`；分类是异步的 → startTask 已有异步的命名步骤，分类与之并行，或者开单同步用 `kind=null` 先建，分类回来后在任务会话第一条消息前补 allow（见理由 6.3）。
- `src/channels/app/team-routes.ts`（新）：`GET /app/team`、`GET /app/ais`、`POST /app/team/{preference,guard,rules,rules/:id,rules/from-task}`、`POST /app/ais/pause`。只本机（local-only），和 seat-routes 一样。旧 seat-roles 路由保留到 App 换版后删。
- `src/seats/aiw.ts`、`aiw-table.ts`：aiw 表的 `disabled` 改由 `pausedSeats` 写（派生）；`roles` 写 `policy.fallback`。
- `src/agent/router.ts`：`/seat` 和「用作聊天」拒绝 pausedSeats 里的。
- Mac：`ui_team.go`（分工页）、`ui_ais.go`（AI 页，吸收 ui_accounts/ui_seats）、`ui_devices.go`（重排）；`internal/appstate/team.go`。

## 4. 存储（heya.db）

```sql
CREATE TABLE team_policy (id INTEGER PRIMARY KEY CHECK (id=1), preference TEXT NOT NULL DEFAULT 'balanced',
  guards TEXT NOT NULL DEFAULT '{}', fallback TEXT NOT NULL, fallbackOwned TEXT NOT NULL DEFAULT '{}',
  migrated INTEGER NOT NULL DEFAULT 0, updatedAt INTEGER NOT NULL);
CREATE TABLE team_rules (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 1, kind TEXT NOT NULL, lane TEXT NOT NULL, seats TEXT NOT NULL,
  origin TEXT NOT NULL, uses INTEGER NOT NULL DEFAULT 0, lastUsedAt INTEGER, updatedAt INTEGER NOT NULL,
  UNIQUE(kind, lane));
CREATE TABLE pauses (target TEXT PRIMARY KEY /* 'source:<id>' | 'seat:<name>' */, since INTEGER NOT NULL);
ALTER TABLE agent_tasks ADD COLUMN pick TEXT;  -- PickWhy JSON，任务卡和「最近这样分」读它
CREATE TABLE source_prefs (source TEXT PRIMARY KEY, trusted INTEGER NOT NULL DEFAULT 0, creditsMode TEXT);
```

- 真相：策略、规则、暂停、来源偏好都在 heya.db（App 改不用整份写 config，不用重启）。
- 派生：aiw 表 `disabled`、`roles`（每次变更后重写，和今天 `writeAiwSeatTable` 同路径）；「最近这样分」= `agent_tasks.pick` 最近 N 条 `by='auto'`。
- 只读输入：config 的 `accounts.*.disabled` 迁移时进 pauses，之后 heya 不再读它（`heya doctor` 提示可删）；aiw seats.local.json 老板手写的 `disabled` 迁移时进 pauses，之后由 heya 写回。
- `free_only/expects_credits`：creditsMode 改了写进 aiw 对应键（`writeAiwSeatKeys`），aiw 执行端照旧按它拦。

## 5. 配置和部署

- 不用重启：策略、规则、暂停都是 heya.db + 派生写 aiw 表；`accounts` 增删仍走现有 config 写入 + 空闲重启。
- 迁移在 daemon 启动时跑一次（事务；migrated=1 后跳过）。
- 跨机任务：开单在主机上挑好 allow 再转发。 修订：用户亲开或发过话的普通任务同步独立派单授权，远端不再按 allow 或默认顺序重复限制；其他任务仍按 allow 派。暂停、锁定和隐私检查照旧，协议见 `docs/design/computers.md`。
- 主会话通知：改策略/暂停沿用 `seat_roles` 的 notifiedSession 机制，通知文案改成「分工变了：…」。

## 6. 设计理由

1. 考虑过「让任务会话自己按规则挑」（规则写进提示词，让 AI 读）——不选：不可测、每单多耗 token、理由不可追。也考虑过「把名额完全去掉，规则直接指定 aiw 座位」——不选：要改 aiw 协议和全部提示词，违反「不改 aiw」。所以规则必须挂一个名额，名额只在内部存在。
2. 规则 `UNIQUE(kind, lane)` + upsert + revision（从 B 补）：App 改、任务卡存同一条时版本对不上返回 409，不静默覆盖；推荐分工只改 `fallback` 里 `fallbackOwned=false` 的名额，永远不碰 Rule。三方同时写互不覆盖对方的东西。
3. 分类同步（从 B 补）：开单前最多等 5 秒，超时或判错走默认分工，任务卡写明；晚到的结果丢掉，开单后不改 allow。
4. 老板行为不变：迁移只建 fallback = 今天 seat_roles，不建 Rule；偏好默认 balanced 但 **fallback 存在且 owned 时不做 auto 排序**，只过滤暂停（今天也过滤）；底线默认关。于是迁移后 pickTeam 对任意输入输出 = defaultTaskAllow，可以写等价测试。
5. 崩溃：迁移一个事务；aiw 表派生写是原子写，崩了下次启动重写。
6. 暂停：pauses 是唯一真相，`pausedSeats` = 显式暂停的模型 ∪ 暂停来源下的全部模型。旧的 `accountOffSeats`、`aiwDisabled` 只在迁移时读一次。

## 原稿里的待定（已并进验收标准）

1. 规则要不要能跨三个名额（例如「调研」既指定起草又指定检查）？建议：一条规则一个名额，App 上「换人」时就是换那一个名额，够用。
2. 一句话手写规则由便宜模型解析，解析结果给用户确认再存？建议要确认，避免误解析。
3. 老板现有派单顺序迁移成「默认分工」而不是规则，规则区一开始是空的？建议这样，行为零变化；想看成规则可以一键转。
4. 「含隐私」怎么判：分类器顺带判，还是只看用户勾的？建议分类器判 + 任务卡显示，判不准时宁可当成含隐私。
5. 偏好「省额度」时允许用积分吗？建议只在来源切了「可以用积分」时才算。
