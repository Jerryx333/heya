# Heya 主会话可选底座：Claude Code / Codex / pi / omp / dsh（不做，骨架留档）

**不做**：Claude Code 已能经中转站、国产模型（含 DeepSeek）接各种模型，「claude cli 最好用」，pi、omp、dsh 底座都不接。下面的骨架和调查只留档，以后有人要再做时从这里起步。

，。只是设计骨架，没写产品代码；动主会话和守卫，风险高，用户确认验收标准后才开工，做完先交用户确认再合入。两份独立骨架原文（Claude、codex-sol 各一份）的结论已并进本文，原稿在 git 历史里（ 瘦身时删）。

## 结论先说

- **daemon 一侧不分底座。** 守卫、审批卡、提问卡、计划卡、spool、ingest、交接、记忆注入只认一种输入：现在 Claude Code 钩子的 JSON。每个底座交一份「驱动」：怎么起进程、怎么把自己的事件翻成这份 JSON、怎么读转录。加一个底座 = 一个驱动文件 + 注册表一行。
- **pi、omp 照旧跑在终端里**（herdr / herdr-core），启动带 `--no-extensions -e <heya 的桥扩展>`。桥扩展把 `tool_call` 交给现有的 `bin/heya-hook PreToolUse`（同一个进程、同一套本地守卫和「出错一律拒绝」），把一轮结束翻成 Stop、提问翻成 AskUserQuestion。终端里看、iPhone 打开真实终端、读屏弹窗都不用另做。
- **dsh 没有终端界面**：heya 出一个极薄的终端外壳 `heya-dsh-shell` 跑在 herdr 里，外壳里用 dsh 的 SDK（JSON-RPC），审批回调交给同一个 `heya-hook`。对 daemon 来说它和别的底座一样。排在 pi、omp 之后（第 3 步）。
- **没有工具前拦截的底座不能当主会话**，配置校验直接报错、Heya 里灰掉写原因；不做「没钩子就靠提示词自觉」。
- **新底座只当主会话**；任务主导、派单、跨机仍是 Claude Code / Codex。主会话换成 pi 后，新任务不跟着用 pi。
- **老板这台配置一行不改**；Claude、Codex 两路先「搬家」进驱动，录制回放和现有测试必须零差异，再加新底座。

## 怎么比出来的

- 评分标准（只给自己用）：1 老板现有路径零差异、改坏的面小；2 守卫在所有底座上「出错一律拒绝」都成立，缺能力时不会默默放行；3 加底座只改一处；4 daemon 侧协议不分叉；5 换底座时交接和记忆注入一致；6 dsh 没终端时不把架构劈成两半。
- A（Claude）：驱动表 + 把新底座事件翻成 Claude 钩子 JSON，复用 `heya-hook`；pi/omp 走终端，dsh 用自制终端外壳。B（codex-sol）：新底座全走 RPC，新增常驻 `heya-session-host`（独立 LaunchAgent）、新统一事件协议和事件表、新守卫客户端；pi/omp 不再有原生终端，只给只读「运行记录」。
- 打分：1 两份都保旧路径，B 不碰 `startClaude/startCodex` 略稳；2 A 直接复用已上线的 `heya-hook` 守卫进程，B 要重写一份守卫客户端，高风险模块新代码越少越好，A 胜；3 平；4 A 不改 daemon 协议，B 新增协议、事件表和第二个常驻进程，A 胜；5 平，B 的「ready 带 contextHash 才送消息」更严；6 A 的外壳让五个底座同一种运行方式，B 让新底座整体换成另一套运行时，A 胜。选 A 做底子。没有第三家的空闲座位当评委（workbuddy 停用），自己打的分。
- 从 B 补进来的：账号和底座分开（新账号种类 `provider`，不把「给哪个工具用」写死在账号上）；未知工具或输入解析不全时拒绝；omp 启动后回读实际模型，模糊匹配到别的就不送消息；扩展握手（SessionStart 带上下文哈希）才算就绪；每个底座的登录分开存、不共享刷新令牌；版本兼容键 + 启动自检；主会话换底座后任务不继承；dsh 的压缩转录必须经驱动的读取器、带解压上限。
- 否掉的：B 的独立 `heya-session-host` 和新事件协议（多一个常驻进程、一张表、一套守卫，换来的是丢掉终端）；A 原先「`api` 账号写 `agent: pi`」的写法（改用 B 的 `provider` 账号）。

## 1. 调用方怎么用

朋友的 config.json（老板这台不用写这些）：

```jsonc
"accounts": {
  "ds":  { "kind": "provider", "provider": "deepseek", "auth": { "kind": "api-key", "apiKeyCommand": "cat ~/.heya/agent-api-key-xxxx" } },
  "gpt": { "kind": "provider", "provider": "openai-codex", "auth": { "kind": "native-login", "harness": "omp" } }
},
"seats": {
  "pi-ds":   { "adapter": "pi",  "label": "pi · DeepSeek", "model": "deepseek/<精确模型 ID>", "account": "ds",  "private": true, "cost": "paid" },
  "omp-gpt": { "adapter": "omp", "label": "omp · GPT",     "model": "openai-codex/<精确模型 ID>", "account": "gpt", "private": true, "cost": "paid" }
},
"agent": { "seat": "pi-ds" }
```

没写 `seats` 的朋友版：`agent.kind` 写底座、`agent.account`、`agent.model`，由 `planSeats` 算出主会话座位（只有一个座位也能跑，不依赖派单组件）。

daemon 起会话（`session.ts` 收拢后只剩一路）：

```ts
const driver = harness(session.kind);
const plan = driver.launch({ session, seat, account, gen, hookBin, heyaHome, ttlMs, locked });
for (const file of plan.files) writePrivate(agentDir, file.path, file.body);
const ws = await rt.createWorkspace({ cwd: session.cwd, label: session.agentName, env: {...baseEnv,...plan.env } });
const started = await rt.startAgent({ name: session.agentName, paneId: ws.paneId, argv: plan.argv, timeoutMs: 30_000 });
```

桥扩展（pi 和 omp 共用，跑在它们自己的进程里）：

```ts
pi.on('tool_call', async e => {
  const answer = await heyaHook({ event: 'PreToolUse',...toWire(e) }, bridge);
  if (answer.decision !== 'allow') return { block: true, reason: answer.reason };   // 超时、退出码非零、输出解析不了 → 拒绝
});
```

Heya：设置 → 座位页「Main chat」一行可换座位（照旧走 `/seat`：等这一轮结束、写交接、开新会话）；新增「加一个底座」：选底座 → 选账号或登录 → 选模型 → 检查连接和审批接线 → 允许收私聊和记忆。首次引导多一步「选你的 AI 工具」：默认 Claude Code；五个都列出，没装、版本不对、能力没验证的灰掉写原因；推荐按账号来（Claude 订阅 → Claude Code，ChatGPT 订阅 → Codex，DeepSeek 密钥 → pi）。

## 2. 核心类型

```ts
// src/agent/harness/types.ts
export type HarnessKind = 'claude' | 'codex' | 'pi' | 'omp' | 'dsh';

// 能力是驱动声明的事实，不是配置项。主会话资格只看这里。
export type HarnessCaps = {
  guard: boolean;    // 工具执行前拦截、能异步等外部决定。false → 不能当主会话
  stop: boolean;     // 一轮结束事件带最终回复。false → 不能当主会话
  ask: 'native' | 'bridge' | 'text';   // 提问：原生转卡 / 桥注册的工具 / 只能文字问后结束本轮
  plan: 'native' | 'bridge' | 'none';  // 计划确认；none 时人设去掉计划模式那段（体验，不是安全边界）
  resume: boolean;   // 按会话 ID 续；false → 重起一律新会话加交接
  status: boolean;   // 会报 OSC 7501；false 时就绪只认 SessionStart
  activeOnReady: boolean;  // 只有 codex 为 true（它要等第一条消息才发 SessionStart）。新底座一律 false
  efforts: readonly Effort[];
  lead: boolean;     // 能否当任务主导；本期只 claude、codex
};

export type LaunchSpec = { session: AgentSession; seat?: Seat; account?: Account; gen: number;
  hookBin: string; heyaHome: string; ttlMs: number; locked: boolean; remote?: RemoteHost };
export type LaunchPlan = {
  argv: string[];                                // 不含 shell 包装
  env: Record<string, string>;                   // 不放密钥原文：只放取密钥的命令、专用目录
  files: Array<{ path: string; body: string }>;  // 设置文件、桥参数；0600
};

export type TranscriptReader = {
  contextTokens(path: string): number | undefined;          // 未知就 undefined，不伪造
  outcome(path: string, promptId: string | null, now: number): TurnOutcome;
  messages(path: string): HistoryEntry[];                  // heya history 与存档用
};

export interface HarnessDriver {
  readonly kind: HarnessKind;
  readonly caps: HarnessCaps;
  readonly bin: string;                 // claude | codex | pi | omp | heya-dsh-shell
  readonly minVersion?: string;         // 桥依赖的事件名对应的最低版本
  launch(spec: LaunchSpec): LaunchPlan;
  transcript: TranscriptReader;
  popupKeys?(screen: string): string[] | undefined;   // Claude 信任框、omp 首次登录引导等
  // 启动后核对：omp 回读实际模型，和座位写的精确 ID 不一致就报错，不送消息
  verify?(started: StartedAgent, seat?: Seat): string | undefined;
}

// src/agent/harness/index.ts —— 唯一的注册表
export function harness(kind: HarnessKind): HarnessDriver { throw new Error('not implemented'); }
export function mainEligible(kind: HarnessKind): boolean { /* caps.guard && caps.stop */ throw new Error('not implemented'); }
```

配置：

```ts
// src/config/index.ts
adapter: HarnessKind | 'aiw';
// 旧账号 claude / chatgpt / api 原样；新增一种，只给 pi / omp / dsh 用：
type ProviderAccount = { kind: 'provider'; label?: string; disabled?: boolean; provider: string;
  auth: { kind: 'api-key'; baseUrl?: string; protocol?: 'openai-completions' | 'openai-responses' | 'anthropic-messages'; apiKeyCommand: string }
      | { kind: 'native-login'; harness: 'pi' | 'omp' | 'dsh' } };
// 校验：pi/omp/dsh 座位的 model 必须是 provider/精确ID；只能当主会话；账号和底座的搭配由驱动判断。
```

桥（纯函数部分在 `src/agent/harness/wire.ts`，好测；扩展本体在仓库根 `agent-bridge/`）：

```ts
export type WireEvent =
  | { event: 'SessionStart'; source: 'startup' | 'resume'; context_sha256: string }
  | { event: 'UserPromptSubmit'; prompt: string; prompt_id: string }
  | { event: 'PreToolUse'; tool_name: string; tool_input: unknown; tool_use_id: string }
  | { event: 'PermissionRequest'; tool_name: 'AskUserQuestion' | 'ExitPlanMode'; tool_input: unknown }
  | { event: 'PostToolUse'; tool_name: string; tool_use_id: string }
  | { event: 'Stop'; last_assistant_message: string; prompt_id: string }
  | { event: 'StopFailure'; error: string; last_assistant_message: string; prompt_id: string };

// 工具名和输入同时规范：bash→Bash 且 {command}，read/edit/write 同理，保证现有守卫规则命中；
// 原始输入也一并送去做审批摘要。映射不了的输入（缺 command 字段等）→ 直接拒绝，不送去「按未命中放行」。
export function toWire(native: { toolName: string; input: unknown; toolCallId: string }): Extract<WireEvent, { event: 'PreToolUse' }> { throw new Error('not implemented'); }
// 每次调用起一次 bin/heya-hook <event> <gen> <budget> claude，stdin 写 JSON；超出 budget、非零退出、输出解析失败 → 拒绝。
export function heyaHook(e: WireEvent, bridge: BridgeArgs): Promise<HookAnswer> { throw new Error('not implemented'); }
```

## 3. 模块划分

| 位置 | 管什么 |
| --- | --- |
| `src/agent/harness/types.ts`、`index.ts` | 类型、注册表、主会话资格 |
| `src/agent/harness/claude.ts`、`codex.ts` | 从 `session.ts` 的 `settings()`、`codexConfig()` 和 `transcript.ts` 原样搬来；第 1 步只搬家 |
| `src/agent/harness/pi.ts`、`omp.ts`、`dsh.ts` | 启动参数、专用目录、转录读取、能力 |
| `src/agent/harness/wire.ts` | 工具名和输入规范化、事件翻译（纯函数） |
| `agent-bridge/pi-ext.ts` | pi、omp 共用的桥扩展；两边事件名差异在文件内一张小表；注册 `ask_owner`（AskUserQuestion 形状）；omp 的 `plan_review_requested` → ExitPlanMode；omp 内置 `ask` 能代答就转，不能就在 `tool_call` 里拦掉改用 `ask_owner` |
| `agent-bridge/dsh-shell.ts` → `bin/heya-dsh-shell` | dsh 的终端外壳（第 3 步） |
| `src/agent/session.ts` | 只剩身份、代次、令牌、排队、恢复；`session.kind === 'codex'` 的特判换成 `caps` |
| `src/agent/herdr.ts`、`hc.ts` | 加通用 `startAgent({argv})`；`startClaude/startCodex` 改成它的薄包装 |
| `src/agent/hook-cli.ts`、`hook-server.ts`、`ingest.ts`、`guard.ts` | 不动 |
| `src/config/*`、`src/seats/plan.ts`、`src/setup/*` | `adapter`、`agent.kind` 扩成五种；新账号种类；朋友版按 `agent.kind` 出主会话座位 |
| Heya | 座位页、首次引导；`GET /api/harnesses`（装了哪些、版本、能力、不可用原因） |

`agent-bridge/` 放在 `src/` 外：它跑在 pi/omp 进程里，类型用手写最小接口，不 import `@earendil-works/*`，单独一份 tsconfig 进 typecheck。

## 4. 存储

- `agent_sessions.kind` 取值扩到五种（TEXT 列，不迁移）；读到不认识的值不起会话、提醒一次。`sessionId` 存各底座的会话 ID，`transcriptPath` 存各自转录。跨底座、跨账号从不 `--resume`。
- 每个底座一份 heya 专用目录 `$HEYA_HOME/harness/<底座>/<账号>/`（0700）：pi 用 `PI_CODING_AGENT_DIR`（本机 1.3.0 核实），omp 用 `PI_CODING_AGENT_DIR` / `PI_CONFIG_DIR`（二进制里有，是否完全生效待核实），dsh 用 `DSH_HOME`。朋友终端里自己的 pi/omp 设置、扩展、AGENTS.md、登录都不读不写。订阅登录在这个目录里登，一个底座一份，不共享、不软链刷新令牌。
- omp 专用目录预写 `config.yml` 的 `setupVersion`，避开首次登录引导吃字（实测过）。
- 不新增表。

## 5. 守卫、提问、缺能力

- 关键不变量：**新底座的会话只能由桥发出的 SessionStart（带这次启动的上下文哈希）置为 active**；桥没加载上，会话停在 starting，消息排着不送，满 120 秒提醒（现有机制）。不会有一条消息在没守卫的情况下送进去。
- 守卫、审批一次性消费、断线拒绝、到期作废，全部沿用 `heya-hook` 现有实现；批准计划不等于批准后面的危险工具，回答提问不等于授权。
- 缺能力：没拦截或没一轮结束事件 → 不能当主会话；提问、计划按 `caps.ask` / `caps.plan` 降级（见类型注释）；没 usage → 上下文显示未知，按配置阈值、换日、`/new` 换会话。新版本自检没过 → 这个底座不可用，不退成全放行。
- 守卫照旧只是防误操作的闸，不是沙箱。

## 6. 换底座、交接和记忆

就是换座位，走现有 `/seat` → `/new` 流程：等这一轮、审批、提问结束 → 旧会话写交接摘要（失败走系统拼摘录的兜底）→ 新座位新会话 → daemon 照旧写 `context/<令牌哈希>.md` → 新会话第一条消息前注入。Claude/Codex 照旧 SessionStart `additionalContext`；pi/omp 由桥在 SessionStart 拿到 additionalContext 后，在 `before_agent_start` 拼进系统提示（只在 startup，resume 不重复）；人设另外用 `--append-system-prompt <home>/AGENTS.md` 保证加载。模型覆盖值不跨底座继承。目标起不来时消息留在队列、告诉老板，不自动换别家回私聊。

## 7. 部署与版本

- 启动：`pi --no-extensions -e <repo>/agent-bridge/pi-ext.ts --model <provider/id> [--session <id>] --append-system-prompt <file>`；omp 同形，加 `--cwd`、`--resume`。桥参数经环境变量 `HEYA_BRIDGE`（hookBin、gen、budget、locked，不含密钥）传，令牌照旧 `HEYA_AGENT_TOKEN`。
- 状态：pi 1.3.0 交互模式会报 OSC 7501（本机读源码核实），herdr-core 可直接用；omp 待核实，不报就按 `caps.status=false`。
- 版本：`cli-watch` 加 pi、omp、dsh 的最低版本和启动自检（扩展握手、拦截一次假工具被拒）；不过就该底座不可用，Heya 写「需要升级」。Claude、Codex 的升级检查不变。
- 跨机任务、aiw 派单：本期不支持新底座。

## 8. 分步

1. 驱动表 + Claude/Codex 搬家，零行为差异（录制回放、现有测试全过）。
2. pi、omp 驱动和桥扩展，只当主会话；配置、账号、`planSeats`、Heya 座位页和首次引导。
3. dsh 外壳（dsh 现在是 0.2.2-rc 预发布版，要 Node ≥24.9）。

## 待核实

- omp 的专用目录变量是否完全生效、是否报 OSC 7501、内置 `ask` 能否由扩展代答。
- pi/omp 是否自动读 cwd 的 AGENTS.md（不赌，照样用 `--append-system-prompt`）；`/reload` 后桥扩展是否还在。
- pi 的 `agent_end` / `agent_settled` 哪个才是「这一轮真结束」；工具拦截是否覆盖子代理和并行工具。
- dsh SDK 的审批是否覆盖所有执行路径、断线时默认拒绝还是放行、上下文从哪注入、订阅登录。
