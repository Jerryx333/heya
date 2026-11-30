# heya 设计：Antigravity CLI（agy）当主 Agent

> 。**后台部分已实现，待评审。** 风险：高（新 runner 要挂审批守卫、写老板全局的 `~/.gemini/config/hooks.json`）。实现完成后换家模型评审，合入上线前交用户确认。

## 来由与范围

朋友反馈希望在 Heya 里直接用 agy。现在只有 runner 为 `claude`、`codex` 的 Agent 能当主 Agent（主聊天、主导任务），其余工具只能当 aiw 派单座位（`docs/design/agent-catalog.md`）。本单加第三种 runner `agy`：在 herdr-core 终端里起交互会话，主聊天和主导任务都能用，守卫、送达、停下来问、续会话、模型和额度、朋友版首次引导全部接上。

不做：一台 Mac 多个 Google 账号（agy 登录态在 `~/.gemini`，要换 HOME，代价大）；走 ACP 的无终端模式；`/model` 跨家族；agy 派单那一侧（aiw 已有 antigravity 座位，不动）。

## 怎么比出来的（design-twice）

- 设计 A（Claude，本单执行方）：新建 `src/agent/runners/` 的「runner 档案」接口，agy 完整实现，claude/codex 先薄包装、改到哪迁到哪；agy 的钩子负载在 hook-cli 入口一次性翻译成 heya 内部已有的 Claude 形状事件，guard、approval-card、delivery 不动。
- 设计 B（DeepSeek V4.1 Flash，只按说明出稿、没再读仓库）：同样是 hc 交互终端 + 全局 hooks.json 具名组 + 环境变量路由；但第 0 步把 claude/codex 全部搬进 runner 层做行为等价，守卫入参改成「工具类别」（shell/read/write/edit/delete/browse/unknown），审批分「heya 卡 / 交给 agy 自己问 / 自动」三种。
- 评分标准六条：①守卫等价、没登记的工具不静默放行；②全局 hooks.json 和 herdr、Orca 共存，崩溃重跑幂等，老板自己开的 agy 不受影响；③送达和一轮收尾不弱于 Codex（记号、打断、出错）；④掉登录/额度不误判；⑤改动面和分步上线；⑥再加第四种 runner 的成本。A 26 / B 21（30 分制）：B 在⑥上更好，但①要改 guard 全部入参、⑤第 0 步大搬家风险高，且工具名、跳过权限的判断是猜的（实测与它相反）。两份差距明显，没请评委。选 A 做底子。
- 从 B 补进来：①起会话前校验钩子组在、钩子程序在，不在就拒绝起（宁可不跑，不裸奔）；②全局 hooks.json 只写一个固定的小启动脚本（shim）路径，真正的 `heya-hook` 路径走环境变量 `HEYA_HOOK_BIN`，换机器、换安装位置不用重写 hooks.json；③PreToolUse 的 agy 侧 timeout = 内部审批期限 + 60 秒，钩子自己先收口，超时和任何异常都回 deny；④额度刷新单飞（同账号复用在途请求）。
- 否掉 B 的：守卫改按类别（动 guard/approval-card 全部入参，安全底线换写法风险大，翻译成 Bash/Edit/Write 已能复用全部规则）；第 0 步整体搬迁（claude/codex 分支散在 80 多个文件，录制回放要全换）；审批交给 agy 自己的确认框（老板多在手机上，绕开审批卡等于绕开守卫）；`hook_install` 表（文件内容可直接比对，不用另记）；人设塞首句（改走 SessionStart 注入，见下）；不带 `--dangerously-skip-permissions`（已实测带上后钩子照跑）。

## 实测结果（2026-11-26，example-mac-a，agy 1.5.1、herdr-core，交互 TUI 和 `-p` 各测）

钩子配置
- 只能写在 hooks.json：全局 `~/.gemini/config/hooks.json`，或工作区 `<cwd>/.agents/hooks.json`。`--settings` 不接受 hooks（报 `unknown setting "hooks"`）。
- 格式：顶层键是「钩子名」，`{"<名>": {"SessionStart":[{type,command,timeout}], "PreInvocation":[…], "PostInvocation":[…], "Stop":[…], "PreToolUse":[{"matcher":"*","hooks":[{…}]}], "PostToolUse":[…]}}`；timeout 单位秒，默认 30；命令经 `sh -c` 跑，工作目录是 hooks.json 所在目录。老板机器上全局文件里已有 `herdr`、`orca-status` 两组；herdr 的脚本没有 `HERDR_ENV` 时直接回 `{}`。
- 钩子进程继承 agy 的环境变量（实测自定义变量能透到钩子里），另有 `ANTIGRAVITY_CONVERSATION_ID`。

事件与负载
- 每个事件 stdin 都带 `conversationId`、`transcriptPath`（`~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl`）、`artifactDirectoryPath`、`cwd`、`workspacePaths`、`modelName`、`hookEventName`、`lastUserInput`（这一轮用户原话，送达记号在里面）。
- 一轮（带一次工具调用）的顺序：SessionStart（只在新会话第一条提示进来时；续会话不发）→ PreInvocation(`invocationNum`=0, `initialNumSteps`) → PreToolUse → PostToolUse → PostInvocation(0) → PreInvocation(1) → PostInvocation(1) → Stop(`terminationReason`=`NO_TOOL_CALL`, `error`="", `fullyIdle`=true)。没有 UserPromptSubmit，没有 prompt_id/turn_id；`invocationNum` 每轮从 0 开始。Stop 不带最后一条回复正文。
- Stop 的 `terminationReason`（来自 agy 内置文档）：`NO_TOOL_CALL` 正常、`ERROR`（带 `error`）、`USER_CANCELED`、`MAX_INVOCATIONS`、`MAX_FORCED_INVOCATIONS`、`MAX_TOKEN_BUDGET_EXCEEDED`、`TERMINAL_STEP_TYPE`、`TERMINAL_CUSTOM_HOOK`、`INJECTED_RESPONSE`。
- 终端里按 Esc 打断：没有 Stop（同 Codex），hc 报 idle。

PreToolUse
- stdin：`toolCall:{name, args, id:"call_…"}, stepIdx`。钩子里的工具名是 agy 的「步骤类型」，和交给模型的工具名不一样：`run_command` 参数 `{CommandLine, WaitMsBeforeAsync, toolSummary}`；写文件在钩子里叫 `write_file`、参数 `{Path, Content}`（模型侧叫 `write_to_file`）。读文件叫 `read_file` `{Path}`，改文件叫 `edit_file` `{Path, Target, Replacement}`（多处编辑是多次 edit_file）。`-p` 下模型实际拿到的文件工具只有 read_file/write_file/edit_file，列目录、搜索都走 run_command（实测）。其余步骤类型逐个实测登记。
- 模型可用的工具（`-p` 的 init 事件）还有：`replace_file_content`、`multi_replace_file_content`、`sed_file`、`notebook_edit`、`view_file`、`list_dir`、`grep_search`、`find_by_name`、`send_command_input`、`browser_*`、`open_browser_url`、`read_url_content`、`search_web`、`call_mcp_tool`、`invoke_subagent`、`send_message`、`schedule`、`generate_image`、`ask_question`、`ask_permission` 等。
- 输出 `{"decision":"allow"|"deny"|"ask"|"force_ask","reason":"…"}`，可选 `overwrite` 改参数。deny：工具报错 `tool call denied by pre-tool hook: <reason>`，模型看到理由并停手（实测）。
- 带 `--dangerously-skip-permissions` 时 PreToolUse 钩子照跑、deny 照样生效（实测）。
- 钩子 timeout 设 300 秒、钩子里睡 70 秒：agy 一直等，没掐断（实测）。更长的上限待核实。
- 钩子超时被 agy 掐掉（timeout 5 秒、钩子睡 15 秒）：工具报 `JSON hook … failed: signal: killed`，命令**不执行**；钩子回空对象 `{}`：报 `tool call denied by pre-tool hook:`，命令也不执行。即 PreToolUse 失败一律按拒绝处理，fail-closed（2026-11-26 实测）。
- 钩子回 `ask` 时，交互界面 auto 模式下安全命令照样直接跑、不弹确认，所以 Heya 只回 allow/deny，不用 ask。
- 每次起 agy 都会先显示几秒「Welcome … not signed in / Signing in...」（从钥匙串登录），herdr-core 会报 blocked；Heya 把它当提示，不当弹窗、不当掉登录。真掉登录会变成「Authentication required」。

起会话、续会话
- `agy … -i '<首句>'` 交互启动并立刻送第一句（实测）。`-- <首句>` 的写法不用。
- 新目录交互启动弹「Trust this folder?」；`--settings '{"trustedWorkspaces":["<cwd>"]}'` 能免掉，且不写进 `~/.gemini/antigravity-cli/settings.json`（实测）。
- 一台机器第一次开交互界面有首次设置向导（配色、服务条款与数据收集勾选），`-p` 不弹。数据收集默认不勾，引导里要让本人自己过。
- `agy --conversation <conversationId>` 续会话，交互和 `-p` 都实测上下文在；`--model`、`--effort` 可同时换。

记录文件
- `transcript_full.jsonl` 每行一步：`{step_index, source:"USER_EXPLICIT"|"MODEL", type:"USER_INPUT"|"PLANNER_RESPONSE"|"GENERIC"|…, status, created_at, model, input_tokens, cache_read_tokens, output_tokens, content, tool_calls}`；回复在 PLANNER_RESPONSE 的 `content`（字符串）。

登录、额度、模型
- 没登录：`-p` 在 stderr 打 `Authentication required. Please visit the URL to log in: <google oauth url>`，等 60 秒，**并自动打开浏览器**（实测时弹到了老板的浏览器，以后探测必须先屏蔽）。没有 `agy login` 子命令；登录 = 交互跑一次 agy（或 `/login`）。中途过期说 `Authentication expired. Please log back in.`（更新记录）。
- 登录缺新权限时界面出「⚠ Sign-in update needed … Run /logout to sign in again」，herdr-core 把它报成 `blocked (auth)`，但会话照常干活（实测三次）——不能单凭 hc 的 auth 状态判掉登录。
- 额度：`agy -p "/usage" --output-format json` 秒回：`command.data.groups[].buckets[]{id:"gemini-weekly"|"3p-weekly"|"3p-5h", window:"weekly"|"5h", remaining_fraction, reset_time}`；Gemini 一组，Claude 与 GPT-OSS 一组；没用过的桶 `reset_time` 是 1970。额度用完的说法：`Your AI credits balance is too low to continue.`、`Quota exhausted`、`Out of credits`；`-p` 下错误打一行 `AGY_ERROR: {...}` 到 stderr、退出码 3。
- `agy models`：每行 `<id>\t<名字>`，id 自带档位（`gemini-4-hydrogen-{low,medium,high,xhigh}`、`gemini-3.8-flash-{low,medium,high}`、`claude-sonnet-4-6`、`claude-opus-4-6-thinking`、`gpt-oss-120b-medium`）。
- 用量：记录文件 PLANNER_RESPONSE 行带 token；`-p` 的 stream-json 每步带 `usage{input_tokens,output_tokens,thinking_tokens,cache_read_tokens}`。

## 调用方怎么用

```ts
// session.ts 起会话：原来 if (kind==='codex') startCodex else startClaude
const profile = profileOf(session.kind);                 // 'claude' | 'codex' | 'agy'
await profile.prepare?.({ heyaHome, home });             // agy：确保 hooks.json 有 heya 组、shim 在；校验不过就抛，不起会话
const argv = profile.startArgv({ cwd, model, effort, resumeId, firstPrompt });
await herdr.startAgent({ name, cwd, env: { ...workspaceEnv, ...profile.hookEnv({ gen, ttlSec, rowId }) }, argv });
if (profile.sessionStartOnFirstPrompt && !firstPrompt) markActive(session);   // codex、agy 一样
```

```ts
// ~/.gemini/config/heya-hook.sh agy PreToolUse  →  exec "$HEYA_HOOK_BIN" agy PreToolUse
const raw = await readInput();
const { events, nextState } = translate(raw, readTurnState(raw.conversationId), Date.now());
// PreToolUse → { event:'PreToolUse', session_id, tool_name:'Bash', tool_input:{ command:'npm test' }, … }
const decision = await guardTool(events[0]);             // 现有逻辑原样
process.stdout.write(agyPreToolOutput(decision));        // {"decision":"allow"} / {"decision":"deny","reason":"…"}
```

```ts
// 引导页 / heya-doctor
const st = await detectAgy();   // { installed, version, signedIn: 'yes'|'no'|'unknown', quota? }
```

## 类型和签名

```ts
// src/agent/runners/types.ts
export type RunnerKind = 'claude' | 'codex' | 'agy';           // native-api 不起终端，不在这里
export type StartInput = { cwd: string; model?: string; effort?: Effort; resumeId?: string; firstPrompt?: string; apiConfig?: unknown };
export type TurnOutcome =
  | { kind: 'done'; text: string; promptId: string }
  | { kind: 'aborted'; promptId: string }
  | { kind: 'failed'; promptId: string; detail: string; fault: Fault | null }
  | { kind: 'unknown' };
export type ScreenState =
  | { kind: 'none' } | { kind: 'popup'; keys: string[] }
  | { kind: 'login' } | { kind: 'quota'; resetAt?: number }
  | { kind: 'notice'; text: string };                          // 「Sign-in update needed」：只提示，不当掉登录

export interface RunnerProfile {
  kind: RunnerKind;
  bin: string;
  sessionStartOnFirstPrompt: boolean;
  maker(model: string): Maker | null;                          // agy：gemini→google、claude→anthropic、gpt-oss→openai
  prepare?(ctx: { heyaHome: string; home: string }): Promise<void>;
  startArgv(i: StartInput): string[];
  hookEnv(i: { gen: number; ttlSec: number; rowId: number }): Record<string, string>;
  outcome(transcriptPath: string, promptId: string): TurnOutcome;
  contextTokens(transcriptPath: string): number | null;
  actualModel(transcriptPath: string): { model: string; effort?: string } | null;
  classifyScreen(screen: string): ScreenState;
  listModels(): Promise<ModelDef[]>;
}
export function profileOf(kind: string): RunnerProfile;          // 未知 kind 抛错
```

```ts
// src/agent/runners/agy.ts
export const agy: RunnerProfile;
export function agyStartArgv(i: StartInput): string[];
// ['agy', '--dangerously-skip-permissions', '--settings', JSON.stringify({ trustedWorkspaces: [cwd] }),
//  ...model ? ['--model', m] : [], ...effort ? ['--effort', e] : [], ...resumeId ? ['--conversation', id] : [],
//  ...firstPrompt ? ['-i', firstPrompt] : []]
// 不变量：resumeId 是 UUID；model 不以 '-' 开头；首句超 256 KiB 或含 NUL 不带，起来后打字。
// posix agentLaunch 的 `-- <首句>` 对 agy 不加。

// src/agent/runners/agy-hooks.ts —— 全局 hooks.json 的唯一写入方
export const HOOK_GROUP = 'heya';
export function agyHooksPath(home: string): string;              // ~/.gemini/config/hooks.json
export function shimPath(home: string): string;                  // ~/.gemini/config/heya-hook.sh
export function desiredGroup(shim: string, ttlSec: number): object;
//   SessionStart/PreInvocation/Stop 30 秒；PreToolUse(matcher "*") ttlSec+60；PostToolUse 先不挂（第二步「忙时插话」再加）
export function ensureHeyaHooks(home: string): 'unchanged' | 'written';
//   锁 hooks.json.heya.lock（O_EXCL，10 秒算陈旧）→ 读 → 解析失败：不写，抛 HooksUnreadable（引导和 doctor 报「hooks.json 坏了」）
//   → 只替换 heya 键，其余组原样 → 内容相同不写 → 临时文件 + rename；第一次写前备份 hooks.json.heya-bak（只一次）
//   → 写后再读一次，别的组被同时改动就重来一次（herdr、Orca 写文件不加锁）
//   shim 内容固定：没有 HEYA_HOOK_BIN 就输出 {} 退出（老板、朋友自己开的 agy 零开销）；有就 exec "$HEYA_HOOK_BIN" agy "$1"
export function verifyHeyaHooks(home: string, heyaHookBin: string): string[];   // 问题清单，空 = 可以起
export function removeHeyaHooks(home: string): void;             // 卸载或不再用 agy

// src/agent/runners/agy-dialect.ts —— agy 负载 → heya 内部事件
export type AgyRaw = {
  hookEventName: string; conversationId: string; transcriptPath?: string; cwd?: string; modelName?: string;
  lastUserInput?: string; invocationNum?: number; initialNumSteps?: number;
  toolCall?: { name: string; args: Record<string, unknown>; id?: string }; stepIdx?: number;
  terminationReason?: string; error?: string; fullyIdle?: boolean;
};
export type AgyTurnState = { conversationId: string; promptId: string; startedAt: number };
// 存 <HEYA_HOME>/agent/agy-turn/<conversationId>.json（钩子进程写，临时文件 + rename）
export function translate(raw: AgyRaw, st: AgyTurnState | null, now: number): { events: InternalHookEvent[]; nextState: AgyTurnState | null };
//   SessionStart          → SessionStart{source:'startup'}；输出 injectSteps systemMessage = 人设（读 <HEYA_HOME>/agent/persona-<row>.md）
//   PreInvocation n==0    → UserPromptSubmit{prompt:lastUserInput, prompt_id:`${conversationId}:${initialNumSteps}`}，记状态
//   PreInvocation n>0、PostInvocation、PostToolUse → 不产生事件
//   Stop NO_TOOL_CALL     → Stop{prompt_id, last_assistant_message: 记录文件里 step_index ≥ initialNumSteps 的最后一个 PLANNER_RESPONSE}
//   Stop ERROR / MAX_*    → StopFailure{error, prompt_id}（ingest 已有的失败路径，故障由 agyFault 认）
//   Stop USER_CANCELED    → 打断（复用现有打断收尾）
//   PreToolUse            → PreToolUse{tool_name, tool_input}，按 AGY_TOOL_MAP
export const AGY_TOOL_MAP: Record<string, (a: Record<string, unknown>) => { tool_name: string; tool_input: Record<string, unknown> }>;
//   以钩子里的步骤类型名为键，每项实测登记后才进表：
//   run_command → Bash{command:CommandLine}；write_file → Write{file_path:Path}（已实测）
//   read_file → Read{file_path:Path}；edit_file → Edit{file_path:Path, old_string:Target, new_string:Replacement}（已实测）
//   search_web → WebSearch{query}；其余（send_command_input、browser_*、send_message、schedule…）实测后登记
//   没登记的 → { tool_name:'agy:'+name, tool_input:args }；守卫新加一条「未登记的 agy 工具」：
//   只读白名单（实测登记过的读类）以外一律出审批卡，不静默放行
//   ask_question / ask_permission → deny，理由「用文字写清问题和选项后结束这一轮」（同 Codex 人设约定）
export function agyPreToolOutput(d: GuardDecision): string;      // 钩子内部超时、异常 → deny
export function agySessionStartOutput(persona: string): string;  // {"injectSteps":[{"systemMessage":{"systemMessage":…}}]}

// src/agent/runners/agy-transcript.ts
export function agyOutcome(path: string, promptId: string): TurnOutcome;
//   从 step_index ≥ initialNumSteps 往后：最后一个 PLANNER_RESPONSE 之后没有未完成的工具步 → done；
//   hc 已 idle 而记录没收尾 → aborted（Esc 打断没有 Stop，靠这条补收，同 Codex 的 turn_aborted 路径）
export function agyContextTokens(path: string): number | null;    // 最后一个 PLANNER_RESPONSE 的 input_tokens + cache_read_tokens
export function agyUsage(path: string): TokenUsage;               // 给 usage.ts

// src/agent/runners/agy-fault.ts
export function agyFault(text: string): Fault | null;
//   Authentication required / Authentication expired → login（单独的 log back in 不算：Sign-in update needed 的提示也可能这么写）
//   credits balance is too low / Quota exhausted / Out of credits → quota（恢复时间查 agy_quota）；RESOURCE_EXHAUSTED 也可能只是限流，按普通失败处理
//   Sign-in update needed → null
// provider-fault.ts 的 FaultSource 加 'agy'

// src/agent/runners/agy-quota.ts
export type AgyBucket = { id: string; group: string; window: 'weekly' | '5h'; remaining: number; resetAt: number | null };
export function readAgyQuota(exec: Exec): Promise<AgyBucket[] | 'signed-out' | 'error'>;
//   `agy -p /usage --output-format json`，BROWSER=/usr/bin/true、PATH 前置一个什么都不做的 open，15 秒超时
//   stderr 含 Authentication required → 'signed-out'；reset_time 为 1970 → null
export function refreshAgyQuota(store: Store, account: string): Promise<void>;   // 单飞；写 agy_quota
export function bucketsFor(model: string): string[];              // gemini-* → gemini-weekly；claude-*/gpt-oss-* → 3p-weekly、3p-5h
```

其余签名改动：`src/agents/types.ts` `AgentDef.runner` 加 `'agy'`；`catalog.ts` 白名单和 `validPick`（main、任务主导可以）；`src/models/identity.ts` 的 runner→maker 改成 (runner, model)→maker，agy 委托 `profile.maker`；`src/setup/local-cli.ts` `LocalCli.kind` 加 `'agy'`；`src/seats/models.ts` 加 `agyModels()`（模型 id 自带档位，ModelDef 不给 efforts）；`src/agent/herdr.ts` 加通用 `startAgent({name,cwd,env,argv})`（startClaude/startCodex 保留）。

## 模块划分

- 新 `src/agent/runners/`：types、index（`profileOf`）、claude.ts / codex.ts（薄包装，调现有函数）、agy.ts、agy-hooks.ts、agy-dialect.ts、agy-transcript.ts、agy-fault.ts、agy-quota.ts。后来的人照 agy.ts 抄就有完整模板；claude/codex 的 `=== 'codex'` 分支改到哪迁到哪。
- 改：`hc.ts`、`herdr.ts`（startAgent）、`remote-session.ts`（透传）；`session.ts`（起进程分支、active 判定、续会话条件、弹窗识别问 profile；人设文件照写 AGENTS.md 兜底）；`hook-cli.ts`（`argv[2]==='agy'` 先 translate，gen/ttl 从环境变量取，输出走 agy 方言）；`ingest.ts`（agy 的打断）；`transcript.ts`、`usage.ts`、`session-model.ts`、`rotation.ts`（按 kind 委托）；`provider-fault.ts`；`daemon/index.ts` taskKinds；`setup/*`、`cli-watch.ts`、`heya-doctor.ts`；Mac `internal/firstrun/guide.go`、`commands.go`、`ui_onboarding.go`、`ui_agents_connect.go`（同一提交更新功能地图）。
- 不动：`guard.ts` 现有规则、`approval-card.ts`、`delivery.ts`（记号仍在 prompt 里）。`send-batch.ts` 闲时补回车第二步再加 agy 输入框识别（行首 `>`）。

## 存储

- `agent_sessions.kind` 新值 `agy`；`sessionId` = conversationId；`transcriptPath` 取钩子给的路径。不加列。
- 新表 `agy_quota(account TEXT, bucket TEXT, window TEXT, remaining REAL, reset_at INTEGER, fetched_at INTEGER, PRIMARY KEY(account, bucket))`，覆盖写。读的时机：agy 会话一轮出额度故障后立刻读；App 打开 Agent 页时最多 10 分钟一次。同时刷新只会覆盖成较新的一份。
- 轮次状态文件 `<HEYA_HOME>/agent/agy-turn/<conversationId>.json`：丢了 Stop 退化成「无 ID 的 Stop」，走现有看守的 uncertain 逻辑；30 天未动的清理。
- 全局 `~/.gemini/config/hooks.json` 只写 `heya` 组，`~/.gemini/config/heya-hook.sh` 是 shim。

## 配置和部署

```jsonc
"agents": { "agy": { "label": "Antigravity", "runner": "agy",
  "accounts": { "google": { "label": "Google 账号", "cost": "subscription", "private": false,
    "models": [ { "id": "gemini-4-hydrogen-high", "label": "Gemini 4 Hydrogen (High)", "maker": "google" },
                { "id": "gemini-3.8-flash-medium", "label": "Gemini 3.8 Flash (Medium)", "maker": "google" },
                { "id": "claude-opus-4-6-thinking", "label": "Claude Opus 4.6", "maker": "anthropic" } ] } } } }
```

- 跨厂商把关按模型算 maker：agy 跑 Claude 模型时算 anthropic，和 Claude Code 同家。
- 两台 Mac：daemon 启动和每次起 agy 会话前 `ensureHeyaHooks`；agy 不在 PATH 就跳过。跨机任务远端同样 prepare。
- 朋友版：引导多一项「Antigravity」：从 `https://antigravity.google/cli/install.sh` 下载官方脚本并用 Bash 安装。需要登录或完成首次设置时，在 Heya 的缓存目录打开 Terminal 跑 `agy`，由本人完成 Google 登录及首次设置。Heya 静默探测 `/usage`，确认已登录并读到本机的 `post_onboarding.completed_steps` 标记后继续。
- 老板 aiw 里的 antigravity 派单座位不动。

## 设计理由

- 不走 ACP、不走 `-p` stream-json：所有主会话都在 hc 终端里，老板能 attach 看、Esc 打断、hc 有状态识别；换协议等于再造会话、送达、打断、审批一套，和 native-api 一样大。交互 TUI + 钩子已实测全链路可用。ACP 留给以后「朋友版无终端」。
- 钩子翻译成 Claude 方言：守卫、审批卡、送达只认一种形状，安全底线只在一处；没登记的工具名带 `agy:` 前缀落到「未登记工具」规则，不会被当成 Bash 漏掉，也不静默放行写操作。
- 全局 hooks.json 而不是工作区 `.agents/hooks.json`：工作区文件会出现在 git status、每个 worktree 都要写、同目录两个会话互相覆盖；全局一次写好，没有 `HEYA_HOOK_BIN` 时 shim 直接回 `{}`（同 herdr 做法）。
- 同时写：只有 Heya 写 heya 组，锁 + rename + 写后复核；两个 daemon（不会同时有）或 daemon 与 doctor 同时写，第二个发现内容一致就不写。
- 崩溃：`ensureHeyaHooks` 幂等；会话行有 sessionId 就 `--conversation` 续；正在等审批时 daemon 崩了，钩子超时回 deny，模型看到理由，重启后不重放。
- 人设走 SessionStart 的 `injectSteps.systemMessage`：留在会话里、续会话不丢、不混进老板的原话；agy 读不读工作区 AGENTS.md/GEMINI.md 待核实，照写作兜底。
- 已知风险（开发第一步实测）：PreToolUse 超过 300 秒的等待是否被尊重（不行就把审批期限压到实测上限内）；agy 自带的 PolicyGuardian 可能另行拦命令；编辑、读类步骤类型名要逐个登记。


## 后台实现记录

- `prepare` 接受可选 `heyaHookBin` 与 `ttlSec`。发行包的程序位置与 HEYA_HOME 分开，PreToolUse 配置须覆盖 daemon 的审批期限。启动环境另传 `HEYA_HOOK_FLAGS`，沿用锁定、托管和分流守卫。
- 续接没有 SessionStart，首条 PreInvocation 的内部 UserPromptSubmit 也确认本次启动。USER_CANCELED 沿用 ingest 的打断结算，ERROR 和 MAX_* 沿用 StopFailure。
- 未登记工具的 App 卡片详情亦需原始工具名，复用现有脱敏和参数摘要。
- 现有 SSH 托管的 Python shim 只转发旧事件，远端钩子安装、转录镜像和审批回传尚待接线。托管启动拒绝 agy。本机以及另一台独立运行 heya daemon 的机器共用本地启动路径。
- 官方安装方式未核实。doctor 用普通交互启动验证 CLI，保留原生权限模式。
