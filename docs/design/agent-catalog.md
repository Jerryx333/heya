# Agent 名录：一个工具一个 Agent（ 设计骨架）

确定的（，效果图第三版）：一个 Agent = 一个工具；账号和模型挂在 Agent 下面；分工改叫「谁来做你交代的事」，由主 Agent 加三种交出去的活（改东西、做完把关、查资料）组成；只读由用法决定，不再单独建一个只读座位；旧座位名永久能用。

本文件是骨架：只有类型、签名、存储和上线步骤，没有实现。来历：两份独立设计（A：Claude；B：GPT/codex-sol），由第三家评委（WorkBuddy 国内版；Qwen Code 当时不可用）匿名评分后，选 A 做底子，补进 B 的三处做法。见文末「来历」。

## 1. 调用方怎么用

```ts
// App 画 Agent 页：一个接口拿全
const page = await api.get('/app/agents');           // AgentsPage
page.team.main          // { agent:'claude-code', account:'claude', model:'claude-opus-5-5', effort:'medium' }
page.team.hand.check    // { primary:{kind:'pick', pick:{agent:'claude-code',account:'claude-api',…}}, backups:[{agent:'codex',account:'chatgpt',model:'gpt-6.1-sol',effort:'low'}] }
page.team.hand.change   // { primary:{kind:'self'}, backups:[] } 也合法：主 Agent 自己做
page.agents             // 一个工具一行：{ id:'codex', label:'Codex', installed, signedIn, accounts:[…], on }
page.connectable        // 没连上的已知工具：[{ id:'qwen-code', label:'Qwen Code', how:'free' }]
page.rev                // 写回时带上；别人先改过就 409

// 老板把「做完把关」首选换成 Codex · sol（备用不动）
await api.put('/app/team/hand/check', { rev: page.rev, primary: { kind:'pick', pick:{ agent:'codex', account:'chatgpt', model:'gpt-6.1-sol', effort:'low' } } });

// 主 Agent 派一个查资料的活（heya 内部）。调用方不传只读：用法决定
const result = await handOff(store, catalog, { task: 901, use: 'research', promptFile, cwd });

// 旧名字点名，shell 里照旧
//   aiw codex-sol /work 600 brief.md        → Codex · ChatGPT · gpt-6.1-sol · low，只读上限保留
resolveName(store, 'codex-sol', 'check')   // → { pick, ceiling:'ro' }
resolveName(store, 'codex', 'main')        // → GPT-6-Astra · high（heya 主导用的那份）
resolveName(store, 'codex', 'change')      // → 迁移时 aiw 实际在跑的那份；两份不同就各记各的

// 开任务选 Claude Code · DeepSeek 当主导：能不能主导看工具，不看账号
startTask({ lead: { agent:'claude-code', account:'deepseek', model:'deepseek-v4-pro' }, … });

// 朋友新装（ChatGPT 订阅那条路）之后
// config.json  "agents": { "codex": { "label":"Codex", "runner":"codex", "accounts": { "chatgpt": { "credential":"chatgpt", "cost":"subscription", "private":true, "models":[…] } } } }
// heya.db       main = codex/chatgpt/默认模型；三种活都是 {kind:'self'}
```

## 2. 类型和签名

```ts
// src/agents/types.ts —— 唯一的结构定义
export type AgentId = string & { readonly __agent: unique symbol };     // /^[a-z0-9][a-z0-9-]{0,31}$/：claude-code、codex、opencode、pi、workbuddy、qoder、qwen-code、doubao-app、qianwen-app
export type AccountId = string & { readonly __account: unique symbol }; // 一个 Agent 内唯一：claude、claude-api、deepseek、local、pool、anon …
export type Use = 'main' | 'change' | 'check' | 'research';
export type Lane = Exclude<Use, 'main'>;
export type Mode = 'rw' | 'ro' | 'text';                                // 严格度 rw < ro < text

export type AgentDef = {
  label: string;
  runner: 'claude' | 'codex' | 'aiw';   // claude/codex 由 heya 起会话，才能当主 Agent、主导任务
  template?: string;                    // aiw/tools.json 里的工具模板名；runner 'aiw' 必填
  accounts: Record<string, AccountDef>;
};
export type AccountDef = {
  label: string;
  credential?: string;                  // 指向 config.accounts（现有凭据表，不动）；没有 = 本机登录或免费
  keepWithoutCredential?: boolean;      //：既有无凭据登录附加凭据后，删除只解除引用，保留账号
  cost: 'subscription' | 'metered' | 'credits' | 'free';
  private: boolean;                     // 能碰隐私的上限；老板勾的「放心」在 db
  freeOnly?: boolean;
  endpoint?: { sshHost: string; remotePort: number; localPort: number };   // 跨机（小浣熊账号池）
  models: ModelDef[];                   // 非空；第一个是出厂默认
  run?: AiwRunFields;                   // 白名单执行字段；template 可覆盖工具默认，另含 bin_env、env 引用、额度开关，不整包照搬
};
export type ModelDef = { id: string; label: string; efforts?: Effort[]; defaultEffort?: Effort; maker?: string };
export type Catalog = Record<string, AgentDef>;   // config.json "agents"

export type Pick = { agent: AgentId; account: AccountId; model: string; effort?: Effort };
export type Assignment = { kind: 'self' } | { kind: 'pick'; pick: Pick };     // self 是明确选择，不和「空」「自动挑」混
export type LanePlan = { primary: Assignment; backups: Pick[] };
export type Team = { main: Pick; hand: Record<Lane, LanePlan>; rev: number };

// 一次执行。只能由 planRun 造
export type RunSpec = { pick: Pick; use: Use; mode: Mode; transport: string };   // transport：生成的 aiw 行名，只做传输 ID，不给人看
```

```ts
// src/agents/catalog.ts
export function loadCatalog(config: Config): Catalog;        // 校验：credential 的 agent 与 runner 一致；runner 'aiw' 必有 template；模型 id 唯一
export function pickKey(p: Pick): string;                    // 'codex/chatgpt:gpt-6.1-sol@low'：存 JSON、比较用
export function parsePickKey(s: string): Pick | null;
export function validPick(cat: Catalog, p: Pick, use: Use): string | null;   // 不存在、停用、模型不在列表、该工具没有 use 要的只读跑法 → 理由

// src/agents/mode.ts —— 安全底线只在这里
export const modeOf = (use: Use): Mode => (use === 'check' ? 'ro': use === 'research' ? 'text': 'rw');
export function stricter(a: Mode, b?: Mode): Mode;
// 不变量：
// 1. RunSpec 只能由 planRun 造；mode = stricter(modeOf(use), 旧名字的 ceiling)。点名、顶替、转发都不能放宽。
// 2. 工具模板没有经过核实的只读跑法（tools.json 的 ro 配方 + 验证），就不能接 ro/text 的活：validPick 拒，不降级成可写。
export function planRun(cat: Catalog, store: Store, pick: Pick, use: Use, ceiling?: Mode): RunSpec;
export function admit(cat: Catalog, store: Store, run: RunSpec, task: TaskFacts): string | null;
//   暂停：Agent、账号、模型任一层暂停都拒（子项不能解除父项）
//   隐私：task.private 且 !(account.private && db 里勾了放心) → 拒；来源不明 → 拒
//   跨厂商把关：use==='check'、守卫开、maker 相同或不明 → 拒；「主 Agent 自己把关」也照这条
//   锁定任务：pick 的 maker 不在锁里 → 拒

// src/agents/team.ts —— 老板的选择，只存 db
export function readTeam(store: Store, cat: Catalog): Team;                 // 没记录时 = defaultTeam
export function writeLane(store: Store, cat: Catalog, lane: Lane, plan: Partial<LanePlan>, rev: number): Team;   // rev 不符抛 Conflict(409)
export function writeMain(store: Store, cat: Catalog, pick: Pick, rev: number): Team;                           // 只收 runner claude/codex
export function writeDefault(store: Store, cat: Catalog, agent: AgentId, account: AccountId, model: string, effort?: Effort): void;
export function defaultTeam(cat: Catalog): Team;                            // 只有一个 Agent：main=它，三种活都 self

// src/agents/handoff.ts —— 派活的唯一入口
export function handOff(store: Store, cat: Catalog, req: { task: number; use: Lane; named?: string; promptFile: string; cwd: string }): Promise<HandOffResult>;
//   候选 = named ? [resolveName]: [primary,...backups]；逐个 planRun + admit，过了才调 aiw，并带 --no-fallback：
//   顶替由 heya 展开、每个都过 admit，aiw 自己不再顶替（B 指出 aiw 先转发后解析、内部顶替不经 heya 守卫）。
//   全不行：primary 是 self → 主 Agent 自己做（只读的活另起受限会话）；否则报原因，不放宽。
//   aiw 回报实际执行方（ledger 已有）；和请求的 transport 不一致 → 记异常并当失败。

// src/agents/legacy.ts —— 旧名字的唯一入口
export function resolveName(store: Store, name: string, use: Use): { pick: Pick; ceiling?: Mode } | null;   // 查 seat_alias；也接受 pickKey
export function migrate(store: Store, paths: MigrateInputs): MigrationReport;   // 幂等，见第 4 节

// src/agents/aiw-table.ts —— 生成 aiw 运行表（取代 src/seats/aiw-table.ts）
export function aiwRows(cat: Catalog, store: Store): Record<string, AiwRow>;
//   每个 (agent, account, model) 一行，名 = transport ID；每个 seat_alias 再一行，名 = 旧座位名，内容 = 目标行 + force_mode
//   工具模板（bin、argv_rw、argv_ro、model_args）来自 aiw/tools.json，账号私有字段 run 覆盖在上面
export function writeAiwTable(path: string, rows: Record<string, AiwRow>, version: string): void;   // 临时文件 + rename；带 version，heya 派活前核对

// src/agents/page.ts —— App 读模型
export type AgentsPage = { team: Team; agents: AgentRow[]; connectable: Connectable[]; labels: Record<string, string> };
export function agentsPage(store: Store, cat: Catalog, status: ToolStatus[]): AgentsPage;
export function legacyTeamJson(store: Store, cat: Catalog): unknown;       // 旧 /app/team、/app/ais 的形状：按别名表摊回旧座位名，给没升级的 App
```

```python
# aiw/ai_worker.py（公开仓库，只改通用逻辑，不进老板的账号和名字）
def load_tools() -> dict:...                         # 新 aiw/tools.json：每个工具一条模板（codex、claude、opencode、pi、qoder、qwen、workbuddy、agent_use…）
def load_seats() -> dict:...                         # 现有合并 + 读 heya 生成的 runtime 表；行可写 template= 引用 tools.json
def effective_mode(role, seat_cfg, cli_flags) -> str:...   # role 推出的、行上 force_mode、--ro/--text 三者取最严
def role_candidate_reason(role, seat):...            # 改：review/draft 不再要求行上 ro_only，只要求模板有核实过的 argv_ro（或是 agent_use）
# --no-fallback：已有路径保持；heya 管的派活一律带它
```

### 2.1 实现时修正：关口放在会话钩子和 aiw 转发，不另起 handOff（第 2 步前核实）

核实派活实际路径（hook-server.ts:538 pretool、ai_worker.py:2988 转发、:3121 顶替）后修正：heya 后台没有统一的派活入口，派活是任务会话自己在 shell 里跑 `aiw <座位> …`，heya 只在 PreToolUse 钩子拦一次，且只看点名的第一个座位；aiw 内部顶替、转发到另一台后的顶替都不经 heya。所以 `handOff` 不做成后台函数（覆盖不到会话自己跑的命令），改成两处：

1. **钩子查整条链**：`pretool` 对点名座位，若命令没带 `--no-fallback`，按本机 aiw 有效表展开 `[座位] + fallback[座位]`，每一个都过同一套准入（暂停、锁定、隐私、allow 名单、说明文件隐私扫描）；有一个不过就拒，提示加 `--no-fallback` 或换人。准入判断照旧用现有 `seatAdmission`，到第 4 步再换成 `mode.admit`。
2. **aiw 转发带上链**：转发前在本机解析出顶替链，随请求带到对方（`--chain a,b,c`）；对方只在这条链里顶替，不按自己的表另选。
3. 跨厂商把关：仍在开任务挑人时查（pick.ts）；派活时只对带 `--ro` 且点名座位在「做完把关」名单里的调用复查，避免把只读查资料误拦。
4. `heya-outer` 直接起 aiw（outer/index.ts:29）不经钩子：加 `--no-fallback`，它点的座位由 heya 自己定，不靠 aiw 顶替。

### 2.2 实现时修正：过渡期旧表是正本，新接口换算读写（第 4 步前定； 已删除过渡实现）

> 历史：已被  取代，见 agent-catalog.md 第 5 节。这一节记录的是 2026-11-13 切换前的过渡做法。切换（`35089026`）和  清理后，换算读写模块、`catalogActive()` 的未切换分支和旧表写入方都已删除；这里只留历史，不再是现行约定。

第 4 步原计划「daemon 启动跑真迁移、写 config.agents、生成 runtime 表」。核实后改小：
- 过渡期（直到第 6 步切换）**旧表是唯一正本**：seat_roles、team_policy.fallback、seat_models、config.seats、pauses、source_prefs。派活、钩子、旧 App 照旧读它们。
- 新接口不另存一份分工：`GET /app/agents` 每次从旧表算 Team（即迁移预演的 compute），附 `rev` = 旧表相关状态的哈希；`PUT /app/agents/team` 带 rev，把改动换算回旧表（复用旧 `/app/team/*` 写入用的函数，校验和守卫一致），rev 对不上回 409。
- 换算规则：Pick → 能做这个用途的旧座位名（按 seat_alias 反查，先找 use 专属、再找 `*`）；同一账号换模型且旧座位的 models 里有 → 写 seat_models；找不到旧名字的组合回 422「这个组合要等切换后才能选」。
- daemon 启动不跑迁移、不写 config、不生成 runtime 表；`agent_choice` 暂不写。这样不会出现两份分工互相漂移，sample-private-project 配置正本也不用同步；回滚就是不用新页面。
- 第 6 步切换时再一次性跑 `migrate()`（写 config.agents、agent_choice、runtime 表），删旧读者。

## 3. 模块划分

- `src/agents/`（新）：types、catalog、mode、team、handoff、legacy、aiw-table、page。凡是「哪个工具、哪个账号、能不能做这个活」的判断都在这里。
- 合并、删除：
  - `src/team/roster.ts` 的来源推导、`src/team/context.ts:29` 重复的来源计算 → catalog + page；
  - `src/seats/models.ts` 的覆盖合并 → `team.writeDefault`；
  - `src/seats/aiw-table.ts` → `agents/aiw-table.ts`；
  - `src/team/pick.ts`、`admission.ts` 的守卫 → `mode.admit`；
  - `src/team/context.ts:43` 补 aiw 独有座位的兼容（比如 deepseek-flash）→ 迁移写进 seat_alias，照旧不能主导。
- 保留：`config/accounts.ts`（凭据表）、任务会话、hook、工作树、用量读取、aiw 的执行、ledger 和转发。
- 调用关系：App 接口 → page / team；开任务、重开 → planRun（use 'main'，Pick 来自任务记录）；派活 → handOff → planRun → admit → aiw（transport 行名 + --no-fallback）。aiw 不认识 Pick，只认生成的行。
- App：Mac `ui_ais.go` 里写死的 "xhz" 改成按账号能力（`account.endpoint` 或池）显示；两端共用 `/app/agents` 一个形状。

## 4. 存储

config.json 新增 `agents`（形状见第 2 节 `Catalog`），旧的 `seats` 在迁移那一刻原样拷到 `$HEYA_HOME/backup/config.pre-agents.json` 后从活配置里删掉，代码不再读它。

heya.db：
- `agent_choice(key TEXT PRIMARY KEY, value TEXT NOT NULL, rev INTEGER NOT NULL)`：`main` → pickKey；`lane:change|check|research` → LanePlan JSON；`default:<agent>/<account>` → `model@effort`。取代 `seat_roles`、`team_policy.fallback`、`seat_models`。切换完成（`agent-catalog-cutover-v1` 为 `done`）后，`store/agents.ts` 的幂等清理删除 `seat_roles`、`seat_models` 整表和 `team_policy.fallback/fallbackOwned/migrated` 三列；`guards`、`updatedAt` 保留（`preference` 在  删除）。未切换的库不删，升级链仍读得到。整个 Team 共用一个 rev（`key='rev'` 那行），写入 `BEGIN IMMEDIATE` 里比对加一。
- `seat_alias(name TEXT, use TEXT, pick TEXT NOT NULL, ceiling TEXT, PRIMARY KEY(name, use))`：迁移写入，之后应用层只读。use 为 `*` 表示不分用途。例子：
  - claude-opus,* → claude-code/claude:claude-opus-5-5@medium
  - claude-sonnet,* → claude-code/claude:claude-opus-5-5@low
  - codex,main → codex/chatgpt:gpt-6-astra@high；codex,change → 迁移时 aiw 实际配方的那份（两份不同就照实记，迁移报告里列出来）
  - codex-sol,* → codex/chatgpt:gpt-6.1-sol@low，ceiling ro
  - deepseek-lead,* → claude-code/deepseek:deepseek-v4-pro
  - deepseek-flash 这类只在 aiw 表里的 → 照它的 aiw 定义建；什么定义都找不到的历史名字 → 不建行，显示原名加「已没有这个 Agent」
- `agent_tasks` 加 `lead TEXT`（pickKey）。旧行为空，读时 `resolveName(seat, 'main')`；`allow`/`pick` 新写 pickKey，旧值两种都认。重开按任务自己记的 lead，不用今天的默认。
- `pauses.target` 新键 `agent:<a>`、`account:<a>/<acct>`、`model:<pickKey>`；迁移把 `seat:x` 换算成最窄的那一层（暂停一个旧座位不会扩成整个 Codex 暂停），旧键保留。
- `source_prefs` 键换成 `<agent>/<account>`；两条连接不合并来源，所以不会因为合并扩大隐私许可。
- `team_rules.seats`、`team_swaps`、`team_offer_dismissed`、`team_task_offers.seat`：值改存 pickKey，迁移换算一次；读时旧值经 resolveName。
- ledger、ratings、router-log、run 目录、`task_usage`：不改写；显示时经 resolveName 标出新名字，查不到就显示原名。

迁移 `migrate()`：
1. 输入：config.seats、config.accounts、db（seat_models、seat_roles、fallback、rules、pauses、prefs； 后这些旧表/列只在未切换的旧库里存在，切换完成后幂等删除，见第 5 节）、aiw 合并后的有效表（seats.json + seats.local.json）、历史里出现过的座位名。
2. 算出 catalog、alias、choice，并生成迁移报告：每个旧名字 → 新的 Agent/账号/模型/强度、只读上限、暂停、备用；外加「改后分工」一览（改东西、做完把关、查资料各是什么）。
3. 一个 db 事务写 alias、choice、pauses、prefs 等新行（全部 `INSERT OR IGNORE`），同一事务里写 `migration_state='db-done'`。
4. 写 config（备份旧的 → 临时文件 rename），再写 `migration_state='done'`。
5. 崩溃重跑：db-done 没 done 时只补第 4 步；config 已有 `agents`、db 还没写时，用备份里的旧 seats 重算，结果一样，第 3 步全是 IGNORE。不靠「看到新字段」判断做没做完。

aiw：公开仓库加 `aiw/tools.json`（工具模板）；老板的 Mac 也改读 heya 生成的 `runtime/aiw-seats.json`；seats.local.json 只在升级链（旧配置带着 seats、没设 `aiwConfig`）和显式预演路径读，运行期不再读，切换后可以删。

## 5. 配置和部署

1. **heya 第一步**：加 `src/agents/`、迁移、`/app/agents`；旧 `/app/team`、`/app/ais` 由 legacyTeamJson 照旧形状给，旧 App 不坏。这一步派活仍调旧座位名（transport = 别名反查出的旧名），带 --no-fallback。
2. **aiw**：加 tools.json、`template=`、effective_mode、放开 role_candidate_reason。旧表照样能跑。公开仓库只进通用逻辑，推送前问老板。
3. **heya 第二步**：生成 runtime 表、aiw 改读它；transport 换成生成行名；派活前核对表的 version。example-mac-b 由 standby 同步 config 和 db 后自己生成表，没生成好就拒新派活。
4. **App**：Mac、iPhone 新 Agent 页改读 `/app/agents`；新 App 连到旧后台时提示升级，不在客户端自己猜。**升级顺序**：这一轮后台删掉了 `GET /app/team` 的 `preference`，旧 iPhone 把它当必填字段，连新后台会解码失败；所以后台和 iPhone 必须同一轮换，不能只升后台。新 iPhone 连旧后台只是多一个不认识的字段，照常可用。旧 Mac App 连新后台能读（它不要求这个字段），但它的「省钱/均衡/效果」和「只用免费/可以用积分」按钮会请求已删的接口得到 404，所以 Mac 也同一轮换。
5. **朋友版**：`heya setup` 和首次引导的四条路直接写 `agents`。
6. 一周后删旧表、旧接口、seats.local.json。实际由  完成：旧表在 `migration_state` 为 `done` 时幂等删除（未切换的库不删，全新库不建）；`seats.local.json` 只有升级链按 `config.aiwConfig`/显式预演路径读，heya 运行期不再从 shell 的 `AIW_CONFIG` 或用户目录默认路径读它。`/app/team`、`/app/ais` 的路径保留，背后改读 `agent_choice`； 起少了 `preference`、`creditsMode` 两个字段和三个写接口（见上面第 4 条）。
回滚（ 按实际代码改写）：
- App 回滚不用动后台。
- 切换（`cutover`）不只加新行，还原地改写了 `team_rules.seats`、`team_swaps`、`team_offer_dismissed`、`team_task_offers.seat`、`agent_tasks.allow`、`agent_tasks.pick`（`src/agents/cutover-records.ts`），所以**只恢复旧配置回不去**：旧配置读不了已经换成新名字的记录。
- **旧表已删，「彻底回到切换前」的回滚路不再存在。** `seat_roles`、`seat_models` 和 `team_policy.fallback/fallbackOwned/migrated` 在切换完成后的第一次启动/切换收尾时幂等删除，`backup/heya.pre-agents.db` 里即使还有它们，代码也不会再读。过了切换就只在新格式上修，不回滚。
- **两台 Mac 都换到这版之后才能互相同步数据库。** 新代码第一次打开已切换的库就把旧三列和两张表删掉；旧代码再读同一份库会坏（`team/policy.ts` 的 `JSON.parse(row.fallback)` 读不到列，派单全停，写 `fallback` 还会报 no such column）。`backup/heya.pre-agents.db` 是切换前的备份，不含切换后的数据。同步顺序：example-mac-a 和 example-mac-b 都先升到含  的版本并各自成功启动过一次，再按冷备脚本互相同步；新版开过的库不再给旧版用（部署步骤见 `docs/deploy.md`「备用机」）。
- 只恢复了旧 `config.json` 的情形仍按  处理：启动把它另存、放回上次启动成功的配置（`backup/config.agents-last-good.json`），没有就补进切换时准备的名录并提醒老板；不会把旧配置接回新分工数据库。
- 旧格式配置落到已切换的库上时（只恢复了 `config.json` 的备份、装了一份旧的配置正本）：daemon 不再停下循环重启，而是把装上的那份另存为 `config.json.before-agents-restore-<时间>`，放回上次整个启动成功时记下的配置（`backup/config.agents-last-good.json`），并提醒老板；没有记下过，就把切换时准备好的名录补进装上的那份（和切换中断后续做是同一步）；两样都不能用才停下。sample-private-project 的 `scripts/install.sh --config` 装之前用 `catalogConfigMismatch` 查，这种配置直接拒装。

## 6. 设计理由

- **不选「aiw 当正本」**：aiw 公开，老板的账号进不去；朋友 Mac 本来就由 heya 生成表。
- **不选「保留座位，页面按工具分组显示」**：只换皮。同一工具两份、两处默认模型漂移、只读靠座位属性，这几个真问题都还在。
- **不选「aiw 接收 --agent --account --model」**：改动面大，ledger、转发、顶替全按行名走；生成行名让 aiw 几乎不用改。代价是生成表多二十来行。
- **不选 B 的版本化绑定和执行快照十一张表**：能证明的东西更多，但对一个人用的工具太重，后来的人改起来容易漏。保留了 B 最关键的两点：别名按用途分、每次实际执行都过守卫。
- **同时写**：App 改分工和派活同时发生 → 派活读到旧的或新的 Team 都合法；两个 App 同时改 → rev 冲突 409。迁移只在 daemon 启动时跑，持 db 锁。两台 Mac 不同时写：沿用 standby 的停写和接管；standby 不是分布式锁，网络断开时两台都起的情况不在本单解决，接管前人工确认旧主已停（同现在）。
- **只读两处取严**：heya 的 planRun 和 aiw 的 effective_mode。即使 heya 是旧版本没传 mode，aiw 行上的 force_mode 也不会放宽。

## 来历

- A（Claude）：config 一份名录 + db 存选择 + aiw 只留工具模板 + 一次生成的别名表。
- B（GPT，codex-sol）：Agent/账号/来源/执行快照分开，版本化旧绑定，执行端逐次授权，十一张新表。
- 评委（WorkBuddy 国内版，匿名评分）：A 在一个正本、接口小、改坏难度上占优，B 在安全上占优；选 A 做底子。
- 从 B 补进：①每次实际执行都过守卫，heya 展开顶替、aiw 带 --no-fallback；②别名按 (名字, 用途) 存，保住 codex 主导和派单两份不同的配置；③工具要有核实过的只读跑法才能接把关和查资料。
- 从 A 去掉：活配置里留整份旧 seats（改成备份文件）、截断加哈希给人看的行名（改成只做传输 ID）、私有字段整包照搬（改成白名单换算）。

## 切换前发现的执行模板差异（2026-11-13， 已批准）

离线用例 `test/agents-migration.test.ts` 的 `mixed native and agent-use connections expose a tool-level template conflict` 已复现：同一 WorkBuddy 工具下，一个连接走 CLI，另一个走 agent-use。当前 `AgentDef.template` 只存工具第一份模板，后者/前者中必有一个连接失去原执行方式。`provider`、`workspace` 已保留，但不足以表达两种模板。

已定：仍保持一个工具一个 Agent；给 `AccountDef.run` 增加可选执行模板覆盖，工具上的模板作为默认。迁移按每个账号实际旧定义保留模板和权限，不合并无法证明等价的执行连接。页面无需增加条目。生成前逐账号验证模板存在、只读方式和账号凭据类型，不满足就拒绝切换；不能以另一执行方式替换原配置。

验收：同工具的 CLI/agent-use 两连接迁移后各自生成正确命令；主导和三种分工互不改写；旧名字、只读上限、暂停与隐私保留；缺模板拒绝整次切换。此补充已由用户批准，作为切换验收的一部分。

### 定制启动配方的存放（ 已批准）

只读真实配置副本预演发现三类差异：自定义可执行文件、未使用通用模板的二进制环境变量、定制 argv_rw。通用模板无法原样表示；一个已停用且未声明模型的旧连接也不能生成有效 Pick。`runtime-compat.ts` 已用离线测试和实际预演拒绝这些差异，不自动覆盖配置。

已定把工具模板分成安装自带模板与私有的定制模板文件。迁移仅从旧表提取显式允许的执行字段到私有模板，账号用已批准的 run.template 引用；私有模板跟随配置备份和跨机同步，不进共享工具仓库。生成表仍完整展开且带内容哈希。无法确认的内联环境变量拒迁，不能复制潜在密钥；停用且没有模型的旧名字保留为拒绝执行的兼容记录。配置名录和分工仍各自只有一个正本，生成文件不可独立编辑。最终评审后确认上线。

### 厂商与把关建议（ 第 1 步）

`pickMaker` 优先使用名录的模型厂商，再按模型名识别，工具默认及空名没有厂商证据。运行表行和旧座位名先还原成 Pick，再用这一规则。分工的把关栏由主 Agent 自己负责时，可建议一个可只读派单的异厂商模型。本机接受建议时同时改分工和守卫，拒绝仅保存该 Pick 的忽略记录。

### 模型目录兼容

账号增加可选 `modelSource: claude | codex | xhz`，迁移从旧工具的开放目录行为提取；原本明确限定模型的账号不设置。安装或官方目录刷新只更新对应来源，保留历史模型与任务 Pick；不把第三方密钥扩大成工具全部模型。模型目录写回名录，分工仍只在数据库，不恢复旧表作为正本。

目录刷新同步更新派生运行表及进程内投影，历史任务和用途别名不重绑。Claude 当前分工跟随同系列新版，主会话切备用期间暂不移动主选择；新增模型沿用暂停限制。

账号按真实凭据去重、只读派单模式和旧账号兼容见 [account-identity.md](account-identity.md)。

## 外接工具接法表

Heya 以 `src/agents/connectors.ts` 的接法表探测工具、添加本机账号、注入 aiw 内置模板并核对只读准入。连接用账号的 `run.template` 选配方，可以和同 Agent 下的旧账号并存。若 aiw 已提供同名模板，startup 保留该模板，只有通过配方核对的运行行才具备只读能力。

| 工具 | 接法模板 | 派活正式版 | 通过只读实测的版本 | 模型来源 |
| --- | --- | --- | --- | --- |
| Qwen Code | `qwen-code-cli` | `>=0.28.0 <1.0.0` | `0.28.6` | `@default`，厂商为 Qwen |
| OpenCode（Mac、Linux；Windows 不支持， 第 4 步确定 Windows 只接 WorkBuddy） | `opencode-cli` | `>=1.19.0 <2.0.0` | `1.19.5` | 加账号时用 20 秒预算运行 `opencode models opencode`，只保存 `opencode/…-free`；厂商按模型名识别 |

探测从登录 shell 的 PATH 找工具，`QWEN_BIN` 和 `OPENCODE_BIN` 可分别指定。Qwen Code 的登录状态取 `$QWEN_HOME/settings.json`（默认 `~/.qwen/settings.json`）中的 `security.auth.selectedType`。选过登录方式只表示该项已配置，缺文件为未登录，解析失败为未知。OpenCode 免费模型不用登录。模型发现失败或没有免费模型时，添加 OpenCode 账号失败。Windows 显示 OpenCode，只有派活行。

展开行保留 aiw 要求的 `argv_ro`。OpenCode 的模型写进 `argv_rw` 和 `argv_ro`，运行行的 `model` 为空，`model_args` 为空数组。两种配方都用 `/usr/bin/env` 禁用项目配置、Claude Code 集成、外部技能、默认插件与自动更新，再用 `--pure` 运行。只读走专用 `heya-ro` 代理，顶层和代理均只放行 read、glob、grep、list。专用代理显式启用，避免本机同名代理被禁用时 OpenCode 回退到默认代理。写模式走 `heya-rw`，禁用 bash、task、webfetch、websearch 和 external_directory。Windows 写模式用 `{bin} run --pure -m {model} -- {prompt}`，只读参数提供始终失败的占位命令以符合 aiw 的 CLI 行校验。提示词放在 `--` 后面。名录和派单候选核对运行行的只读配方和实际可执行文件的版本，hook 还核对实际要运行的 OpenCode 行。

放行新版本前，必须跑对应复核脚本并拿到 `ok: true`，把完整 JSON 输出贴进提交说明，再加入 `readOnlyVersions`。

- `node scripts/qwen-readonly-probe.mjs /path/to/qwen`
- `node scripts/opencode-readonly-probe.mjs /path/to/opencode`。假模型走 loopback，全局和项目配置均放开权限。复核放开组能改临时仓库，只读组的仓库与配置文件零改动，且只提供只读工具。

### macOS App 接法（ 第 3 步）

朋友版引擎携带固定提交的 agent-use 核心和 WorkBuddy AI、Qoder、豆包适配器。macOS 引擎带三个适配器；Windows 引擎只带 WorkBuddy 适配器，核心和适配器按目标各自固定提交（Windows 要用带 Windows 进程处理的版本， 第 4 步）。组装时扫描私人标识。构建时用 `AGENT_USE_PRIVATE_REPO` 指定私有仓库，可用 `node scripts/engine.ts --out <目录> --agent-use-only` 单独组装和计量。设置页查 App bundle 和 `CFBundleShortVersionString`，点击添加后先用独立的临时注册表发一单纯文字测试，180 秒内收到含 PONG 的回复才写名录。豆包缺中继时先用引擎的 Node 注册。测试输出目录用后清理，客户端只收到适配器的已知错误码和对应说明。

连接模板为 `agent-use-app`。朋友版按名录中用该模板的账号生成 `runtime/agent-use.json`，使用引擎中适配器的绝对路径，派活时传 `AGENT_USE_HOME` 和 `AGENT_USE_CONFIG`。已有其他模板的账号沿用原配方。源码版继续使用现有派活环境。

| App | 核实过的只读版本 | 默认模型 | 厂商 |
| --- | --- | --- | --- |
| WorkBuddy AI | 5.9.4 | `deepseek-v4.1-flash` | DeepSeek |
| Qoder | 0.5.7 | `Qwen3.8-Flash` | Qwen |
| 豆包 | 无仓库把关能力 | `doubao-fast` | 字节跳动 |

只有 WorkBuddy AI、Qoder 的已核实版本生成仓库只读行，准入重新检查本机版本。豆包生成纯文字派活与查资料行，把关拒绝。已有的 `agent_use` 行沿用原判定。
