# 免费来源：没有模型的新人先用小浣熊

：朋友版新人没有模型时，引导装商汤小浣熊桌面端、用自己的账号登录，Heya 自动接上它的免费模型，Claude Code 照常读写文件干活。WorkBuddy 这次不做：它的登录只在它 App 进程内存里，取出来就是老板禁止的做法；`FREE_SOURCES` 留着位置，以后它有能从文件读到的官方凭据再加一行。

## 验收

1. 选 AI 页有「没有模型？先用免费的」，带去下载、打开小浣熊。
2. 朋友在小浣熊里登录后 Heya 自己接上，不复制密钥。
3. 接上后跑通一条真实的文件任务（Claude Code 读文件、追加一行、新建文件写行数，Heya 核对文件内容），不是只问一句话。
4. 登录失效、限流、模型下架都说清原因和怎么办；任何一层都不自动换到收费模型。

## 怎么比出来的（design-twice）

- A（Claude）：Claude Code 的 apiKeyHelper 直接读小浣熊 token，daemon 里一个无状态转换口原样转发 Authorization；引导里用 token 直接打一次带工具的请求当「试一下」。
- B（codex，GPT）：新账号种类 `desktop-model`；daemon 里单独的 127.0.0.1 监听、每个请求现读 token、本机访问另用一把随机钥匙；免费模型准入表；验证走正常任务链路加专用守卫、记进 heya.db。
- 评分（只给自己）：①token 落几处、会不会成开放代理 ②老板这台零影响 ③出错说人话、不换收费 ④新增面小（进程、端口、表、接口）⑤验证是真任务 ⑥加一家只改一处。B 在①③⑤胜，A 在④胜，②⑥平。选 B 做底子。
- 从 A 补的：不新增账号种类——它对 Claude Code 就是一个中转站，`kind: api` 加一个 `free` 字段，现有 api 账号的全部路径（会话 settings、探针、AI 页、座位）照用，只在计费（`cost: free`）和桥启停两处认它；验证不做新接口和数据库记录，改成引导里跑一次 `heya free probe`（真 Claude Code、只给 Read/Edit/Write、在练习目录里干活，Heya 核对文件）。
- 否掉的：B 的新账号种类（十几处按种类分支都要改）、经任务系统的验证任务和 `SourceSetupRecord`；A 的「token 进 Claude Code」（Claude Code 跑任意命令，token 不该在它手里）。

## 1. 用法

朋友：选 AI →「没有模型？先用免费的 · 小浣熊」→ 没装就「去下载小浣熊」，装了没登就「打开小浣熊」，每 2 秒看一次登录文件 → 读到就装 Claude Code、`heya init --agent claude --free xhz`、启动 → 「试一下」跑 `heya free probe` → 过了才算配好。

config.json（`heya init --free xhz` 写，老板这台没有）：

```jsonc
"accounts": { "main": { "kind": "api", "agent": "claude", "label": "小浣熊 · 免费", "free": "xhz",
  "baseUrl": "http://127.0.0.1:8797/free/xhz", "apiKeyCommand": ["/bin/cat", "<HEYA_HOME>/free/bridge-key"],
  "smallModel": "sn-deepseek-v4-1-flash-1017" } },
// 带 free 的账号校验时必须指向本机桥、钥匙命令只能是 /bin/cat <…>/free/bridge-key；自动排座位时仍记 cost: paid（free+private 在配置里意味着本机模型）。
"agent": { "kind": "claude", "account": "main", "model": "sn-deepseek-v4-1-flash-1017" }
```

出错时任务里看到（Claude Code 的 API Error 正文）：「小浣熊的登录失效了：打开小浣熊重新登录，再回来让任务接着做。没有换用别的模型。」限流：「小浣熊的免费额度暂时被限了（一般半小时左右恢复）……」

## 2. 类型和模块

```ts
// src/free/sources.ts —— 唯一知道小浣熊路径、地址、模型的地方。
export type FreeSourceId = 'xhz';
export type FreeSource = { id: FreeSourceId; label: string; upstream: string;   // https 固定，测试经依赖注入换
  models: readonly string[];          // 准入的免费模型；请求里的别的模型一律 400，不替换
  authFile(home: string): string;     // 只读这一个固定路径
  download: string; appBundle: string };
export const FREE_SOURCES: Readonly<Record<FreeSourceId, FreeSource>>;
export type TokenRead = { ok: true; token: string } | { ok: false; why: 'missing' | 'unreadable' };
export function readToken(source: FreeSource, home: string): TokenRead;   // 每次现读；普通文件、≤64 KiB、非链接；半份 JSON 重读一次

// src/free/translate.ts —— 纯函数。不认识的块（图片以外的服务端工具等）抛 Unsupported → 400，不悄悄丢。
export function toOpenAI(req: AnthropicRequest, model: string): OpenAIChatRequest;
export function fromOpenAI(res: OpenAIChatResponse, model: string): AnthropicMessage;
export class StreamTranslator { push(chunk: OpenAIChunk): AnthropicEvent[]; end(): AnthropicEvent[]; }
// 文本 / reasoning_content(→thinking) / tool_calls[index] 各开各的块；参数用 input_json_delta；
// 上游断流没收到 finish_reason → 以 error 事件收尾，不装成功。
export function upstreamError(status: number, body: string, source: FreeSource): { status: number; type: string; message: string };

// src/free/bridge.ts —— daemon 里单独的 127.0.0.1 监听（不挂 App 的 8790，那个会经中转对外）。
export function startFreeBridge(o: { port: number; home: string; heyaHome: string; sources: FreeSourceId[]; fetch?: typeof fetch; log(l: string): void }):
  Promise<{ close(): Promise<void>; active(): number }>;
// 路由 POST /free/<id>/v1/messages、/v1/messages/count_tokens（估算）；要本机钥匙（x-api-key 或 Bearer，常量时间比）；
// 带 Origin 的请求拒绝（浏览器）；每个来源同一时间只放一个上游请求，其余排队；已开始流式的不重试。
export function bridgeKey(heyaHome: string): string;   // <HEYA_HOME>/free/bridge-key，0600，daemon 首次起时建，之后不换

// src/free/probe.ts —— `heya free probe`（实现时没做 status：Heya 引导自己看登录文件，用不上）。通过后写 <HEYA_HOME>/free/probe-ok，Heya 的 Needed 没看到它就接着引导。probe：练习目录 <HEYA_HOME>/free/probe-<时间>/，随机内容的 input.txt，
// 跑 claude -p（会话同一份 settings，--allowedTools Read,Edit,Write，--permission-mode acceptEdits），
// 核对追加行和行数，输出一行 JSON {ok, why?}。
```

Go（apps/desktop/internal/firstrun/free.go）：`FreeProbe(home) FreeSnapshot`（装没装：/Applications/商汤小浣熊.app；登没登：登录文件有没有 access_token，只看有没有，不读给别处）、`Guide.ChooseFree(ctx)`、试一下调 `heya free probe`。界面 `ui_onboarding_free.go`。

## 3. 存储

token 只在小浣熊自己的登录文件里，daemon 每个请求现读、只在这个请求的内存里用；不进 config、库、settings、环境、命令行、日志。本机钥匙 `<HEYA_HOME>/free/bridge-key` 不是 token，泄露了也只能在这台 Mac 上借道。

## 4. 部署

桥端口 = app 端口 + 7（默认 8797），被占就在 daemon 日志和 `heya free status` 里说，不换端口。只在 accounts 里有 `free` 账号时起，老板这台不起。不加 LaunchAgent。

## 5. 理由补充

- 同时写：没有共享可写状态；钥匙文件用 O_EXCL 建，两个 daemon 本来就被单实例锁挡住。
- 崩溃：daemon 被 launchd 拉起，桥跟着起；在途请求断开，Claude Code 自己重试；桥不重放。
- 吊销/退出：文件没了 →「还没登录」；token 被吊销 → 上游 401 →「登录失效」。都回 400：Claude Code 对 401/429 会重试几分钟，有取钥匙命令时连 403 也会无限重取（实测）。朋友重登后下一个请求就用新 token，不用重启。
- 429：小浣熊按账号按模型限，实测一次约半小时；不换模型、不换来源，只说清楚。
- 测试：translate 表驱动（含流式任意切分、多工具并行、断流）；bridge 用假上游（node:http）测钥匙、Origin、排队、错误映射；Go 用 httptest 和假文件测探测和引导页；真 Claude Code + 一个账号的端到端手动跑一次。
