# Heya 接口（第 1 期）

服务端（`src/channels/app/`）和 iOS App（`apps/ios/`）都按这份合同实现。决策依据见 `docs/design.md`「自研 App 前端」。第 2、3 期会加接口和事件类型，已有的字段不改含义。

## 总则

- 地址：配对串里的 `url`，不带结尾的 `/`。第 1 期在本机验收，是 `http://127.0.0.1:<端口>`；第 2 期上线后换成 Cloudflare 上的 `https://<主机名>`。daemon 的 TCP 主口监听 `127.0.0.1`，另监听本机和中转各自的 Unix 套接字。
- 「只限本机」要求服务端标记为 `local`。`$HEYA_HOME/run/app-local.sock` 固定为 `local`，`$HEYA_HOME/run/app-relay.sock` 固定为 `relay`。TCP 主口平时视为 `proxy`，过渡期内只有回环且没有 `x-forwarded-for`、`forwarded`、`x-real-ip`、`cf-connecting-ip`、`cf-ray` 才算本机。代理头空值也算。Windows 保留路 5 的 TCP 判法。
- 除 SSE 外，请求和响应都是 UTF-8 JSON，`Content-Type: application/json`。
- 每个请求都要签名，SSE 的 GET 也一样（见「签名」）。
- 出错时返回 HTTP 状态码，响应体为 `{"error":"<代码>"}`：

| 状态 | 代码 | 含义 |
|---|---|---|
| 400 | `invalid` | 请求体或参数不合规定 |
| 401 | `unauthorized` | 签名缺失或不对、时间超出窗口、nonce 重放、设备不存在 |
| 403 | `pending` | 设备已配对，但老板还没在终端确认（只有 `GET /api/me` 允许） |
| 403 | `revoked` | 设备已吊销，或者配对时老板没确认 |
| 403 | `account-removed` / `account-offline` / `account-unjoined` | 朋友版引擎锁着（这台 Mac 被移出 Heya 账号、三天没连上服务器，或从没接入账号）：除 `GET /api/me`（200，带 `locked`）外都这样回；锁着时已吊销的设备也回这个而不是 `revoked`，App 进停用页（重新登录），不要重新配对 |
| 404 | `not-found` | 路径不存在 |
| 410 | `pairing-invalid` | 配对码不存在、用过或过期（三种情况不区分） |
| 413 | `too-large` | 请求体超过上限 |
| 429 | `rate-limited` | 配对失败太多次，过一会儿再试 |
| 503 | `starting` | daemon 刚启动（见「签名」），或 Windows 候选版启动后仍等 Host 提交，带 `Retry-After` 秒数 |
| 503 | `busy` | nonce 缓存满、连接数满，或者消息没来得及受理；可以用同一个 `clientId` 重试 |

## 今天总览（多台电脑）

`GET /app/today`，无查询参数和请求体，签名与设备权限沿用本文总则。返回本机和已配对 peer 电脑的合并汇总；首屏只等本机读源，远端沿用签名会话在后台刷新。正常空实例返回 200、只有 Heya 圈，全部为 0；读不全仍返回 200，但 `complete=false` 且 `issues` 说明固定错误类别，不返回文件路径、会话 UUID、命令、正文或审批预览。

```jsonc
{
  "updatedAt": 0, "from": 0, "to": 0,
  "rings": [{ "key": "heya", "name": "Heya", "cells": [/*96 个毫秒*/],
              "wait": [/*96 个毫秒*/], "tasks": [/*96 个请求方任务号数组*/], "otherTasks": [/*96 个其他电脑任务数*/] }],
  "levels": [], "busiest": null,
  "heya": { "workMs": 0, "waitAgentMs": 0, "waitApprovalMs": 0, "tasks": [], "otherTasks": 0, "main": false },
  "agents": [],
  "agentCount": 0, "familyNames": [],
  "results": { "done": 0, "partial": 0, "notStarted": 0, "unknown": 0, "running": 0,
               "reasons": { "quota": 0, "network": 0, "other": 0 } },
  "complete": true, "issues": [],
  "machines": [{ "name": "本机名", "ok": true, "asOf": 0 }]
}
```

- 时间戳与时长均为毫秒。窗口为服务端本地 0 点至 now，96 格按本地 0 点到次日 0 点的真实毫秒均分；不处理夏令时墙钟格。区间先裁窗口再分格。服务端按实例缓存 30 秒，在途计算共用一个 Promise，跨午夜失效；前端每分钟按需拉取即可，不启动后台轮询。
- Heya `cells` 只含自己干 H，`wait` 仅 Heya 有，表示等批准 P；`waitAgentMs` 是 W。每个会话的轮先取并集后拆 H/W/P，三者之和为主导轮用时。审批截止 min(decidedAt ?? expiresAt, expiresAt, now)。`tasks` 是对应格 H/P 或 Agent 用时涉及的任务号，Heya 总 tasks 是有轮交集的请求方任务；其他电脑的任务只计 heya.otherTasks，各格另有 otherTasks 计数。标题任务数为去重 tasks.length + 各台 otherTasks 之和；其他电脑任务不会置 main=true，主聊天用 main=true。
- Agent 圈和 `agents` 按总用时降序，同值按名称排序；每项为 `{key,name,ms,runs,running}`。`running` 是窗口相交的活单数，供合并后决定短时家是否保留；`runs` 是本日开始的尝试数（含零秒失败），跨午夜带入的单只有时长。合并之后全天不足 60 秒且无活单的家归其他，至多六家加其他；未知/已删座位也归其他，家名不按模型猜。Agent 并行时长分别相加，一格可以大于 15 分钟。
- `familyNames` 是接过活、且认得出家名的家名（按 key 去重，不含「其他」）；`agentCount` 是其条数。机器内的 `MachineDay.familyNames` 先算好，`mergeDays` 取各台并集后重算 `agentCount`。它统计的是并进「其他」之前、六家上限之前的家数，不随 `agents`/`rings` 的合并与截断变化；认不出的座位算 0，不计入。Mac「交出去的活」卡的小字用它显示「N 个 Agent 接过活」。
- `declared=success/failure` 分别计 done/partial；其余 `kind!=ok` 计 notStarted，quota/ratelimit→quota、transient→network、其余→other；kind=ok 且没声明计 unknown，活单计 running。locked/skipped_breaker 不算尝试。前三类画结果条，unknown/running 另写小字；五类之和等于总 runs。
- `levels` 是最终所有圈的非零 cells 的线性插值 Q1/Q2/Q3；空时 `[]`，图例隐藏。0 为灰，其余按 `<=Q1`、`<=Q2`、`<=Q3`、更大分四档。`busiest={cell,ms}` 为各圈 cells 相加最大的格，同值取早；全零为 null。
- `issues` 可能有 `file-unreadable`、`source-unreadable`、`database-unreadable`、`inflight-unreadable`、`file-short-read`、`invalid-record`、`partial-record`、`invalid-ledger`、`invalid-inflight`、`invalid-approval`、`ambiguous-session`、`ambiguous-inflight`、`unattributed-ledger`、`missing-transcript`、`transcript-missing`、`unfinished-turn`、`unsupported-session`、`source-limit`、`file-limit`、`cache-limit`、`invalid-task`（丢弃个别非法号，保留电脑在线和时长）。`machines` 每台含 `{name,ok,asOf,why?}`：远端成功读取时 `ok=true`，失败为 false，`why=offline|unsupported|clock|pending`；本地读源不完整仍由 `complete/issues` 报告。`asOf` 是已换回发起方时钟的采样截止点，无当日缓存为 0；失败保留当日数据及截止点，不延长运行时长，跨日缓存不再参与合并；旧轮仍在途时在线且无缓存的电脑先 pending，旧轮结束立即拉当前日。首次无当日缓存或失败记录且本轮拉取中（含等待并发名额）时为 `pending`，`ok=false`、`asOf=0`；pending 不单独导致 `complete=false`，真实失败后重试仍保留原失败状态。Mac 显示「正在取另一台电脑的数据…」，每次打开页面收到 pending 或请求失败后每隔 3.5 秒补拉，共用最多 3 次，成功且无 pending 后次数清零；只有到点发出才计数，激活窗口保留未到期补拉，离开取消，之后沿用每分钟刷新。除 pending 外任一台缺失或读源不完整时整体 `complete=false`。`unfinished-turn`（按最后记录截断）和 `transcript-missing`（本日读取器从未读到的对话记录文件 ENOENT）仅作诊断，仍在 issues 中但不单独导致 `complete=false`；本日读过后消失、权限等其他读失败仍为 `file-unreadable`，账本文件不受此豁免影响，`missing-transcript`（有轮记录但未登记路径）仍报不完整；合并时仍兼容旧对端仅因 unfinished-turn 上报的 complete=false；transcript-missing 是新诊断名，旧对端遇到缺记录仍报 file-unreadable/complete=false，要对端升级后才适用上述诊断豁免；空 issues 的 false 或其他错误仍判不完整。

内部 `MachineDay` 为 `{schema:1,machine,clockAt,from,to,complete,issues,rings,heya,agents,results,agentCount,familyNames}`，保留未并入其他的各家；`mergeDays` 才统一排行、其他、档位、最忙。电脑端开放 `GET /api/computer/today?from=<毫秒>&to=<毫秒>`：使用原 peer 签名（查询串也入签名），不使用 App 设备签名。只回本实例，本机 enabled=false 或请求设备 mode 非 peer 则 403 `computer-disabled`。托管任务按已验签请求者的 `computer_hosted.origin` 且 epoch≥0 映射到 `originTask`，退役副本取 `computer_retired` 的真实归属；缺失退役记录只保留时长，其他电脑自有和第三台托管按原归属去重后只计 otherTasks，不发其本地号，不传正文/路径、不询问其他电脑。只接受 from/to 各一个非负整数、to≥from、to−from≤27 小时且 from≥now−27 小时，非法窗口 400 `today-window`，to 晚于回答方 now 时钳到 now；首次探测若 from 比回答方 now 晚不超过 5 分钟，先返回空格和实际 clockAt 供校正重问，超过则拒绝。96 格以传入 from 为起点，通常取 24 小时；钳到 now 后的有效跨度超过 24 小时时按有效跨度分格。App 与 peer 各用一个有界增量读取器，peer 改窗口不清本机游标。clockAt 是回答时刻，与统计窗口 to 区分。

跨机刷新按需、间隔至少 30 秒，在途共用，最多并行两台；每台建会话和最多两次请求共用 3 秒总期限。先量 clockAt 与请求中点的偏差；已有 offset（含 0）时先检查回差，测量值与 offset 相差不超过 1 秒就沿用、不重问，保持请求原点稳定以复用增量读源；否则绝对偏差小于 2 秒记 offset=0、不重问，达到 2 秒按 Math.round(measured) 保留到毫秒后平移 from/to、重问一次；只有需校正时 RTT 超过 2 秒才标 clock，绝对偏差超过 5 分钟或本机时钟倒退仍标 clock，保留旧缓存。返回后按最近一格平移回发起方，familyNames 取并集。404 为 unsupported，签名的 `401 computer-clock` 也为 clock；其他失败为 offline。已禁用/删除的设备不再参与。

限制：peer 验签现有时间窗仅 60 秒（`src/computers/peer.ts`），真实 5 分钟时差无法通过验签；汇总校时测试与该认证门槛分别覆盖。本步骤不放宽签名。页面维持每 60 秒拉取，后台回包不主动推送事件，下一次拉取可用新数据。

## 签名

每台设备一把 P-256 私钥。真机放 Secure Enclave，不可导出。模拟器没有 Secure Enclave，用软件密钥，存进钥匙串。

请求头：

- `X-Heya-Device`：设备 ID（配对时返回）。只有 `POST /api/pair` 不带。
- `X-Heya-Timestamp`：毫秒时间戳，十进制整数。
- `X-Heya-Nonce`：16–64 个 `[A-Za-z0-9_-]` 字符，随机，至少 128 位。
- `X-Heya-Signature`：对下面签名串做 ECDSA P-256 / SHA-256 签名，DER 编码，再标准 base64。iOS 用 CryptoKit 的 `signature(for:)` 得到的 `derRepresentation`；Node 端 `crypto.verify('sha256', …)` 默认就认 DER。

签名串是 UTF-8 文本，各行用 `\n` 分隔，最后一行后面没有换行：

```
heya-app-v1
<大写方法，如 GET>
<请求路径，带查询串，和请求行里的完全一样，如 /api/history?before=120&limit=50>
<X-Heya-Timestamp 原值>
<X-Heya-Nonce 原值>
<请求体原始字节的 SHA-256，小写十六进制；没有请求体就是空串的 SHA-256>
```

服务端检查顺序如下，第一条不通过就停：

1. 头齐全、格式对。
2. 时间戳和服务端时间相差不超过 60 秒。
3. 启动保护：服务端时间已经到了「daemon 这次启动的时刻 + 60 秒」，而且时间戳晚于这个时刻；有一样不满足就返回 503 `starting`，`Retry-After` 取两样里要等得更久的那个。前一样保证重启后 60 秒内全部拒绝，客户端的钟再快也一样；后一样保证重启前签的请求永远不能重放。上次是正常退出、留下了收过的 nonce（`$HEYA_HOME/app-nonces.json`，启动时读回并删除）时不做这一步：重启前的请求按 nonce 已用过回 401。
4. 设备存在，然后用设备公钥验签。`/api/pair` 例外，它用请求体里的公钥验签。
5. 验签通过后才查、才记 nonce：同一把公钥的 nonce 在时间窗内用过就是 401（按公钥指纹计，不按设备 ID，因为设备 ID 不在签名串里）。每把公钥最多记 512 个，全局最多 2048 个，满了返回 503 `busy`。配对请求也按请求体里公钥的指纹计数；服务端先看配对限速，再验签。
6. 设备状态：`pending` 只能访问 `GET /api/me`；`revoked` 一律 403。

公钥格式：X9.63 未压缩点，65 字节，以 `0x04` 开头，标准 base64。CryptoKit 用 `publicKey.x963Representation`。

设备指纹：取 65 字节公钥的 SHA-256 前 10 字节，转成大写十六进制，每 4 位用 `-` 隔开，例如 `3F2A-9C10-77B4-0E21-A5D3`。手机和终端都显示它，老板用来核对。

## 配对

配对只剩本机 Mac App 连这台 Mac 上的 heya 这一种：手机和别的 Mac 用 Heya 账号登录（`docs/design/app.md`「有账号才能用 Heya」），不再有二维码、给手机的配对串和入口令牌。`heya app pair` 不加 `--local` 只打印一句「iPhone 现在用 Heya 账号登录…」，退出码 1，不生成配对码。

1. 本机 Mac App 启动 `heya app pair --local --confirm-fingerprint <指纹>`，传入自己生成的密钥指纹（不带 `--confirm-fingerprint` 时等老板在终端输入 `y`，开发调试用）。CLI 生成一次性配对码（24 个随机字节，base64url），5 分钟内有效，只能用一次，库里只存 SHA-256；打印配对串 `heyaapp:1:<base64url(JSON)>`，JSON 为 `{"url":"http://127.0.0.1:<port>","code":"<配对码>","exp":<过期时间毫秒>}`。App 认领后 CLI 核对指纹，一致就自动确认。Unix 平台的 JSON 另有 `socket`（绝对路径）和 `instance`（本 HEYA_HOME 的实例号）。`POST /api/pair` 对非 `local` 请求在验签、计限流和消费配对码前返回 403 `local-only`。
2. App 读到配对串，生成密钥，然后发 `POST /api/pair`，不带 `X-Heya-Device`，用新私钥签名：

```json
{ "code": "<配对码>", "name": "<设备名，1–40 字>", "publicKey": "<base64 公钥>" }
```

   服务端在一个事务里原子消费配对码，建一台 `pending` 设备，返回 200：

```json
{ "deviceId": "<22 字符 base64url>", "fingerprint": "3F2A-9C10-77B4-0E21-A5D3", "status": "pending" }
```

   配对码不对、用过或过期，都返回 410 `pairing-invalid`。全局一分钟内失败超过 5 次返回 429。
3. App 显示指纹，提示「在 Mac 终端确认」，然后每 2 秒请求一次 `GET /api/me`。
4. CLI 每 500 毫秒查一次库。设备出现后打印设备名和指纹，问老板是否一致。老板输入 `y` 就把设备改成 `active`，其他输入或超时都改成 `revoked`。
5. App 看到 `status: "active"` 就进聊天页；收到 403 `revoked` 就提示配对失败，让老板重来；收到 403 `account-…` 是引擎锁着，见上面错误表。

`GET /api/me` 返回 200。来源为 `local` 且本机专用口已开启时多返回 `localSocket` 与 `localInstance`。只有本机专用口接受无签名的 `GET /api/local/instance`，返回 `{"instance":"…"}`。主口与中转口返回 404。

```json
{ "deviceId": "…", "name": "…", "fingerprint": "…", "status": "pending" }
```

`status` 为 `pending` 或 `active`。

设备列表与吊销在 Mac 终端做（Heya 账号里的设备在账号页移除）：

- `heya app devices`：列出 ID、名字、指纹、状态、配对时间、最近使用时间。
- `heya app revoke <设备 ID 或名字>`：吊销。daemon 每秒查一次在线设备的状态，吊销的设备 1 秒内断开 SSE，之后的请求都返回 403。

## 对话事件

库里的对话事件表由核心写，记分身主会话在老板私人出口上的对话：Discord 私聊、老板频道、App。每行有一个自增 ID，删除后不复用。第 1 期有四种事件：

- 进来的消息：老板发的消息（包括 `/status` 这类命令，和对审批、提问的回答）或者定时任务。
- 发出的消息：heya 写进 outbox 的消息，包括回复、通知、审批、提问、图片。
- 换会话：首次建立主会话、崩溃恢复等新会话，或旧主会话轮换结束。
- 决定：审批或提问有了结果（批准、拒绝、回答、过期、作废）。每次状态变化写一条，和那次变化在同一个事务里。
- 撤回（`kind: "withdrawn"`）：老板撤回了一条还在排队的消息。`text` 为空，`eventId` 是那条消息的 `in` 事件 ID，App 把那条气泡去掉。旧 App 不认识会忽略，气泡留着。

接口里的事件 JSON：

```json
{
  "id": 123,
  "kind": "in",
  "outlet": "app",
  "text": "帮我看看今天的日程",
  "createdAt": 1792690000000,
  "via": "app",
  "clientId": "6f1c…"
}
```

- `kind`：`in`（进来的消息）、`out`（发出的消息）、`session`（换会话）、`decision`（）。
- `outlet`：`app`、`discord-dm`（老板私聊）、`discord-home`（老板频道）。接口不暴露 Discord 的 ID。`session` 事件没有这个字段。
- `text`：已经过 `redact`。发出的消息是完整原文，不按 2000 字分片。
- `in` 事件另带：
  - `via`：`discord`、`app` 或 `schedule`。
  - `clientId`：只有 `via` 为 `app` 时才有，App 用它对上自己发出的那条。
  - `schedule`（）：只有 `via` 为 `schedule` 时可能有，这个定时任务的名字，纯文本：抬头里带的标题（heya 替老板排的定时事项都有，如「安全漏洞速报」），配置里的定时任务没有标题，取提示词第一句、去掉括号里的话（「推特每日一轮（…）：…」→「推特每日一轮」），最多 24 码点，超出截断加「…」。抬头不是 heya 的格式、取不出名字时不带。App 用它显示一行「定时任务 · <名字>」，不把几百字的提示词当成老板的消息显示；`text` 仍是全文。
- `out` 事件另带：
  - `type`：`reply`（分身的回复）、`notice`（heya 的通知）、`approval`（审批）、`question`（提问或计划确认）、`image`（图片，`text` 是图片说明）。审批和提问的卡片用下面两个字段；图片用顶层 `attachments`（见第 2 期 2c）。
  - `approval`：只有 `type` 为 `approval` 时才有，`{ "id", "tool", "preview", "expiresAt"?, "task"?, "summary"?, "label"?, "why"?, "command"?, "detail"? }`。`summary` 是一行说明要做什么的纯文本（Bash 是执行方的说明，不带「执行：」；排定时事项是「<标题> · <时间>」； 起），`label` 是守卫规则名；两者不是 Markdown，最多 120 码点，均已脱敏，旧事件没有这两个可选字段，关任务时只有 summary「关掉任务 #<id>」。`id` 是审批 ID；`tool` 是工具名；`preview`：分身审批是按工具排好版的纯文本（不是 JSON，最多 500 字，已脱敏）；轻量模式的审批仍是参数 JSON；`expiresAt` 是过期时间（毫秒），不过期的守卫审批省略该字段；`task` 是任务编号，只有任务会话发起的审批才有。 `why`（）是「为什么要批」的一句白话：这一步会有什么后果。不再带「命中「<规则名>」，」，因为卡片标题就是 `label`；Discord 卡片上「为什么要批：」那一行照旧带规则名。纯文本，最多 200 码点，已脱敏，不含命令内容；旧事件没有。 `command`、`detail`（）是 App 卡片用来代替 `preview` 的两段，都是纯文本、已脱敏，旧事件没有：`command` 是命令本身（去掉首尾空白，最多 2000 码点），分身的 Bash 审批不再带，只有这之前的事件和下面的轻量模式才有；`detail` 是白话的几行，可能为空串，通常最多 1000 码点（ 的习惯 set 完整行对比最多 24010 码点，含新旧各 4000 码点正文及逐行前缀）：Bash 是要删除的清单（删除目标认不全时写「要删除：看不出具体删哪些」或「还有看不出删什么的」，不再说「看下面的原始命令」；读不懂的命令只在里面有删除的写法时才有这行），再是要发出去的内容：发给谁、抄送、主题、回复哪条、附件各一行，推文、正文等原文逐行照抄（保留行首空格，空行不显示；看不见的控制字符、零宽和改方向的字符写成「�」；最多 15 行、600 字，放不下写「…后面还有 N 行没显示」），原文要由 shell 展开、在文件里、命令读不懂，或者命令按守卫规则的样子在发送却一个字也没读到时，写「<推文/内容/正文>：读不出来，先别批」；整段放不下时最后一行是「…还有没显示的，先别批」，写入、修改、读取文件是「写入 <路径>（共 N 行）」这样一行，其他工具每个参数一行「参数名：值」（值折成一行，最多 120 码点，最多 6 行，多出的写「…另有 N 项」）；轻量模式的审批参数里有字符串 `command` 时同样给 `command`，其余参数按上面逐行写进 `detail`（没有其余参数时不带 `detail`）。
  - `question`：只有 `type` 为 `question` 时才有，`{ "id", "index", "kind", "item", "expiresAt"? }`。一个提问有几个小问题就有几条 `out` 事件，`index` 是这条对应的小问题（从 0 起）；`kind` 为 `ask`（提问）或 `plan`（计划确认）；`item` 是这个小问题，已经脱敏：`{ "question", "header"?, "options": [{ "label", "description"? }], "multiSelect" }`，计划确认时 `question` 是计划全文、`options` 为空。不限时的提问和计划确认省略 `expiresAt`。
  - `tasks`（）：只有 `type` 为 `reply` 时可能有，正整数数组。这一轮分身回复的全是任务的回报或通知（请求的 `replyTo` 都是 `task:N`），数组是这些任务的编号，按出现顺序去重。App 不在聊天里展开这条回复，只显示一行（如「 有新回报」，点了打开任务），全文在任务详情的 `review` 条目里（数组里有几个任务时，每个任务只放讲它的部分，）。这条回复发往 Discord 出口时，Discord 收到的是一行「#N 标题：<回复的第一句>」加「（全文在 Heya 的任务 #N里）」，事件的 `text` 仍是全文。
  - `taskLines`（）：和 `tasks` 一起出现，`[{ "task", "line" }]`，按 `tasks` 的顺序：这条回复讲这个任务的部分（同 `review` 条目）的第一句，跳过只有一行加粗字的小标题（「**核对结果**」）和句首单独的「收到。」，最多 80 码点，超出截断加「…」，已脱敏；取不出句子的任务不列。App 在聊天里那一行显示这句，不再只写「有新回报」；几个任务这一句相同时（「这批回报我核对完了：、 都已完成。」）合成一行。旧服务没有这个字段，App 照旧写「#N 标题 · 有新回报」。一批里夹着老板的话、定时任务等别的请求，或这一轮没有正常回复时，没有这个字段，回复照旧在聊天里。
  - `excerpt`（）：只有 `type` 为 `reply` 时可能有，Markdown，是 `text` 开头的一段。这一轮分身回复的请求全是定时任务（配置里的定时任务，或 heya 替老板排的定时事项），回复又较长时才带。取法：按空行分段，整段整段取，最多 5 行、200 码点；只有一行加粗字的标题（「**GitHub 精选 2026-10-31**」，不超过 30 码点、不带句号）不算有内容，取到有内容的段为止；有内容的那段第一段就放不下时逐行取，一行都放不下就截到句号（前三分之一里没有句号时硬截加「…」，补上没闭合的 `**` 和反引号）；代码块整块，不截。末尾的标题去掉。剩下的不到 4 行且不到 200 码点时不带。App 在聊天里先只显示这段，下面一个「展开全文」，点了显示 `text` 全文（：只折叠定时任务的回复，老板直接问 heya 的回答不折叠）。一批里夹着老板的话或任务回报时不带；旧服务和旧事件没有这个字段，App 照旧显示全文。
  - `took`：只有 `type` 为 `reply` 时可能有，毫秒，这条回复所在那一轮从送进主会话到答完用了多久。起点和进度帧的 `startedAt` 一样，取这一批请求最后一次改状态的时间里最早的（送进会话、提交成功）；终点是写这条回复的时刻。随回复一起落进事件，daemon 重启后历史里照样有。没正常结束的那一轮（`notice`）不带；旧事件没有这个字段，App 就不显示。
  - `replyTo`：留给第 2 期（这条是在回复哪个请求），第 1 期不发。
  - 告警通知事件可带 `task`（关联任务编号）及 `alertKind`（`claude`、`task-safeguard` 或 `local`。Mac 只为明确标记为 `local` 的事件单独弹告警通知）。
  - `category`：这条消息算哪一类，给「要事」页用：`alert`（要老板动手的系统告警：Claude 掉登录或换了备用模型、卡在弹窗、会话启动了没接上、模型调用失败、这一轮因 API 出错中断、上一轮被打断结果未知、几条消息不确定收到没有、工作记录多天没收到、飞书群要用户确认；定时任务的回复第一行标了「有问题：」的）、`approval`、`question`（不属于任何任务的审批和提问；任务发起的算 `chatter`，它们在任务里）、`digest`（定时任务的结果：GitHub 精选、安全速报、未收尾清单等）、`record`（例行定时任务的结果，哪些算例行由配置 `app.highlights.records` 定）、`receipt`（回执：「交给 heya」后的回话、命令、打字当回答、/stop）、`chatter`（其余：和老板的对话、过程话、图片、任务回报的回复、换会话的通知）。没有请求的一轮（子代理回来了接着说）沿用它前面 3 小时内那条回复的类别和所属定时。旧事件由 daemon 启动时按同样规则补上（`backfillCategories`）。不认识的值当 `chatter`；旧服务没有这个字段。
- `session` 事件：`text` 为空串，没有 `outlet`。轮换在旧会话结束后立即写入，带 `reason`；首次建立会话、崩溃恢复等新会话不带 `reason`。轮换后的新会话不重复写分隔线。App 只收到 `reason` 为 `new` 的（老板的 `/new`）：heya 自己换的（`context`、`idle`）和不带 `reason` 的照样存进库，历史和 SSE 都不发；以前随 `context` 一起发的通知「heya 的上下文快满了，已换新会话，带上了上一会话的交接摘要。」不再写，库里旧的也不发（2026-10-31：10-30 傍晚起按上下文换会话 7～15 分钟一次，每次两行）。
- `decision` 事件：

```json
{
  "id": 130,
  "kind": "decision",
  "outlet": "discord-dm",
  "createdAt": 1792690060000,
  "target": "question",
  "targetId": "9b2e…",
  "index": 0,
  "status": "answered",
  "via": "discord",
  "text": "✅ 已回答：登录、支付",
  "answer": "登录、支付"
}
```

  - `outlet`：审批或提问发到的那个出口。
  - `target`：`approval` 或 `question`；`targetId`：对应 `out` 事件里的 `approval.id` 或 `question.id`。
  - `status`：
    - 审批：`approved`（批准）、`rejected`（拒绝）、`expired`（到点没答）、`voided`（作废：分身那边不再等了，比如 hook 断开、daemon 重启、老板 `/stop`、老板发来新消息打断了这一轮，也包括批准了但没来得及用）。用掉（`used`）不发事件。
    - 提问：`answered`（某个小问题答完了，带 `index` 和 `answer`）、`expired`（到点没答）、`voided`（作废）、`ended`（老板发来新消息打断了这一轮，可以补答，见「补答引用」）。`expired`、`voided` 和 `ended` 是整个提问一条，没有 `index`，管所有还没答的小问题。
  - `via`：`discord`（Discord 上点按钮、引用回复或直接打字）、`app`（在 App 里回答）、`timeout`（到点）、`system`（heya 自己作废或结束，包括打断时作废的审批和结束的提问）。
  - `text`：给人看的一句结果，已经过 `redact`，比如「✅ 已批准」「❌ 已拒绝：先备份」「⌛ 过期没批，这条命令没有执行」「✅ 已回答：登录、支付」「⌛ 过期没答」。
  - `answer`：只有 `answered` 才有，是回答摘要：选项标签用「、」连起来；打的字取前 200 字；计划确认是「批准」或「继续规划：<意见>」。
  - 卡片的最终状态以这张卡最后一条 `decision` 为准，有了结果就去掉按钮。审批看同一个 `targetId` 的事件，可能不止一条（比如先 `approved`、后 `voided`）。小问题看同一个 `targetId` 下 `index` 是它的那条；不带 `index` 的整题 `expired`、`voided`、`ended` 只管在它之前还没答的小问题，答过的保持 `answered`。
  - App 遇到不认识的 `status` 当作「已处理」，去掉按钮，显示 `text`。第 2 期加的「可补答」就是提问的 `ended`。

App 遇到不认识的 `kind`、`type`、字段要忽略，不能崩。

## 实时：`GET /api/events`（SSE）

- 续传：重连时带 `Last-Event-ID: <最后收到的事件 ID>`。第一次连接不带，就从现在开始推，历史另外用 `/api/history` 拉。
- 响应头：`Content-Type: text/event-stream`、`Cache-Control: no-cache`、`X-Accel-Buffering: no`。
- 第一帧：`event: hello`，数据为 `{"watermark":<目前最大事件 ID>,"oldest":<库里最小事件 ID，没有就是 0>,"serverTime":<毫秒>}`。
- 游标过期：`Last-Event-ID` 小于 `oldest - 1`（中间的事件已经被清掉），或者积压超过 500 条时，发一帧 `event: reset`（数据 `{}`），之后只推新事件。App 收到 `reset` 要丢掉本地缓存，重新拉历史。
- 积压和新事件：每条一帧，格式为 `id: <事件 ID>`、`event: event`、`data: <事件 JSON>`，按 ID 升序。
- 心跳：每 25 秒发一行注释 `: ping`。
- 背压：一条连接写满 socket 缓冲区就暂停推送（心跳也停），等 App 读走后从这条连接自己的游标接着推，服务端为每条连接最多压着 socket 缓冲区加一帧。暂停后一个心跳周期（25 秒）内仍没读走，服务端断开这条连接，App 用 `Last-Event-ID` 重连。同一设备的两条连接互不影响。
- 每台设备最多同时 2 条 SSE 连接，超过时断开最早的那条。
- 第 2 期 2b 加不带 `id` 的瞬时帧（进度、待办、会话），只推不存，见下文。

App 断线重连用退避：1、2、4、8 秒，最长 30 秒。回到前台时马上重连。

## 历史：`GET /api/history?before=<ID>&limit=<条数>`

- `before` 不带就从最新开始；`limit` 取 1–100，默认 50。
- 返回 200：`{"events":[…按 ID 降序…],"oldest":<库里最小事件 ID>,"watermark":<最大事件 ID>}`。
- 已经翻到 `oldest` 时，App 停止往前翻。

## 发消息：`POST /api/messages`

```json
{ "clientId": "<小写 UUID v4>", "text": "<1–10000 字（按 Unicode 码点计），不能全是空白>" }
```

- 服务端把它变成入站消息：`requestId` 和 `id` 都是 `app:<clientId>`，`authorId` 是设备 ID，`dm: false`，`via: 'app'`。它和 Discord 消息走同一条路：`acceptMessage`，再进路由器。以 `/` 开头的命令（如 `/status`）也和 Discord 一样处理。
- 消息已经落库（进了主会话队列，或者被当成命令、审批、提问的回答处理）后才返回 200：`{"requestId":"app:<clientId>"}`。
- 同一个 `clientId` 重发也返回 200，内容以第一次为准。所以 App 没收到响应时，可以放心用同一个 `clientId` 重发。
- 10 秒内没受理完，返回 503 `busy`，App 稍后用同一个 `clientId` 重试。
- App 发出前先把消息存在本地队列里（带 `clientId`），收到 200 才出队。断网、重启 App 后，按原来的顺序补发。
- 图片附件见「第 2 期 2c：图片双向」。
- `handoff` 可选：`{"task": <任务编号>, "ref": "report:<requestId>"}`，老板点了任务回报下的「交给 heya」。命令由服务端从那条回报里重新取（`text` 不算数），那条不是这个任务的或已经没有命令时回 409 `handoff`，什么都不发。主会话收到的是老板口吻的一句「我在 Heya 点了任务 #N 回报下的「交给 heya」：点这个按钮就是我的确认……」加命令代码块；同时记一条 `task_handoffs`：主会话在这条消息所在的这一轮里跑一字不差的这条命令时，守卫不再弹审批卡，直接放行，只放行一次（排定时、关任务照样拿到许可）。
-：同一回报的交接按 `ref` 持久去重，换客户端 UUID 或重复点击仍返回第一次的请求；未受理的同一请求允许重试。任务详情对已交接回报不再返回 `handoff`，正文附「已交给 heya，在主聊天里看结果」，兼容现有客户端。历史交接未记录回报 ref，不能自动回填。

## 上限

- JSON 请求体最多 64 KiB，超过返回 413。消息最多 10000 字，这样即使全是 4 字节字符，加上 JSON 转义也不会超。例外：`PUT /api/research/<slug>` 最多 1 MiB（报告正文常有几十 KB）。
- 请求头 10 秒内没读完、请求体 10 秒内没读完，都断开；附件上传例外，30 秒无新数据断开且无总期限。
- 同时最多 32 个连接。

## 配置

`~/.heya/config.json` 里加可选的 `app` 段。没有这一段就不起 HTTP 服务，也没有 App 通道。有 `app` 段时必须同时开分身模式（`agent` 段），因为轻量模式接不住 App 的消息：

```json
"app": { "port": 8790, "publicUrl": "https://heya.example.com" }
```

- `port`：必填，1024–65535。TCP 主口监听 `127.0.0.1:<port>`。
- `legacyLocalTcp`：缺省按设备迁移记录与默认截止日关闭，`"off"` 即关，`YYYY-MM-DD` 覆盖截止日（UTC，当天有效），忽略提前关闭，最多延至默认截止日后 30 天。Windows 无 Unix 专用口，主口默认一直沿用回环且无代理头的本机判法，只有 `"off"` 会关闭它。
- `publicUrl`：可选，必须是 `http://` 或 `https://` 开头、结尾没有 `/` 的地址。原来写进给手机的配对串； 起配对串只给本机（`http://127.0.0.1:<port>`），这一项照旧校验，但没有代码再用它。真实主机名是私人值，只进线上配置。
- `access`：可选，包含 `clientIdCommand` 和 `clientSecretCommand` 两个非空字符串命令数组，首元素必须是绝对路径；命令解析超时 10 秒，结果进入脱敏表，不把 token 写进配置。 起配对串不再带入口令牌，这一项照旧校验，但不再执行。
- `researchHome`：可选，sample-research-tool 仓库的绝对路径（2026-10-31），Mac App 的 Research 页用，见「Research」。

## 第 2 期 2b：卡片、待办、进度和轮换

在 `docs/app-api.md` 第 1 期合同之上追加，已有字段不改含义。审批、提问的 `out` 事件里的结构化字段和 `decision` 事件见 2a 那一节。

### 卡片作答

审批和提问只认卡片上的按钮和卡片里的输入框。聊天框里发的字永远不算决定（design.md「防误操作」）。发到 Discord 出口的审批、提问，App 里也能答，先答的那一边生效。

#### `POST /api/approvals/<id>`

```json
{ "decision": "approve" }
{ "decision": "reject", "reason": "<可选，1–500 字>" }
```

- 这次请求做了决定：返回 200 `{"status":"approved"}` 或 `{"status":"rejected"}`。当前状态仍是同样的决定时重发，也返回 200；已批准且已执行的审批也按 `approved` 对待：重发批准返回 200，拒绝返回 409、`status` 为 `approved`。接口不输出 `used`。
- 已经被别处决定，或者已过期、已作废：返回 409 `{"error":"decided","status":"<当前状态>"}`。可选 `text` 是这个审批最后一条 decision 事件的正文；没有事件时不带。App 按这个状态更新卡片。
- 审批不存在，或者不在老板私人出口上：返回 404。
- 决定事件的 `via` 为 `app`。
- `reason` 只用于拒绝，按 Unicode 码点计，先脱敏再存。未知字段、空白文本、不合法类型均返回 400 `invalid`。

#### `POST /api/questions/<id>`

```json
{ "index": 0, "selected": [0, 2] }
{ "index": 0, "text": "<其他回答，1–2000 字>" }
{ "index": 0, "approve": true }
{ "index": 0, "approve": false, "text": "<要改什么，1–2000 字>" }
```

- `selected`：单选题只能有一项；多选题至少一项，这一次就是最终答案，没有「完成」那一步。
- `text`：给提问的「其他回答」。和 `selected` 二选一。
- `approve`：只用于计划确认（`kind: "plan"`），`false` 时必须带 `text`。
- `attachments`（）：只能和 `text` 一起用（「其他回答」，或计划的 `approve: false`），1–20 个不重复的附件 ID，规则同「消息与事件的附件」（本设备上传、未使用、未过期）。带附件时 `text` 可省略或为空。分身收到的回答是文字（为空时写「（见附图）」）后空一行，每个附件一行 `[老板发来的图片] <绝对路径>`（文件是 `[老板发来的文件] <原名> <绝对路径>`），附件记为这一小问题用过（`question:<id>:<index>`）。附件不可用返回 409 `{"error":"attachment"}`，不作答；和 `selected`、`approve: true` 一起给、空数组、格式错返回 400 `invalid`。跑在另一台 Mac 上的任务读不到这些路径（待做）。
- 响应：
  - 答上了：返回 200 `{"status":"answered"}`。
  - 这个小问题已经答过，或者提问已经结束：返回 409 `{"error":"decided","status":"answered"|"expired"|"voided"|"ended"}`。可选 `text` 取该小问题已答或整题结束的 decision 事件中 id 最大的一条正文，没有事件时不带。
  - 提问不存在，或者不在老板私人出口上：返回 404。
- 补答（`status` 为 `ended` 的卡片）不走这个接口，见下面「补答引用」。
- Heya 自己发的提问也走同一套卡片和这个接口，没有新事件：主 Agent 出事、备用接手前问老板（ 第④c2步）的提问 `logical` 为 `main-takeover`、`callId` 为 `takeover:<16 位 hex>`，单选，选项为「接着做 / 不用」「换过去 / 不换」或「换过去，接着做这条 / 换过去，这条不用接着做 / 不换」；24 小时内有效，过期算「不用 / 不换」。daemon 重启时不作废它（同 `watch:` 的提问）。
- `index` 为非负安全整数且必须指向一个小问题；选项索引必须有效且不能重复。文本按 Unicode 码点计，不能全空白。未知字段、混用字段或题型不符返回 400 `invalid`。批准计划不带 `text`。

## 待办：`GET /api/pending`

```json
{ "items": [
  { "target": "approval", "id": "…", "outlet": "discord-dm", "createdAt": …, "expiresAt": …, "eventId": 120, "approval": { … } },
  { "target": "question", "id": "…", "index": 0, "outlet": "app", "createdAt": …, "expiresAt": …, "eventId": 121, "question": { … }, "answered": false }
] }
```

- 列出所有老板私人出口上还没有最终结果的审批，和还没答完的提问（每个小问题一项）。排序：分身自己发起的在前，任务发起的在后，各自按时间。
- 不过期的审批与提问省略 `expiresAt`，卡片内也省略该字段。
- `eventId` 是这张卡片的 `out` 事件 ID，App 用它跳回聊天里的原处。
- `answered` 只对提问的小问题有意义：答过的小问题仍然列出来（打勾），等这个提问的其他小问题答完后一起消失。
- 「N 件事等你回」的 N，是所有审批加 `answered` 为 false 的提问项数。过期项不列出；同一时间按 `eventId` 升序。

## 状态和任务

- `GET /api/status`：返回状态数据（界面标题「状态」）（`router.statusData()` 的结构）。时间都是毫秒时间戳。
- `GET /api/tasks`：返回 `{"tasks":[{ "id", "title", "status", "createdAt", "dir", "kind" }]}`，范围和 Discord 的 `/tasks` 一样。跑在另一台 Mac 上的任务（列表和详情）多一个 `"machine": "example-mac-b"`，本机的不带。`POST /api/tasks` 新建成功的响应同样在开到别处时带 `machine`。
-。`GET /api/tasks` 的每个任务项可带 `waitReason`，为 daemon 算出的当前主原因。形如 `{"kind":"approval"}`，`kind` 可为 `approval`、`question`、`do`、`auth`、`error`、`stuck`、`external`。`auth` 必带执行机显示名 `machineName`，例如 `{"kind":"auth","machineName":"B"}`。执行机 quiet 超过 60 秒时，最后一个仍有效的原因带 `stale:true`。收到当前纪元的新完整快照后，省略 `stale` 或清掉原因。没有有效原因时省略 `waitReason`。缺字段、未知 kind 或坏形状用原状态显示，`column`、`columnReason` 和 `apiMajor` 沿用。见[等待原因契约](design/tasks.md#等待原因-waitreason1372-契约)。
-：`GET /api/tasks`、同形状的 `tasks` 实时帧和 `GET /api/tasks/<id>` 的 `task` 可带 `tier: "small" | "simple" | "complex"`，为本库最新有效的自报任务工作档位。老板的新话送达任务后，字段省略至重新报档；没有记录时也省略。理由、报档时间和 small 的 Git 基线只存后台。

## 命令

命令按钮照旧走 `POST /api/messages`：正文就是 `/status`、`/new`、`/stop`、`/tasks`、`/model <名字>`、`/effort <档位>`，处理方式和在 Discord 里打一样。设置页的「让 heya 重新开始」就是发 `/new`。主会话的 ■ 就是发 `/stop`；`/stop` 之后主会话的排队暂停，见「排队与打断」。

被当成命令或回答处理掉的消息，`in` 事件另带 `handled`：

- `"command"`：命令。App 把它显示成一行灰色的系统提示，不显示成气泡。
- `"approval"`：Discord 上引用回复作答的审批。
- `"question"`：Discord 上引用回复，或者直接打字作答的提问。
- `"task"`：Discord 上引用回复 heya 对某个任务回报的那一行，交给了那个任务。App 照常显示成老板的气泡，下面是 heya 的「✅ 已交给 #N …」提示；这条消息也在那个任务的往来记录里。

## 实时帧（SSE，不带 `id`，只推不存）

`hello` 之后、积压之前，先各发一帧当前快照，之后有变化再发。

- `event: progress`：数据是主会话当前这一轮的状态，没有在跑的一轮时为 `{}`：

```json
{ "outlet": "app", "startedAt": …, "phase": "working", "step": { "summary": "运行 npm test", "at": … },
  "waiting": { "summary": "等你批准：…", "approvalId": "…" }, "relays": { "first": ["…"], "total": 1 }, "endedAt": …, "interrupted": false }
```

- `phase`：`working`、`waiting`、`done`、`paused`、`uncertain`。
- `endedAt`：只有 done、paused、uncertain 时才有。
- `interrupted`：状态里有时原样输出。打断时为 `true` 且 `phase` 为 `done`，App 显示「被新消息打断」。
- 不输出内部 `batchId`；出口仍是 `app`、`discord-dm`、`discord-home`。终态先推一帧，下一次推送周期清成 `{}`。暂停的连接可以错过终态，恢复时补最新快照。
- 三种实时帧均无 `id`。每次推送只计算一次待办数，各连接共用，只有变化才发。背压恢复时只补发连接还没有的最新快照（暂停期间变了的、没发出去的），已发过且没变的不重发，再续传持久事件。首次启动、恢复会话时 `session` 快照为 `ready`。

另外两种帧：

- `event: pending`：`{"count": N}`，就是「N 件事等你回」的 N。
- `event: session`：`{"state": "rotating", "reason": "new" | "context" | "idle"}`，或者 `{"state": "ready"}`。
  - `rotating` 期间，App 在顶部显示「heya 正在换新会话…」；这时发出的消息标「等 heya 换好再处理」。
  - 旧会话结束后立即写入持久的 `session` 事件（键 `session:rotated:<旧会话行 id>`、数据 `{ reason }`），并发 `ready` 帧，无需等待下一条消息或新会话建立。事件带 `reason`，App 按 `reason` 写分隔线：
    - `new`：「heya 重新开始了（之前在做的事已经记下）」；
    - `context`：「聊得太长，heya 换了个新会话（之前的事已经记下）」；
    - `idle`：「heya 换了个新会话（昨天聊的已经记下）」。
    - `context`、`idle` 的事件不发给 App（见「对话事件」），这两句只在旧的历史里用得上；`rotating` 帧照发。
  - 首次启动、重启原会话不带 `reason`。轮换原因单独存在 `app_rotations` 表，不改变旧会话行的插入格式。

会话列表和座位状态：

- `event: sessions`：数据和 `GET /api/sessions` 的回答完全一样（`sessions` 带 `seen`，`unreachable`，可选的 `title`； 起不再有 `terminal`）。
- `event: seat-status`：数据和 `GET /api/seats/status` 的回答完全一样（含 `quota`）。
- `event: settings`：`{ "rev": <整数> }`，Heya 的设置版本。任何设置写入（App 的分工、AI、座位接口，`heya team`、`heya ai`、`heya account`、`heya dispatch` 等命令）都在同一事务里加一，daemon 每次推送读一次，变了才发；从没改过设置的 heya 不发。客户端看到和上次不同就重读设置页的数据（Mac：分工、AI、座位、账号）；不认识的客户端忽略它。
- 同上面几种一样不带 `id`、只推不存；背压恢复时若这一帧还没发过或已变，补推最新的一帧。
- 只推给读过那份列表的设备：一台设备带签名读过一次 `GET /api/sessions`（`GET /api/seats/status`），它的连接从此收 `sessions`（`seat-status`）帧，daemon 重启后重新算。iOS 不读会话列表，收不到 `sessions` 帧；它读座位状态，所以会收到 `seat-status` 帧，按不认识的帧忽略。
- 有这样的设备连着时，daemon 每 15 秒自己读一次（会话列表不看 15 秒缓存，照旧只在有连接时读，见「Mac 上的Sessions」），内容变了才推；这台设备新开连接时 `hello` 之后的快照里就有（还没读过时读完马上推）。`GET /api/sessions` 读到的新列表、`POST /api/sessions/<id>/seen` 之后都马上推一帧。没有这样的连接时不读，留着的列表也丢掉。
- App 在一条连接上收到过 `sessions`（`seat-status`）帧，就不用再在这条连接上每 15 秒拉对应的接口；没收到过（旧版 daemon）就照旧拉。

告警：

- `event: alerts`：`{"alerts":[{"key":"claude-auth","level":"error","title":"Claude 登录失效：Login expired","fix":"在这台 Mac 的终端运行 …","since":…}]}`。现在挡着 heya 的事，没有时 `alerts` 为空数组。
- `key`：`claude-auth`（登录失效）、`claude-quota`（额度或订阅用完）、`claude-token`（长期令牌 14 天内到期，`level` 为 `warn`；已到期为 `error`）。`title` 写原因，`fix` 写修法和这期间谁在回复；`since` 是故障开始（令牌那条是存令牌的时刻），毫秒。
- 同其他实时帧一样不带 `id`、只推不存，连上后先推一帧，变了才推。只有 daemon 配了分身模式（`agent`）才推；旧 daemon 不推，App 按没有告警处理。
- 恢复后 daemon 推空数组，App 收起；App 自己不能关掉它。

## 补答引用（App 通道）

`POST /api/messages` 可带 `"quote":{"target":"question","id":"<32 位小写十六进制>","index":0}`。
只验证格式，不查原问题或会话代次；正文由 App 拼成「原问题」加换行加「老板的回答」，照普通新消息入队。
`in` 事件带回原 `quote`。

- 谁写这些值：老板的新消息打断等着老板的一轮时，heya 在收下这条消息的同一个事务里，把主会话没答的审批作废（`voided`），没答的提问和计划确认改成 `ended`（已经到点的照旧记 `expired`，`via` 为 `timeout`），两种决定事件的 `via` 都是 `system`，`text` 分别是「没回答，这条命令没有执行」和「这轮已经结束，现在回答会作为新消息发给 heya」；这一轮的进度帧随后是 `phase: "done"`、`interrupted: true`。`handled` 在收下消息的同一个事务里写进它的 `in` 事件，只在这条消息被当成命令或回答处理掉、或交给了任务时才有；App 发来的消息只会是 `command`。
- 补答就是一条新消息：不带 `handled`，排进主会话；主会话这时又在等老板回答，它和别的新消息一样会打断那一轮。
- 补答到什么时候：`ended` 之后再出现 `session` 事件（换了新会话），补答入口收起，卡片显示「没回答」。用 `/model`、`/effort` 重启原会话不写 `session` 事件，仍可补答。服务端不另外校验，补答照样作为新消息入队。App 只收到老板 `/new` 的 `session` 事件，heya 自己换会话后补答入口不收起；补答带着原问题，新会话照样看得懂。

### 开发服务器演示

`scripts/app-dev-server.ts` 启动时打印用法。在 App 发「演示审批」「演示提问」「演示计划」建立真实卡片；「演示进度」每隔 3 秒推 working → waiting → done；「演示换会话」推 rotating，3 秒后 ready，并建立带 `reason: "new"` 的 session 事件。发「演示任务」建立 running 任务，显示当前步骤，5 秒后回报并变 idle；从 App 给任务发话后 3 秒再回报，也可停止、关闭或查看带假密钥脱敏的模拟终端。空库启动时写入 3 张不同 kind 的记忆示例（一张带想起时机），其中 1 张归档，可演示修改、归档与恢复；演示不连接模型或 Discord。

## Bark 提醒与 App 链接

App 必须注册 `heya://` URL scheme：

- `heya://task/<id>` 打开任务，`heya://highlights` 打开要事，`heya://toolkit` 打开全家桶，`heya://circle` 打开英语伙伴所在页面。
- `heya://approval/<id>` 和 `heya://question/<id>` 打开旧提醒的卡片。卡片已处理或过期时打开聊天。

（2026-11-27）：任务「需要你」、任务回报、审批、提问、Claude 掉登录或额度告警，以及 `heya alert` 不发手机推送。Mac 继续显示系统通知和 App 内待办。Mac 首份任务和实时告警列表只记基线，同一来源任务的同一原因只通知一次，过时提示不影响去重。本机 Claude 掉登录或额度用尽时，共用该故障的任务列表 `activity` 和恢复卡片带 `claudeAlert: true`，与对应通知事件合并到一条实时告警通知。带任务编号的本机告警打开任务，其余打开要事。定时摘要、CLI 升级失败、Toolkit 和盯办定时沿用现有提醒通道。

`app.notify.recipients` 为 1–5 个不同收件人 key，一次请求的 `audience.recipient_keys` 包含全部收件人；旧字段 `recipient` 报配置错误。

定时摘要由可选的 `app.notify.digest` 配置（1–4 个不同的 `HH:MM`，按 `config.timezone`），未配不发。App 通道每 30 秒检查，日期与时段在 `heya.db` 去重，跳过和发送失败也记处理，不重试。启动时只补不到 30 分钟的时段，其余记处理后跳过。当前有活跃 SSE，或回报、完成、等待均为零且没有未读到主机时不推。

摘要统计当天上一个时段（首个从本地 0 点）之后至检查时刻的 heya 任务回报条数、去重后的 Mac 完成会话数，各列最多 3 个标题或仓库名，加上当前未答 heya 待办和 Mac waiting 数；读不到的主机末尾写「<主机> 没读到」。按区间起点命名：12:00 前「上午」、12:00–18:00「下午」、其余「今天」。标题「heya 摘要」，正文经 `redact`，`event_type` 为 `<source>.digest`，`event_key` 为 `heya:digest:<日期>:<时段>`，`action.required` 为 false，链接 `heya://highlights`。

## 第 2 期 2c：图片双向

所有图片接口照旧验签，签名摘要覆盖请求体原始字节；设备必须 active。

### 上传：`POST /api/attachments`

请求体是文件原始字节，URL 可带 `?name=<URL 编码的原文件名>`（参与签名，建议始终提供）。必须带 `Content-Length`，缺少返回 411 `{"error":"length-required"}`；非法长度返回 400 `invalid`。查询串只允许一个可选的 `name`，其他参数返回 400 `invalid`。开始读请求体之前先只看签名头：头格式、时间窗口、设备存在且为 active，不过就当场按验签的同样错误码回答（401 / 403 / 503 `starting`），一个字节都不写盘。只此接口边收边写 inbox 临时文件（0600、`wx`）并累计 SHA-256，收完按摘要验签；验签失败、断开、出错均删临时文件。30 秒没有新数据断开，不设上传总时长；其他接口仍整段读体、64 KiB 上限、10 秒总期限。

按文件头识别 PNG / JPEG / GIF / WebP 且不超过 8 MiB 的为图片；不看声明 MIME，其余全部为普通文件，不限 MIME 和大小。上传前按 `Content-Length` 预判、完成后复核 inbox 所在盘剩余空间，低于 5 GiB 拒绝，返回 507 `{"error":"disk-full"}`（App 提示「Mac 磁盘空间不够」）。

图片成功返回 201 `{"id":"<32 位小写十六进制>","mime":"image/jpeg","size":123}`。普通文件另带 `"kind":"file","name":"原名"`，mime 固定 `application/octet-stream`。原名去控制字符、换行，按码点截至 200 字；磁盘文件名用随机 ID，普通文件仅保留原名末尾的 `[A-Za-z0-9]{1,10}` 扩展名。每台设备未使用附件最多 20 个，取消总字节限额；超数量返回 429 `{"error":"attachment-limit"}`。

### 消息与事件的附件

`POST /api/messages` 可带 `"attachments":["<id>","<id>"]`，最多 20 个（ 由 4 放宽到 20，和每台设备没用掉的附件上限一致）且不得重复。带附件时 `text` 可省略或为空；无附件仍须非空文字。格式错误返回 400 `invalid`。
只能引用本设备上传、未使用且未过期的入站附件；同一 clientId 可重试引用自己已使用的附件。不可用返回 409 `{"error":"attachment"}`，整条消息不入队；App 收到后重新上传再发。
占用和入队（包括打断等待老板的一轮）在同一事务内。重试以首次内容为准，不占用额外附件；已收下或还在排队的同一 clientId 重试，不再检查这次带的附件。
给任务发话（`POST /api/tasks/<id>/messages`）和新建任务（`POST /api/tasks`）带 `attachments` 时规则相同，见各自小节。

历史和 SSE 的事件 JSON 顶层有 `attachments`，App 从顶层读取，接口不输出 `data`：

- 入站图片：`attachments: [{"id":"…","mime":"image/jpeg","size":123}]`；普通文件放顶层 `files: [{"id":"…","name":"原名","size":123}]`，不混入 `attachments`。旧客户端可忽略 `files`。
- 出站图片：`[{"id":"…","mime":"image/jpeg","size":123,"name":"image.jpg"}]`。

入站事件 `text` 只有老板的文字，不含本机路径；引用的 `quote` 格式不变。分身正文在文字后空一行，每图一行 `[老板发来的图片] <绝对路径>`，每个普通文件一行 `[老板发来的文件] <原名> <绝对路径>`（原名经 `neutralize` 防伪标头）。
未使用入站附件超过 24 小时过期；已使用入站图片在使用后保留 90 天、普通文件保留 14 天；出站图元数据保留 90 天，文件随现有 outbox 清理。

### 下载：`GET /api/attachments/<id>`

图片可带 `Accept: image/*`，普通文件可带 `Accept: application/octet-stream`，请求照旧签名。返回 200，以流式发送原始字节，`Content-Type` 图片为存储的 mime，普通文件固定 `application/octet-stream`，另有 `Content-Disposition: attachment; filename*=UTF-8''<百分号编码原名>`；都带 `X-Content-Type-Options: nosniff`。`Cache-Control: private, max-age=86400`，`ETag` 为带双引号的 SHA-256 十六进制摘要。
不存在、过期、文件丢失（包括 outbox 已清理文件）返回 404 `{"error":"not-found"}`。所有活跃设备均可读取会话附件。下载先核普通文件、大小、`O_NOFOLLOW`；图片还核 SHA-256，普通文件不整段读入内存核哈希。
鉴权、pending/revoked、启动等待的错误和其他接口一致；服务内部错误返回 500 `internal`。

## 第 3 期：任务面板、只读终端、记忆卡片

决策依据见 `docs/design.md:543`–`:545`、`:570`、`:78`。所有接口照旧验签，设备必须 active；错误码沿用总则。文本字段都按 Unicode 码点计，输出前都经 `redact`。

### 搜索：`GET /api/search?q=<词>`

Heya Mac 的 ⌘K 在已加载的内容之外搜的部分。验签、`active` 设备照常，不限本机。

- `q` 必填：去掉首尾空白后非空，最多 200 字；其他参数或重复参数 400 `invalid`。空白分隔成词（最多取前 8 个），不分大小写，每个词都在里面才算命中。
- 搜主聊天保留的全部事件里老板的话（不含 `/` 命令、定时任务、撤回的）和 heya 的回复（不含卡片、关于任务回报的回复），以及所有任务（含已关的，不受任务列表 24 小时窗口限制）的标题和完整时间线。标题和目录名按子串匹配，编号只匹配完整词（如 `` 或 `852`），单独的 `#` 不匹配编号；时间线条目同 `GET /api/tasks/<id>` 的 `timeline`（heya 对回报的回复在这里算任务的 `review` 条目）。文字已脱敏。
- 返回 `{"hits":[…],"total":N}`，新的在前；主聊天最多留最新 60 条，每个任务最多留最新 10 条时间线命中，另保留一条标题命中，最多 200 个任务，先按正文最新命中选任务，再用剩余名额补标题独有命中的任务。`total` 是截断前的命中数（含标题）。主聊天的一条是 `{ "kind":"chat", "id":<事件 ID>, "at", "who":"owner"|"heya", "text" }`；任务的一条是 `{ "kind":"task", "task":<编号>, "title", "status", "dir", "at", "who":<条目的 kind>|"title", "text" }`。`status` 同任务详情的状态（`closed`、`stopped` 均表示已关闭），`dir` 同任务列表的目录名（末级名称，不是完整 cwd），均来自任务本身。时间线命中的 `at` 同条目、`text` 是压成一行的命中处前后约 200 字，截掉的地方用「…」；标题命中 `who="title"`，`at` 是 max(createdAt, reportedAt)，无回报时取 createdAt，`text` 是脱敏后的完整标题，打开任务页而非跳到时间线。
- Mac 的已关闭筛选、排序和目录计数优先使用实时列表或详情的状态与目录，只有列表和详情外的任务使用命中字段，标题与正文按任务合并。已加载任务的标题时间也以实时列表或详情为准；列表外任务仍按编号读取详情。iOS 接收标题命中并按任务去重、直接打开任务页，目前没有已关闭筛选。
- 搜索跳过投影失败的单个任务，其余任务继续返回。每次在内存里逐条匹配：先用请求原文筛掉不可能命中的任务，只给可能命中的任务拼时间线（11-03 实测 257 个任务、1782 条事件，一次约 0.1～0.3 秒）。

### 任务列表与实时帧

- 列表快照由 `GET /api/tasks` 提供。
- 实时帧 `event: tasks`：数据和 `GET /api/tasks` 的响应体相同。`hello` 之后和其他快照帧一起先发一帧，之后列表（含状态）有变化才发；和其他实时帧一样不带 `id`，背压恢复时只在没发过或已变时补发最新快照。
-。`event: tasks` 的每行 `waitReason` 与 GET 完全同形。它是全量快照，下一帧省略字段即清除上一帧的原因；只有原因或 `stale` 变化也会发帧。本机原因沿用现有任务帧触发，跨机原因随现有任务 `state` 快照到达后进入同一投影。沿用原快照事件名和重连规则。

### 任务详情：`GET /api/tasks/<id>`

```json
{ "task": { "id": 3, "title": "…", "status": "running", "createdAt": …, "dir": "heya", "kind": "claude",
            "step": { "summary": "运行 npm test", "at": … },
            "background": [{ "kind": "agent", "label": "研究员1：Mika 源码与实现", "startedAt": … }, { "kind": "command", "label": "xcodebuild", "startedAt": … }] },
  "timeline": [
    { "kind": "heya", "at": …, "text": "…", "attachments": [{ "id": "…", "mime": "image/jpeg", "size": 123 }] },
    { "kind": "owner", "at": …, "text": "…" },
    { "kind": "report", "at": …, "text": "…" }
  ] }
```

- 跨机任务的列表与详情 `step`同本机结构，由执行端约每五秒同步；`at` 是实际步骤时间，不是页面刷新时间。结束、停止、换台及旧版缺失字段不显示旧步骤。
- `task` 的字段和列表一样，另加 `step`：任务这一轮正在做的步骤，没有在跑的一轮时为 `null`。
- `dirWait`（，列表和详情都有）：任务在「等目录」时才有，`{ "dir": "<工作树根>", "since": <开始等的毫秒>, "holder": {"kind":"task","task":12,"title":"…"} }`；`holder.kind` 为 `task` 时是这一轮正在改这个工作树的任务（带 `"queued": true` 时那个任务自己也在等、排在前面；带 `"background": true` 时那个任务这一轮已结束，是它留在后台的命令或子代理还在跑），为 `aiw` 时带 `seat`，是 aiw 正在那里跑的写派单。等目录的任务 `displayState` 为 `working`。Heya Mac 写「等目录」，放行见 `POST /api/tasks/<id>/go`。见 design.md「同一目录同时只让一个任务改」。
- `background`（；含后台子代理）：任务会话留在后台、还没结束的 shell 命令和子代理，按开始时间正序；没有时为空数组。一轮结束、任务显示空闲时它们照样在跑（类型检查、真机构建、调研子代理），这个字段就是让 App 看得出来。
  - 每项 `{ "kind", "label", "startedAt" }`。`kind`（）：`command` 是 shell 命令，`agent` 是后台子代理；之前的 daemon 不给这个字段，那时只列命令，App 把没有 `kind` 的当 `command`。
  - 来源：当前会话 Claude 主线程每次 Stop 带的 `background_tasks` 里还在跑（`status: running`）的项，`type` 为 subagent、teammate、workflow 的算子代理，其余（shell、monitor）算命令；子代理的 SubagentStop 把它划掉，命令结束后 Claude 自己开的那一轮的 Stop 不再列它。每项从第一次被 Stop 列出算起（Stop 不带开始时间，所以比实际开始晚这一轮剩下的时长）；会话重新起来时清空；12 小时没被重新列出的不再列。之前从会话转录推断，已删掉。
  - `service: true`（）：只给命令。不再从用途和命令的文字猜：这条命令的 shell（只认本任务自己那个 agent 进程下面的）、它起的进程或留在它进程组里的进程，同一个进程在同一个地址上连续监听 TCP 端口满 30 秒，才是常驻服务（daemon 在 Stop 后几秒看一次，头 5 分钟和已是服务的每分钟、其余每 10 分钟再看；不再监听就改回在干活；`src/agent/background-services.ts`）；看到之前一律算在干活；认不出它的进程（已结束、在另一台 Mac 上、daemon 重启过）时保持上次看到的结果，从没看到过的就是在干活，旧版按文字猜出来的标记清掉；跑测试、派座位时临时开一下端口不算。只有 Artifact 的「live updates for artifact <网址>」按名字算。之前的猜法错过三次：按时长（克隆跑过 1 小时被当成服务）、按用途文字（的派单说明「在本机重派服务端第一段」带「服务」，任务提前显示完成）。不监听端口的常驻进程（`--watch` 这类）因此算在干活。App 照样列出它（Mac、iPhone 写「服务」），但只剩服务时任务不显示成 Running；不是服务的项不带这个字段。
  - `activeAt?: number`（2026-11-17）：非 service 的 command 最后一次观察到活动的毫秒时间。同会话命令共用时间，每分钟比较 agent 子孙 pid 集合、累计 CPU 增量（≥0.05 秒）、输出文件 mtime；首次只建基线，后续无活动保留基线时间，重启保留已存时间。没有进程或采样失败不改。子代理和服务不写；字段缺失按旧规则。跨机接受非负安全整数，未来压到接收时刻；仅此字段变化的快照最多每 60 秒发送一次，其他状态变化和显式失效即时发送。Mac 任务行追加「刚有动静」或整分钟／整小时没动静。
  - `label`：Stop 列出的 `description`（agent 写的用途），命令没写时用命令里的主程序名（跳过 `cd`、`taskpolicy`、`nice`、`grep`、`head` 这类外壳，`npm run x`、`go test` 带上子命令），都没有时为 `command` / `agent`。最多 40 字，经 `redact`；不给命令原文，也不给子代理的提示词，也不给 ID。
  - codex 任务和已关的任务为空数组。`GET /api/tasks` 和 `tasks` 实时帧的每个任务也带 `background`（同一形状），只对 `idle` 且最后一次更新在 12 小时内的任务读，其余为空数组；命令或子代理开始、结束时帧随之变化（帧最多 2 秒重读一次），App 借此把空闲但后台还在跑的任务显示成 Running，只剩 `service` 的不算。`displayState` 不因此改变，回报通知照常。
  - 整单搬到别的电脑的任务：同一形状，来自执行端约每五秒一次的状态快照，不是本机会话；字段为 `kind`、`label`、`startedAt`（和可选的 `service`、`activeAt`），两端都脱敏、`label` 最多 200 字。快照只在执行端的状态为 `running` 或 `idle` 时带，不变不发；发起端只在任务仍指向那台电脑、且快照的纪元与当前一致时采用。执行端一轮结束但后台还在跑时，这一行在列表里是非空数组、`column` 为 `running`、`columnReason` 为 `background`；后台跑完变空后恢复原来的归栏（有定时的回到 `waiting`/`scheduled`）。那台是否失联见 `computer.quiet`：它 quiet 期间上一份快照不当成还在跑，列表和详情的 `background` 都是空数组、`column` 也不按 `background` 算（那一行仍带 `computer.quiet: true`），它恢复后原样显示。`startedAt` 晚于本机当前时间时按当前时间算。旧版执行端不带时按空数组。
  - Mac App：详情输入框上方先一行「● 后台在跑 N 个」，下面每项一行：灰色小字「子代理」或「命令」，接着说明和跑了多久（时长到点自己重绘，不等帧）；超过 6 项时只列最早的 5 项，再加一行「还有 N 个」；窗口窄时只截说明，不截时长。列表里这样的任务显示 Running，鼠标停在行上提示「后台在跑：子代理 3 个、命令 1 个」。
- `actual`：任务会话实际在用的模型和档位，`{"model":"claude-opus-4-8","effort":"low","switched":{"from":"claude-opus-5-5"}}`；还没有回复过、找不到会话记录时为 null。来源是任务最新一行会话（已结束的也算）的会话记录：最后一条 assistant 的 `message.model` 和 `effort`（codex 取最后一个 `turn_context` 的 `model`、`effort`），跳过 Claude Code 自己的 `<synthetic>`；`effort` 记录里没有时为 null。会话里有过 `model_refusal_fallback`（Opus 的安全机制拦下回复，Claude Code 换了模型），并且现在的模型就是换上的那个时，带 `switched.from`（原来的模型），否则没有 `switched`。和 `model`、`effort`（开工时定下的）不同：被换了模型、恢复会话后强度按新模型重取，都只在这里看得出来。只在详情里给，`GET /api/tasks` 和 `tasks` 帧不带。
- `usage`（，老板在  定「按单统计花费」）：这一单花了多少 token、跑了多久，只在详情里给；没有任何会话和派单记录时为 null，旧 daemon 不给这个字段（App 当没有，不显示）。
  ```json
  "usage": { "tokens": 3210000, "input": 1200, "output": 85000, "cacheRead": 3000000, "cacheWrite": 123800, "activeMs": 3900000, "unknown": 2,
             "parts": [{ "kind": "task", "seat": "claude-opus", "model": "claude-opus-5-5", "runs": 1, "unknown": 0, "tokens": 3100000, "input": …, "output": …, "cacheRead": …, "cacheWrite": …, "activeMs": 3600000 },
                       { "kind": "dispatch", "seat": "codex-sol", "model": null, "runs": 2, "unknown": 2, "tokens": null, "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "activeMs": 300000 }] }
  ```
  - `parts` 按 `kind`（`task` 是任务自己的会话，含换过的旧会话和 Claude 子代理；`dispatch` 是这些会话用 aiw 派出去的单）、座位、模型分组，任务自己的排前面，再按 token 从多到少。`runs`：会话数或派单次数；`unknown`：其中读不到 token 的个数。`model` 读不到时为 null（aiw 转发到别的电脑的单记的是 `default`，也给 null）。
  - token 四项：`input` 未走缓存的输入，`cacheRead` 读缓存，`cacheWrite` 写缓存，`output` 输出（含思考）；`tokens` 是四项之和。一组里一处也读不到时 `tokens` 为 null（不是 0），四项为 0；顶层 `tokens` 是读得到的各组之和，全都读不到时为 null，`unknown` 是全部读不到的个数。App 有 `unknown` 时写「另有 N 处未知」。
  - `context`、`contextAt`（起每走一步都更新）：任务最新一行会话最近一次调用模型时的上下文 token 数和那次调用的时间，每次请求详情时从会话记录现读：最后一条主线程 assistant 消息的输入侧（输入 + 读缓存 + 写缓存，子代理的不算），codex 取最后一个 `token_count` 的 `last_token_usage.input_tokens`（已含缓存）。和换会话用的是同一个算法，只是那边在一轮结束时读一次、存进 `agent_sessions.contextTokens`；会话记录读不到（别的电脑上的、已被清掉）时退回这个存下的数和那一轮结束的时间；两样都没有（还没调用过模型）时都为 null。只给数，不给占比：任务会话的上下文窗口大小哪里都没记。Mac 和 iPhone 都写在任务标题下那行状态的末尾（Mac「· context 58K」，iPhone「· 上下文 58K」），点开的框里第一行再写一遍。超过 30 万（300,000，不含）时这一段（「上下文 301K」「context 301K」，连同前面的字）标红，等于或低于照旧，为 null 时不显示（老板  定 25 万，；；阈值是 App 里一个常量，不按模型分）。
  - `activeMs`：模型在干活的时间之和（Claude 取每轮的 `turn_duration`，codex 取 `task_started` 到 `task_complete` / `turn_aborted`，还没结束的一轮算到最后一行；派单取 aiw 账本的 `secs`）。派单和任务的时间会重叠（任务等派单时也在跑），顶层是直接相加，iPhone 写在「累计 … token」后面（「运行 1h 05m」），Mac 写在「… tokens in all」后面。一组的时间读不到时为 null。
  - 来源：任务每一行会话（`agent_sessions` 里 `logical='task:N'`）的会话记录，Claude 每条 assistant 消息按 `message.id` 只算一次（Claude Code 每个内容块各写一行、带同一份 usage），连同 `<会话>/subagents/*.jsonl`；codex 按 `token_count` 的累计值求增量，记到当时 `turn_context` 的模型上。派单从配置 `app.aiwState` 的 `seat-ledger.jsonl` 里 `session` 是这一单某个会话 ID（`sessionId` 或会话记录文件名里的 ID）的行读，跳过 `skipped_breaker`、`locked`；只有 `tokens.source` 为 `rollout` 的才有 token，转发到别的电脑跑的单（`executor: forward`）和 Claude、免费模型座位的单 aiw 不记 token，算未知，时间照算。别的电脑上的任务会话读不到时算未知。
  - 读到过的每一部分存进 `task_usage` 表（第一次用时建，不动别的表），会话记录被清掉以后照样显示；同一部分最多 5 分钟写一次。订阅制没有真实金额，也不换算成周额度百分比（额度只有整周的百分比，分不到单）。
  - `costUsd`、`costFrom`、`unpriced`（，）：按各家官方接口标准价把 token 折成美元，不是实付（订阅制没有真实金额），用来回答「这个需求按接口算要多少钱」。每组 `costUsd` = 四项 token × 该模型单价（价格表在 `src/agent/pricing.ts`：Claude 按 Anthropic 官方价，写缓存按 1 小时缓存即输入价两倍；OpenAI 按官网 272K 以内那档，不收写缓存、真有就按输入价），保留到 0.0001；`tokens` 为 null 或表里没有这个模型（免费座位、`opus` 这类别名）时为 null。`costFrom`：`model` 按这组自己的模型；`seat` 是派单只记了 `default`（转发到另一台电脑的单）时按 aiw `seats.json`（`app.aiwState` 的上一级，`seats.local.json` 覆盖）里这个座位配置的模型算——两台电脑用同一份座位配置，属推断；都没有时为 null。顶层 `costUsd` 是有金额各组之和，一组也没有时为 null；`unpriced` 是有 token 但没法折算的各组 token 之和。
  - 显示：iPhone 在「累计 … token」下面写「按官方接口价折算约 $12.34 · 另有 1.5K token 没法折算」，每组末尾加「· $1.23」，拆分下面一句说明「金额是按各家官方接口价算的，包月订阅实际没多付这么多。」（有按座位推断的再加一句）；Mac 写「≈ $12.34 at API list price · 1.5K tokens unpriced」，每组末尾同样加金额，脚注说明同上。旧 daemon 不给这几个字段时不显示。
  - 显示：标题下那行只写上下文（见上面 `context`），累计的 `tokens` 不再放在那里——它是每次调用的输入输出之和，每走一步都把整段对话再算一遍（九成以上是读缓存），开工几十秒就是上下文的几倍，老板当成了上下文（「会话刚开就 50k，然后马上就上快两百了」）。Mac：点标题行的上下文弹出框，依次是「Session context 58K now」、「3.2M tokens in all · 1h 05m」、每组（任务 / 派单、座位、模型、token、缓存、时长）和一句说明；`context` 为 null 时标题行退回写「3.2M tokens in all · 1h 05m」，好让框还点得开。iPhone：点标题弹出的框里依次是「当前上下文 58K」、「累计 3.2M token · 运行 1h 05m · 另有 N 处未知」、同样的拆分，最后一句说明累计是每一步的量相加、大多是读缓存；`context` 为 null 时标题行不写数。
- `timeline`：这个任务收到的话和它的回报，以及分身对回报的回复（`review`，即带 `tasks` 的 `reply` 事件的全文；事件带几个任务时只留讲这个任务的部分，见 design.md「任务回报不进聊天」，），按任务收到的先后排，最多最近 50 条（之前按 `at`）；带 `?from=<毫秒>`（：⌘K 搜到更早的一条时用；非负整数、不带前导零，其他参数或重复 400 `invalid`）时从全部条目里 `at` ≥ `from` 的第一条起给，比最近 50 条少时仍给 50 条：`heya`、`owner` 排在任务收到它的地方，已答完或中断的排在答它的那条 `report` 紧前（回报和它答的那批话同一时刻落库），正在处理的排在送进去的时刻，还在排队的排在最后；`review` 紧跟它答的那条 `report`（它之前最近的一条）。`at` 仍是每条写下的时间，所以不一定递增；按 `at` 自己重排的客户端照旧能用。`heya` 是分身用 `heya task start` / `heya task send` 发的（`start` 的说明算第一条），`owner` 是老板从 App 直接发的（不含「[老板直接发来]」标头；老板在 App 里用 New task 建的任务，第一条也是 `owner`，只有老板打的字，不含 heya 包在外面的说明和派单名单），`report` 是任务回报给分身的正文。每条 `text` 最多 4000 字，超出截断并在末尾加「…」。
  - `heya` 里分身往任务里补的话（`heya task send` / `heya task allow`，不含 `start` 的说明）另带 `note`：`relay` 是补充，`allow` 是改了派单名单，这时 `text` 只剩新名单（「写代码 不用；评审 codex；起草不用。」）。分身在老板开口的那一轮里发的再带 `cause: { eventId, at }`，是那句话在聊天里的 `in` 事件；之前的没有。App 把带 `note` 的显示成灰色提示行：「heya 补充：<text>」或「heya 改了派单名单：<text>」，有 `cause` 时附「你在聊天 HH:MM 说的」，点了跳到那条聊天消息。旧 daemon 不给 `note`，照旧当普通 `heya` 条目。
  - 结构化标记：`report` 条目可带 `screen`（`login` / `look`，会话启动停在弹窗上）或 `startExit: true`（Agent 一启动就退出、heya 连试五次后放弃的那条，App 在它下面给「体检」「发送反馈」）。App 按字段判断，不解析 `text` 的原文；旧 daemon 不带时没有对应按钮。
-  未扫描说明/附件：timeline 另含最近 100 条本任务的 privacy-attachment 事件，作为 kind=heya、at、text 展示，文字为「附件未扫描：<文件名>」；不把未扫描当作扫描通过。
- 回复某一条回报（）：`report` 条目带 `ref: "report:<requestId>"`，`review` 条目带 `ref: "review:<事件 id>"`。`owner` 条目在老板发话时指明了回的是哪一条，带 `reply: { "ref", "kind", "at", "text" }`：`kind` 是 `report` 或 `review`，`at` 是那一条的时间，`text` 是它开头最多 120 字（空白并成一个空格）；那一条已不在这个任务的回报或最近 50 条 `review` 里时只给 `{ "ref" }`。App 在 `owner` 气泡上面显示一行灰色引用，点了滚到那一条。
- 交给 heya（）：`report` 条目里有一行「交给 heya：」、紧接一个代码块时带 `handoff`，是代码块里的命令（去首尾空白，最多 4000 码点，只取第一处，`src/agent/handoff.ts`）。App 在这条回报下放「交给 heya」按钮，点了走 `POST /api/messages` 带 `handoff`（见「发消息」）；发出后按钮换成一行「已交给 heya，在主聊天里看结果」。
- 念（ 起， 删了）：`report` 条目不再有 `spoken`，任务提示词不再要求写「念：」，Mac 和 iOS 的「念」按钮、⌘'、「进入任务就念」开关都去掉了。旧回报和还按旧说明写的任务，代码块外最后一行「念：…」（最多 200 码点）照旧不上屏幕（`src/agent/report-end.ts`），也不再发给客户端。
- 成果：`report` 条目里代码块外单起一行的「成果：<绝对路径或 ~/ 开头的路径>」（`src/agent/outputs.ts`，每条回报最多 20 个，路径可用反引号或尖括号包着）从 `text` 里去掉，条目带 `outputs: <个数>`（没有时不带），不给路径。Mac App 在这条回报下放「N outputs」，点了打开成果页并只看这个任务的。路径只在本机的 `GET /api/outputs` 里给。
- `heya`、`owner` 条目另带（）`id`：和 `queue` 帧里同一条的 `id` 相同（请求的 rowid），App 据此不在时间线里重复显示排队栏已列出的话；`status`：`queued` 还没送进任务，`sending`、`sent` 是任务这一轮正在处理的，`answered` 这一轮已答完，`interrupted`、`uncertain` 是处理它的那一轮被打断或没正常结束。老板撤回的（`withdrawn`）不列。`report`、`review` 没有这两个字段。
- 普通文件条目有顶层 `files: [{"id","name","size"}]`，不含本机路径；图片条目有顶层 `attachments`，入站格式 `[{"id","mime","size"}]`，App 用 `GET /api/attachments/<id>` 取图：`owner` 条目是老板从 App 给任务发话时附的图；`heya` 条目是老板从 App 新建任务时附的图（`start` 的说明）。`text` 不含本机路径；没有附件时不输出字段；只有普通文件时 `attachments` 可为空数组。
- 任务不存在返回 404 `not-found`。

### 给任务发话：`POST /api/tasks/<id>/messages`

```json
{ "clientId": "<小写 UUID v4>", "text": "<0–10000 字；无附件时不能全是空白>", "attachments": ["<id>", "<id>"], "reply": "report:<requestId>" }
```

- `source` 可选，只接受 `composer`（输入框）或 `action`（按钮）。缺省是旧客户端直通。启用话题分流时，200 表示已持久接收，符合条件的输入框消息最多判定 5 秒（通常 1～2 秒）。待判项可用已有的排队接口撤回或立即发送。明确换话题时，原任务页显示子任务编号。带附件且有文字的输入框消息按文字判定（只有附件、文字为空白的，以及按钮、引用、回复都直通），判成新话题时附件随消息进子任务。待判期间附件归这条消息预留，别的消息用不了；附件不合法仍当场回 409 `attachment`。撤回待判项成功时，回包字段和普通撤回一样带回 `attachments`/`files`，附件转回撤回的设备；重复撤回已撤回的待判项回 404（普通撤回回 200）。待判期间文件失效的，消息照常送达并注明附件没送到。
- `quote` 可选：老板只回那一条里选中的一段，1–2000 字、不能全是空白，必须同时带 `reply`，否则 400 `invalid`。任务会话收到的引用换成「老板回复的是你之前这条回报里的这一段：」（`review` 是「…这条回复里的这一段：」）加这一段；时间线 `owner` 条目的 `reply` 另带 `quote`（整段）。
- `reply` 可选：老板这句话回的是这个任务时间线里哪一条，取那一条的 `ref`。格式只能是 `report:<1–200 字>` 或 `review:<正整数>`，否则 400 `invalid`；那一条不属于这个任务、已经不在（`review` 只认最近 50 条）时 409 `{"error":"reply"}`，这句话不发出，附件不占用。任务会话收到的正文在老板的话之后空一行接「[老板引用] 老板回复的是你之前的这条回报：」（`review` 是「老板回复的是 heya 对你的回报的这条回复：」），再把那一条的原文（最多 2000 字，超出加「…」）逐行加「> 」；图片和文件行在它后面。时间线的 `owner` 条目照旧只有老板的原话，另带 `reply`。同一 `clientId` 重发以第一次为准，不再检查 `reply`。

- 等同分身的 `heya task send`：只能发给 `running` / `idle` 的任务。任务收到的正文前加一行「[老板直接发来]」。
- `attachments` 可选，规则同「消息与事件的附件」：最多 20 个且不得重复，只能引用本设备上传、未使用、未过期的入站附件；同一 `clientId` 重试可引用自己已用的。带附件时 `text` 可省略或为空；无附件仍须非空文字。格式错误返回 400 `invalid`；附件不可用返回 409 `{"error":"attachment"}`，这句话不发出，任务状态不变。
- 占用附件和入队在同一事务内。同一 `clientId` 重试以第一次为准，不占用额外附件，不再检查这次带的附件。
- 任务会话收到的正文：老板的文字之后空一行，图片用 `[老板发来的图片] <绝对路径>`，普通文件用 `[老板发来的文件] <原名> <绝对路径>`，和主会话一致。
- 成功返回 200 `{"requestId":"app:<clientId>"}`；同一个 `clientId` 重发也返回 200，以第一次为准（不再检查任务状态）。
- 任务不在 `running` / `idle`：409 `{"error":"task-state","status":"<当前状态>"}`。任务不存在：404。
- 主导座位是 `private: false`（免费座位）时，`text` 里有密钥返回 400 `{"error":"prompt-secret","found":"<类型和线索>"}`，这句话不发出、附件不占用；规则同 `POST /api/tasks`。同一 `clientId` 已经发出过的仍按上一条返回 200。
- 回报照旧先回分身。这一批里有老板直接发来的话时，回报标头注明「这一轮是老板直接发起的」，并带上老板那句话的前 200 字（多句取最后一句）。

### 停止和关闭：`POST /api/tasks/<id>/stop`、`POST /api/tasks/<id>/close`

请求体为 `{}`。App 点按钮后先弹系统确认框，用户确认就是批准（老板自己发起，不再另发审批卡片）。

- `stop`：和 Discord 的 `/stop <编号>` 相同（Esc、作废它的审批、关 workspace、状态 `stopped`，给主会话排一条「[heya 任务 #N 已被老板停止]」）。只对 `running` / `idle` 有效。
- `interrupt`（`POST /api/tasks/<id>/interrupt`）：任务的 ■，只打断不关闭，见「排队与打断」。
- `go`（，`POST /api/tasks/<id>/go`）：放行一个在「等目录」的任务（列表和详情带 `dirWait` 的），这一轮不再等别的任务用完它的工作树，下一次分发就送进去。不弹确认框（Heya 的菜单项写明两边会同时改）。成功 200 `{"status":"<当前状态>"}`；任务没在等目录 409 `{"error":"task-state","status"}`；不存在 404。
- `close`：和分身批准后的 `heya task close` 走同一条收尾路径，状态 `closed`，并给主会话排一条「[heya 任务 #N 已被老板关闭]」。只对 `running` / `idle` 有效。
- 成功返回 200 `{"status":"<操作后的状态>"}`。已经是 `stopping` / `stopped`（对 stop）或 `closing` / `closed`（对 close）时也返回 200，便于重试；其他状态返回 409 `{"error":"task-state","status":"<当前状态>"}`；不存在返回 404。

### 重新打开：`POST /api/tasks/<id>/reopen`

（：已关闭 / 已停止的任务要能重新打开，续上原来的会话）。请求体为 `{}`，不弹确认框。只对 `closed` / `stopped` 有效。

-：本机任务原座位过不了 `seatAdmission` 时，尝试 `defaultLead(store)`，仍检查同一个 `taskLock`；默认座位通过才换过去（同步座位、运行类型、模型和强度），强制走 `why=seat` 的新会话并持久记录 rebrief。成功 `note` 说明「原来的模型（座位标签）用不了：准入原因，已换成 新座位标签 开新会话」。默认座位缺失或也不准入则拒绝并说明两边原因；带 `selection` 的指定模型任务同步新模型约定，并保留本机绑定和按量计费同意检查。`machine` 非空的跨机替身任务不换座位，准入失败只补原因。任务回到 `idle`，`closedAt` 清空，目录、机器不变（已清理的工作树按既有规则回原目录）；等老板发下一句才起会话。重开后给主会话排一条「[heya 任务 #N 已被老板重新打开]」。
- 能续上时（原会话是 Claude Code、说过话、座位还在且没停用、不是本地模型、本机任务的记录文件还在），原来那行会话带 `--resume` 起（`resumed: true`）；续不上时原会话保持结束，下一句开新会话，前面附「[heya 换了会话]」：任务开头的说明和之前做到哪里（`resumed: false`，`note` 是给老板看的一句原因）。
- 改动核对的基准（任务关掉一天后会被清掉）不在了就从重新打开时重取。
- 返回 200 `{"status":"idle","resumed":true}` 或 `{"status":"idle","resumed":false,"note":"…"}`；本来就开着（`running` / `idle`）返回 200 `{"status":"<当前状态>"}`，不带 `resumed`；`closing` / `stopping` 返回 409 `{"error":"task-state","status","note"}`；不存在 404。所有 `task-state` 拒绝均带 `note`：指定电脑没接、已交给另一台电脑的退役副本、本机模型绑定失败、座位准入失败（保留 `admitAi.reason`）及关闭/停止中。客户端优先显示非空 `note`，旧后台未带或空白时才回退状态文案。

- Anthropic 安全拦截：任务在「需要你」列返回 `displayState: "error"`、`destination: "ask"`、`stuck` 和 `destinationItem`。仅 Heya 的 Reopen 或任务输入框直接发话解除。由任务按钮提交的消息（`source: "action"`）在停住期间返回 HTTP 409，`error: "task-safeguarded"`，`safeguardCyber` 表示是否为网络安全拦截，`note` 给出本地化原因。

### 换模型：`PUT /api/tasks/<id>/seat`

。请求体 `{"seat":"<座位名>","effort":"<档位>"}`，`effort` 可省（取座位的档位），只能是 `EFFORTS` 里的值。只对 `running` / `idle` 有效。

- 可带 `"model":"<模型 ID>"`：这一单在这个座位上用这个模型，座位自己的不变（同新建任务的 `model`，只按 `MODEL_NAME` 校验）；本地座位只能是它自己的模型，否则 400 `model`。省掉时：还在原座位上（只改档位）沿用这一单现在的模型，换了座位取新座位的模型。
- 座位要是能带任务的（`claude` / `codex` 适配器）、没停用的（ 起共享/`private:false` 座位也能换过去）；模型按上一条取，没指定时是座位当前的模型（含 App 选过的账号默认）。任务行的 `seat`、`kind`、`model`、`effort` 当场改掉，列表和详情随之变化。
- 正在跑的一轮不受影响，到任务下一轮之前才换：
  - 同一类（Claude Code 换 Claude Code、codex 换 codex），两边都不是本地模型：会话带 `--resume` 用新模型重启，上下文保留（`resume: true`）。
  - 不同类或涉及本地模型：原会话接不上，下一轮前结束它（它还在后台干活时等它停下），新会话在新座位上开；新会话收到的第一批话前面先附一段「[heya 换了会话]」：任务开头的说明原文（含 heya 的规矩）和 `heya history trace` 同样的最近经过（`resume: false`）。
  - 还没有会话的任务直接按新座位开。
- 返回 200 `{"seat","kind","model","effort","changed","resume"}`；和现在一样时 `changed: false`，什么也不动。座位不认识 400 `seat`，不能带任务 400 `seat-lead`，停用了 400 `seat-disabled`，档位不对 400 `effort`，模型不对 400 `model`，多余字段 400 `invalid`（ 之前的服务端不认 `model`，App 只改档位时不带它）；状态不对 409 `{"error":"task-state","status"}`；不存在 404。
- 换好之前（会话还没重启或还没开新的）详情的 `actual` 为 null，App 显示新座位，不显示旧模型。
- 另一台电脑跑着的 exact 任务用同一个接口换模型：这类任务 `machine` 是 `peer:…`、`seat` 为 null、任务带 `selection`（`GET /api/tasks`、`tasks` 帧和详情都带，形状 `{"model":{"ns","id"},"effort"}`）。请求体为 `{"selection":{"model":{"ns","id"},"effort"}}`，`effort` 可为 null；按 `/api/task-options` 的模型表（和新建任务 exact 菜单同一份）和那台电脑的 offers 核对，改本机 `agent_tasks.selection`，不绑本机账号。返回 200 `{"selection","changed"}`；模型不在那台的清单 400 `model-missing`，强度不对 400 `effort-unsupported`，只有按量账号且没带同意 400 `metered-consent`，那台跑不了的类型 400 `unsupported-kind`，不是这种任务 400 `seat`，状态不对 409 `task-state`。改完立刻发一条 `selection` 信封给那台（执行端按消息相同的校验换），没连上时下一条消息的 `selection` 照旧生效。
- 途中换到按量计费的模型：请求体可带 `"meteredOk": true`（布尔，别的类型 400 `invalid`），是老板对**这一单、这一次换**按量付费的同意；App 只在目标是按量时先弹确认、确认后才带。
  - 跨电脑 exact 任务：offers 里这一档去掉 localOnly 后全是按量时必须带它，否则 400 `metered-consent`；那台没有 offers 可查时由那台判。通过后发起端记 metadata `task-metered:<任务 id>`（还没在那台开起来的任务，开单信封 `start-exact` 据此带 `meteredOk:true`），`selection` 信封带 `meteredOk:true`；订阅/免费的档即使带了也不记、不往下带。执行端只认 `selection` 信封上的 `meteredOk`：据此解析到按量账号，换成功后在执行端记 `task-metered:<它那边的任务 id>`（关掉再开按它重新落座）；之后每条消息带同一个 selection，与当前相同不再解析，照常执行。消息信封自带的 `meteredOk` 不算数，消息里换成另一个按量选择（含同模型另一档）一律回 `selection-refused`（`metered-consent`），话照常按当前模型执行；起始时的按量同意也不用于途中另选。
  - 本机任务（`seat` 换座位）：后台对按量座位本来就不拦，现在也不拦；带 `meteredOk:true` 且这单有模型合同（`selection`）、新座位确实要按量同意时记 `task-metered:<id>`，关掉再开不再被拒。不带时照旧能换，但关掉再开会因 `metered-consent` 不能重开。
  - 不继承：别的任务、子任务、定时任务不读这条同意；整单搬家照旧发 `meteredOk:false`（`src/computers/move.ts`），目标端需要按量就拒收。
  - 旧版本： 之前的服务端不认 `meteredOk`，回 400 `invalid`，不会误换；旧版执行端不看信封上的 `meteredOk`，按量就回 `selection-refused`，发起端把 selection 改回它在用的那个，时间线写原因，任务继续。旧 App 不带这个字段，行为和以前一样。

### 改目录：`PUT /api/tasks/<id>/cwd`

请求体 `{"cwd":"<绝对目录>"}`，校验同新建任务的 `cwd`（存在的绝对目录，不进 heya 私有状态目录）。只对本机 `running` / `idle` 的任务有效。

- 任务行的目录当场改掉、`cwdAuto` 清掉；改动统计从这时重新起算。
- 正在跑的一轮不受影响。目录真的变了而任务有会话时，下一轮之前结束它（它还在后台干活时等它停下），新会话在新目录开，先收到「[heya 换了会话]」那段说明，里面写明现在的工作目录。
- 给的就是现在的目录：是推断的就记成确定的（`changed: true`、`restart: false`），本来就是确定的什么也不动（`changed: false`）。
- 返回 200 `{"cwd","changed","restart"}`。目录不对 400 `cwd`，私有目录 400 `cwd-private`，多余字段 400 `invalid`，跑在另一台 Mac 上 400 `task-machine`；状态不对 409 `{"error":"task-state","status"}`；不存在 404；服务尚未准备好 503 `busy`。
- 详情的 `task` 多一个 `cwd`（完整路径），给这个菜单用；`dir` 仍是最后一段。

### 只读终端：`GET /api/terminal?session=<main|task:N>`（SSE）

- 打开后 daemon 每 2 秒读一次这个会话的画面（`herdr agent read`，上一次读完再隔 2 秒，单次 5 秒超时），经 `redact` 后推送；不进路由器的派发队列。只脱敏密钥，不遮老板消息和路径。
- 帧：
  - `event: screen`：`{"session":"main","text":"<画面>","at":…}`。只在画面变化时推；连上后先推一帧。最多最近 120 行、64 KiB，超出从开头截掉。
  - `event: ended`：`{"reason":"replaced"|"gone"|"closed"}`，随后服务端关闭这条流。`replaced`：别的连接开始看终端；`gone`：会话没了（任务结束、换会话时旧分身退出等）；`closed`：daemon 关闭。
  - 心跳和聊天流一样。没有 `id`，不补发。
- 全局同时只有一条终端流：新的连上，旧的收到 `ended: replaced`。连接断开即停止读取，没人看就不读。
- 终端流不占「每台设备 2 条 SSE」的名额，也不算 Bark 门控里的活跃事件流；仍计入全局 32 个连接。
- `session` 不合法返回 400；会话不存在或没有在跑的分身返回 404。关闭中、停止中的任务也算没有在跑。打开时读 herdr 失败返回 503 `busy`，App 稍后重连。

### 任务页的终端：`GET /api/tasks/<id>/terminal[?lines=N]`

 起。每次请求读一次这个任务所在 hc 终端的画面（同 `herdr-core read`，经 `redact` 只脱敏密钥），读完就完，daemon 不留查看者、不轮询。2026-11-04 后，App 不再显示画面：Mac 版点「Open in Terminal」时请求一次，只用 `attach` 接入；iOS 不调用。和上面的终端 SSE 共用读取队列（一次只读一个），互不顶替。

- `lines` 可选，1～2000，默认 120：画面加最近的历史，取最后 N 行，最多 256 KiB（超出从开头截掉）。别的查询参数 400。
- 有活着的终端：200 `{"state":"live","terminal":"heya-task-281-6f5aee9f77","text":"<画面>","at":…,"host":"<daemon 所在电脑的主机名>","machine":null,"attach":{"session":"heya","bin":"/Users/…/.local/bin/herdr-core","ssh":null}}`
  - `machine`：任务开在别的电脑上时是那台的名字（`--machine`），本机为 `null`。
  - `attach`：接入用。本机任务：`HC_SESSION=<session> <bin> attach <terminal>`。别的电脑上：`ssh -t <ssh> 'HC_SESSION=<session> <bin> attach <terminal>'`（`session` 是 `heyar`）；那台已不在 `heya computer` 登记里时 `ssh`、`bin` 为 `null`，接不了。Ctrl+\ 分离，任务照常。
  - `host`：Mac App 拿它和自己所在电脑的主机名比：不同（例如经 ssh 隧道连别的电脑上的 heya）就只给看、不给接入。
- 没有活着的终端（任务已关、已停、会话没起来或换会话中）：200 `{"state":"none","status":"<任务状态>"}`。
- 任务不存在 404；读 hc 失败或超时（5 秒，含连不上别的电脑）503 `busy`，App 下一轮再试。

### 任务的实时终端：`GET /api/tasks/<id>/live`（SSE）与输入

 起（设计见 design.md「Heya iPhone 打开任务的真实终端」）。daemon 用 herdr-core 的成帧接入（`terminal.attach`，`src/agent/hc-attach.ts`）把任务的 hc 终端原样转给手机；只给 `agent.runtime` 为 `hc` 的部署。只开放 `running` / `idle` 任务的终端，主会话和别的终端不行。别的 Mac 上的任务经 ssh 接那台的 hc（同 `heya computer sessions`）。

- `GET /api/tasks/<id>/live?cols=<20–400>&rows=<5–200>&mode=watch|control`（`mode` 省略为 `watch`；多余或重复参数 400）。
  - `watch`：hc 的 `observe`，打不了字、不改尺寸；按终端自己的格子画（`hello` 里的 `cols`/`rows`），尺寸变了推 `size`。`cols`/`rows` 只在 `control` 用。
  - `control`：接管。按手机的格子接入，hc 规则是最后一个活跃的人定窗口大小，所以 Mac 上的窗口会跟着变，Mac 点一下就恢复。每个任务同时只有一条，新的顶掉旧的（`ended: replaced`）。两分钟没有输入、尺寸或按键就结束（`ended: idle`），App 退回只看。开始和结束各记一行日志，任务时间线记一条「老板在 Heya 上接管了这个任务的终端 N 分 M 秒」（`src/store/task-takeovers.ts`，只记设备和时长）。
  - 帧：`event: hello` `{"stream":"<流 ID>","mode","cols","rows","status","at"[, "idleMs"]}`；`event: data` `{"b64":"<终端字节>"}`（首帧是整屏，之后是增量；**不经 `redact`**，切开转义序列会花屏，只给老板设备）；`event: size` `{"cols","rows"}`；`event: status` `{"status":"working|blocked|idle|done|unknown"}`（2 秒查一次，变了才推）；`event: ended` `{"reason":"replaced|gone|closed|idle"}` 后关流。没有 `id`，不补发。
  - 流控：手机这条连接写得出去才给 hc 还 CREDIT，慢了 hc 自己重画，daemon 不攒字节。全局最多 4 条，多了顶掉最早的。独立的 SSE 集合，不占聊天流名额。
  - 任务不在跑 404；接不上 hc 503 `busy`；设备不是 active 403 `revoked`；吊销后流立即断。
- `POST /api/tasks/<id>/keys` `{"keys":[…][, "stream"]}`：1–8 个；带 `stream` 时只认这条还开着的流（App 总是带，重连前排队的键不会落到新连接上），只认 `esc tab shift+tab up down left right enter backspace ctrl+c 1–9 y n`（hc `terminal.keys`，按程序当前键盘模式编码）。要这台设备对这个任务开着任一条流，否则 409 `no-stream`。204。
- `POST /api/tasks/<id>/live/paste` `{"stream","text"}`：把一行字填进去、不按回车（bracketed paste），≤ 4000 字，不能带控制字符（换行、Tab 除外）。`watch` 流用一次短接入、按终端原尺寸写完就走；`control` 流直接写。204。给「卡住时只填不回车」用；平时发话照旧走 `POST /api/tasks/<id>/messages`。
- `POST /api/tasks/<id>/live/input` `{"stream","seq","b64"}`：接管时的原始按键，只收 `control` 流（`watch` 409 `watch-only`）；`seq` 必须递增（409 `stale`），解码后 1–4096 字节，每条流每秒最多 50 次（429 `rate`）。204。
- `POST /api/tasks/<id>/live/resize` `{"stream","cols","rows"}`：只收 `control`，范围同上。204。
- 别人的流、已结束的流、别的任务的流一律 409 `no-stream`。日志只记设备、任务、条数，不记按了什么、填了什么。

### 记忆卡片

卡片 JSON：

```json
{ "id": 12, "kind": "preference", "subject": "…", "content": "…", "when": "…", "createdAt": …,
  "hits": 3, "lastHitAt": …, "archivedAt": null, "purgeAt": null }
```

- `when` 是想起时机（库里 `recallWhen`），没有时为 `null`；`lastHitAt` 没有时为 `null`。归档的卡片 `archivedAt` 有值，`purgeAt = archivedAt + 15 天`，App 据此显示「还剩 N 天」。

#### `GET /api/memory`、`GET /api/memory?q=<词>`、`GET /api/memory?archived=1`

- 不带参数：全部未归档卡片，按 `createdAt` 倒序。
- `q`：同 `heya memory search` 的匹配规则（空白分隔最多 8 个词，拆成词和两字词，任一命中就算，每个词都命中的排前面，再按分数和时间排，最多 20 条），但不用别名表，也不计命中次数。
- `archived=1`：全部归档卡片，按 `archivedAt` 倒序。不能和 `q` 同用（400）。
- 返回 `{"cards":[…]}`。

#### `PATCH /api/memory/<id>`

```json
{ "kind": "fact", "subject": "…", "content": "…", "when": "…" }
```

- 字段都可选、至少一个；未知字段返回 400。校验、脱敏和新增一样（`subject` 一行 ≤ 200、`content` ≤ 2000、`when` 一行 ≤ 200，空串存 `null`），不合法返回 400 `invalid`。
- 原位修改：编号、`createdAt`、`hits`、`lastHitAt` 不变；内容真有变化时 `memoryVersion` 加一，和修改同一事务。
- 返回 200 `{"card":{…}}`。不存在 404；已归档 409 `{"error":"archived"}`。

#### `DELETE /api/memory/<id>`

- 归档（不是物理删除）。返回 200 `{"card":{…}}`。已归档也返回 200。不存在 404。
- 归档区最多 200 张：归档后超出时，在同一事务里从最早归档的开始物理删除。

#### `POST /api/memory/<id>/restore`

- 请求体 `{}`。取消归档，`memoryVersion` 加一。返回 200 `{"card":{…}}`；未归档也返回 200。不存在（含已过 15 天被清掉）404。

#### 清理与 CLI

- 每日清理删除 `archivedAt < now − 15 天` 的卡片，并执行归档区 200 张上限。
- `heya memory edit <id> <kind> <subject> <content> <when>`：按位置取参、整卡替换（编号、命中计数不变），规则同上；成功输出 `{"id":N}`。物理删除仍只有 `heya memory rm`。

## 座位

以下接口沿用签名、设备状态检查、连接上限、超时和 64 KiB JSON 请求体上限，与 `POST /api/messages` 相同。换主会话仍通过 `POST /api/messages` 发 `/seat <名>`、`/model …`、`/effort …`。

### `GET /api/seats`

返回 200：

```json
{
  "seats": [
    { "name": "claude-opus", "label": "Opus 5.5", "short": "Opus", "adapter": "claude", "model": "opus", "effort": "high", "cost": "paid", "private": true, "canMain": true, "canLead": true, "local": false, "hereOnly": false }
  ],
  "main": { "seat": "claude-opus", "label": "Opus", "model": "opus", "effort": "high" },
  "roles": { "write": ["claude-opus"], "review": [], "draft": [] },
  "models": {
    "claude": [{ "id": "claude-opus-5-5", "label": "Opus 5.5", "efforts": ["low", "medium", "high", "xhigh", "max"], "defaultEffort": null }],
    "codex": [{ "id": "gpt-6.1-sol", "label": "GPT-6.1-Sol", "efforts": ["low", "medium", "high", "xhigh", "max", "ultra"], "defaultEffort": "low" }]
  }
}
```

- `models.seats`（2026-10-30 扩展）是按座位名分组的 `ModelOption[]`，客户端优先使用，适用于所有座位；配置白名单不含档位时 `efforts: []`、`defaultEffort: null`。固定模型也返回单项；无清单返回空数组。旧 `claude` / `codex` 字段保留兼容。
- `models`（）是座位页模型菜单能选的模型，按 adapter 分：`claude` 是 heya 写死的四个（Opus、Sonnet、Fable、Haiku 的最新版）；`codex` 是 `codex debug models` 里 `visibility` 为 list 的、按 `priority` 排前 4 个，带它们各自支持的档位。Codex 的清单由 daemon 在后台取，一天取一次，失败 10 分钟后再试；还没取到时为 `[]`，所以第一次请求可能是空的。
- `adapter` 为 `claude`、`codex` 或 `aiw`；`cost` 为 `paid` 或 `free`。`private` 表示能否接收私密内容；`canMain`、`canLead` 表示能否当主会话、任务主导。
- `short`（）是 App 座位卡片和头像用的短名，配置 `seats.<名>.short`（非空，最多 12 码点）；没配时不带这个字段，App 用 `label` 里「 · 」之前的部分。
- `model`、`effort` 未配置时为 null。`main` 取当前主会话的座位；轮换后、下一个会话开起来之前取它将继承的座位（`/seat` 换上的那个，），从没有过会话时取配置默认座位；模型和档位优先取会话行的覆盖值，其次取座位默认。没有可用的当前座位时 `main` 为 null。
- `local: true` 表示配置了 endpoint；接口不返回 endpoint、主机名、端口或加载状态。
- `pick`：行名是别名（如主聊天的 `claude-opus`）时，它代表的全名 `agent/account:model@effort`；行名本身就是全名时不给。App 的换模型菜单按它认出任务所在账号的那一行。
- `billing`：座位背后账号的计费类别 `subscription`、`free`、`credits` 或 `metered`（同一凭据身份取最贵的一类，和新建任务格子同一算法）；能对上 Agent 名录的座位才带，旧服务器不带。任务页换模型菜单据此给按量座位标「按量」、点了先确认，确认后 `PUT /api/tasks/<id>/seat` 带 `meteredOk:true`。`cost` 的 `paid`/`free` 不变。
- `hereOnly`：`true` 表示这个座位只能在这台跑（用这台的账号登录、经这台的通道连模型，或 native-api），`POST /api/tasks` 把它派到另一台会回 `machine-account`；只用本地模型、另一台也有同名座位的不算。新建任务据此把冲突的电脑或模型置灰，旧服务器不带这个字段时当 `false`。
- 启用 Agent 名录后：座位表里同一个模型和强度有四个名字（规范名 `agent/账号:模型@强度`、派单工具的可写/只读/纯文字三行 `agent-…`），另有旧座位名和历史任务的主导名。`seats` 照旧全列（任务、分工带的名字要能查到显示名），但 `canMain` 只在每工具账号一行上为 true，不跨工具按身份合并，当前主聊天那一行始终为 true；`canLead` 对同身份和启停组优先保留 CLI。代表行选择：主会话所在账号用主会话自己的名字，其余用账号存的默认模型，没存时用清单里的第一个模型和第一档；名录座位没配 `short` 时给去掉工具名的 label（如「Claude 订阅 · Fable 5.2」）。`GET /api/seats/status` 的 `switchable` 同样只在每个账号一行（那一行的可写 `agent-…`）上为 true，任务的派单菜单因此一个账号一行。
- `roles` 是数据库覆盖值，尚未修改时用配置默认值。朋友的 Mac（座位由账号排出）只有朋友改过的角色用覆盖值，其余跟推荐顺序走；这时多两个字段：`recommended`（推荐顺序，三份列表）和 `suggested`（朋友改过、推荐顺序在那之后又变了、和朋友的顺序不同的角色名，如 `["draft"]`，Heya 在这些角色上出「有新的分工建议」）。写了 seats 的配置不带这两个字段。没有配置 seats 时固定返回 `{"seats":[],"main":null,"roles":{"write":[],"review":[],"draft":[]}}`。

### `GET /api/seats/local-status`

只查询带 endpoint 的座位，返回 200：

```json
{ "seats": [{ "name": "local-qwen", "state": "loaded" }] }
```

`state` 为 `loaded`（配置的模型已加载）、`not-loaded`（服务可达，模型未加载）、`unreachable`（连接失败、超时或状态响应无效）。没有本地座位时返回 `{"seats":[]}`。只读查询 `/api/ps`，已有隧道就复用，否则临时开隧道、查完关闭，不加载或卸载模型。服务端缓存结果 60 秒，并发请求共用一次查询；失败也缓存，不返回连接细节。

### `PUT /api/seats/roles`

请求整份替换三类派单顺序：

```json
{ "roles": { "write": ["codex", "claude-opus"], "review": ["qoder"], "draft": [] } }
```

三份列表都必填，每份最多 10 项、不可重复，名字必须在 seats 中；支持三种 adapter。空列表表示该角色不用座位。格式不对返回 400 `{"error":"invalid"}`，不修改原值。

成功返回 200 `{"roles":{"write":["codex","claude-opus"],"review":["qoder"],"draft":[]}}`。守卫立即读取新名单；已启动主会话的人设到下次启动才更新。

朋友的 Mac 上：和推荐顺序一样的角色交回推荐（以后跟着推荐变）；这次改了的角色归朋友，记下现在的推荐顺序；归朋友、这次没改的角色保留原来记的推荐顺序（建议还在）。所以「用建议的顺序」「恢复推荐分工」都是把推荐顺序 PUT 回来。

### `PUT /api/seats/disabled`（）

老板自己开关某个座位（design.md「座位开关」），不需要审批：

```json
{ "name": "codex", "disabled": true }
```

- 只认这两个字段，`disabled` 为布尔值，否则 400 `{"error":"invalid"}`；`name` 不在 seats 中返回 400 `{"error":"seat"}`。
- 委托统一暂停服务，可切配置里的座位；来源暂停时回 409 `source-paused`，须先恢复来源。暂停写 heya.db，aiw 派生写失败记日志并在下次启动重写，准入立即生效。
- 成功返回 200 `{"name":"codex","disabled":true,"changed":true}`；本来就是这个状态时 `changed` 为 false。停用写 pauses 的 `seat:<名>`，启用删除该行；aiw 的 disabled 从暂停派生。
- 每次开关记一行 `logs/seats.log`（时间、座位、开或关、是否变了、来源 `app`），daemon 日志另记设备 ID 和结果。主会话下一批消息前附一行「[heya 设置] 老板改了座位开关：…」。

### `PUT /api/seats/model`（）

老板给 Claude Code 或 Codex 座位选模型和档位（design.md「座位选模型」），不需要审批：

```json
{ "name": "codex", "model": "gpt-6-astra", "effort": "high" }
```

- 只认这三个字段，都是字符串，否则 400 `invalid`；`name` 不在 seats 中 400 `seat`；没有配置可选模型的派单/本地座位 400 `seat-model`；`model` 不在 `GET /api/seats` 的 `models` 里（座位现在用的模型除外）400 `model`；`effort` 不是这个模型支持的档位 400 `effort`；无档位模型必须传 `""`。执行端同步未确认返回 503 `model-sync`，同座位保存中返回 503 `seat-busy`，均不更新数据库。
- 已切换的名录写 `agent_choice` 的账号默认并立即改运行表：之后开的任务、主会话下一个新会话用它；正在跑的会话不变，到重启或换会话时才用上。主会话行里用 `/model`、`/effort` 改过的值仍然优先。
- aiw 本地配置（`aiwConfig`）里列着这个座位时，同时写 `seats.<名>.model`、`seats.<名>.effort`，派过去的单也用它；只改这两个键，排版不动。文件读不到、写不进去返回 503 `aiw-config`，两边都不改。没列着的座位（如 `claude-opus`）只改 heya。
- 座位名跟着模型走：之后 `GET /api/seats` 里这个座位的 `label`（和 `main.label`）带「 · 」的换掉后面一段，否则整个换成模型名、`short` 取第一个词；`name` 不变。选的是清单外的现用模型时名字不动。
- 成功返回 200 `{"name":"codex","model":"gpt-6-astra","effort":"high","aiw":true}`，`aiw` 表示 aiw 的配置也改了。每次记一行 `logs/seats.log`，daemon 日志另记设备 ID 和结果。

### `PUT /api/dispatch`（）

老板自己开关派单（design.md「Heya Mac 座位页」），等于在终端里打 `aiw off` / `aiw on`，不需要审批：

```json
{ "off": true, "for": "2h" }
```

- `off` 必填，布尔值。`off` 为 true 时可带 `for`：`midnight`（到本地下一个零点，默认）、`2h`、`forever`（直到再打开）；`off` 为 false 时不能带 `for`。其余字段或取值返回 400 `{"error":"invalid"}`。
- 关：写 aiw 状态目录（配置 `app.aiwState`）里的 `dispatch.json`，格式同 aiw 的 `dispatch.py`（`off`、`until`、`since` 是秒，另有 `host`），权限 600；开：删掉这个文件，本来就开着也返回 200。
- 成功返回 200 `{"off":true,"until":<毫秒或 null>}`，开着时是 `{"off":false,"until":null}`。之后 `GET /api/seats/status` 的 `dispatch` 跟着变。
- 没配 `aiwState` 或写不进去，返回 503 `{"error":"aiw-state"}`。
- 每次开关记一行 `logs/seats.log`（时间、`dispatch` 为 `off`/`on`、到期时间、来源 `app`），daemon 日志另记设备 ID 和结果。
- 只管这台 Mac：aiw 的钩子在本机会话每条消息前读这个文件，关着就注入「[派单已关闭]」。heya 自己的主会话和任务不经 aiw 的钩子，不受影响。

### `POST /api/tasks`

老板直接开任务，无需主会话在线。请求字段与 `heya task start` 相同，`allow` 改用对象：

```json
{
  "title": "修复登录",
  "prompt": "核对登录失败原因并修复",
  "attachments": ["<id>", "<id>"],
  "cwd": "/work/project",
  "seat": "codex",
  "allow": { "write": "claude-opus", "review": "qoder", "draft": null },
  "model": "example-model",
  "effort": "high"
}
```

- `prompt` 无附件时必填，带附件可省略或为空；`title` 可选（），两者沿用 CLI 校验（标题最多 100 个 UTF-16 码元、不可换行；说明最多 50000 个 UTF-16 码元，无附件时说明不可全空白，标题不可全空白）。请求仍受 64 KiB 上限约束。
- 不带 `title` 时，先用说明的第一行（去掉首尾空白，超过 40 字截断加「…」）当标题，再起一个短标题，只能起一次；起好后 `GET /api/tasks` 和 `tasks` 帧里的 `title` 跟着变。配了 `app.suggest.model` 时由这个小模型在建单后当场起（只发说明开头 500 字，先脱敏；10 秒超时，没起成隔 3 秒再试一次，一般 2 秒左右就有），任务不再管起名；没配时任务开工前用 `heya task title "<标题>"` 自己起。都没起成就一直是临时标题。只有附件没有说明时，用第一个附件原名（旧附件无原名时用「新任务」）作临时标题，由任务看过附件后自己起。带了 `title` 的任务不会再改。
- `attachments` 可选，规则同「消息与事件的附件」：最多 20 个且不得重复，只能引用本设备上传、未使用、未过期的入站附件。带附件时 `prompt` 可省略或为空。格式错误返回 400 `invalid`；附件不可用返回 409 `{"error":"attachment"}`，不建任务。任务会话收到的说明正文在文字后空一行，每图一行 `[老板发来的图片] <绝对路径>`，每个普通文件一行 `[老板发来的文件] <原名> <绝对路径>`（原名经 `neutralize` 防伪标头）。
- 新建任务没有 clientId：附件在任务创建成功时占用，创建失败不占用。成功后用同一批附件重试会再建一个任务，原附件已不可再用（409 `attachment`），App 应先重新上传。
- `cwd` 可选；显式指定时须为存在的绝对目录或 `~/…`（按 heya 这台 Mac 的 home 展开；Mac 版 Heya 选了自己 home 下的文件夹就这样发，另一台 Mac 上的 Heya 也能对上同名文件夹），不可进入 heya 私有状态目录（共享任务目录除外）。不给时heya 按标题和说明推断：说明里写了本机 home 下某个仓库的路径（`~/…` 或绝对路径），或标题点了项目档案、用过的任务目录里某个项目的名字，就开在那个仓库；拿不准、两处一样多、路径和标题对不上、或推到 heya 私有状态目录时，仍是共享任务目录。推断出来的任务在列表和详情里带 `"cwdAuto": "path"|"name"`（靠路径还是名字认出的），给了目录或默认目录的不带。跑到另一台 Mac 的任务不推断。
- `seat` 须能当任务主导。可用旧字段 `kind: "claude"|"codex"`，不能与 `seat` 同时提供；未指定时沿用 CLI 默认：`seat`、`kind`、`model` 都没给时由 Main chat 的座位主导（同 `GET /api/seats` 的 `main.seat`；模型取座位的，档位给了 `effort` 就用给的，没给取座位的），不能主导时沿用旧无座位行为；暂停时拒绝开单，不能靠退回默认模型绕过。
- `model`、`effort` 在座位默认值上覆盖；合法值和错误码沿用 `parseTaskStart`。`effort` 为 `low`、`medium`、`high`、`xhigh`、`max`、`ultra`（2026-10-30 加 ultra；Codex 原样传，Claude Code 最高到 max，给 ultra 时用 max）。
- `allow` 可省略；省略的角色取当前派单顺序首项，没有则为 null；派单总开关关着时（`aiw off`、`PUT /api/dispatch`）省略的角色都为 null。对象内每个值是存在的座位名或 null（不用），至少提供一个角色，不接受 CLI 的字符串写法。
- 密钥检查（2026-10-30）：`seat` 是 `private: false`（免费座位）时，`prompt` 里有密钥返回 400 `{"error":"prompt-secret","found":"API_KEY（ghp_…，38 字符）"}`，不建任务、附件不占用。`found` 只有类型和线索（首字符或 key 前缀加长度），从不含值；个人信息和 `privacy.words` 不查（老板自己写的）。私密座位、没写 `seat` 的任务不查。检查出错返回 400 `prompt-check`。
- 成功返回 200 `{"id":123}`。`GET /api/tasks` 的任务项带 `seat`（旧任务为 null），以及开工时定下的 `model`、`effort`（；座位和请求都没给时为 null），任务回报仍进入主会话。
- 可带 `"computer"`：省掉时照旧由 heya 按各台空闲程度挑；`"local"` 固定在这台（接口所在的电脑）；其余是 `GET /api/computers` 里某台的 `id`，固定在那台，不按负载改派。那台开不了时整单不建，回 400，错误码：`computer`（不认识这台或值不合法）、`computer-off`（这台没开跨电脑或读不到规则文件）、`computer-offline`（那台离线/读数过期）、`computer-full`（名额满）、`computer-agent`（那台没有准备好的 Claude/Codex）、`computer-repo`（那台没有这个项目）、`computer-dir`（选的目录不是 ~/code 下的项目，那台不一定有）、`computer-key`（要发版签名私钥而那台没有）、`computer-busy`（那台内存紧张）、`computer-files`（带了附件：附件只能在这台开）、`computer-lock`（锁定任务只能在这台开）、`machine-account`（选的模型只有这台能用）。建成后交过去那台又拒收的（启动失败、规则对不上），任务停下，详情时间线写明原因，不改在这台做。
- 校验失败返回 400 `{"error":"<原校验代码>"}`，如 `title`、`prompt`、`cwd`、`cwd-private`、`seat`、`seat-lead`、`seat-disabled`（主导座位或 `allow` 里的座位已停用）、`seat-kind-conflict`、`allow`、`kind`、`kind-unsupported`、`model`、`effort`，以及上面的 `prompt-secret`、`prompt-check`。`allow` 省略的角色由分工选择器决定，迁移后的 fallback 保留原顺序。分类最多多等 5 秒，判不出走默认；任务返回 pick 理由。可传 `privateWork:true` 标明隐私（扫描也会判断，false 不覆盖扫描结果）。未鉴权沿用 401；服务尚未准备好返回 503 `busy`。

- 锁定（2026-11-09，，设计见 `docs/design/tasks.md`「锁定任务」）：带 `lock: {"makers":["deepseek", …]}` 开一张只让这些厂商的模型干活的单，只有老板在 Heya 新建时能锁。`seat` 必须是锁内厂商能主导、在用的座位（否则 400 `lock-seat`），`makers` 不合法 400 `lock`。主导座位不要求私密：起共享/`private: false` 的 Claude Code/Codex 座位（如小浣熊账号池）也能主导锁定单，与 一致；派单、出口、隐私等其余卡口照旧。锁定单不跨机、不调小模型起标题（标题为「锁定任务」直到任务自己起名）、`allow` 只留锁内派单座位（省略时三个角色都给锁内全部派单座位）。锁写进 `task_locks` 后改不了、删不了。

### `GET /api/tasks/dirs`（2026-10-28）

新建任务的目录菜单用：`{"dirs":["/Users/me/work/project", …]}`。是任务用过的工作目录的完整路径，最近用过的在前，去掉默认任务目录和现在已不存在的，最多 8 个。直接从任务记录算，iPhone 和 Mac 共用。照旧验签；服务尚未准备好返回 503 `busy`。

### `GET /api/tasks/lock`

新建任务的「锁定」菜单用：`{"makers":[{"maker":"deepseek","label":"DeepSeek","lead":["deepseek-lead"],"dispatch":["deepseek"]}, …],"notice":["…", …]}`。`makers` 按座位表的 `maker` 分组，跳过停用的座位和没写 `maker` 的座位；`lead` 是能主导任务的座位（含 起 `private: false` 的 Claude Code/Codex 座位，如小浣熊账号池），`dispatch` 是能派单的座位。`notice` 是锁挡不住的事，开单前给老板看。

锁定单在别的接口里：任务项带 `locked: {"makers":[…]}`；时间线的回报不带 `handoff`；`POST /api/messages` 带 `handoff` 指向锁定单返回 409 `locked`；`PUT /api/tasks/<id>/seat` 换到锁外座位返回 400 `lock-seat`；回报提醒只写「锁定任务」，不带标题。

## 首页（2026-10-27）

首页三屏（「待你拍板」、座位、后台任务；任务列表；任务详情）用到的接口。照旧验签，设备必须 active；新增字段和接口旧 App 可忽略；看过标记接口只记录老板已看到的版本。

### 座位状态：`GET /api/seats/status`

```json
{ "seats": [
    { "name": "codex", "state": "working", "working": 2, "error": null, "errorAt": null, "until": null },
    { "name": "qoder", "state": "error", "working": 0, "error": "503", "errorAt": …, "until": null },
    { "name": "doubao", "state": "paused", "working": 0, "error": null, "errorAt": null, "until": … } ],
  "dispatch": { "off": false, "until": null }, "dispatches": [], "dispatchToday": [] }
```

- `dispatches`：会话派出去的单，每项为 `{owner,seat,repo,ro,state,startedAt,timeout?,activity?,endedAt?,error?}`。先按 aiw 的 `session` 查 `agent_sessions.sessionId`（含已轮换/结束行）：`main` → `owner:{kind:"main"}`，`task:<N>` → `{kind:"task",task:N}`；否则查本机 owner-sessions 目录（沿用 owner-sessions 的 home/host 选项），目录名匹配则为 `{kind:"session",session:"<GET /api/sessions 的 id>"}`。对不上不列，座位计数不受影响。
- 派单只认本机 `host`：在途还须 pid 活着，`state:"running"`、`startedAt` 为 started 转毫秒、`timeout` 为秒；账本 `ok` 是 `done`，其他非中性结果为 `error` 并带同座位的短 `errorLabel`。`endedAt` 为 ts 毫秒、`startedAt` 为 ts 减 secs；不返回原始错误。`interrupted/skipped_breaker/locked` 不列。在途记录的 `run_dir` 已出现在账本里（aiw 先记账、稍后才删 inflight）时按已结束算，不再列为 running。结束记录只留最近 6 小时、每个会话最多 5 条，按结束时间倒序；在途不受此上限，列表按在途开始/结束时间倒序。
- `repo` 取 workdir 最后一段，缺失时取账本 repo 最后一段，经 `redact`；`ro` 为只读标记。不返回完整路径、说明文件或 run_dir。没配置 `app.aiwState` 时 `dispatches:[]`，没有座位表也返回派单。
- `activity`（； 起改用本机进程表）：`state:"running"` 的项可带 `{ "steps": [{ "text": …, "at": … }], "lastAt": … }`，说明这单此刻在做什么。`steps` 最新的在前、最多 5 条，相邻重复的步骤只留最新一条，`at` 和 `lastAt` 是毫秒。取数只看这台 Mac：从在途行的 `pid` 往下找子孙进程，取第一个可执行文件 basename 为 `claude` 且带 `--session-id <uuid>` 的；遇到 args 含 `ai_worker.py` 或可执行文件 basename 以 `aiw` 开头的子孙不再往下走（嵌套派单的 claude 不算外层这单的）。在途行的 `pid` 在非空进程表里不存在、或它的 args 不含 `ai_worker` 也不含 `aiw` 时按陈旧登记（或 pid 被复用）处理：不给 `activity`，`activity` 模式下也不把这条列为 `running`；进程表读不到时照旧列。按这个 uuid 找 `<claude_config_dir 或 ~/.claude>/projects/*/<uuid>.jsonl` 里 assistant 消息的 `tool_use`；在途行自己写了 `claude_session` 时优先用它；找到的路径按会话编号缓存，文件不在了再重找。进程参数只用来认可执行文件和取 uuid，不输出、不记日志；按 `pid` 加 `started` 缓存找到的会话，没找到的 30 秒内不重查，同一次座位状态读取只跑一次 `ps`（maxBuffer 16 MiB，进程表更大时读作空）。找不到 Claude 会话再按 codex 规则找：只读 `<app.aiwState>/codex-home` 的 `sessions/<年>/<月>/<日>/rollout-*.jsonl`（不再读 `~/.codex` 和 `CODEX_HOME`），先只读首行 `session_meta` 判断 `payload.cwd` 等于在途行 `workdir`、开始时间 `payload.timestamp` 不早于 `started`；恰好一个才读尾，零个或多个都不给，命中的路径按 `pid` 加 `started` 缓存，之后不再扫目录。再找不到就不给。转发到另一台电脑执行的单（在途行 `executor` 为 `"forward"` 或带 `forward_host`）一律不给。找不到会话记录、文件读不了、解析出错或读 `activity` 本身抛错都不给 `activity`，running 项照常返回，界面只显示已跑时长。
- `activity` 只说短人话，中英按 `say()`：Read → 「读 <文件名>」，Edit/Write/apply_patch → 「改 <文件名>」，Grep/Glob/搜索 → 「搜代码」；文件名取 basename，且必须整体匹配 `^[\w@+.-]+$`，否则只说「读文件」「改文件」。Bash/shell 只给类别，且只看命令第一行、第一个 `;` `|` `&` `<` `>` 之前的片段（开头的 `cd <目录> &&` 跳过，取后面的命令，`bash -lc` 这类包装也剥开）：首词是 cat/sed/head/tail/nl/less/ls/wc → 「读 <候选文件名>」，候选词必须整体匹配 `^[\w@+.-]+(/[\w@+.-]+)*$`、不含 `=` 且 basename 里有字母，选项、sed 的 `-e` 后一个词和不带 `-e` 时的第一个非选项词、awk 的第一个非选项词都跳过，认不出时「读文件」；首词是 rg/grep/find → 「搜代码」；首词或已知子命令（npm/pnpm/yarn/bun 的 `run` 后面那个、git/go/cargo/swift 的下一词等）是 test → 「跑测试」，typecheck/tsc/lint → 「跑类型检查」，git → 「看改动」（git commit → 「提交」），build/swift/xcodebuild → 「编译」；其余 → 「跑命令」；命令参数里出现的关键词不再参与分类。其他工具 → 「用工具」。新版 codex rollout 的工具调用写在 `response_item` 的 `payload.type:"custom_tool_call"`、`payload.name:"exec"` 的 `payload.input` 里，是一段 JS：每个 `tools.exec_command({cmd:"…"})`、`tools.apply_patch("*** Begin Patch…")` 调用按出现顺序各算一步（`cmd` 按命令类别翻，补丁取 `update/add/delete file` 后的路径 basename），`tools.write_stdin` 跳过，其他 `tools.xxx` 记「用工具」；一段 input 里可以有多个调用。文件只留 basename，`text` 每条过 `redact`、最多 40 个字符；不输出完整路径、命令原文、工具输入、模型回复正文或派单说明。`activity` 不带座位名、`run_dir` 或会话编号。只读会话文件末尾 256 KiB（丢掉残缺首行），按路径、大小和修改时间缓存，文件没变不重读。 文件名超过 32 个字符、或过 `redact` 后会变样的，一律不带名字（只说「读文件」「改文件」），不显示遮过的半截。 只看不改的命令（cat、sed、head 等）只认最后一个参数当文件：它前面不能是选项，名字要带普通扩展名或是点文件（`guard.ts`、`.env`），否则只说「读文件」；行尾 `#` 注释和 argv 里带空白的元素不参与。命令只看第一行前 400 个字符。codex 记录没对上时 30 秒内不重找；进程表 10 秒内只读一次，新起的单不在表里时重读一次。
- `dispatchToday`：每个会话今天（本机日期）结束的单，`[{owner,count,failed}]`，算法同 aiw 终端状态栏的「今日 N 单 ✗F」：账本里本机、有 `rc` 的每一行都算，`kind` 不是 `ok` 记失败（`interrupted` 等也算，和 `dispatches` 的过滤不同）；只读账本末尾 256 KiB，派单特别多的一天可能少算。今天没有的会话不出现。

- 每个 `seats` 里配置的座位一项，顺序同 `GET /api/seats`。没有配置 seats 时 `seats` 为空，派单状态仍照样读取。
- `working`：正在干的活数 = 主会话坐这个座位且这一轮在跑（`progress` 的 `working` / `waiting`）记 1，加上坐这个座位、状态为 `running` 的任务数，加上 aiw 这台 Mac 上派给这个座位、进程还在的在途单数（`inflight/*.json` 的 `actual`，没有时取 `seat`）。
- `state`：`working`（`working` > 0）优先；否则 `paused`：aiw 熔断了这个座位（`breaker.json`，`until` 为恢复时间），或 aiw 派单开关关着（`dispatch.json`，读法同 aiw 的 `dispatch.py`）且这个座位是 `aiw` 适配或列在派单顺序里（`until` 为开关到期时间，`null` 表示直到 `aiw on`）；否则 `error`：aiw 记账（`seat-ledger.jsonl` 末尾 256 KiB）里这台 Mac 上这个座位最近一单（别的 Mac 记的不算，没写 `host` 的旧记录算）在 24 小时内且没成（`ok`、`interrupted`、`locked` 不算失败，`skipped_breaker` 跳过）；否则 `idle`。
- `error`：最近一单没成时的短标签，24 小时内都带（不论 `state`）：出错文本里能认出 HTTP 状态码（429、5xx）时就是这个数字，否则按 aiw 的结果类型写「超时」「额度用完」「登录失效」「连不上」「服务出错」「没装好」「验收没过」「回复格式不对」，其余写「出错」。`errorAt` 是那一单的时间。不输出出错原文、工作目录、提示词。
- aiw 的状态目录由配置 `app.aiwState`（绝对路径）指定；没配或读不到时只按 heya 自己的会话和任务算，`dispatch.off` 为 false。
- `quota`（）：Claude Code、Codex 订阅额度，每个配了且缓存在一周内的来源一项（ 起；之前 12 小时，再之前 30 分钟），超过 30 分钟的由 App 注明读取时间，顺序 claude、codex；都没有时为 `[]`。没配置 seats 时也带。
  ```json
  "quota": [
    { "name": "claude", "at": 1793301600000, "windows": [ { "window": "week", "used": 40, "resetsAt": 1793390400000 } ] },
    { "name": "codex", "at": 1793301570000, "windows": [ { "window": "week", "used": 16, "resetsAt": 1793774252000 } ] } ]
  ```
  `at` 是这份数据抓取的时间，`used` 是已用百分比（0–100 的整数），`resetsAt` 是重置时间（毫秒；已过重置时间的窗口 `used` 为 0、`resetsAt` 为 null）。Claude、Codex 都只给 `week`（2026-10-30 heya  起，Claude 不再给 `5h`）。不输出账号名、凭据、出错原文。来源和刷新见 design.md「额度」，配置 `app.quota`。
- `disabled`、`switchable`：disabled 由 pauses（模型或来源）派生；disabled=true 时 state 为 paused，不再显示空闲。switchable 保留旧 aiw 列表语义供旧 App 使用，新接口通过来源的 pauseReason 告知开关限制。

### Mac 上的Sessions：`GET /api/sessions`

```json
{"sessions":[{"id":"0123456789abcdef","host":"example-mac-a","agent":"claude","repo":"heya","state":"done","since":1793160000000,"tool":"","summary":"测试已通过","seen":false}],"unreachable":["example-mac-b"]}
```

- `id` 为 `主机名 + NUL + session_id` 的 SHA-256 前 16 位小写十六进制。本机主机名取 `os.hostname()` 去掉末尾 `.local`；远端用配置里的 SSH 主机名。
- 本机始终纳入读取范围（`$HOME/.heya/owner-sessions`，目录不存在即为空）；可选配置 `app.ownerSessions: {"remotes":["example-mac-b"]}` 最多 4 台，名称只接受 `[A-Za-z0-9._-]+`。远端读取失败或 3 秒超时记入 `unreachable`，不能视为零件。
- 仅在 App 有活跃 SSE 连接时由本接口触发读取，结果缓存 15 秒；无连接时返回已有缓存或空列表，不触发读取、不后台轮询。读过本接口的设备连着时，daemon 另按 15 秒自己读并推 `sessions` 帧（见「实时帧」），新版 Mac App 收到后不再拉本接口。
- 本机会话有会话记录时多一个 `title`：老板在会话里打的第一句话（不算斜杠命令和引用、附件行；「读交接文件 …，先核对现状，再按「下一步」继续」这类交接开头跳过，改用后面的话，会话里没有别的话时是 `Handoff: <交接文件名>`），一行，最多 60 字加「…」，已脱敏；没有就不带这个字段。单会话接口同样。
- 列出进程仍在的 `waiting` / `working`，以及 24 小时内的 `done`（本机的 `done` 也要进程仍在：关掉终端后不再列出）。`since` 为状态开始的 Unix 毫秒；`agent` 为 `claude` / `codex`。仓库名只含 cwd 最后一段；`repo`、`tool`、`summary` 均脱敏，摘要折成一行最多 120 个 Unicode 字符。不返回 cwd、PID 或完整状态正文。
-：会话接口忽略旧终端句柄文件，响应无 `terminal` 字段。只上报 hook 不再写入句柄，旧文件无需迁移。
- `GET /api/sessions/<id>`：即时读取本机单个会话，返回与列表条目相同的对象（含 `seen`；不再有 `terminal`），不走 15 秒缓存、不要求 SSE 连接。id 必须为 16 位小写十六进制，否则 400；找不到、属于远端、进程已不在（含 `done`）返回 404；`done` 同列表只保留 24 小时。照旧验签且设备须为 active。
- `GET /api/sessions/<id>/messages`：本机会话的对话，**只认本机**（来源须为 `local`，其他入口在验签前返回 403 `local-only`），照旧验签。读只上报 hook 在会话目录记下的 `transcript`（Claude Code / codex hook 输入的 `transcript_path`），路径须在 `~/.claude/projects/` 或 `~/.codex/sessions/` 下、已规整、以 `.jsonl` 结尾，`O_NOFOLLOW` 打开，只读末尾 4 MiB。没有 `transcript` 文件时按会话 ID 找：`~/.claude/projects/*/<ID>.jsonl`，或会话最后事件前 7 天的 `~/.codex/sessions/<年>/<月>/<日>/rollout-*-<ID>.jsonl`。返回 200 `{"messages":[{"seq":1,"at":<毫秒或 null>,"role":"owner|agent|command|note|thinking","text":"…"}]}`，最多最后 60 条，每条经 `redact`、截到 8000 字；工具输出、读文件内容不返回。`thinking`是模型的思考，只在转录留了文字时才有：Claude Code 的 `thinking` 块（多数只有签名、文字为空，空的不返回），codex 的 `reasoning` 摘要（`summary_text`）；App 折成一行，点开才显示。旧版 Mac 不认这个角色，会当成回复显示，所以和 Mac 一起更新。`note` 是 Claude Code 以 user 身份写进转录、但不是老板打的字：后台任务结束（`<task-notification>` 的 summary）、上下文压缩（`Context compacted`）、斜杠命令的输出；老板敲的斜杠命令还原成 `/命令 参数` 算 `owner`。Claude 干活时老板发的话（转录里的 `queued_command` 附件）也算 `owner`。带图片的 `owner` 条目另有 `ref`（转录那一行的 uuid）和 `images`（张数，最多 20）。
- `GET /api/sessions/<id>/images/<ref>/<n>`：那条消息里第 n 张（0–3）图片的原始字节，规则同对话接口（只认本机、验签、只读本机会话、同一段末尾 4 MiB）。只返回 `image/png`、`image/jpeg`、`image/gif`、`image/webp`，解码后不超过 10 MB，`Content-Type` 为图片类型，`Cache-Control: private, max-age=3600`；找不到、类型不对、过大都是 404。`seq` 只在这次读到的末尾里排号，文件长过 1 MiB 后会变。还没记下转录、路径不合规时 200 `{"messages":[],"unavailable":"no-transcript"}`，文件读不了时 `"unreadable"`。会话不在同单个会话接口的规则返回 404，id 不合法 400。按文件大小和修改时间缓存。
  - ETag：200 都带 `ETag`（正文 JSON 的 SHA-256 取 22 位 base64url，加引号；跟着缓存算，`unavailable` 的回答也带）。请求带 `If-None-Match` 且其中有这个值（单个、逗号分隔的几个、`W/` 前缀或 `*`）时回 304，只带 `ETag` 和 `Cache-Control: no-store`，没有正文。`If-None-Match` 不在签名串里，签名照旧；本机、验签、设备 active、会话在不在这些检查都在 304 之前。不带这个头的请求照旧回 200 和全文。内容相同时值相同，daemon 重启后也一样。
- 顺序为 `waiting`（since 升序）、`done` 未看（since 降序）、`working`、`done` 已看。后两组 since 降序，同时间按 id 排序。`seen` 仅对 `done` 有意义，其余为 false。
- `POST /api/sessions/<id>/seen` 正文 `{"since":1793160000000}`，成功 204；id 必须为 16 位小写十六进制，since 必须是非负安全整数，否则 400。不要求会话当前存在。标记持久保存于 `heya.db` 的 `owner_session_seen`；只有当前 since 等于所记值才算看过，旧 since 不会吞掉新一轮结果。

### 任务做完没看

- `GET /api/tasks` 和 `tasks` 实时帧每个任务增加 `latestReport`（最新回报的 requestId，无回报为 null）、`reportedAt`（这条回报的时间，毫秒，无回报为 null；，App 用它显示和折叠任务）和 `unseen`（任务为 `idle`、latestReport 非 null 且与所记 reportId 不同）。任务更新时间和老板、heya 的跟进消息不算回报。
- `POST /api/tasks/<id>/seen` 正文 `{"report":"<requestId>"}`，成功 204；任务不存在 404，正文无效 400。App 打开任务详情时调用，保存于 `heya.db` 的 `app_task_seen`。迟到的旧回报 ID 不会吞掉新回报；标记后推一次 `tasks` 帧。
- 上述接口照旧验签，设备须为 active；看过状态由所有设备共享。只接受当前最新回报 ID 写入；旧 ID 为无副作用的 204，不能覆盖新回报的已读记录。
- 列表、tasks 帧及任务详情统一返回 `latestReport/reportedAt/unseen/displayState`。`displayState` 是显示状态，原 `status` 生命周期及消息、停止、关闭操作约束不变：working（running / closing / stopping），done（idle / closed / stopped），waiting（待批/待答卡片或队列暂停），error（最近回报 provenance.event 为 error 且任务 idle / closing / closed）。新轮 running 优先于旧错误，stopped 始终 done；其余收尾不显示过期等待。无回报的 idle 不算未读。
- 同处还带 `stuck`：只在 `displayState` 为 error 时有，一句白话写这一轮为什么停下、发一句话会怎样（会话没起来、会话断了消息可能没送到、掉登录、工作目录不在了、接口出错等，由最新出错回报的正文认出，认不出时为「这一轮没正常结束，点开看看」）。Heya 把还开着的出错任务放进 Needs you、在那一行写这句，不再放进 Done。
- 同处还带 `decide`：`displayState` 为 done、任务 idle、最新回报是正常回报，回报正文（不含 heya 的标头和核对附录）写了「要你定」或按「用户」「你」、当前及本机实际历史称呼生成的「要…决定」「需要…决定」「要…定」（不再默认兼容旧称呼）之一，且之后没有发给这个任务的话（含排队中的），为 true；其余 false。App 把它和 waiting 一样算作等老板处理，首页放进 Needs you 并高亮。

### 任务置顶

- `asks`：`decide` 为 true 且等老板回的是一个问题（回报去掉末尾「收工」和旧的「念：」行后有一行以「问你：」开头，前面的 Markdown 符号不算； 起任一行都算，代码块里的不算）时才有，值为 true。`decide` 本身也认「问你：」开头：这样的任务进 Needs you，老板在任务里说过话就移出，和「要你定」相同；Heya 行上写 Question（Mac）/ Has a question for you（iPhone Needs you 一行）。
- `advice`：`decide` 为 true 且回报（去掉末尾「收工」和「念：」行）里有一行以「要你定：」开头（行首可有空白、Markdown 符号、列表号，词和冒号之间可有 `**`；自定义称呼的「要X决定：」等同）时才有，值为 true。Heya 只凭它在回报下放「按建议做」，Mac 和 iPhone 不再自己读字；句中顺口说「有要你定的事」、引号里提到的不算。旧后台没有这个字段，新 App 接旧后台就不出按钮。
- `plan`：任务用 `heya task plan <步骤>…` 报过验收步骤才有。列表和详情均带 `{ "done", "total", "steps": [{ "text", "done", "acceptance"? }] }`（每步一行、已脱敏，最多 12 步、每步 120 码点）。存在 `heya.db` 的 `agent_task_plans`（`src/store/task-plans.ts`）。
  - 每步可选 `acceptance` 为 `{kind:"check",command:string,output:string}`（核对成功的命令及脱敏输出末尾最多 8 行、4000 字符）、`{kind:"evidence",path:string}`（存在且非空的普通文件绝对路径），或 `{kind:"unverified",reason:string}`（已做完但没验的理由）。旧步骤缺字段照旧显示。`--undo`、`--drop` 清除该步验收，重报旧轮保留验收，跨机当前轮同步验收。`done` 仍表示做完，含显式没验；两端仍打勾并计入完成数，勾和文字用次要颜色，文字后附「· 没验：理由」，不把没验冒充核对成功。
- `then`（，只在详情）：等这个任务做完再跑的定时事项 `[{ "id", "title" }]`（`heya schedule add --after <编号>`，见 design/tasks.md「某单做完后」）；没有就不带。
- `GET /api/tasks`、`tasks` 实时帧和任务详情的每个任务带 `pinned`（布尔）：老板把它置顶在 Heya 的任务列表里。所有设备共用，存在 `heya.db` 的 `app_task_pins`（`src/store/task-marks.ts`，首次用到时建表）。已关的任务照样返回所记的值，App 只对开着的任务用；旧 daemon 不给这个字段，App 当 false。
- `PUT /api/tasks/<id>/pin` 正文 `{"pinned":true|false}`，成功 204；正文不是这一个布尔字段 400 `invalid`，任务不存在 404。置顶状态有变化时推一次 `tasks` 帧，重复置顶不推。验签、`active` 设备照常，不限本机。
-  起，任务回报做完直接进 Done；不再提供任务项的 `review` 字段和 `PUT /api/tasks/<id>/reviewed` 接口。要你定和出错的仍在 Needs you。`app_task_reviews` 表不再读写，打开库时删除。
- 列表里置顶的开着的任务排最前，彼此仍按各端原来的顺序；Mac 不把它收进 Earlier。Mac 在任务行右键、iPhone 在首页 Tasks 的任务行长按，菜单项 Pin to Top / Unpin；Needs you 的回报行和 Closed 里没有。
- 每个任务还带 `later`（布尔）：老板把它放进「稍后看」，有用但现在不用。存在 `app_task_later`（同在 `src/store/task-marks.ts`）。`GET /api/tasks` 和 `tasks` 帧除了近一天的任务，总是带上标了稍后看的任务，不管关了多久；旧 daemon 不给这个字段，App 当 false。
- `PUT /api/tasks/<id>/later` 正文 `{"later":true|false}`，返回码和推帧同 `pin`。任务已经关了的照样留在 Later，点开重新打开接着聊。
- Mac 在 Done 和 Closed 之间列 Later：标了稍后看、不在跑、不在 Needs you 的任务，开着的关着的都算；在跑或等老板的照旧在原处，完了回 Later。任务行右键 Save for Later / Remove from Later（Needs you 的回报行没有）。iPhone 首页同样有 Later，长按菜单同名。

### 已有接口新增的字段

- `GET /api/tasks` 和 `tasks` 实时帧：每个任务另带 `step`，同任务详情：`running` / `idle` 的任务这一轮正在做的步骤，没有时为 `null`。步骤变了也会推 `tasks` 帧。
- `GET /api/tasks` 和 `tasks` 实时帧：每个任务另带 `turnAt`：`running` 的任务这一轮从什么时候开始（毫秒，正在处理的这批消息交给会话的时间，和主聊天的 `startedAt` 一样算），其余为 `null`。步骤只记在内存里，daemon 重启就没了；`turnAt` 存在库里，App 用 `step.at` 和它里面较晚的一个算「多久没新动作」。旧 daemon 不给这个字段。
- `GET /api/pending`：任务发起的审批和提问另带 `task`（任务编号）；主会话自己的不带。任务出问题停下时 Heya 自己建的提问卡（ 第⑥步）也算任务发起的，带 `task`。
- 模型选择器（ 第⑦步，需求屏 10）：
  - `PUT /api/tasks/:id/seat` 可带 `"preview": true`：所有检查照跑、业务数据什么都不写（HTTP 访问日志照常记一行，和别的请求一样），回和真换一样的 `{ seat, kind, model, effort, changed, resume }`（被拒时回和真换一样的错误，名录校验也一样）；只用于这台的座位，和 `selection` 一起带时回 400 `invalid`、什么都不写；`resume` 为 false 表示换过去会开新对话并交接，这一轮做完才换。旧后台不认这个字段，回 400 `invalid`。
  - 任务因额度用完停下（第⑥步）时，任务项带 `stopBlocked`（座位名数组）：同一家的另一个号（按实际登录算，名录里两个账号用的是同一个登录就算同一个号，不禁），不能换去；换过去回 409 `{"error":"same-provider"}`，预告也一样。不再停着就不带。
  - `GET /app/models/picks` 回 `{ favorites, recent }`（都是小写 `ns/id` 的模型选择，和 `GET /api/task-options` 的 `choice` 一样，按模型不按账号；合法性和任务的模型选择同一条规则，id 里可以有 `/`、`[]`）；`PUT /app/models/favorites` 带 `{ choice, on }` 收藏或取消（最新的在前，最多 50 个）；`POST /app/models/recent` 带 `{ choice }` 记下刚选的（最新的在前、去重，最多 12 个）。格式不对回 400 `invalid`。分工页按具体账号选，不用这两样。
- `GET /api/tasks/<id>`：`report` 条目在 heya 核对过这个任务的改动时另带 `changes`，就是回报末尾 heya 附的那段「heya 核对的改动…」原文（同样截到 4000 字）；`text` 仍只是任务写的回报正文。
- `GET /api/seats`：每个座位另带 `short`（短名，见上文）。
- App 收到 `session` 帧从 `rotating` 回到 `ready` 时重取 `GET /api/seats`，主会话输入框底部的执行方跟着变（2026-10-28）。
- 审批卡（`out` 事件和 `GET /api/pending` 的 `approval`）另带 `detail`（旧事件和轻量模式还有 `command`），App 显示它们而不是 `preview`；Mac 对 Bash 卡只显示 `detail` 各行，其他工具仍显示 `preview`（见上文 `approval`）。

## 排队与打断

设计见 `docs/design.md`「打断和排队」下的「 实现方案」。

### 暂停

- 主会话的 `/stop`（App 的 ■，或 Discord 里发）和任务的 `interrupt` 打断这一轮之后，这个会话的排队暂停。
- 暂停时主会话不送老板发的消息；任务回报、定时任务、交接照常送。任务暂停时什么都不送，停在 `idle`；主会话这时 `heya task send` 的补充也排着，任务仍是 `idle`。
- 解除：老板往这个会话再发一条消息（App、iPhone、Discord 都算），或者点 Send now。排着的和新消息按原顺序一起送入。关任务时一并清掉。
- 正常答完一轮不会解除暂停。

### 提前叫醒任务：`POST /api/tasks/<id>/warm`

请求体 `{}`。老板开始往任务里写话时 App 调它：任务进程睡着就现在起，话发出时马上能进。返回 200 `{"status":"<任务状态>","waking":true|false}`，`waking` 为 false 表示没什么可叫醒（已醒着、已有话排着或在途、别的 Mac 上的任务、待换会话、座位暂停、还没有会话）。只对 `running` / `idle` 有效，否则 409 `{"error":"task-state","status":"<当前状态>"}`；不存在 404。叫醒后 5 分钟内没发话，任务照常再睡。App 同一任务一分钟最多调一次，失败不提示。

### 任务只打断：`POST /api/tasks/<id>/interrupt`

请求体 `{}`。给任务会话发 Esc，作废它待批的审批和待答的提问，在途这一批标 uncertain，任务回到 `idle` 并暂停排队；workspace、会话和上下文都保留，不给主会话排回报，也不给老板发通知。没有在跑的一轮时只作废待批项并暂停。只对 `running` / `idle` 有效，返回 200 `{"status":"idle"}`；其他状态返回 409 `{"error":"task-state","status":"<当前状态>"}`；不存在返回 404。

### 实时帧：`event: queue`

和其他快照帧一样：`hello` 之后先发一帧，有变化再发，没有 `id`。

```json
{ "main": { "paused": false, "waiting": "waking", "items": [ … ] },
  "tasks": { "7": { "paused": true, "waiting": "paused", "items": [ … ] } } }
```

- `tasks` 只列开着的、有排队或暂停中的任务。
- `waiting`：排着的在等什么，两端照它写排队栏。`paused`：按了 ■，不发；`waking`：没有在跑的一轮，马上就进，只等会话起来（任务进程睡了要叫醒，几秒）；`step`：本机 Claude 任务正在跑一轮，下一步工具调用结束时插进去；`turn`：主会话、codex 或别的 Mac 上的任务正在跑一轮，等这一轮结束。旧版 daemon 不带这个字段。
- 每个 item：`id`（这一条的句柄，撤回和 Send now 用它；不是请求 ID，Discord 的消息 ID 不出 heya）、`from`（`owner` 老板发的，`heya` 主会话给任务的补充）、`outlet`（`app` / `discord-dm` / `discord-home`）、`clientId`（App 发的才有）、`text`（老板的原文，最多 200 个码点，App 显示前转义）、`attachments`（仅图片 ID）、`files`（可选，普通文件 `[{id,name,size}]`）、`createdAt`。
- 只列老板发的和主会话给任务的补充；任务回报、定时任务、交接、任务的第一条说明都不列。`from: "heya"` 的只能看，不能撤回。

### 撤回：`DELETE /api/queue/<id>`

请求体为空或 `{}`。只能撤老板发的、还在排队的。

- 成功返回 200 `{"status":"withdrawn","text":"<原文全文>","attachments":["<附件 ID>",…]}`。普通文件另放 `files: [{id,name,size}]`，`attachments` 仅图片 ID。附件放回未使用，并转到发起撤回的那台设备名下，这台设备可以再发；主会话的这条消息另写一条 `withdrawn` 事件。重试返回同样的 200，但附件已在第一次放回，`attachments` 为空且无 `files`。
- 已经送进去了返回 409 `{"error":"sent"}`；不是老板发的、不存在返回 404。
- 编辑 = 撤回 + 把 `text` 和附件放回输入框，都由 App 做；输入框里已经有草稿时 App 不发撤回，只提示一句。

### Send now：`POST /api/queue/<id>/now`

请求体 `{}`。解除这个会话的暂停；这一轮还在跑就先打断（主会话同 `/stop`，聊天里照样有一条「已按你的 /stop 停下这一轮」；任务同 `interrupt`，没有通知），然后排着的按原顺序一起送入。不调整顺序。返回 200 `{"status":"sending"}`；已经送进去了返回 409 `{"error":"sent"}`；不是老板发的、不存在返回 404。


### 任务消息没送出去

任务的 `column=you`、`columnReason=undelivered` 表示有消息自入队满 5 分钟仍未送达。跨机消息已存到执行端但尚未进会话时，分栏原因为 `stuck`，任务页仍显示送达操作。详情的 `activity.actions` 中，重发和撤回动作都带 `messageId`（字符串），本机消息沿用排队行号和原有排队接口。早于时限的消息仍显示在等待栏。仅非主人消息超时则提供「问问进度」和「打断」。跨机动作优先指向最新可撤回的主人消息，等待时长也按该条计算。暂时无法撤回时，省略撤回按钮并在 `why` 说明。

跨机消息使用 `POST /api/outbox/resolve`，正文为 `{"id":"<跨机消息 ID>","action":"retry"}` 或 `{"id":"<跨机消息 ID>","action":"drop"}`。只处理仍待送达的任务主人消息。`retry` 保留消息 ID 和等待时长，立即触发一轮发送，返回 `{"status":"sending"}`。`drop` 返回与排队撤回相同的原文和附件字段，客户端放回该任务的输入框。同一撤回请求重试仍返回原文和附件。发送中或已离开发件箱返回 409，未知消息返回 404。若首次启动还在发件箱，且已有依赖它的后续消息，撤回启动消息返回 409 `dependent`。

## 复盘（仅本机，2026-10-29）

Mac App 的 Review 页（`docs/design.md`「Mac App 的复盘页」）。`GET /api/todos`、`POST /api/todos/<id>/close` 不再限本机，经隧道的 iPhone 也能用，验签和 `active` 设备照旧；本节其余路由仍限本机。以下路由沿用设备请求签名，必须是 `active` 设备，来源须为 `local`，其他来源在验签前返回 403 `local-only`，App 据此隐藏这一页。返回的文字都已脱敏。

### 未收尾：`GET /api/todos`

- 不带参数（带了 400）。返回 `{"items":[{ "id", "title", "detail", "origin", "createdAt", "updatedAt", "closedAt", "closeNote" }],"pages":["research","github","toolkit"]}`：未关闭的加最近 7 天关闭的，按 `id` 升序，同 `heya todo list --json`。`origin` 是出处一行（例如「example-mac-b 2026-10-20 14:32」），可能为 `null`；未关闭的 `closedAt`、`closeNote` 为 `null`。
- `pages`是这台 heya 有的、核心之外的 Review 页（ 加 `outputs`：最近 50 条带「成果」的任务回报里有一条认得出路径时才有，Mac App 这时才显示 Outputs 行）：`research` 要配了 `config.app.researchHome`，`github` 要 `config.schedules` 里有 `github_daily`，`toolkit` 要每日工具检查已查到至少一个工具。Heya 给朋友装的 heya 一个都没有，返回 `[]`，Mac App 就不显示这三行；没有这个字段的旧 heya 当作都有。

### `POST /api/todos/<id>/close`

- body `{"note":"<一句依据>"}`：`note` 非空、≤ 500 字，规则同 `heya todo close`；未知字段、不合法 400 `invalid`。
- 成功 200 `{"item":{…}}`（同上的结构，`closedAt` 有值）。不存在 404 `not-found`；已关闭 409 `{"error":"closed"}`。
- App 只能关闭，不能新增、改详情、删除。

### 工作记录概况：`GET /api/review`（2026-10-30）

- 不带参数（带了 400）。返回 `{"machines":["example-mac-a","example-mac-b"],"at":"04:30"}`：`machines` 是收工作记录的机器，即 `config.review.sources` 里 `local`、`ssh` 来源的名字，按配置顺序；`at` 是每天收集的时刻（`HH:MM`，配置时区）。Mac App ⌘K 的「工作记录」开关用它提示搜哪几台机器、当天的记录几点之后搜得到（ 起原 Search 页并进 ⌘K）。
- 没配 `review` 返回 404 `no-records`。

### 工作记录检索：`GET /api/review/search?q=<词>&days=<N>`

- `q` 必填、非空白；`days` 可选，1～3650 的整数（不带前导零），缺省 90；其他参数或重复参数 400 `invalid`。
- 匹配、排序和上限同 `heya review search`（`src/review/search.ts` 的 `findDigestHits`，CLI 与接口共用）：最多 20 条，按 CLI 行合计约 6000 字，第一条总会列出；不用别名表。
- 返回 `{"hits":[{ "source", "date", "header", "line", "snippet" }], "total": N}`：`source` 是来源机器，`date` 是 `YYYY-MM-DD`，`header` 是摘要里的节标题（「工具 · 目录 · 分支 · 起止时间 · 轮数」，分支可能没有；在第一节之前为空串），`line` 是这一轮在 `review/digests/<source>/<date>.md` 里的起始行（从 1 起），`snippet` 是命中片段；`total` 是截断前的命中数。没找到返回 `{"hits":[],"total":0}`。
- 没配 `review`，或还没有摘要目录，返回 404 `no-records`。

### 最近的工作记录：`GET /api/review/recent?days=<N>`

- 搜索页还没打字（或把字清空）时列出的最近记录。来源条件同上，本机限定。
-  起 Mac App 的搜索页并进 ⌘K，App 不再调这个路由；路由先留着给旧版 App。
- `days` 可选，规则同搜索，缺省 90；其他参数或重复参数 400 `invalid`。
- 返回同搜索的 `{"hits":[…], "total": N}`：近 `days` 天每一轮老板的话，按日期、时间倒序，最多 30 条；`snippet` 是这一轮开头的话，写成「HH:MM 话」，并成一行、超过 160 字截断加「…」；`total` 是截断前的轮数。
- 没配 `review`，或还没有摘要目录，返回 404 `no-records`。旧 heya 没有这个路由（404 `not-found`），App 就照旧只显示提示。

### 项目档案

项目 JSON 是 `{ "path", "name", "summary", "resources", "createdAt", "updatedAt" }`，同 `heya project`。本机家目录下的路径存成 `~/…`。

- `GET /api/projects`：全部，按 `updatedAt` 倒序。`GET /api/projects?q=<词>`：同 `heya project search`（最多 5 条，不用别名表），`q` 为空返回空列表。返回 `{"projects":[…]}`。
- `PUT /api/projects`，body `{"path","name","summary","resources"}`（`resources` 可省，等于空串）：按 `path` 整条替换，保留 `createdAt`。校验同 CLI（`path` 一行 ≤ 300、`name` 一行 ≤ 100、`summary` 非空 ≤ 500、`resources` ≤ 2000），不合法、带查询参数 400 `invalid`。返回 200 `{"project":{…}}`。
- `DELETE /api/projects?path=<路径>`：路径放查询参数（里面有 `/` 和 `~`）。成功 200 `{"ok":true}`；不存在 404 `not-found`；缺 `path`、重复或带别的参数 400 `invalid`。
- `POST /api/projects/describe`，body `{"path","name","again"}`（`name` 可省，省了用目录名；`again` 可省，默认 false）：让 AI 看这个目录、写它的档案。`path` 是绝对路径或 `~/…`，须是已存在的目录（跟随符号链接）。服务端起一个后台任务（同 `POST /api/tasks`，工作目录就是这个目录，标题「写项目档案：<名字>」，写代码 / 评审 / 起草都不派），任务只读不改，用 `heya project set` 写入说明和资源，回报照常交回主会话。返回 200 `{"id":<任务号>}`，同时推一次 `tasks` 帧；档案在任务写完后才出现在 `GET /api/projects`。`again: true` 是重写已有档案：`path` 是档案的路径（按档案路径或目录真实路径找），名字省了用档案现在的名字，标题「重写项目档案：<名字>」，任务先读出现有内容，仍然对的保留下来合进新写的；找不到档案 404 `not-found`。不带 `again` 时这个目录已有档案 409 `exists`；目录不存在、不是绝对路径或 `~/` 开头 400 `cwd`；在 heya 私有目录下 400 `cwd-private`；名字超过 100 字或有换行、body 不合法、带查询参数 400 `invalid`；任务服务没准备好 503 `busy`。

## 输入框灰字续写（2026-11-02，heya）

`POST /api/suggest`，body `{"text", "taskId"?: 正整数}`：老板在输入框里打到一半时，小模型接着写出后面的话，App 在光标后显示成灰字（`docs/design.md`「输入框灰字续写」）。返回 200 `{"suffix":"<光标后的话>"}`，没有可续的为空串。`suffix` 只有一行、最多 240 字，不重复 `text` 已有的部分；`text` 以空白结尾时不以空白开头，需要空格隔开时自带开头的空格。

`privacy-mask` 开启时，先对完整草稿检查个人信息（含自定义词），命中时不调用模型；其余草稿先遮密钥再取末尾 4000 字。Mac 任务输入框发送当前 `taskId`，对应私密/锁定任务时返回空 suffix；其他开放任务不影响当前输入框。未传任务或任务不存在时仍检查草稿，普通内容照常续写。关闭时沿用原行为。

任务附件为二进制、超 1 MiB 或读取失败时记「附件未扫描」并继续隐私流程，不返回 `attachment-unverified`；原有附件归属、有效期及存在性校验仍保留。免费来源未同意时先换可用来源，无可换来源在任务里写等待说明；被拒且无可换来源明确提示。首次说明复用 approval 卡片，`heya privacy-mask consent reset <来源>` 可清除记录。

- 模型由 `app.suggest.model`（同顶层 `model` 的写法）指定；没配返回 503 `busy`，App 当作没有续写，不报错。同一个小模型也给不带标题的新任务起标题（见 `POST /api/tasks`）。
- 只把 `text` 末尾 4000 字（先脱敏）发给模型；去掉空白后不足 4 个字直接返回空串，不调模型。`text` 超过 16000 字、body 多了字段或不合法、带查询参数 400 `invalid`。
- 同一台设备一次只问一个：新请求到了，上一个还没答完的取消，它的请求返回空串；App 断开请求时什么都不返回。模型出错或 10 秒没答完也返回空串，不报错。

## Research（2026-10-31；11-02 起 iPhone 也能用）

Mac App 的 Research 页（`docs/design.md`「Heya 的 Research 页」）：看、改、删、发布、撤下 sample-research-tool 仓库里的调研报告，新开一篇调研。所有路由都要验签，设备须是 `active`，支持本机和远程入口。两个只读路由 `GET /api/research`、`GET /api/research/<slug>` 不再限本机；同日后改、删、发布、撤下、新开调研也不再限本机，iPhone 经隧道能做 Mac 能做的全部操作，验签和 `active` 设备照旧。经 Cloudflare 的请求超过 100 秒会被边缘断开（524），服务端照样做完，iPhone 提示稍后下拉刷新看结果。没配 `app.researchHome` 时下面每个路由都返回 404 `no-research`。

报告由 sample-research-tool 自己的命令行读写（`<researchHome>/bin/research list|show|edit|rm|ship --no-tweet|unpublish`，用 daemon 自己的 Node 跑），格式、站点部署和部署后的核对、git 提交都归它管。报告是用户要发到自己公开站点的文字，原样返回、不脱敏：脱敏会在下次保存时把遮盖写进文件。

报告 JSON 是 `{ "slug", "title", "question", "status", "created", "published", "tweet", "url" }`，同 `research list`：`status` 是 `draft` 或 `published`，日期是 `YYYY-MM-DD`，没有的字段是空串；`url` 是已发布报告的正式地址，草稿为空串。`slug` 只有小写字母、数字和连字符，≤ 100 字。

- `GET /api/research`：全部报告，按 `created` 倒序。返回 `{"reports":[…]}`。
- `GET /api/research/<slug>`：一篇，多一个 `body`（frontmatter 之后的 Markdown 正文；`notes/` 证据不给）。返回 `{"report":{…}}`；不存在 404 `not-found`。
- `PUT /api/research/<slug>`，body `{"title","question","body"}`，三项都要：整篇替换标题、问题和正文（`research edit`）。`title` 一行、非空、≤ 200 字；`question` 一行、非空、≤ 2000 字；`body` ≤ 500000 字；去掉首尾空白后存。这个路由的请求体上限是 1 MiB（其余 64 KiB）。内容没变什么都不做；已发布的报告改完会重新构建并部署站点，可能要一两分钟，部署失败报告原样还原，返回 502 `deploy-failed`。返回 200 `{"report":{…, "body"}, "changed":true|false, "deployed":true|false}`；报告提交过 git 但这次提交失败时多一个 `"warning":"commit"`（改动已保存）。
- `DELETE /api/research/<slug>`：删掉报告目录，连 `notes/`（`research rm`）。已发布的同时从站点撤下（先挪开再部署，失败放回原处，502 `deploy-failed`），删完再核对站点（同下面的撤下）；Cloudflare Pages 旧部署的专属地址里仍能打开，这里不管。提交过 git 的删除会提交，能从历史找回；没提交过的草稿就彻底没了。返回 200 `{"ok":true,"deployed":true|false}`，`deployed` 为真时多 `site`（和 `expires`），提交失败同样多 `"warning":"commit"`；不存在 404 `not-found`；带 body 400 `invalid`。
- `POST /api/research/<slug>/publish`，不带 body：把草稿发布到站点（`research ship <slug> --no-tweet`：改状态和日期、构建部署、确认页面上线、提交 git），**不发推**。部署失败报告原样还原，502 `deploy-failed`；已经是已发布的 409 `state-changed`（什么都没做）。返回 200 `{"ok":true,"live":true|false}`：`live` 为假是已经发布了，但命令行等了 90 秒页面还没出来，过一会儿再打开看；提交失败多 `"warning":"commit"`。
- `POST /api/research/<slug>/unpublish`，不带 body：从站点撤下、报告留着改回草稿（`research unpublish`）。部署失败原样还原，502 `deploy-failed`；本来就是草稿的 409 `state-changed`。返回 200 `{"ok":true,"deployed":true,"site":…}`，提交失败多 `"warning":"commit"`。`site` 是部署后命令行核对到的：`gone` 源站和这台机器附近的 Cloudflare 节点都没有了；`cached` 源站没有了，附近节点还缓存着旧页，pages.dev 的缓存清不掉，只能等它过期，知道多久时多 `expires`（RFC 3339，最晚过期时间）；`unknown` 源站没有了，缓存没查成；`still-up` 部署了，但等了 90 秒源站还在给这篇，过几分钟再看。
- `POST /api/research`，body `{"question":"<要查清楚的问题>"}`（非空、≤ 2000 字，可以多行）：起一个后台任务做这篇调研（同 `POST /api/tasks`，工作目录是 `researchHome`，写代码 / 评审 / 起草都不派），任务按 sample-research-tool 的 `SKILL.md` 做到本地预览为止，不发布、不发推、不起草推文，题目和 slug 自己定。标题先用「调研：<问题第一行>」，任务开工后自己起标题。返回 200 `{"id":<任务号>}`，同时推一次 `tasks` 帧；报告在任务 `research new` 之后才出现在列表里。任务服务没准备好 503 `busy`。
- 读写都只经命令行：同一时间只跑一个写操作（改、删、发布、撤下都可能部署整站），读不排队。命令行 4 分 40 秒没答完就停掉它的整个进程组，返回 504 `research-timeout`：可能只做了一半（比如已经部署、还没提交），回列表看现在的样子。命令行没答、答的不是它的 JSON、或别的失败，返回 502 `research-failed`；不合法的 `slug`、body、带查询参数 400 `invalid`。

## 功能模块

设计见 `docs/design/app.md`「功能模块」。功能（先是 English）的数据和逻辑在它自己的本机服务里，heya 只转发；
配置 `app.plugins: [{"name": "english", "url": "http://127.0.0.1:8771"}]`（name `[a-z0-9-]{1,32}` 不重复，url 只许
`http://127.0.0.1:<端口>` 或 `http://localhost:<端口>`，不带路径），最多 16 个。

### `GET /api/plugins`

`{"plugins": [{"name": "english"}]}`，不给地址；没配时 `{"plugins": []}`。旧 heya 404，App 不显示 Apps 组。不带查询串。

### `GET|POST /api/plugins/<name>/<路径>?<查询>`

照常验设备签名后转到 `<url><路径>?<查询>`（没有路径时是 `/`），各功能服务的接口见它自己的仓库（English：sample-language-plugin 的
`docs/heya-api.md`）。只转 GET、POST，其它方法 404；名字不在配置里 404 `not-found`。

- 带过去的头只有 `accept`、`content-length`，POST 再加 `content-type`；签名头、Cookie、Cloudflare Access 头都不带。
- 回包的状态码原样给；头只留 `content-type`、`content-length`、`cache-control`（没给类型时 `application/octet-stream`，没给缓存时 `no-store`），加 `x-content-type-options: nosniff`；`set-cookie` 等其它头丢掉。
- 请求体沿用默认上限；回包超过 8 MiB 回 502 `plugin-too-large`，服务没在跑 502 `plugin-down`，30 秒没动静 504 `plugin-timeout`。
- 日志只写 `GET /api/plugins/:name/*` 和状态码，不写服务里的路径和查询。

## GitHub 每日精选（2026-11-03）

Heya 的 GitHub 页（`docs/design.md`「Heya 的 GitHub 页」）：heya 每天发到 Discord 的 GitHub 精选（配置里的定时任务 `github_daily`）。不限本机，验签和 `active` 设备同其他路由。

- `GET /api/github-daily`，不带查询串：`{"days":[{ "date", "text", "createdAt" }]}`，按时间倒序，每天一条、最近 60 天。`date` 是 `YYYY-MM-DD`（这天的定时请求），`text` 是 heya 那条回复的全文（Markdown，写入时已脱敏），`createdAt` 是回复的时间（毫秒）。那天的回复如果是和别的定时任务合在一批答的，`text` 是整条回复。没有返回空数组。
- 那天 `github_daily` 写了详细介绍（`<HEYA_HOME>/agent/home/github-daily/intros/<date>.json`，`{"repos":{"owner/repo":"介绍"}}`）时多一个 `intros`：`{ "owner/repo": "几句话" }`，只收名字像 `owner/repo` 的非空字符串，每段最多 600 字、最多 50 个，去掉首尾空白；文件没有或格式不对就没有这个字段。

## 成果（仅本机，2026-11-07）

Heya Mac 的 Outputs 页：任务在回报里用「成果：<路径>」点名的文件和文件夹（任务提示词要求做出文件时这样写，见 design.md「Heya 朋友版：开箱例子和成果页」）。只给本机（同复盘，`403 local-only`）：路径是这台 Mac 的。

- `GET /api/outputs`，不带查询串：`{"outputs":[{ "task", "title", "ref", "at", "path", "name", "folder", "size", "modifiedAt", "missing"? }]}`。从最近 500 条正文含「成果」的任务回报里取（只看任务自己写的那段，不看 heya 包在外面的用户原话），按回报新到旧，同一路径只列最新那次，最多 300 个。
- `ref` 是那条回报的 `report:<requestId>`（同任务详情时间线），`at` 是回报时间；`name` 是路径最后一段。`folder` 是不是文件夹；`size` 文件的字节数，文件夹和无元数据的缺失项为 null；`modifiedAt` 文件的修改时间（毫秒）。文件已经不在了（删了、挪走了）时 `missing: true`，`modifiedAt` 为 null；没有远端元数据时 `size` 也为 null。列表读取缓存索引和文件 stat，不读成果内容。
- 没有时 `{"outputs":[]}`。
- 跨电脑成果：`path` 始终是报告原路径。镜像只匹配本任务：peer 任务优先当前电脑记录（含未带回状态），其次该任务其他电脑的最新记录，无记录才读本机；本机任务先读本机，再本任务历史镜像。任务收回本机仍可读取；size、modifiedAt 来自实际内容。单项上限 18,825,216 字节（17.953125 MiB，24 MiB 出站减 64 KiB 后按 base64 换算），图片和正文继续占用预算。超限未带回时返回 `missing: true, reason: "too-large", elsewhere: "电脑名"`，size 为执行端原始字节数，modifiedAt 为 null；目录含链接、条目超过 10,000 或打包失败则 reason 为 `unsupported`，size 为已统计字节数（可能不完整）。旧客户端可忽略新字段。镜像按任务隔离，写入失败不阻断回报；全局超过 1 GiB 或 2000 条时在写入路径按时间清理旧项。
- `GET /api/outputs/file?path=<路径>`：给另一台 Mac 上经隧道连来的 Heya 取一个成果（隧道到 heya 那台是本机请求，列表能读，但路径不在 Heya 那台的盘上）。同样只给本机。`path` 必须和当前 `/api/outputs` 列表里某项的 `path` 完全相同且不是 `missing`，否则 404；查询串只能有一个 `path`，否则 400。最后一段是符号链接的不给（404）。文件：`200 application/octet-stream`，带 `Content-Length`、`Content-Disposition`（原名）和 `X-Modified-At`（毫秒），超过 1 GiB 回 `413 too-large`。文件夹：`200 application/zip`（ditto 打包，压缩包里是这个文件夹本身），边打边发；ditto 出错或超过 1 GiB 时连接直接断开、不正常结束，客户端要当失败。

## 全家桶

Heya 的 Toolkit 页（`docs/design.md`「Heya 的全家桶页」）：每台 Mac 上 use-family 管的工具版本。daemon 每天检查一次（见设计），这里只读上次的结果，不现查。不限本机，验签和 `active` 设备同其他路由。

- `GET /api/toolkit`，不带查询串：`{ "checkedAt", "machines": [...], "tools": [...] }`。还没查过时 `{"checkedAt":null,"machines":[],"tools":[]}`。时间都是毫秒。
- `machines`：按检查顺序（本机在前，再是 `computers.json` 里登记的电脑）。每项 `{ "name", "checkedAt", "manager"?, "triedAt"?, "error"? }`：`checkedAt` 是这台最近一次答上来的时间（从没答上为 null），`manager` 是 `use` 自己的版本；最近一次没查成时带 `triedAt` 和 `error`（`unreachable` ssh 连不上、`no-use` 没装 use、`failed` 输出读不了），这时它的格子是上次的。
- `tools`：每个工具一行 `{ "name", "cells": { "<机器名>": 格子 } }`，`use` 在最前、其余按名字。只列管理器、CLI 和 app，不列 skill 和插件；某台没装就没有那一格。
- 格子：`{ "version", "state", "latest"?, "pinned"?, "note"?, "fork"? }`。`version` 是装着的版本（工具不报版本时为 null，如 sample-profile；cliplog 这类按源码跑的是提交号）。`state`：`current` 最新、`behind` 有新版（`latest` 是升级会装的版本）、`pinned` 老板固定在自己的构建上不跟上游（`pinned` 是 `~/.config/use-family/pinned` 里那句说明）、`manual` 管理器管不了（`note` 是原因）、`failed` 检查出错、`unknown` 只知道装着。`fork`：这个名字在 `~/.config/use-family/forks` 里时才有，`{ "state", "behind"?, "latest"?, "note"? }`，`behind` 是落后上游的提交数。
- 字段全部来自 `use status --json` 和 `use upgrade --check --json` 的输出，经 `redact`。

## Heya iOS 改版补的字段与接口（2026-10-30）

- 审批卡 `approval.full`（新事件才有）：`{ "fields": [{ "name", "value" }], "truncated"?: true }`，工具的全部字符串参数原文（已脱敏），按参数顺序，合计最多 20000 码点；超出时截断并带 `truncated`，App 要提示「未显示完整，去 Mac 看」。
- 提问选项 `recommended: true`：出题方在选项 label 末尾写「(Recommended)」或「（推荐）」时带上；label 原样不变。
- `GET /api/digest?slot=HH:MM`：今天已过的最近一个汇总时段（或指定时段）的内容，现算不存：`{ date, slot, from, to, summary, reports: [任务标题], completed: [仓库], waiting, unreachable: [主机] }`。时段未到或没配置返回 404。
- `GET /api/seats/status` 每个座位加 `history`：12 个字符，近 60 分钟每 5 分钟一格，旧到新；`1` 忙、`h` 部分时间忙、`x` 这一格里有一单失败、`0` 闲。来自 aiw 的 seat-ledger（结束时间和用时）加当前在跑的单。
- 任务列表每项加 `endedAt`：关掉或停止的时间（毫秒），没结束为 null。

## 中转（2026-11-03）

Heya 除了配对串里的 `url`（Cloudflare 隧道），还可以经 Heya 中转连 heya：连 `wss://<中转>/v1/client`，和 heya 做 X25519 握手，在 AES-256-GCM 加密会话里跑 HTTP 隧道帧，连接器优先把请求交给 daemon 的 `$HEYA_HOME/run/app-relay.sock`，建连时遇 `ENOENT` 或 `ECONNREFUSED` 才回退到 TCP 主口。两条路径均附加 `x-forwarded-for: heya-relay`。协议以 heya-relay 仓库 `docs/protocol.md` 为准。经中转的请求和这份合同里的完全一样：同样的路径、请求头、设备签名（签名串里的路径就是隧道帧 `0x10` 的 `path`）和 SSE；heya 把它当外来请求，「只限本机」的接口经中转用不了，和走 Cloudflare 时一样。

### 配对串的 `relay` 字段（ 起不再写）

配对串只给本机 Mac App，不带 `relay`；本机配对的 Heya Mac 经下面的 `GET /api/relay` 拿中转信息。以下是原来的说法。

heya 配了中转时，`heyaapp:1:` 配对串的 JSON 多一个可选字段：

```json
"relay": { "url": "wss://<中转主机名>", "account": "<账号>", "host": "<主机 ID>", "key": "<主机 X25519 公钥，标准 base64>", "token": "<clientToken>" }
```

- `url`：中转地址，`wss://` 开头、不带结尾的 `/`；App 连 `<url>/v1/client`。
- `account`：22 字符 base64url。`host`：主机公钥 SHA-256 的前 16 字节，base64url（22 字符），App 用 `key` 算一遍核对。
- `key`：32 字节 X25519 公钥，标准 base64。`token`：客户端令牌，只防外人占用中转；客户端是谁照旧靠设备签名。
- 字段缺失、类型不对或核对不上，App 当没有这个字段，配对照常进行。App 把它存进钥匙串（本机），不进日志、不上界面（设置里只显示中转的主机名）。

### `GET /api/relay`

已经配对过的设备不用重配：App 连上后（不论走哪条路）如果还没有中转配置，就发这个签名请求。验签和 `active` 设备同其他路由，不限本机。

- 200：返回和配对串 `relay` 字段同样的对象。
- 404 `not-found`：heya 没配中转，App 忽略，这次配对内不再问。

### App 的「连接方式」

存了中转配置后，Heya 设置里多一项「连接方式」：原路（配对串的 `url`）或中转，默认原路，存在钥匙串。切换后 App 重建客户端、重连事件流；没发出去的消息照旧按 `clientId` 补发。`POST /api/pair` 总走配对串的 `url`。

## 手机在哪

只当提示，不拿来放行任何操作；会话用 `heya where` 查，不写进提示词。

- 请求头 `X-Heya-Network`（不在签名里）：手机每个请求带 `wifi <IPv4>/<前缀>`、只有 IPv6 的 Wi-Fi 带 `wifi`、只有蜂窝在线带 `cellular`，后面可跟 ` near <probe>`。heya 按 `app.places`（`[{name, cidr, probe?}]`）认：连上的 probe 直接定地点；网段对上但该处配了 probe 却没连上写「可能在X」；别的 Wi-Fi、流量写「多半在外面」。值不认识就忽略，结果在内存里 10 分钟有效。
- 请求头 `X-Heya-Lang`（不在签名里）：两个 App 每个请求带界面语言 `zh-Hans` 或 `en`（别的中文、英文变体按这两种算，其余忽略）。heya 用它决定「写好了给 App 原样显示的固定文字」用哪种语言：审批卡片的说明、任务出错的原因、设置页的提示、推送标题这类（`src/l10n/`）。heya 只有一个当前语言：某台设备报的语言**变了**，heya 的语言就跟着变（存在 `metadata` 的 `app.lang`），所以 Mac 和手机语言不同时不会来回跳；存进库里的固定文字按写入时的语言写死，换语言后历史不回翻。不带这个头的旧 App 不影响 heya 的语言。AI 的回复、任务标题、老板写的内容不受它影响。
- `GET /api/me` 多一个 `probes`（只给 `active` 设备）：要手机在 Wi-Fi 下试连的 `host:port`。手机只走 Wi-Fi 网卡连，2 秒超时，按 Wi-Fi 地址缓存 5 分钟。
- `POST /api/presence` `{kind: "home"|"office", event: "enter"|"exit", at: <毫秒>}`：手机进出设置里定的家、公司 150 米圈时报一次，不传坐标。`at` 只收一天内、不超前一分钟的；每台设备每个圈只留最新一次，旧的不覆盖新的。200 `{}`；字段不对 400 `invalid`；未确认设备 403。App 报不出去存着（最多 20 条），回前台、下次进出圈时补发，400 的丢掉。

## 要事页

老板在  拍板：Heya 藏起主聊天，换成只放重要信息的「要事」页；主聊天挪到设置里的「完整记录」，照旧能看、能发。设计见 `docs/design/app.md`「要事页」。

### `GET /api/highlights`

本机资源告警出现在要事的待处理中。聊天历史、聊天搜索和聊天事件流省略这类告警。

```json
{ "pending": {
    "live": [{ "key": "claude-auth", "level": "error", "title": "…", "fix": "…", "since": … }],
    "alerts": [{ "eventId": 812, "createdAt": …, "line": "heya 卡在一个界面弹窗上，消息先排着。", "text": "…全文…" }],
    "cards": [ /* 同 GET /api/pending 的项，只含不属于任务的（没有 task 字段） */ ] },
  "digests": [{ "eventId": 900, "createdAt": …, "title": "安全漏洞速报", "line": "安全速报 2026-11-05", "text": "…全文 Markdown…" },
              { "createdAt": …, "title": "每日邮箱报告", "line": "今天 3 封要回：房东、银行、学校", "text": "…回报正文…", "task": 383, "ref": "report:task-report:…" }],
  "records": [{ "eventId": 880, "createdAt": …, "title": "推特关注取关", "line": "本轮确认关注 4 人、取关 10 人…", "text": "…" }] }
```

- `pending`（待处理）：
  - `live`：和 `alerts` 帧同一份（Claude 登录失效、额度用完、令牌快到期），没配分身模式时为空数组。
  - `alerts`：最近 24 小时 `category` 为 `alert` 的消息里还没处理完的，新的在前。处理完的不列：老板点了「知道了」（下面的接口）；之后 heya 正常回复过一次（卡弹窗、联系不上、API 出错这类）；「任务 #N 的会话已经启动，但没收到它的启动事件」之后任务 #N 有了回报（交给主会话的回报才算，老板或 heya 再给它发话不算）；关于 Claude 登录的通知在 `live` 里有 Claude 告警时由那条代替。模型调用失败、工作记录多天没收到、飞书群要拍板、本机后台脚本经 `heya alert` 发来的告警这四种只有点「知道了」或过了 24 小时才消失。`line` 是第一行（去掉 Markdown 记号，最多 120 码点），`text` 是全文，都已脱敏。定时任务的告警另带 `title`（同简报）。
    - 放在任务里跑的定时发现了问题：下面「今日简报」里说的那种定时触发的任务回报，同一次定时的最后一份回报第一行（去掉 Markdown 记号）以「有问题：」开头的，24 小时内、老板没点「知道了」时放在这里，和告警消息按时间合排；形状同简报里的任务条目（带 `title`、`task`、`ref`，没有 `eventId`）。点了「知道了」或过了 24 小时，它回到简报或记录（按是不是例行）。这个标记由 heya 在定时到点时随请求告诉会话；老板或 heya 在任务里发的话引出的回报不算。
    - 定时在主会话里跑（主会话自己排的，或任务关了退回来的）：回复第一行标了「有问题：」的消息 `category` 为 `alert`，同样列在这里，带 `eventId` 和定时名字 `title`；它不因之后 heya 正常回复过而消失，只有点「知道了」或过了 24 小时才走，之后回到简报或记录（按是不是例行），在这里时不在简报、记录里重复出现。
  - `cards`：还没结果的审批和提问，范围、顺序、字段和 `GET /api/pending` 一样，但只列不属于任务的（主会话自己、终端里的 Claude Code、轻量模式的定时任务）。批了、答了、过期了就不在了。卡片照旧用 `POST /api/approvals/<id>`、`POST /api/questions/<id>` 作答。
- `digests`（今日简报）：今天（按 heya 配置的时区）`category` 为 `digest` 的消息，按到达先后排；同一次定时分几轮说完的只给最后一条。`title` 是定时任务的名字（`app.highlights.names` 改过名的用改的名字，再是 heya 替老板排的定时事项的标题、抬头里的名字，最后是配置里的 id），取不出时没有这个字段；`line` 同上，`text` 是全文 Markdown。App 每份一张卡，默认折叠只显示 `title` 和 `line`，点开显示全文。
  - 放在任务里跑的定时（； 起绑了任务的定时到点回到那个任务跑）：今天由定时触发的那一轮任务回报也是一份简报，和主会话的按到达先后排在一起。这种条目没有 `eventId`（回报不进聊天），改带 `task`（任务编号）和 `ref`（这条回报在任务详情时间线里的 `ref`，`report:<requestId>`）；`title` 是定时事项的标题（`app.highlights.names` 照样能改名），`text` 和任务详情里这条 `report` 条目的 `text` 一样（去掉 heya 的抬头、已脱敏，App 显示成图片的图片路径已去掉），`line` 取它的第一行。只算回报（`event` 为 `report`），出错、被停的不算；这一轮的请求里有定时请求（`later:<定时号>:<日期>`，或配置定时的 `cron:`）才算，老板或 heya 在任务里发的话引出的回报不算。一轮里有几个定时时，有一个不是例行的就算简报、用它的名字；没有请求的一轮（子代理回来了接着报）沿用这个任务 3 小时内上一轮的定时（中间有一轮答了别的话，哪怕出错或被停，就断开）；同一次定时只给最后一份回报。App 在卡片上放「在任务 #N」，点了打开那个任务。条目的身份用 `ref`，没有 `ref` 时用 `eventId`。
- `records`（记录）：最近 7 天 `category` 为 `record` 的消息，新的在前，最多 30 条，同一次定时只给最后一条（复盘先说「等子代理读完」，最后一条才是结果）。App 一行一条：时间、`title`、`line`，点了展开全文。在任务里跑的例行定时（在 `app.highlights.records` 里）的回报照上面简报那样带 `task`、`ref`、没有 `eventId`，和主会话的按时间合在一起排；展开后带「在任务 #N」。Mac App 里展开的简报和记录下面有「回复」「开新任务」：「回复」在任务里跑的、任务还开着的，进那个任务、照回报那样引用这条（`reply.ref` 就是这里的 `ref`）；其余的进完整记录，输入框顶上引用这条全文；「开新任务」打开新建任务，框里先放这条原文。只填输入框，不自动发。
- 不放输入框。App 收到 `event`、`pending`、`alerts` 帧时重新拉这个接口，`tasks` 帧里有任务的 `latestReport` 和上一帧不同时也拉（在任务里跑的定时有了回报）；同一秒内多帧只拉一次。
- 太旧、没有这个接口的后台在连接时就被接口大版本挡下；读取失败时 App 显示错误并允许重试。

### `POST /api/highlights/dismiss`

```json
{ "eventId": 812 }
{ "ref": "report:task-report:…" }
```

- 老板在「待处理」里点了某条告警的「知道了」：这条以后不列。告警消息传 `eventId`；任务里定时发现的问题（没有 `eventId`）传它的 `ref`。两者只能有一个。成功 204；`eventId` 不是告警消息、`ref` 指的不是标了「有问题：」的任务回报 404 `not-found`；`eventId` 不是正整数、`ref` 不是 `report:task-report:…`、两个都带或带别的字段 400 `invalid`。重复点也 204。审批和提问不能这样关，只能作答。

### 主聊天（完整记录）

- 旧的主聊天整页不删，挪到设置里的「完整记录」入口，输入框、卡片、排队都照旧。
- 任务发起的审批卡（`approval.task` 有值）不再在完整记录里显示副本，到任务里批（任务详情和「等你处理」照旧列着）。

## AI 代提反馈（Heya 朋友版，）

只有从 Heya 引擎跑的 daemon（朋友版）有，别的 heya 下面两个路由都回 404 `not-found`、不推 `feedback` 帧。草稿由 AI 跑 `heya feedback draft` 写进库（见 `docs/spec/app.md`「AI 代提反馈」），heya 自己不往外发。

- 实时帧 `event: feedback`：`{"drafts":[{"id":3,"createdAt":1792690000000,"text":"这份反馈是 Heya 里的 AI 起草的……"}]}`，等朋友处理的草稿，按 `id` 升序，没有时为空数组。和其他实时帧一样不带 `id`、只推不存，连上先推一帧，变了才推。`text` 是要发出去的话，已脱敏，纯文本。
- `GET /api/feedback`：返回同样的 `{"drafts":[…]}`。不收查询参数（带了回 400）。
- `POST /api/feedback/<id>`：`{"status":"sent"}`（中转站收下了）或 `{"status":"dismissed"}`（朋友点了不发）。成功 204；同样的状态重发也是 204；已经是另一种状态回 409 `{"error":"decided","status":"sent"|"dismissed"}`；没有这份 404；字段不对 400 `invalid`。
- 发：Heya 朋友版把 `text`（再过一遍 `report.Scrub`）作为 `message`，加上 Heya 版本、系统、Mac 型号和 heya.log 最后 40 行（白名单），整份显示在卡片上，朋友点「发给开发者」后照原样 `POST` 到中转站的 `/v1/reports`（`kind: "feedback"`），成功后再告诉 heya `sent`。iPhone 不认这个帧，忽略。

## AI 账号（；、 开放部分手机操作）

设置里「AI 账号」页用。账号见 `docs/design/seats.md`「账号」；增删等配置改动经 `src/setup/account.ts`（整份配置先校验再写），改完 heya 等没有在发的消息、没有等老板的审批和提问、也没有 ChatGPT 登录在进行时自己退出、由 launchd 拉起生效（`restarting: true` 表示在等）。

- `GET /api/accounts` → `{configured, accounts: [{name, kind: claude|chatgpt|api, label, disabled, agent?, baseUrl?, signedIn: true|false|null, local?: true, seats: [{name, label}], main}], local: [{kind: claude|chatgpt, cli: "Claude Code"|"Codex", found, version?, signedIn: true|false|null, tooOld, added, minVersion}], claudeTaken, login: {name, again, state: running|failed|done, at}|null, restarting, dispatch: {needed, ready, state: idle|running|failed|unsupported, done, total, error?}}`。`dispatch` 是派单组件（ 阶段 1.5）：账号算得出两个以上座位、组件还没装时 `needed: true`；`done`/`total` 是下载的字节数。`configured: false` 是配置里没写 `accounts`（会话用这台 Claude Code、Codex 自己的登录）。`signedIn` 只看 ChatGPT 账号登录目录里有没有登录文件（不读内容）；Claude、中转站是 `null`。中转站只回地址，不回密钥和取密钥的命令。
  名录模式（agentCatalogVersion=1）的 `main` / `seats` 与删除接口共用 accountReferences：`main` 标记主聊天；`seats[].name` 为其余阻止删除的引用（lane:change/check/research、task:<编号>、rule:<编号>、旧座位别名），label 在有旧座位标签时取标签，否则原样返回引用键。暂停不消除真实引用，单纯属于某工具的账号不算占用；旧模式保留 seat/main 语义。
- API 账号的 `webSearch` 可选布尔值，GET 账号列表按配置返回该字段（未配置则省略）；false 仅允许 Codex，关闭其 web_search，未写或 true 保持原启动参数。
- `POST /api/accounts` `{kind, label?, local?: boolean, agent?, baseUrl?, smallModel?, webSearch?: boolean, key?}`：`api` 必须填非空 `smallModel`，缺少时回 `400 {error:"invalid",message}`，加好回 `200 {name, message}`；`claude` 只收本机的 Claude Code 登录：`local: true`（见下），或旧版 Heya 不带 `local` 的同样先查本机登录，登好了照常加，没登好回 `400 claude-local-only`（「先在终端登录 Claude Code，再到设置里加入」）不写配置；`local: false` 一律回这个；`chatgpt` 回 `202 {name}`，heya 用这个账号自己的登录目录跑 `codex login`（Codex 自己开浏览器，最多等 10 分钟），登好才写进配置，失败或取消把目录删掉，结果看 `GET` 的 `login`。名字由 heya 起（`chatgpt`、`chatgpt-2`…）；`label` 不填就按种类叫，和已有的重名时往后编号（ChatGPT 订阅 2…）。中转站的连接 Heya 先用首次引导那套检查试过再发。
- `POST /api/accounts {kind:"tool", tool:"qwen-code"|"opencode"|"workbuddy"|"qoder"|"doubao", label?}` 仅本机可用。成功回 `200 {name}`。未安装、版本未知、低于最低版本、版本不支持、未确认登录方式分别回 400 `cli-missing`、`version-unknown`、`too-old`、`unsupported-version`、`signed-out`。OpenCode 免费模型读取失败或列表为空回 400 `model-list-failed`。本机重复添加回 409 `local-taken`。同名 DELETE 走账号删除入口，检查引用，保留 CLI 自己的设置。
- `POST /api/accounts/<名字>/login`：ChatGPT 账号重新登录（`202`），用它自己的独立登录目录，不新建。本机 Codex（没写 `home`，或 `home` 实际指向 `codexHome(undefined)`）回 `400 local-login`，提示在终端里用 `codex login`；CLI 的 `heya account logout` 也拒绝本机账号，提示 `codex logout`。登录进行中，这个账号的停用、启用、删除回 `409 busy`；守护进程停下（正常或出错）时登录随之结束，没加成的账号不留目录，之后的改动都回 `409 busy`。`/disable`、`/enable`：委托来源暂停，立即生效、不重启；旧账号接口仍保留主会话账号不能停用的限制，新 `/app/ais/pause` 可暂停任何来源。`POST /api/accounts/<名字>/rename` `{label}`：改叫法（一行、最多 40 字），不用重启。`DELETE /api/accounts/<名字>`：删掉，有座位或主会话在用时 `409 in-use`；只删 heya 自己建的登录目录和密钥文件。
- 本机发现：GET 的 `local` 固定列 Claude Code、Codex，用会话相同的交互登录 shell 找命令、查版本、跑 `claude auth status` / `codex login status`，每个命令 10 秒，两种 CLI 并行；不读登录文件内容、不读钥匙串。探测缓存 60 秒，`added` 每次按当前配置计算；显式 home 的软链接也用 `codexHome` 归一化。最低版本取 `src/setup/local-cli.ts` 的 `MIN_CLI_VERSION`，对应 `docs/design/agent.md` 的 OSC 7501 要求。账号行的 `local: true` 标识本机 Codex。
- `POST /api/accounts {kind: "chatgpt"|"claude", local: true, label?}`：确认已安装、版本可读且达标、已登录后直接 `200 {name, message}`；只探测要加的那一个 CLI，整体最多等 20 秒（Heya 每个请求等 30 秒），超了按登录状态说不清拒（不写配置），探测结果照样进缓存，下一次直接用；Codex 不建目录、不写 home、不复制登录信息。失败回 400 `cli-missing`（没装）、`version-unknown`（版本查不到）、`too-old`、`signed-out`（没登录或无法确认）；本机 Codex 重复添加回 409 `local-taken`。删除本机账号保留 CLI 登录目录。页面说明和终端是同一个账号、额度一起算；不承诺用户级插件、钩子或权限继承。
- `POST /api/dispatch/install`：装派单组件（`202`）：从 Heya 更新包所在的下载站下载固定版本的 Python，核对 SHA-256，解到 `~/.heya/runtime`，用 Heya 引擎里带的 aiw 试跑过才算装好；装好后 heya 空闲时自己重启，座位按账号排出（`docs/design/seats.md`「自动排座位」）。失败不留东西，`dispatch.state: failed` 带原因，可以再发一次重试；正在装时回 `409 busy`，已装好回 `409 exists`。Windows 下载 x86_64 Windows 版 Python（解开后是 `python/python.exe`），用引擎里 aiw 的 `aiw_windows.py` 试跑，装好后写 `runtime/bin/aiw`（给 Git Bash）和 `runtime/bin/aiw.cmd`（给 cmd、PowerShell）（ 第 4 步）。安装进行中 heya 不自己重启，停下时下载随之中断。
- 错误：`{error, message}`，`error` 是 `invalid`、`exists`、`claude-taken`（409，一台只接一个 Claude）、`claude-local-only`（400，Claude 只能按本机登录加）、`not-found`（404）、`in-use`（409）、`busy`（409，已有一个登录在进行，或要改的账号正在登录）、`kind`、`config`（改了配置就过不了校验，`message` 说原因）。本机限定的子路由被手机调用时回 `403 local-only`，详见下表。


### 手机来源管理权限

以下开放项仍须验签且设备 active；来源为 `proxy` 或 `relay` 的请求只可使用下表开放项。白名单之外的 accounts 子路由默认本机限定（在验签前回 403 local-only）。

| 方法 / 路径 | 手机权限 |
| --- | --- |
| GET /api/accounts | 开放：脱敏账号列表、CLI 检测状态 |
| POST /api/accounts/:name/rename | 开放：仅 label |
| DELETE /api/accounts/:name | 开放：仍检查 in-use / busy，不是 CLI 登出 |
| POST /api/accounts | 仅 `{kind: "claude"或"chatgpt", local: true, label?}` 开放；不启动浏览器登录 |
| POST /api/accounts（kind: api） | 开放 `{kind:"api", agent:"claude"或"codex"或"pi", baseUrl, smallModel, webSearch?: boolean, key, label?}`；多余字段（包括 local）拒绝 400/403 |
| POST /api/accounts（订阅、未带 local:true） | 本机限定，包括 local:false；ChatGPT 浏览器登录、Claude 接入 |
| POST /api/accounts/:name/login | 本机限定：重新登录 |
| POST /api/accounts/:name/disable、enable | 本机限定；手机暂停使用 /app/ais/pause |
| POST /api/dispatch/install | 本机限定 |
| /api/accounts 下其他路径（含 logout、浏览器登录回调） | 手机一律 403；当前没有 logout/浏览器回调处理器，本机仍 404 |

 开放已确认手机填 API 密钥添加中转站；pending、revoked、账号锁和验签照旧挡。只扩大上表的请求体白名单，复用本机保存路径（密钥文件 0600），不增加连接测试接口；Mac 仍先试连接，手机按钮为「添加」。手机密钥只在发送时使用，提交后（包括失败）清空，不存 UserDefaults、不写日志。账号日志只记动作、kind、内部 name，不记请求体、密钥或 label；密钥不随列表/写入响应返回。手机主流程走 WSS + X25519 / AES-256-GCM 中转；通用 HTTP 路径仍只签名、不强制加密，本次未改传输协议。


## 分工与 AI（2026-11-10，，服务端第一段）

路径保留合同 `/app/` 前缀；均沿用设备签名鉴权，只允许 active 设备。、 起，手机也能调用规则起草和暂停来源/模型，Mac 上执行；起草只返回草稿，用户确认后另发保存请求。规则编辑带打开编辑器时的 expectedRevision，409 提示「这条刚被改过」并刷新，不重发旧编辑。模型和思考强度沿用已开放的 `PUT /api/seats/model`。账号子路由权限见上表。

| 方法与路径 | 请求 / 返回 |
| --- | --- |
| GET /app/team | `{guards, rules, fallback, fallbackOwned, fallbackLabel, updatedAt, dispatchOn, dispatchNote, recent}`；`fallbackOwned` 恒为三个 `true`，只保留旧 App 形状（分工已归名录）。 起没有 `preference` |
| GET /app/ais | `{accounts:[…], sources:[{id,label,kind,vendor,trusted,billing?,own?,quota?,quotaAt?,paused,models:[…]}（billing：subscription|metered，；工具和说不清的不带）]}`。`own: true` 是本机 Claude Code 自己的登录（~/.claude）：Claude 的额度缓存只给这样的来源，名录里几个条目指这一个登录时都带同一份；换了 CLAUDE_CONFIG_DIR 或用 API key 的不带。Codex 的额度缓存是中转上游最忙的那个号，不给任何账号来源（ 需求五节）。名录之前只有一个 Claude 账号时给它。`accounts`一个「号」一项，给设置 → AI → 供应商用：`{id,label,billing:"subscription"|"metered"|"free",credential?,agents:[{id,label}],entries:[agent/account…],signedIn:boolean|null,paused,quota?,quotaAt?,models:[{id,label}],failedSeats:[座位名],fault?:{kind:"auth"|"quota"|"other",at}}`。`fault`（「…· 上次使用时发现」）：这个号的座位最近一次碰到的故障（登录失效、额度/余额用完、其他：任务停下、Claude 订阅登录失效或额度用完、Codex 一轮失败时记，`src/store/seat-faults.ts` 存在 metadata 的 `seat-fault:<座位>`；真正答完的一轮（被打断的、迟到的不算）记 `seat-answer:<座位>`；故障和成功都记在这一轮实际跑的座位上——请求送入会话时由触发器记下会话当时的座位（`agent_requests.turnSeat`，会话正等重启时不记），不从会话现在的座位反推，记不出就不记；读的时候顺手删掉超过 24 小时的、读不懂的、座位表里已没有的这两类记录），这个号任一座位之后答完一轮就不再带，24 小时后也不再带；这两项写失败只记日志，不影响停任务和收尾；没有就不带这个字段。同一个登录（Claude 登录目录、Codex 的 CODEX_HOME）或同一个 key（baseUrl + 取 key 命令）的名录条目是一个号；`id` 是第一个条目（有凭据的排前，号用它的名字），详情进它，开关暂停 `entries` 全部；`models` 按规范模型 id 去重（opus 并到 claude-opus-5-5，档位和条目都并掉），`label` 是显示名；`signedIn` 只有 Codex 登录说得出（auth.json 在不在），其余 null；`paused` 是条目全停；`quota` 只挂能确定是这个号的。旧的 `sources`、`models` 形状不变，Agent 页、分工、座位、iPhone 照旧读它们。旧 heya 没有 `accounts` |
| GET /app/usage | 用量页（ 第⑤a步）：`{accounts:[…],balances:[…]}`，见下文「用量」 |
| POST /app/team/guard | `{guard:"cross-vendor-review", enabled:boolean, expectedUpdatedAt}`；`private-to-trusted` 已随 取消，不再生效 |
| POST /app/team/rules | `{kind,lane,seats,expectedRevision:null}`；已有同类同名额用现有 revision 更新 |
| POST /app/team/rules/:id | `{kind?,lane?,seats,expectedRevision}`；排序改用 `{before:另一个规则ID或null,expectedRevision}`（null 移到末尾） |
| DELETE /app/team/rules/:id | `{expectedRevision}` |
| POST /app/team/rules/from-task | `{taskId,kind,lane,seats,expectedRevision}`；kind 是用户确认的名字；也兼容 rules 请求的 fromTask；保留兼容，Mac 不再调用 |
| POST /app/team/offers/accept | `{taskId,expectedRevision}`；接受这单的建议，返回最新规则；新建传 null，更新传现有 revision；冲突 409 `{conflict:最新规则}` |
| POST /app/team/offers/dismiss | `{taskId}`；记「不用」，返回 `{ok:true}`；同一 `(kind,lane,seat)` 以后不再问，重复调用成功 |
| POST /app/team/rules/draft | `{text}`；便宜模型返回待确认草稿或 `{error}`，不落库；分类来源暂停时不发；文本含隐私且「隐私只给信得过的」开着时，还要求来源可信；最多等 15 秒；草稿只含接得了活的 AI；`GET /app/team` 的 `draftOn` 为 false（没配小模型）时一定失败，App 不显示入口 |
| POST /app/ais/pause | `{source:来源ID,paused:boolean}` 或 `{seat:座位名,paused:boolean}`，恰好一个目标 |

规则为 `{id,revision,kind,lane,seats,origin,uses,lastUsedAt,updatedAt}`，lane 是 write/review/draft，seats 是非空、去重的有序备选名单，不用 `+` 表示备选。`(kind,lane)` 唯一；改/删/从任务存/排序都检查 revision。冲突返回 **409 `{conflict:最新规则}`**；创建传 null，更新必须传正整数，漏传 400 revision。策略用 expectedUpdatedAt，冲突同样 409 `{conflict:最新策略及updatedAt}`。成功修改策略回最新策略，规则回最新规则，删除回 `{deleted:true}`，暂停回 `{changed:boolean}`。不存在目标 404 not-found；来源暂停时改子模型 409 source-paused；格式错误 400。

模型的 `readOnly`：aiw 不让它写的——aiw 定义里 `ro_only`，或 `kind: agent_use` 且没有 `workspace`，或 adapter 是 aiw 而定义里没有这个座位。`canWrite` 就是它没被标成只读。 删掉了按模型打分的强度，模型不再带 `strength`。Mac 的「换一个」写代码菜单不列 readOnly 的，canWrite=false 但不 readOnly 的照列并标「没评过写代码」。只读 `aiwConfig` 那一份文件，aiw 自带表里的标记读不到，要在这份里写明。来源 ID 为 account:<账号名> 或 tool:<provider>；座位写了 account 就归那个账号，没写时 Claude Code / Codex 座位用的是这台自己的登录：账号表里恰好有一个 claude 账号（或一个没有自己 home 的 chatgpt 账号）、座位的模型是本家的（claude-* / gpt-* 等）、不是 endpoint 也不是 cost=free，就归这个账号（`seatAccount`），否则归 tool:<provider>；模型包含 `{seat,source,maker,label,cost,costLabel,canWrite,dispatchable,state,paused,pauseReason,usedBy,recent}`。maker 未核实为 null；cost 为 free/subscription/credits/metered/null，null 的 costLabel 为「未核实」。来源关闭时子模型 paused=true、state=paused、pauseReason「来源已暂停，先恢复来源」。usedBy 是规则名字、沿用分工或聊天；recent 为最近主导任务的 `{id,title}`，或更新派活的 `{dispatch:{owner,state,startedAt}}`，无记录为 null。额度仍为既有窗口数组，`quotaAt` 是这组额度的读取时间（Unix 毫秒）；无法唯一对应来源时两者均省略，不补 0。

 起，「一件活交给谁」只有一处：任务自己写明的名单 → 命中的派单规则 → Agent 页该栏的 primary → backups。`heya task pick` 按这个顺序返回首选和最多两个备选；座位不可用或同一条验收两次不过才往下换。`POST /app/team/preference` 和 `POST /app/team/fallback` 已删除（404），旧的省钱/均衡/效果不再影响挑人。`POST /app/ais/preferences` 同轮删除（404）：旧的信任标记只在 `GET /app/ais` 里只读返回，`creditsMode` 字段也去掉（ 核实它不改任何派活路径）。

team.recent 从任务 pick 取最近 20 条分配（在最近 50 条有 pick 的记录内）；每项 `{taskId,title,pick}`。fallbackLabel 固定为「默认分工」（ 起统一叫法；AI 的 usedBy 里也写「默认分工」）。dispatchOn=false 只去掉默认派活，点名照常允许；暂停准入始终拦。

任务列表、详情增加 `pick:{kind,by:"rule"|"auto"|"named"|"off",rule?,lanes:{write,draft}}`，每个名额 `{seat,reason,byDefault?:true,byRule?:true}`；已有任务没有 pick 不补写。`reason` 是给人看的句子，随 Heya 的语言出中文或英文，不要按它的字判断：照默认分工挑的名额带 `byDefault:true`（两个 App 靠它决定「最近分工」里不列； 之前存下的任务没有这个标记，仍按中文理由里的「默认分工」认），照规则挑的带 `byRule:true`。判不出为 kind:null，正常默认名额理由「没判出是什么活，用默认分工」；判出种类但没有规则、按保留的默认顺序选的理由是「按默认分工」（ 前叫「沿用原有分工」，旧任务里还留着）。暂停的已分配模型通过 `pausedAis:string[]` 返回。座位是别名（如 `claude-opus`）时另给 `leadPick`：它落座的全名（`agent/account:model@effort`），App 的换模型菜单靠它停在当前那一行；座位就是全名时不给。规则 uses 只在实际选中后随创建任务增加，不因失败开单增加；不代表检查已完成。

任务列表、详情（含 tasks 帧）的可选 `ruleOffer:{kind,lane,seat,label}` 是服务端已生成、尚可接受的习惯建议，`label` 是 AI 的显示名。没有建议时省略，不由客户端根据换人动作自行生成。现有 `switchTaskSeat` 换任务主导，按「做这类活」记为 `lane:write`，不改该任务的 allow/pick。只在实际换到另一 seat 且 pick.kind 非 null 时记次数；同一 `(kind,lane,seat)` 累计第二次起、规则未把它排第一、且没有「不用」记录，才在本次换人的任务生成一条建议；只改思考强度、重复同 seat 请求、失败换人不计数。建议跨重启保留，下一次换人替换这单的建议。

接受建议以服务端保存的 kind/lane/seat 为准，按 revision upsert，`origin:'task'`，seat 排第一，原规则备选去掉重复 seat 后保持相对顺序；不会自动应用到已创建的任务。接受或拒绝成功后清掉同一组合的待问建议并刷新任务帧；冲突不消费建议。规则已把该 seat 排第一时也不再展示。没有可接受建议回 404 not-found；漏传/非法 expectedRevision 回 400 revision（有建议时），taskId 必须为正整数。拒绝无建议的已存在任务是幂等成功，任务不存在回 404。

### 用量：`GET /app/usage`（ 第⑤a步）

设置 → AI 的用量页，手机和 Mac 都能读（签名鉴权同其它 `/app` 路由）。座位状态和 `GET /app/ais` 的 `quota` 不变，仍只给每周。

```json
{ "accounts": [
    { "account": "me", "kind": "claude", "label": "Claude 订阅", "plan": null, "at": 1795255140000,
      "windows": [ { "window": "5h", "model": null, "used": 20, "resetsAt": 1795258800000 },
                   { "window": "week", "model": null, "used": 44, "resetsAt": 1795341600000 },
                   { "window": "week", "model": "Opus", "used": 30, "resetsAt": 1795341600000 } ] },
    { "account": "work", "kind": "chatgpt", "label": "ChatGPT 订阅 · 工作号", "plan": "Plus", "at": 1795254900000,
      "windows": [ { "window": "5h", "model": null, "used": 13, "resetsAt": 1795262400000 },
                   { "window": "week", "model": null, "used": 21, "resetsAt": 1795514400000 } ] } ],
  "balances": [
    { "provider": "deepseek", "label": "DeepSeek", "balance": "¥12.34", "error": null, "at": 1795255200000 },
    { "provider": "badrelay", "label": "Bad relay", "balance": null, "error": "unreadable", "at": 1795165200000 } ],
  "balancesReading": false }
```

- `accounts`：每个读得到窗口的订阅号一行，没有窗口的号不出现；Claude 在前，ChatGPT 按名录（再按 `accounts`）的顺序。`used` 是 0–100 的整数，`resetsAt` 毫秒；重置时间已过的窗口 `used` 为 0、`resetsAt` 为 null；读取时间超过一周的不出。`at` 是这一行用到的来源里最早的读取时间（毫秒），Mac 每行各写「几点读的」。`plan` 有现成数据才给（ChatGPT 取 Codex 记录里的 `plan_type`：Plus、Pro 等），否则 null。
- Claude（只有一个号）：`account` 是 `accounts` 里那个 claude 账号名，没有时为 `claude`；`label` 是「Claude 订阅」。两个来源：ccstatusline 的缓存（`app.quota.claude.file`，读取时间取文件修改时间）给 `sessionUsage` → `5h`，`weeklyUsage` → `week`，`weeklyOpusUsage` / `weeklySonnetUsage` / `fableUsage` → `week` 加 `model` 为 `Opus` / `Sonnet` / `Fable`；`bin/heya-statusline` 写的 `$HEYA_HOME/claude-rate-limits.json` 给 `5h`、`week`。哪个字段缺或为 null 就不出这个窗口，不按套餐推断（拿不到 5 小时就不出）。两个来源都有的窗口取较新的那份。读这一行时，ccstatusline 缓存自身超过 3 分钟就跑 `app.quota.claude.refresh`（同一来源一分钟最多一次）；只看它自己的读取时间，不看 `claude-rate-limits.json`，因为分模型的周额度只有它给。
- Antigravity：`kind: "agy"`，按本机 Google 登录列一行。`windows[].model` 为额度桶 ID，`remaining` 为 0–1 的剩余比例，`used` 为已用百分比，`resetsAt` 为毫秒或 null。
- ChatGPT：heya 自己跑的 Codex 会话（主会话和任务）每轮 Stop 时，从记录末尾 1 MiB 找最后一个带窗口的 `token_count` 事件的 `rate_limits`，按记录所在的号（`<CODEX_HOME>/sessions/年/月/日/rollout-*.jsonl` 的 `CODEX_HOME`，取真实路径）存一份（`codex_quota` 表，打开库时建；只存百分比、重置时间、`plan_type`，读取时间取事件的 `timestamp`；较旧的不覆盖较新的）。`window_minutes` 在 300 ± 30 记 `5h`，在 10080 ± 1008 记 `week`，别的长度不出；`limit_id` 不是 `codex`（或没有）的桶跳过，只取默认桶。读不到、格式不对静默跳过，不影响这一轮。不扫号目录里老板自己终端的会话。`account` 和名字取名录里用这个 `CODEX_HOME` 的 codex 订阅号（凭据 `home`、`run.account.codex_home` 或 `run.env.CODEX_HOME`，后两个开头的 `~` 展开成主目录），再找 `accounts` 里的 chatgpt 账号；`label` 是「ChatGPT 订阅 · <显示名>」（显示名本身以「ChatGPT 订阅」开头时直接用它）。本机 Codex 默认登录没人认领时 `account` 为 `codex`、`label` 为「ChatGPT 订阅」；对不上任何号的不出。中转 key 的 Codex 额度不进这里。
- `balances`：`config.providers` 中的按量付费供应商，由 `src/providers/balance.ts` 查官方余额。daemon 缓存超过 10 分钟（或没有）时后台重读，一次一个、30 秒超时，首次先返回 `[]`。`label` 是供应商名称，`balance` 为金额字符串，`at` 是读取时间。不支持查询的供应商 `balance:null,error:"unsupported"`，其它读取失败 `balance:null,error:"unreadable"`，不返回错误原文。整次读取失败时已有项改成 `unreadable`。没有供应商时为 `[]`。
- `balancesReading`：这次请求时后台正在读余额（第一次打开时就是 true，`balances` 还空着）。Mac 见到 true 且 `balances` 为空时写「正在读余额…」，5 秒后再拉一次，同一次打开最多补拉 2 次。未接余额服务时恒为 false。
- 不输出账号邮箱、key、错误原文、路径。

## 同伴（circle， 第一期）

三个接口均走正常设备签名鉴权，不允许 pending 设备；返回不缓存。

- `GET /api/circle?app=<插件名>`：app 必须登记在有效插件列表（`config.app.plugins` 加随包清单，配置同名优先），否则 404。可带 `v=2` 登记新版回执能力（其余未知参数 400）。返回 `{me, peers, prefs:{notifyStarts,onlineToast}, ammo, log}`，log 为最近 20 条 `{id,dir,peer:{key,name},item,n,at,seen?}`（新到旧）；me/peers 可带 gifts:{flower?:number,coffee?:number}（最近 24 小时）；ammo 是能扔的道具数，me 为 `{key,name,hidden,named,throws}` 或 null，peers 每项 `{key,name,online,active,today,streak,seen?,away?}`，seen 是这人 English 页最后一次有键鼠操作的时间（unix 毫秒，云端落盘，；离开期间不刷新；没有就是云端没记到），away=true 表示这人开着页面但空闲 ≥5 分钟或锁屏（90 秒内有效，不算在线）。该查询绕过本地缓存，向云带 here=1；可带 `away=1` 让这一路改带 here=2（云端记 away），`away=0` 或不带都是 here=1，旧客户端行为不变；可带 `idle=<0..86400 的整数秒>` 原样转给云端，云端把收到时间减 idle 记作 seen；away/idle 其他值或重复参数 400。无云身份时 `{me:null,peers:[]}`。
- `POST /api/circle/profile`：JSON `{name?:string,hidden?:boolean,throws?:boolean}`，只允许这三个键；throws=false 是不接收别人扔的东西。成功 200 `{}`，云端 4xx 状态和 JSON 原样返回，不可达/5xx 映射为 502。
- `POST /api/circle/prefs`：JSON `{notifyStarts?:boolean,onlineToast?:integer}`，至少一个键、只允许这两个键，只改给出的键；成功 200 返回完整 `{notifyStarts,onlineToast}`。notifyStarts 默认 true；onlineToast是上线横幅停留秒数，0..60 的整数，0 为关，默认 5（旧文件没有这个键也是 5）。独立持久化在 `$HEYA_HOME/circle-prefs.json`。

- `POST /api/circle/throw`：JSON `{app,to,item,n?}`，n 为 1..10 整数，默认 1；to 是同伴 key（12 位十六进制），item 是 egg/leaf/tomato/flower/coffee。一次扣 n 个，不足不扣，409 `{error:"no-ammo",ammo:<当前数>}`；云端 4xx（403 closed 对方隐身或不收、404 no-peer）原样返回并退回 n 个道具；本机不限制投掷间隔；成功 200 `{ammo}`。道具上限 10，存 `$HEYA_HOME/circle-ammo.json`，只在本机。

- `POST /api/circle/earn`：JSON `{app}`，Heya 每打对一屏（单词、短语、整句各算一屏，跳过不算，同一屏回去重打不重复）发一次，道具加一，满 10 不再加；成功 200 `{ammo}`，app 不是已装插件或有别的键 400。

后台每分钟读取时 here=0，不算页面在线。开始提醒在有 `app.notify` 时发送 NotifyHub，否则 SSE 广播 `event: notice`，data 为 `{title,body}`；此帧只送当前连接，不持久化或补发。插件清单可选 `title` 作为功能名称，缺省用插件 name。

扔东西：有 Heya 连着时每 3 秒读云端，首次广播 `circle-throw {app,items:[{id,from:{key,name},item,n,at}],late}` 前落盘 delivered，首次同时记 in 记录。`late` 表示最早一件超过 30 秒。SSE 握手 `GET /api/events` 带 `X-Heya-Circle-Version: 2` 时同步为已验签设备的所有已装插件登记新版能力（沿用附加请求头，旧 heya 忽略）；GET circle 带 v=2 仍能登记单个插件。能力按设备+插件保留到 daemon 结束。已登记设备对应的每条 SSE 新连接只补发一次 delivered 未 acked 的件（late=true）；其他旧连接不收补发，无新版连接时仍广播即 acked，并持久化待发 seen 向云报告，后续 ack 不重复上报。Heya 按 ID 去重，实际播了才 POST `/api/circle/seen {app,ids:[…]}`（最多 50 个 16 位十六进制 ID，未知 ID 忽略），成功 200 `{}`；先落盘 acked、补记录，再转云，失败不报错并在轮询重试。云端 sent 的 seen 补入 out 记录并广播 `circle-seen {app,items:[{id,to:{key,name},item,n,at,seen}]}`，每个 ID 一次。收件状态保存 25 小时在 circle-inbox.json；进出记录在 circle-log.json，每插件最近 50 条。没有 Heya 时不轮询，不发手机推送。

上线横幅：同一次每分钟读取里，某人从不在列表或离线变为 online，且 onlineToast>0，SSE 广播 `event: circle-online`，data 为 `{name,title,seconds}`；同一人 10 分钟内只广播一次（页面关开、隐身切换不刷屏），第一轮只记基线。不论有没有 `app.notify` 都走 SSE，只送当前连接，不持久化或补发。


### `POST /internal/ai/once`（随包插件，本机内部）

只在有随包插件时启用。拒绝中转来源及带任一代理头的请求，使用插件令牌认证。头 `X-Heya-Plugin-Token` 必须对应当前正在运行的随包子进程，以常量时间比较；重启后旧令牌失效。Unix 平台的子进程也收到指向本机专用口的 `HEYA_APP_SOCKET`。

请求 `{prompt, timeoutMs?}`：prompt 非空、UTF-8 最多 60 KiB；timeoutMs 为 1..180000 整数，省略用 180000。无其他键、无查询参数；HTTP 默认请求体上限仍为 64 KiB。

- 200 `{text}`：CLI 的生成文字。
- 403 `{error:"ai-unavailable"}`：中转、带代理头或令牌不匹配。
- 400 `{error:"ai-unavailable"}`：请求不合形状。
- 429 `{error:"rate-limited"}`：已有调用在跑，或这个插件滚动一小时已调用 60 次（仅受理的请求计数，失败也计数；重启插件不清额度）。
- 504 `{error:"timeout"}`：达到期限。
- 503 `{error:"ai-unavailable"}`：无 agent、账号停用、CLI 不可用/失败、输出不可解析、取消或正在关闭。

prompt、返回文字、CLI 错误和凭据不写日志、不存会话/反馈。随包插件自动并入 `/api/plugins`、插件代理和 circle 的有效列表，不写回配置文件；返回列表仍只包含 name。

## 技能

设计见 design/app.md「Heya 技能页和技能商店」。都在设备验签之后；错误照旧 `{"error":"<代码>"}`：`invalid`、`unsafe-path`、`too-large`、`incompatible` 400；`unknown-skill`、`plan-gone` 404；`conflict`、`needs-confirm`、`blocked`、`busy`、`builtin` 409；`unmanaged`、`local-only` 403；`signature`、`integrity`、`rollback`、`network` 502。

| 接口 | 请求 | 回 |
|---|---|---|
| GET /api/skills | | `{managed, installed:[Installed], available:[CatalogEntry], elsewhere:[ElsewhereSkill], catalog:{fetchedAt,error}}` |
| POST /api/skills/refresh | | 重新取并验目录，回同上 |
| POST /api/skills/plan | `{from:{store:"<名字>"}` \| `{path:"<绝对路径>"}` \| `{github:"<链接>"}}`；或 `{update:"<名字>"}`（已从商店装的技能的新版，等于 `{from:{store}}`，计划的 `replaces` 写着被换下的版本） | `Plan`：`{id,name,description,origin,files:[{path,bytes}],bytes,uses,replaces,confirm:[…]}` |
| POST /api/skills/apply | `{id, confirmed:["scripts"\|"unsigned"\|"replace-own"\|"replace-changed"]}` | `{name}` |
| POST /api/skills/set | `{name, enabled:boolean}` | `{ok:true}` |
| POST /api/skills/remove | `{name}` | `{ok:true}` |
| POST /api/skills/borrow | `{name}`（`elsewhere` 里的名字） | `{ok:true}`：在 `<HEYA_HOME>/skills` 建链接，记进 `.borrowed` |
| POST /api/skills/unborrow | `{name}`（`origin.kind:"borrowed"` 的名字） | `{ok:true}`：只删链接和记录，原文件夹不动 |

- `Installed`：`{name, description, group:"own"|"store"|"builtin", origin, enabled, uses, changed, problem, update, withdrawn}`；`origin.kind` 是 `own`、`folder`、`github`（带 `source.commit`）、`store`（带 `version`）、`builtin`（Heya 自带）、`borrowed`（带 `program:"claude"|"codex"|"agents"`）。
- `ElsewhereSkill`：`{name, description, program:"claude"|"codex"|"agents", dir}`，是其它程序目录里、Heya 还没用的技能；同名按 Claude Code、Codex、`~/.agents` 的顺序先到先得，Heya 目录里已有同名（大小写不敏感）的不再列。`group:"builtin"` 的不能开关或卸载（`builtin`）；给 Heya 用和收回只动链接，原文件夹不动。
- `uses`：`{scripts:[路径], network:"yes"|"no"|"unknown", secrets:同, declared, notes:[…], hints:[…]}`。`no` 只会来自商店的签名声明。
- 技能规划先识别字符串 `update`，其次识别 `from.store` 键，再检查 `from.path` 键。命中 `from.path` 即要求来源为 `local`，无论该键的值是什么类型。其他来源在设备验签后返回 403 `local-only`。本机仍须提供合法的绝对路径。
- `managed` 现在在哪台都是 true（老板的 heya 也放开，见设计）；`managed:false` 只剩旧版 daemon 会回，那时只有两个读（`GET /api/skills`、`refresh`），其余回 `unmanaged`。
- `Installed` 多两项：`dir` 是技能在 heya 那台 Mac 上的文件夹（链接已解开；App 的「问 AI」把它写进任务说明），`linked` 为 true 表示它是指向别处文件夹的链接（老板原有的白名单技能交接来的，或 AI 链进来的别家技能）：只读得到说明，`uses` 全是未知，删除只删链接。
- 语言：商店来的技能（`available`、`group:"store"` 的 `installed`、来源是商店的 `Plan`）的 `title`、`description`、`uses.notes` 按 heya 当前语言给（英文取目录里那项的 `en`，没有就是中文）；回给 App 的条目里不带 `en`。
- 任何写成功后设置版本加一，App 收 `settings` 帧重读。

## 电脑

`GET /api/computers`：老板账号下别的电脑（同账号的 host 设备，不含这台），见 docs/design/computers.md。有账号时多一个 `self: { "name": "example-mac-a" }`：这台自己的名字，新建任务「电脑」菜单用。

每个 `computers[]` 可带 `compatibility`，取值为 `compatible`、`peer-too-old`、`local-too-old`、`invalid` 或 `unknown`。前两种版本过旧方向分别提示升级对方后台或本机后台。

```json
{ "computers": [{ "id": "d_…", "name": "example-mac-b", "mode": "peer", "lastOk": 1794470000000,
  "reading": { "receivedAt": 1794470000000, "status": { "cores": 16, "cpuIdle": 0.92, "memFreeMiB": 40000, "memPressure": 1,
    "userActive": false, "onBattery": false, "capacity": 2, "running": 0, "agents": [{ "kind": "claude", "ready": true }], "…": "…" } } }] }
```

- `mode`：`peer` 经中转 `/v3/peer` 拉状态；`ssh` 是老板迁移期走旧路、不拉；`off` 不用。设置在 `$HEYA_HOME/computers/settings.json`。
- 连不上时没有 `reading`，`error` 是原因（`unreachable`、`no-support` 对方还是旧版、`key-changed` 对方密钥和第一次记下的不一样）。
- 任务整单搬到别的电脑跑时，`GET /api/tasks` 的那一行多一个 `computer: { "name": "example-mac-b", "quiet": false }`：在哪台跑；`quiet` 为 true 表示那台 60 秒以上既没答状态拉取、也没有发来任何已验签的请求（可能失联，5 分钟时主会话会问用户要不要换台； 起不再因为一次重连或某个中转节点慢就误报）。本机的任务没有这个字段。任务页的终端对这种任务回 `state: "none"`。
- 电脑之间互相调的 `/api/computer/*` 不是 Heya 设备接口：要同账号 host 设备的 `heya-computer-v1` 签名，见 src/computers/peer.ts。验签通过的请求（`inbox` 里的 `state`、`report`、`ledger` 等）同时算发来那台活着的证据，会刷新它的 `lastOk`。

## 本机称呼与做事习惯（ 第二段）

以下接口走 App 统一设备签名鉴权，仅 active 设备可用，手机和本机 Mac 都可调用；读写当前 daemon 的 HEYA_HOME，不跨机同步。不接 query，GET 不接 body，PUT 只接表中字段。错误不回显输入或配置。

| 接口 | 输入 | 成功响应（200） |
| --- | --- | --- |
| `GET /api/settings/habits` | 无 | `{text:string,base:string,limit:4000}` |
| `PUT /api/settings/habits` | `{text:string,base:string,reset?:boolean}`，整段替换；仅损坏文件可用 reset:true，base 可省略 | `{text:string,base:string,limit:4000}` |
| `GET /api/settings/call-name` | 无 | `{callName:string,callNameManaged:boolean}`，未配置为空字符串 |
| `PUT /api/settings/call-name` | `{callName:string}`，去首尾空白，空字符串删除字段 | `{callName:string,callNameManaged:false}` |

`base` 是 GET 返回的原文 UTF-8 sha256（64 位小写 hex）。服务端在写锁内核对，过期回 409 `habits-changed`，不改文件。两个 App 保留草稿，只更新 base 并提示「习惯刚被改过，草稿已保留，请核对后再保存」。正常保存不能省略 base。Mac 收到不同 settings_rev 时重读，未编辑字段更新；有草稿时比较服务端新值与旧字段 base，仅实际变化才标冲突、更新 base 并在下次保存先提示核对，无关更新保留草稿与原 base。iPhone 保存及清空重写成功直接使用 PUT 返回的 text/base，不额外 GET。

未签名 401，非 active 设备 403。非法字段 400 `invalid`；习惯格式/原文件损坏 400 `habits-invalid`，App 两项分别加载，坏习惯不影响称呼；显示「清空重写」，用户点击后 PUT reset:true。服务端在同一写锁内先验证新内容，再把坏文件改名为 habits.md.broken-<时间>（不跟随链接），然后写入；正常文件的 reset 请求回 409 habits-changed，防止覆盖并发修复。习惯仅文件缺失视为空；超 4000 Unicode 码点、非普通文件、符号链接、坏 UTF-8、NUL 一律拒写；生成说明时仍当没有。写入用私有权限临时文件原子替换，CLI/App 共用带 pid 的目录锁，争用回 503 `habits-busy`，确认进程已退出才接管。

称呼校验沿用 personalConfig（1–40 码点），失败 400 `call-name-too-long` / `call-name-invalid` / `call-name-reserved`；先校验整份配置，保存旧名到 `<HEYA_HOME>/past-call-names.json`（同样校验，最近 20 个）再原子更新配置和 configurePersonal。历史名用于防伪和旧记录识别。daemon 不是 Heya 自带引擎运行（engine === null）时 `callNameManaged:true`，PUT 称呼回 403 `call-name-managed`；两个 App 只读该项、显示「这台电脑的称呼在私有配置里设」，习惯照常写。其它文件/配置失败 503 `personal-unavailable`。

成功 PUT 更新 settings_rev。新说明立即使用新值，已运行的模型会话与历史不改写。两项独立保存，不宣称跨文件事务；首次引导可跳过。App 不直接写私人 Git 目录。

### GET /app/agents（已切换）

沿用 App 设备签名与授权；由 team 路由表登记。返回 `{team, agents, connectable, labels, rev}`，`rev` 是 `active-page` 对当前 `agent_choice`/名录计算的十进制字符串。

- 只服务已切换的库：名录来自 `config.agents`，分工、默认模型和 rev 来自 `agent_choice`/`seat_alias`；未完成切换（`agentCatalogVersion` 不是 1）返回 503 `agent-catalog-not-ready`，daemon 在启动阶段不会带旧配置运行。
- `team.main` 为 `{agent,account,model,effort?}`；`team.mainBackups` 为主 Agent 的备用 `Pick[]`，有序，主 Agent 用不了时按顺序挑第一个能接的（ 第④c1步；老库没有这行时为 `[]`，老 App 忽略这个字段）；`team.hand.change/check/research` 为 `{primary:{kind:"self"}|{kind:"pick",pick},backups:[Pick]}`。
- macOS 朋友版的本机 `connectable` 还包含 `kind:"app"` 的 WorkBuddy AI、Qoder 和豆包。它们的 `signedIn` 为 null，`installed` 和 `version` 来自 App bundle。App 的账号带 `toolKind:"app"`，豆包可接纯文字查资料时带 `textResearch:true`，`readOnlyOk` 表示仓库把关。
- App 的本机添加请求最长测试 180 秒。收到 PONG 后返回 200 并写名录。缺 App、派活组件、登录、验证或超时等情况返回 400，`error` 为 `not_installed`、`dispatch-required`、`login_required`、`verification_required`、`timeout` 等，`message` 为可显示的原因。非本机写请求回 403 `local-only`。
- 未添加时，`connectable` 按平台提供 Qwen Code、OpenCode 外接工具条目，包含 `installHint`、`loginHint`、`dispatchRange`。本机响应还带 `installed`、`signedIn`、`version?`、`readOnlyOk`、`versionError?`。已添加账号带 `toolAccount`（删除用的账号名）和 `readOnlyOk`（该账号能否接只读任务）。
- `agents` 一个工具一行：`{id,label,installed:null,signedIn:null,on,accounts}`。「Heya 直连」（旧名 Claude API 直连）这类只能当主聊天和任务负责人、不接派单的工具另带 `leadOnly: true`。账号含 `id,label,cost,private,trusted,on,freeOnly,endpoint?,credential?,apiHost?,default,models`；模型含 `id,label,efforts?,defaultEffort?,allowDefaultEffort?,maker?,aliasOf?,on,pausedPicks`。`pausedPicks` 保留按强度暂停的 pickKey。`default` 为编码后的 `model@effort`。账号有凭据时带 `credential`：字符串，就是它在 `/api/accounts` 里的账号 `name`（两端 App 用它把账号配对做改名和删除）；没有凭据的账号不带这个字段。不返回凭据内容、run 或密钥命令。可选 `apiHost` 只返回 API 凭据 baseUrl 的 hostname。可选 `aliasOf` 为同账号目标模型 ID，仅 opus/sonnet/fable/haiku 经现有 modelIdentity 解析且目标在本账号存在时返回；客户端可合并展示，原模型 ID、启停及选择语义不变。
- `checkSameMaker`（改）：做完把关的首选和备用里与「改东西」的首选同一家（改东西选「主 Agent 自己做」时就是主 Agent；名录 `maker`，没有就按模型 id 认，认不出的不列）的 pickKey 列表，不看开关；派单比的是这次实际写改动的那一家，页面拿改东西的首选来预告。App 在「换一家公司检查」开着时在这些行上写「和改东西的「X」同一家，…轮到它会跳过」（改东西由主 Agent 自己做时写「和主 Agent 同一家（改东西由它自己做）…」）。派单时按实际执行方的厂家跳过同一家的评审（`src/team/pick-work.ts` 的 `reviewGap`），主 Agent 自己写时就是主 Agent 这一家。
- `mainAutoMetered`（需求屏 8）：没人选过主 Agent（`metadata` 的 `agents:main-chosen` 没记；只有 `PUT /app/agents/team` 请求里带 `main` 时才记，初装和只改别的行、备用、默认模型都不记；没有这个标记的旧数据当没选过），默认挑选（订阅 > 本地 > 其他免费或额度 > 按量）落在按量付费的号上时为 `true`；App 在设置 → AI 写「主 Agent 会用按量付费」。选过主 Agent 后恒为 `false`，旧后台没有这个字段。
- `connectable` 为未列在名录的已知工具 `{id,label,how}`；`labels` 是身份/Pick 到显示文字的映射，模型一项写「Agent · 供应商 · 模型」：账号名以模型名结尾时不重复模型名；小浣熊来源的模型不带倍率附注（附注只在 `agents` 的模型 `label` 里，给下拉用），按原始 id 列的（如 `xhz/sn-sensenova-6-8-flash`）写成它对应的模型名。其他工具的安装和登录事实缺失时不推断为 true/false。
- 不写迁移、config.json、agent_choice 或 runtime 表；GET 只读。旧 `/app/team`、`/app/ais` 保持原形状，背后从新身份投影读取。

- `checkSuggestion?: {pick, label, reason}`只在把关交给主 Agent 自己、且有可只读派单的未暂停异厂商候选时出现。候选的厂商须已知，按加入顺序优先选最新可用项。理由用设备语言。

### POST /app/agents/check-suggestion

仅本机 Heya 的 active 设备可写，非本机回 403 `local-only`。提交 `{rev, accept: boolean}`，`rev` 与 GET 的十进制字符串相同。Heya 另用 `If-Match` 传加双引号的 pickKey，防止名录变化后接受另一条建议。版本过期、候选不匹配或当前已无建议回 409 `Conflict`。接受会在同一事务里把建议项设为把关首选并启用 `cross-vendor-review`；拒绝只记下该建议的 pickKey。成功回 200 和更新后的 Agents 页面。

### PUT /app/agents/team（已切换）

同其它 team 写接口验签并要求 active 设备；写入 `agent_choice`。body 为 `{rev, main?:Pick, mainBackups?:Pick[], lanes?:{change?:LanePlan,check?:LanePlan,research?:LanePlan}, defaults?:Pick[], pauses?:[{target,paused}]}`；只改出现的字段，成功返回与 GET 相同的页面及新 rev。

- 在一个数据库事务内比对 rev、校验整单再写入；过期返回 409 `Conflict`。格式错误 400 `invalid`，未知组合/权限不符 422，整单回滚。
- `pauses`：`target` 只收 `agent:<id>`、`account:<agent>/<account>`、`model:<pickKey>`（可带 `@强度`），且须在名录里存在；与 rev 检查同一事务。旧的 `trusted` 写字段已移除。
- `mainBackups`（ 第④c1步）：整份替换主 Agent 的备用，`[]` 清空；只收 Pick（没有「自己做」），最多 50 个。不能等于首选、不能重复，否则 422（中文原因）；新加的还要能做主 Agent（`validPick(…,'main')`，aiw 工具被拒）且没暂停；已在列表里的照旧可挪、可删，换首选时也不重查。按量付费的、不是私密的都可以放：按量付费的接手前先问老板，不是私密的掉线时不自动接手（ 第④c2步，见 `docs/spec/agent.md`「Claude 掉登录、额度用完的防护」）。改首选时新首选不能还在备用里：App 同一单把它从 `mainBackups` 去掉。
- 只有这一单新选的条目会被拒：已在列表里的（各栏原来的首选和备用、主 Agent 原来的备用）挪、留、删都不重查，换主 Agent 时也不重查名录、暂停和「换一家把关」；暂停的轮到时跳过，换一家按每单的执行方在派单时查。新选的被拒时原因写清是首选（「改东西的「X」…」）还是备用（「改东西备用里的「X」…」）。
- `self` 是当前主 Agent 自己处理，不向工具派单；备用仍按用途和权限校验。默认模型与每个用途独立，改默认不改变进行中的任务。主 Agent 变更在后台空闲重启后生效。
- 旧名字仍按用途解析，旧传输行的只读上限不放宽；执行会话带明确 `AIW_CONFIG`。旧接口从新身份投影读取，不复制一份可写分工。

### 未完计划的展示

任务列表、实时帧和详情新增可选 `incomplete: true`：idle、当前计划未勾完、没有待审批/待答/目录等待，也没有不早于计划更新的明确收工回报时，`displayState` 为 waiting。`decide` 仍独立反映最新回报是否待老板决定；需要老板时不返回 incomplete。Mac 的 incomplete 放在等待组，不归 Done 或 Needs you。关闭、停止、错误和正在执行的优先级保持不变。无计划保留原行为。

### 子任务归到主任务

老板：子任务归最上级任务会话，不单独出现在列表；沿 parent 最多 11 层（直接上级再往上 10 跳），不受祖先开关影响。缺失上级记录时退回链上最后一个存在的任务；直接上级不存在则子任务自己出行。遇到环以环内最小编号为最上级，该任务自己出行。未关闭后代通过 childNeeds（ESCALATE）或未答卡需要老板时，最上级 column=you；decide/do/reopened 原本由开着的上级处理，直接上级为 closed/stopped 或记录缺失无法转达时也算需要老板，columnReason 保留子任务原因，列表、看板和详情 activity 同判。有符合 workingChild 规则的运行/等待后代则跟随所选后代归 column=running 或 waiting、columnReason=child 并带 childRunning；后代全做完仍为 closed，子任务未读回报不另提示。已关闭最上级超过历史窗口时，仍为开着的后代补回入口。只改变展示，不改任务数据；详情 parent 永远为直接上级。Mac/iOS 有 column 时按 column 分组，被提升的关闭任务显示最后活动时间。childNeeds 条目带 column=you；旧后台可缺省。Mac/iOS 在 column=you 时将 decide/do/reopened 分别显示为「要你定／要你做／重新打开」，缺省时保持旧行为。只看直接上级能否转达；更上级关闭不妨碍直接上级答复，直接上级自己再问老板时才提升其需要。

任务开的任务按以下规则展示：

- `GET /api/tasks` 和实时帧不列出它；主任务关了或停了也不单独列出；直接上级记录缺失时自己出行。
- 它的审批卡、提问卡在 `GET /api/pending` 里 `task` 写主任务编号，新增可选 `child` 写它自己的编号；答卡仍按卡的 `id`。
- 它出错、卡住或有卡没答时，主任务那一行 `displayState` 为 waiting（主任务自己出错时保持 error），不返回 `incomplete`，并新增可选 `childNeeds: [{ id, title, reason, column?: "you" }]`，`reason` 是 card、error、stuck、long-command、quiet-stuck、halfway 之一；多层时（A 开 B、B 开 C）都算到列出来的那个（A）头上，卡片的 `task` 也写 A。它的「要你定」「问你」「要你做」先转给直接上级答；直接上级不开着或记录缺失时无法转达，也计入 childNeeds，原因保留 decide/do/reopened。
- `GET /api/tasks/:id` 的 task 新增可选 `children: [{ id, title, column, reason, plan?: { done, total }, step?, stuck?, machine?, background?, moving, lastActionAt? }]`（它开的任务，先开的在前；`column` 是 you、running、waiting、done、closed；`moving` 是它此刻是否在动：这一轮在跑或有非 service 的后台活，和 `column` 无关；`lastActionAt` 是 ms，它最近一次动作的时刻，取它这一轮开始/结束、最新步骤、最新回报和计划写入里最晚的，旧服务端不带；不含施工说明和座位）和 `parent`（开它的直接上级编号，不管上级开关）。
- 列表的父任务行带可选 `childCounts: { you, running, waiting, done, total }`：直接子任务按列计数，`done` 含 closed，`total` 是四者之和；孙任务算在它自己的直接上级头上。旧 App 不认时不画子任务条。
- 任务列表和 tasks 帧中的 `you` 行带 `activity: {kind:"you", reason, who:{id,title}, why}`。当前原因由 `waitReason` 投影，`who` 指向所选原因的来源任务。待批张数、卡住时长和操作沿用，动作只在详情返回。要你定和要你做的行可带 `activity.reportRef`，指向来源任务的回报，供通知识别新事项。Mac 和 iPhone 的「需要你」任务行只显示  的 `activity.why`，同一句带登录电脑和状态可能过时提示。其余栏显示 `waitReason` 文案，「在等别的」有 `waitingFor` 时优先显示原有定时行。详情顶部的原因、对象和操作由  的 `activity` 呈现。父任务的 `columnReason` 可以是子任务的原因，父任务自身是否出错以 `displayState` 为准。
- 消息未送达沿用  的分栏优先级。列表和详情先看首个需要你的后代，再看任务自身；若选中的分栏原因为 `you/undelivered` 或跨机送达的 `you/stuck`，`activity` 用送达时长、目标电脑和该消息的操作。可重发、撤回可撤的那条消息或确认关闭任务，无法撤回时显示相应提示。仍在送达时限内的子任务留在「在等别的」。送达状态独立于 `waitReason` 七类原因，同一来源任务若有过时提示仍并入该行；同一来源任务若同时要去某台电脑登录，`why` 先写「要去 X 登录」（不登录，重发也进不去），送达时长、重发、撤回、关掉照留（父 定）。 同一任务已确认停在会话原生权限框（OSC permission）时，排队的消息不遮盖批准原因。Heya 在「需要你」引导用户打开任务终端，确认同意后选 Yes。确认框清除后按原送达状态重算。跨机以执行端确认消息实际进入会话为准，转发或接收回执只说明消息在路上。
- `why` 中的子任务前缀、待批张数和暂停说明随服务端语言生成。待批卡为零且队列被打断暂停时，`continue` 走 `POST /api/tasks/<id>/messages` 发送「继续」，由新的主人消息恢复队列。
- 任务详情（`GET /api/tasks/<id>`）的 task 带可选 `activity`：任务页标题下的「现在」一行。服务端按和列表分栏同一套事实和规则（`taskColumn` / `factsOf`：本轮是否在跑、`taskBackground`、待批卡、在等的子任务、定时、是否已关）算好，旧服务端不带。`kind` 是 `done`、`working`（带 `step`，当前一步）、`background`（`label`、`startedAt`、`count`，后台在跑什么）、`child`（`id`、`title`、`step?`、`background?`，在等哪个子任务和它此刻做什么）、`you`（`reason`、`cards`、`decide`、`who:{id,title}`、原因 `why`（ask/do 为具体事项，子任务带编号，其他原因按服务端当前语言生成）、`actions:[{id,label,method,path,body?}]`；`who` 是要操作的自己或后代，`path` 属于该任务。客户端给消息动作补 `clientId`，`method:"open"` 打开该任务的完整记录。没说清去向（`halfway`）有继续和关掉，审批卡继续在原位作答。要你做可确认完成，要你定可引用事项。登录和卡在弹窗有专用操作。支持这些操作的客户端在任务详情请求带 `X-Heya-Task-Actions: mac` 或 `ios`。服务端才发 `method:"client"`，旧客户端使用原有操作。引用回报的 `messageId` 含 `report:` 前缀。Mac 登录动作按任务的运行环境给出命令，在提示的电脑上执行。iPhone 的 Claude 登录动作提示在打开的终端输入 `/login`。安全拦截可关闭，或打开预填原任务标题和原因的新任务表单。多个子任务等候时，顶部带可选 `moreChildren`，子任务卡片带可选 `why`）、`quiet`（`minutes`、`stuck`，没动静多久。因 `quiet-stuck` 或 `long-command` 进入「需要你」时仍用此 kind 兼容旧客户端，同时带 `reason`、`who`、`why`、`actions` 和毫秒时间戳 `since`，新客户端用它每分钟更新时长）或 `waiting`（在等别的）；后台服务项（`service: true`）不算。另有 `moving`：此刻是否在动，取这一轮在跑（`status` 为 running）或有非 service 的后台活，和 `kind` 无关——一轮在跑同时有待批卡时 `kind` 是 `you`、`moving` 仍是 true；旧服务端不带，App 退回按 `kind` 的 working/background 判断。没在跑一轮、没后台活、没做完的任务 `kind` 为 `quiet`（不到 15 分钟也是，`stuck` 为 false），不再冒充「Heya 在做」。多层的「要老板」按 `shownParent` 归到最上层：A 开 B、B 开 C，C 出错时 A 的详情 `activity` 也是 `you`/`error`，和列表一致。
- 任务详情的 `children` 每项带可选 `background: [{ kind?, label, startedAt }]`（服务项已排除）：子任务后台还在跑什么。App 在做组的卡片上写「后台在跑：label · 已跑时长」，代替没动静；`lastActionAt` 也算上最新回报时间（ 实测回报没算进去）。
- 子任务没有自己的页面：App 把子任务放在主任务页右侧的子任务看板：四组固定为轮到你、在做、在等别的、做完了，空组不画，做完了默认收成一行；卡片写当前一步、`plan` 的 done/total、`machine` 和 `lastActionAt` 算出的没动静时长，不写座位；它的卡（`child` 是它）显示在它那张卡下面，只出现一次；点卡片就地展开，展开的内容和「看全部记录」用 `GET /api/tasks/<子任务号>` 读它自己的 plan.steps 和 timeline；「看全部记录」那一层里有输入框（改掉  里只看不说的部分），用 `POST /api/tasks/<子任务号>/messages` 直接对它说话，和对普通任务说话是同一个接口、同样算老板亲口说的；后台随后给还开着的上级任务排一条系统通知（`src/agent/task-family.ts` 的 `toldChild`：「老板直接对你开的任务 #N 说了：…」，不用它转达，也不是对它的授权；按 Heya 补充的格式发，先脱敏再截到 800 字），上级任务时间线里显示成 Heya 的一条补充。老板每说一句上级任务会被叫起来看一眼；只发图片不带字时不通知；只通知直接上级；打开的详情带 `parent` 时改显示主任务页并展开它。它收工、出错、要问老板，后台都转给主任务，由主任务在自己的回报里用大白话转述。
- 旧 App 不认这些字段时照旧可用：主任务因 waiting 进等你，子任务从主任务页的时间线点进去。

### 四栏

`GET /api/tasks` 和实时帧每行新增 `column`（you、running、waiting、done、closed）和 `columnReason`，App 按它分组：等你 / 进行中 / 在等别的 / 做完了，不再自己判断。

列表、实时任务帧和任务详情的 `task` 共用服务端分栏投影。`icon` 按最终栏目（含子任务提升）映射为 `you → hand`、`running → spinner`、`waiting → clock`、`done → check`、`closed → closed`。`badge` 是显示标识或 `null`。`question`（要回答）、`decide`（要你定）、`do`（要你做）仅出现在 `you`；`check`、`accepted`（已自动验收）仅出现在 `done`；`autopilot-held` 在对应的 `waiting` 行显示「留给日报」。列表和详情都按决定最终栏目的任务判断 question 徽标。父任务由子任务提升到需要你时，徽标取该子任务的等待原因。旧客户端所读的 `displayState`、`decide`、`asks` 保留原义。


来源是 （老板决定）：每轮结束任务用 `heya task end done|ask|do|external "<一句说明>"` 报这一轮的去向；ask/do 用 `--item "<事项>"` 写要你做或定的那件事，普通说明不算事项。CLI 拒绝缺 `--item` 或事项为空的 ask/do。ask/do 用于用户本人能处理且阻塞后续的事项，建议另开也用 ask 请用户拍板。没有回报时保留有效的 ask/do。旧 ask/do 缺 item 时，取本轮对应的首段有效事项，do 也可用未按的「交给 Heya」按钮事项。有回报但仍缺事项时，按未完成定时或非服务后台活降为 external，其他情况归 done。去向只在老板发话或开始新一轮前算数；没报时看回报里的文字（收工 / 要你定 / 问你 / 要你做 / 没点的交给 Heya / 本单的定时）。进行中只由事实决定：本机有请求送进会话（sending/sent），或跨机由执行端状态快照确认在跑，或后台有非 service 的活、等目录、子任务在跑，或在等送达/追问，或其全部未完成定时均为一次性 at/after 且不等待祖先任务完成；重复定时及无法确认规则的跨机定时不提升父任务；只排队或只写进 outbox 待送达的不算（刚排队、刚转发的头一分钟算正在开始，免得老板每说一句任务就跳去在等别的再跳回来）。

- you：card（审批/提问卡）、error、stuck（卡在弹窗或额度；或跨机消息已到执行机、入队满 5 分钟仍没进会话）、quiet-stuck（在跑却 30 分钟没新动静）、long-command（底下的命令跑了 2 小时以上）、decide（有效去向是 ask：要你定、问你；问你算报告里任一行开头，不只在第一行）、do（有效去向是 do：具体要做的事项，或按正文推断的未按交接按钮）、reopened、halfway（没报去向、Heya 追问过之后新回报仍说不清，或问过 30 分钟没有新回报）；子任务要老板时主任务也是 you，原因取子任务的。老板发话后 ask/do 不再算（新一轮会重新判）。仅要求批卡的 ask/do 按当前卡或有效权限快照判断。
- running：running（本轮真在执行）、background（后台还有命令或子代理）、dir（等目录）、child（自己本会落到 waiting、done 或 closed，但有任意层未关闭后代在 running，或 waiting/undelivered、waiting/asking、waiting/approval-reported，或 waiting/scheduled 且全部未完成定时为一次性 at/after、不等待祖先任务完成；重复及规则未知的跨机定时不提升；子任务要用户确认时仍按上面进 you）。`child` 的行多带可选 `childRunning: { id, title, column, step? }`：先选 running 再选 waiting，同栏按任务编号升序取第一个，列表与任务页共用 workingChild；父任务跟随所选后代归 running 或 waiting。column 为所选后代的 running/waiting，旧服务端缺字段按 running 显示。waiting 时后台 childRunning 和 taskActivity 均省略 step，App 写「子任务在等别的 · 标题」，不附旧步骤。多层时也是列出来的那个上级名下直接显示的；`step` 是它当前步骤的摘要，没有就省略。App 的行写「子任务在跑 · 标题」，有步骤再加「 · 步骤」，不再写自己的做完了。column 为所选后代的 running/waiting，旧服务端缺字段按 running 显示。waiting 时后台 childRunning 和 taskActivity 均省略 step，App 写「子任务在等别的 · 标题」，不附旧步骤。多层时也是列出来的那个上级名下直接显示的；`step` 是它当前步骤的摘要，没有就省略。App 的行写「子任务在跑 · 标题」，有步骤再加「 · 步骤」，不再写自己的做完了（#1042）。
- waiting：approval-reported（旧回报仅要求批卡，当前无待批卡及其他分栏证据；`displayState` 为 `waiting`，详情和列表均给出 `waitingFor.title`，子孙没有处于 running 的任务时，从最近的回报、去向、活动或本任务及子孙的审批卡决定／plan 提问卡答复起，静默满 30 分钟归 `you/halfway`）、scheduled（本单有没到点的定时，也就是 external 报的那种；排在收工前面，因为到点还会被叫起来）、undelivered（请求还在排队，或已转发但对方还没收下、收下了还没开始，不算进行中；自入队满 5 分钟仍没送到则进 you/undelivered；执行电脑收下但会话尚未接收则进 you/stuck）、asking（回报没报去向，Heya 正等时机自动追问一次：`task-halfway.ts`，回报一分钟后、同时最多两单；追问送达并开始执行才算问过，未送达会重试并占着名额；问过仍说不清进 you 的 halfway）。done：done（有效去向是 done）。closed：closed、stopped。
- `destinationItem`（可选）：当前有效 ask/do 的事项，优先采用独立 item，也可由回报中「要你定／问你／要你做」段落提取。提取时去掉前缀、合并换行，超长截断至 120 个 Unicode 码点并以「…」结尾。输出脱敏，不包含普通 note。仅要求批卡的事项留在回报历史。App 的任务页顶部和「需要你」卡片使用 `activity.why` 展示，显式 item 也可在回报末尾看到（已有相同行时不重复）。
- `waitingFor`（只在 column=waiting 时有）：`{ title, at?, after? }`。原因是 approval-reported、asking 或 undelivered 时只有 `title`（「审批卡已处理，等任务接着报」「Heya 正在问它停在哪」「话还没送到，Heya 在重试」，随后台语言），App 照原样写这一行；原因是 scheduled 时是本单最早的那个定时：`title` 定时的标题，`at` 下次跑的时间（毫秒），`after` 是「任务 #N 做完后」那种定时等的单号（没有 `at`）。有时间的排在等某单的前面。App 在行里写「明天 20:00 再看 · 标题」或「等 #N 做完 · 标题」，时间在前，行窄时截掉的是标题。Mac 和 iPhone 都优先显示这行，没有这行时才用 `waitReason`。
- `unseen` 只决定行首红点，读了不挪栏；红数字只数 you。没有这两个字段（旧 heya）时 App 照旧按 `displayState` 分组。算栏失败时这一行不带这两个字段。

## 体检

`POST /api/doctor`，签名设备可用（不限本机），给 Heya 的「反馈」页体检区域用；`heya doctor --heya [--json] [--answer]` 跑同一套检查。请求体可省略或 `{"answer":true}`：`answer` 只在 App 里单独点「试答一句」时为真，会花 token，默认不跑。其他字段或非布尔 `answer` 回 400 `invalid`；没有体检实现（旧 daemon 或测试替身）回 503 `busy`。

返回 `{at, version, checks: [...]}`。`at` 是 ISO 时间，`version` 是这台 heya 的版本。每项：

- `id`：`daemon`、`herdr`、`account`、`agent-cli`、`agent-login`、`agent-start`、`agent-answer`、`tasks-stuck`、`network`、`permissions`，顺序固定。
- `status`：`ok`、`warn`、`fail`、`skip`。依赖的上一项失败时这一项是 `skip`，`detail` 写「跳过：先修上面那项」，不猜结果。
- `title`、`detail`、`fix`：给老板看的人话（中英随 daemon 语言）。`fix` 只在需要时给。
- `action`：可选按钮，取值 `login`（去登录，Agent 自己的登录）、`account`（打开设备页，Heya 账号）、`settings`（打开 Agent 设置）、`reinstall`（重新安装）、`terminal`（在终端里跑第 6 项那条和任务相同的启动命令，让朋友看到报错）、`tasks`（打开任务页）、`privacy`（打开隐私设置）。`network` 不给按钮；App 只认这七个整串，其他值不出按钮。
- `data`：机器可读的小字段，键名固定：`version`、`recordedVersion`、`minVersion`、`whence`、`path`、`launchAgent`、`state`、`daysSinceContact`、`agent`、`signedIn`、`exit_code`、`signal`、`reason`、`queued`、`stuck`、`errored`、`exitsLastHour`、`lastExitCode`、`taskId`、`invariants`（第 8 项的栏目体检违例，元素包含 `taskId` 和 `rule`）、`read`、`denied`、`leftover`、`answered`（第 6 项途中按任务方式自动作答的启动弹窗，如 `trust`、`external-imports`，；只给 App，Mac 诊断白名单不收，不进诊断附件）、`prepare`（第 6 项临时目录或设置文件没建成时为 `failed`，同样只给 App）。第 6 项另有 `launch`/`launchCwd`（终端按钮要跑的启动命令和目录，只给 App，不进诊断附件），失败时带 `screen`（最后 20 行，已去 ANSI 和控制字符、终端宽度折行的先拼起来再遮蔽、行截 160 字符、家目录换成 `~`、用户名按单词边界换成 `<user>`、主机名和电脑名换成 `<host>`、密钥遮蔽含 Bearer、下划线前缀的键名、JSON 的 `"token": "…"`、JWT 和 32 位以上十六进制串）；其他项不带屏幕。
- `tasks` 项的 `data.taskId` 是页面上该选中的任务（出错的最后一条，其次卡住的，再次排队的）。

第 6 项走真实任务的启动路径：每次在 `<HEYA_HOME>/agent/doctor-start/run-*` 新建一个临时目录（跑完删掉），启动参数和任务相同；Claude Code 带只含 `skipDangerousModePermissionPrompt` 和 `claudeMdExcludes` 的 `--settings`（`<HEYA_HOME>/agent/doctor-start/settings.json`，任务设置文件里的同两项），codex 带同样的 `trust_level` 覆盖；启动弹窗按 docs/design/agent.md「启动弹窗自动处理」用同一个函数作答（信任选是、外部引用选否），弹窗出现 1 秒后再按，按后 10 秒内仍是同一弹窗视为画面没刷新，每种只答一次；整段没有状态的启动报超时，不报确认框。heya 不写 `~/.claude.json`（Claude Code 选信任后会自己给临时目录记一条）。崩溃留下超过 1 小时的 `run-*` 下次体检清掉。答了还在、认不出的弹窗照旧报「停在一个确认框」。「打开终端看」的命令在 `agent/doctor-start` 里跑。临时终端名字以 `heya-doctor-` 开头，最多 15 秒；无论通过、退出、停在一个确认框、超时还是 hc 出错，都 kill 并 rm，残留数写进这一项。停在一个确认框（`blocked`）是单独的失败文案，不说成超时。daemon 每次启动也会扫一遍 `heya-doctor-` 开头的终端并清掉。同一进程同时只跑一次体检，进行中再来的请求复用同一份结果。第 8 项从 heya.db 的 `agent_start_exits` 表和路由器的 `StartExits` 取数，不扫日志。

## 工作单与自行执行记录

任务列表（`GET /api/tasks`）与 tasks SSE 的可选 `orders` 每项仅 `{id,version,doing,risk}`，不带正文、四段字段、运行记录。任务详情（`GET /api/tasks/<id>`）的可选 `orders` 数组：每项 `{id, taskId, version, doing, notDoing, context, acceptance, risk, body, updatedAt}`，risk 为 `low|medium|high`；不暴露本地说明文件路径。`handsoff` 详情可选数组按时间顺序带最近 30 条，列表/SSE 仅最近一条，元素为 `{taskId, at, reason, detail}`，reason 为 `blocked|owner|no-other|dispatch-failed|self|self-declared|unknown|error|protected|switch-on|switch-off`；detail 是脱敏的自行执行原因。工作单与记录随任务返回，锁定任务沿用原可见性限制。缺字段或空数组不显示。taskId=0 的开关事件属于全局变化，任务页可见，汇总只计一次。Mac/iPhone 默认一行显示编号、风险、要做什么，展开工作单全文；客户端须容忍列表摘要没有 body。

### 工作单运行与验收（ 第三步）

仅任务详情的 orders 元素增加可选 runs 数组，元素为 `{id,orderId,version,acceptance,seat,maker,strength,at,result,criterion,artifactVersion,artifactReason}`；review 为 0/1，result 为 null/pass/fail，criterion 为脱敏失败项（成功为空），maker 未核实为 null。artifactVersion 是短提交号、`sha256:` 加短摘要或「无法绑定」，后者附 artifactReason；旧记录为空或缺字段。不向 App 暴露本地运行目录。旧客户端忽略新增字段。

：仅任务详情的 orders 元素另加 `status`、`seat`、`review` 三个可选字段，供折叠行显示短状态。`status` 按当前版本最近一次非评审运行：`waiting`（没派过）/`running`（有运行未出结果）/`pass`/`fail`；`seat` 是该运行的座位显示名（名录 label，取不到省略）；`review` 是最近一次评审结果 `pass`/`fail`（没有省略）。列表/SSE 摘要不带这三个字段，旧客户端忽略新增字段。

任务会话 op=task 新增 action=pick，接收 order、risk、need 字符串数组、review 布尔值；返回 candidates（顺序为第一推荐及备选，每项 seat/reason/strength）、message、commands，追加时还有 prepare/note。仅已登记且 handsoff 当前开启的任务使用。order 支持 registerRun/id/seat/run/review/dir 登记实际运行，dir 可选、须为绝对路径，缺省用任务 cwd；以及 id/result/criterion 登记验收。跨任务 ID 拒绝。CLI 的 order 列表包含成品完整版本和运行目录，供本任务接续使用。

## 派单总开关

`GET /api/settings/switches` 返回 `{handsoff:boolean, privacyMask:boolean, autopilotDefault:boolean, shadow:boolean, machine:string}`。machine 是当前连接电脑的名称（未配置时用主机名）。仅作用于这台电脑；没有跨机转发接口。autopilotDefault 缺省为 false。

`POST /api/settings/switches` 接受非空对象 `{handsoff?:boolean, privacyMask?:boolean, autopilotDefault?:boolean}`，字段严格为布尔值；shadow 只读，未知字段/空对象/非对象返回 400。成功返回同 GET 的当前状态，settings_rev 加一，由现有 SSE 推送 `settings {rev}`。实际改变的每项写全局 taskId=0 的 switch-on/off 事件，handsoff 的 detail 沿用空字符串，隐私遮罩和自动驾驶默认值的 detail 分别为 privacyMask 和 autopilotDefault（仅全局审计，不混入主导不动手的任务提示和计数）；原值重写不重复记变化事件。

两接口均要求已激活的老板配对设备 P-256 请求签名，复用 habits 的时间窗、nonce、防重放及撤销检查；未签名 401，pending/revoked 403。HEYA_AGENT_TOKEN、Authorization Bearer、hook token 不替代设备签名；hook socket 不提供此操作。文件写入失败返回 503 switches-unavailable，不泄露路径。CLI 原有用法不变。

## 新建任务的模型与运行设备

`GET /api/task-options` 经 App 设备签名鉴权，返回 `TaskOptions`（正本 `src/models/types.ts`）：

```json
{"models":[{"choice":"anthropic/claude-opus-5-5","selection":{"ns":"anthropic","id":"claude-opus-5-5"},"label":"Opus 5.5","maker":"anthropic","efforts":["medium"],"local":null}],"computers":[{"id":"local","name":"office","self":true}],"cells":[{"choice":"anthropic/claude-opus-5-5","effort":"medium","computer":"local","state":"ready","billing":"subscription"}]}
```

可带草稿 query：`cwd`、`attachments=true|false`、`privateWork=true|false`、重复 `lockMaker`。它们对应 `DraftFacts`，两种菜单均只读 cells；草稿变化重读。 起 `privateWork` 仍被接受，但不再隐藏任何电脑或账号。电脑读数 45 秒过期；无 `exact-model-v1` 的对端整列 `computer-old`。offers 不含账号或凭据，仅在 offerRev 改变后经 host 签名通道 `/api/computer/offers` 拉取缓存。

`POST /api/tasks` 新增 `selection:{model:{ns,id},effort}`、`meteredOk:boolean`。`effort:null` 明确表示无强度，不能省略成远端默认。`computer` 不给为自动，只在该 Selection 的 ready 电脑里比较压力，没有 ready 就失败；指定则校验那一格，不换电脑。成功响应增加 `computer`。旧 seat 请求能推出 Selection 就走同一判定，不能推出则保留旧路径。运行中任务、定时和子任务不补写 Selection。

格子 `state` 是 `ready`、`metered-consent` 或 `blocked`。只有按量账号的格子为 `metered-consent`，指定该台时需弹确认，并在当前 POST 带 `meteredOk:true`；不为子单或下次任务建立许可。blocked 的 why 同 POST 的 400 error：`computer-offline`、`computer-old`、`computer-full`、`computer-busy`、`computer-agent`、`computer-repo`、`computer-dir`、`computer-files`、`computer-lock`、`computer-key`、`unsupported-kind`、`model-missing`、`effort-unsupported`、`lock-maker`、`cannot-lead`、`paused`。按量未同意回 `metered-consent`。 起不再产生 `seat-private` 这个格子原因（换座位时遮罩关闭的 `seat-private` 仍保留）。其他正文、附件、目录和锁的原有格式校验仍生效。

本节取代前文 seat 账号跨机限制及 `machine-account` 对新路径的规定。`GET /api/seats.hereOnly` 只给旧 App，按模型对应 cells 是否有可选对端算。`GET /api/computers` 保留原合同；status 新增可选 `offerRev`、`features`，旧版本缺字段仍可读。


起菜单和「设置 → AI → Agent」同一份来源：本机设置里开着、但新建任务在本机跑不了的模型也进 `models`，本机那一格 `blocked`：只接派出去的活的工具（aiw：pi、OpenCode、Qwen Code、WorkBuddy…）的模型 `why:"cannot-lead"` 并带 `tool`（设置页里的工具名，如 `"WorkBuddy"`，客户端写「只在 WorkBuddy 里能用，不能主导任务」），设置里暂停的工具、账号、模型或强度 `why:"paused"`。这些只给本机菜单用，不进 `/api/computer/offers`，另一台看不到。已有能主导的路子的同一模型（同 id 或同名，如 pi 里的 DeepSeek）不另起一行、也不给那行多加档。`label` 和设置页同一个函数（`src/models/label.ts` 的 `modelLabel`）：配置里只写了原始 id（如 `gpt-6-astra`）时说成 `GPT-6-Astra`。`choice` 的 id 部分一律小写（`choiceKey`），两台大小写写法不同的同一模型合成一行，交接落座也不分大小写；`selection` 照旧是第一台报的写法。

`models[].contextWindow`（给  屏 10「一次能读多少」）：这个模型一次能读多少 token，只取有正式来源的：Codex 登录自己写的 `<CODEX_HOME>/models_cache.json` 里的 `context_window`（只有 `heya daemon` 进程会读，`src/cli.ts` 打开开关，测试和别的脚本调 `daemon` 都不读；多个 Codex 登录各读自己的目录；同一模型有几个账号时取说了的那个；文件半写读坏时这次给 `null`、下次重读，`src/models/context-window.ts`）。Codex 的这份表会过期（`docs/design/seats.md`），表里没有的新型号也是 `null`，界面写「未知」之类，不要当 0；Claude Code、中转账号、派活工具和设置里暂停的模型读不到，给 `null`，不估。各台的 `/api/computer/offers` 里每条 offer 可带同名可选字段，旧版对端不带；表里取第一台说了的值。收费标签用 `cells[].billing`，不另加字段。

`models[].sources`（给  屏 10）：这台能主导这个模型的路子，`[{label, billing}]`。`label` 是设置页、分工页同一套「Agent · 供应商」名字（`src/agents/pick-label.ts` 的 `sourceLabel`，凭据有自己的名字时用它），不带模型名；`billing` 和 `cells[].billing` 同一套。一个账号一条，顺序就是自动挑的顺序（订阅、免费在前，额度其次，按量最后；同价时 Heya 直连在后），有两个以上来源时界面在第一条前写「先用」，只有一个时不写。暂停的、派活工具的不列（它们是灰格子）；只有另一台报来的模型没有这个字段，界面当「不知道」。`src/models/bindings.ts` 的 `bindingSources`，不进 `/api/computer/offers`。

升级顺序：`cannot-lead`、`paused` 两个码只出现在本机那一格，对端看不到。新后台配旧版 App 时，旧 Mac 写兜底的「暂时无法运行」，旧 iPhone 只灰不写原因；装上新 App 就有原因。不另加客户端能力开关。

 评审修正：本机没有 agents 模型目录时（即使对端有清单）`GET /api/task-options` 回 404；客户端收到空 models 也回退旧座位菜单。草稿变化仍会重读，但 `privateWork` 自 起不再改变菜单。POST 从标题和正文识别发版签名私钥需求，所有格子（含自动的本机）按 `status.owns` 判断 `computer-key`；GET 没有正文，不判断此需求。采样器存在时只用实际读数；无采样器仍检查本机工具登录。

`unsupported-kind` 表示该模型只能在本机运行（native-api），对别的电脑置灰，接收端也拒收。Offer 可带 `localOnly:true` 表示这一限制，不含账号或凭据。只有 POST 显式指定 computer 才记 pinned；自动交接拒收停下，但允许重开。拒收原因在任务时间线使用当前语言。

途中换模型：有 selection 的任务必须能从新座位推出明确 ModelRef，随后同步更新 selection；推不出回 `machine-account`。追加消息携带新 selection，接收端精确解析到自己的账号，换不了回报原因且不执行该消息。整单搬家携带 selection 发 start-exact，不继承 meteredOk，目标端需要按量时拒收并要求重新确认。发送 start-exact 前重新检查 exact-model-v1，旧版对端不发包，发起端停下提示升级。 起途中换到按量模型可带本次同意：`selection` 信封带 `meteredOk:true`，只对这一次换有效（见「换模型：`PUT /api/tasks/<id>/seat`」）；追加消息不带同意，消息里的另一个按量选择照旧被拒。

 第二轮：对端没有新鲜读数时交接消息仍留 outbox 重试，不按旧版本停单；明确缺 exact-model-v1 才提示升级。搬回本机、拒收及重开按 selection 精确落座，落不了停单记录原因。无采样器时本机 owns 也实际探测签名私钥；旧 seats 接口计算 cells 前刷新本机登录。


### 账号身份

`/app/agents` 的账号和 `/api/seats` 的座位可带 `identity`：不透明的凭据身份摘要；客户端只比相等，不显示、不解析。账号标签使用凭据名；新任务主导菜单以 identity+model+effort 合并，先分启停组，默认选 CLI，已用直连的会话保持直连。前后端派单列表均不跨工具合并；Mac 设置主聊天保留各工具连接。新任务同身份优先 CLI，主聊天在直连时也保留 CLI；任务详情从完整 seats 补回当前直连（canLead=false 可能仅表示未作新任务代表行），再合并身份。main.label 与菜单行共用凭据名显示规则。缺字段按原账号 ID 处理。计费按同身份最贵类别。`ModelRef`、`Selection`、`Offer`、`Cell` 字段不变。

### 撤销任务上一步或上一轮

任务详情顶层 `undo: {supported, request?, revision?, tools: string[], step: UndoPlan, turn: UndoPlan}`，UndoPlan 为 `{supported, request?, revision?, tools: string[], reason?: string, autoWakeups?: number}`。顶层旧字段等于 turn，保持兼容；step/turn 分别给出两项可用性及被撤范围的工具。执行端为 Claude、可定位最后一条已送达老板消息时 supported=true；request 是该请求 ID。revision 绑定轮次、回退位置和工具调用（新增调用后必须重读确认）。tools 列出该轮调用过的工具名（不含参数）；工具的外部效果及文件改动不会回退，客户端在 tools 非空或 autoWakeups>0 时确认。
`POST /api/tasks/<id>/undo` 正文 `{request: string, revision: string, confirmed: boolean, mode?: "step"|"turn"}`（省略 mode 默认 turn；其他值 400），须带详情里的 request；轮次已变化、非 Claude、记录不完整或排队中有消息时 409。未确认且存在工具调用或自动叫醒处理时 409。成功 `{status:"idle", text:string, attachments:string[], files?:[{id,name,size}]}`（：撤整轮时 attachments/files 是老板那句原话带的图片 id 和文件，同撤回排队消息，后台同时释放它们、可再发：从撤销时起按未用附件再留 1 天，并转到发起撤销的那台设备名下，换台设备撤也能直接发；只撤上一步时 attachments 为空数组；跨机任务返回发起端本机的附件）：关闭旧进程，另起会话从老板最后一句前分叉；第一次消息之前回退为空会话。历史保留，任务页隐藏撤回部分，text 原样回填输入框，attachments/files 放回附件区（客户端有草稿时禁用）。同批合并的多条请求暂不支持（不能仅撤其中一句）。跨机 peer 任务的详情立即返回发起端按任务、对端与纪元缓存的 offers；无缓存或缓存超过 30 秒时 undo、step、turn 的 supported=false、reason=undo-checking。每次详情读取同时启动后台查询（含建立连接最多 3 秒，同一任务同时只查一次），完成后记录结果与时间；结果变化或从过期恢复时沿 tasks SSE 通知刷新。超时/离线/旧端无接口时缓存 supported=false，reason 分别为 undo-timeout、remote-unreachable、undo-unavailable。POST 仍向执行端实时校验 revision 并执行，App 的请求与成功响应形状不变。执行最多 15 秒；失败返回 409 undo-state/undo-unavailable。超时后执行端可能已成功，隐藏范围仍经持久同步收敛。

mode=step 只撤最后一条非 sidechain assistant（同 message.id 的多行算一步）及其后续行；从该步第一行截断，前文另存新 UUID 后 --resume，旧文件不动。若它是本轮第一步，退到用户原话之前，与 turn 相同；否则保留会话和时间线里的用户原话。成功 text 均为该轮用户原话（owner.originalText ?? owner.content），客户端回填，已有草稿时拼在前面。按该步首行 timestamp 到撤销时间隐藏任务时间线，库中记录保留。步骤时间无法定位时 step.supported=false。两端菜单为「撤销上一步 / Undo last step」说明「只撤 AI 最后一步，原话回到输入框」与「撤销上一轮 / Undo last turn」说明「撤掉这一轮，原话回到输入框」。

跨机撤销内部接口：`POST /api/computer/undo-offer` 接受 `{task,epoch}`，返回本机 `undoOffers` 的 step/turn；`POST /api/computer/undo` 接受 `{task,epoch,request,revision,confirmed,mode}`（mode 必填 step|turn），成功返回 `{status,text,visibility:{firstAt,lastAt,wholeTurn,ref?,ownerText?}}`。两接口沿 ComputerRoutes 的 heya-computer-v1 验签，仅匹配调用电脑、任务号和当前 epoch 的托管行；输入错误 400，不匹配/过期 revision/未确认工具 409。执行走原有 router 动作队列，工具确认只列被撤范围。执行端持久发出 undo 信封；带原始 at 的 report 以执行端时间判定隐藏，迟到回报不重现；双方保留原始历史。

任务撤销自动叫醒与原因：以请求账本中最新的用户原话为准；其后非 sidechain、非 isMeta、type=user、字符串 content 且 promptId 不同的自动叫醒（后台完成、定时、自动通知）归入这一轮。turn 从用户原话行截断，时间线从原话到撤销时隐藏；step 仍定位最后一条 assistant（同 message.id 的多行一起），跨叫醒也适用。tools 包含所选撤回范围全部工具；autoWakeups 是该范围涉及的自动叫醒 promptId 去重数，step 包含触发最后一步的那次叫醒。N>0 时确认另显示「还会撤掉这之后 N 次自动叫醒的处理」。revision 也绑定叫醒集合，增加叫醒后需重新确认。新用户原话始终成为新一轮边界。

supported=false 时 reason 逐条表示：task-missing（任务不存在）、remote-unreachable（执行电脑不可达或交接信息缺失）、task-inactive（任务非 running/idle）、session-missing（无活动会话）、not-claude（非 Claude）、session-changing（待切换动作/座位）、session-id-missing（无会话 ID）、running-queued（有 queued/sending 请求）、no-owner-message（无用户原话）、owner-prompt-missing（原话无 promptId）、owner-hidden（原话已隐藏）、transcript-missing（转录缺失/不可读/无效）、merged-requests（同批合并多请求）、owner-not-in-transcript（转录中未定位原话）、no-assistant-step（无助手步）、step-time-missing（步骤时间不可定位）。跨机查询等待/超时/旧端不支持另用 undo-checking/undo-timeout/undo-unavailable；执行端 reason、autoWakeups 随 step/turn offer 原样回传。Mac 悬停和 iPhone 灰按钮长按显示当前语言的一句话原因；未知代码使用通用暂不可用提示。草稿/附件及客户端操作中另显示本地原因。

### 插件课程下载

`GET /internal/courses/index.json`、`GET /internal/courses/<课程>/<文件>.json`：拒绝中转来源及带任一代理头的请求，以 `X-Heya-Plugin-Token` 交 runtime.authenticate 校验。不接受 App 签名、任务 token 或查询参数。课程/文件 ID 为 `[a-z][a-z0-9-]{1,39}`，不接受百分号编码。口令不符 403 `courses-unavailable`，未登录或已撤销 401 `account-required`；节点不可达 503 `courses-unavailable`。本机以云账号签名按节点顺序取 `/v1/courses/<路径>`，网络错误、5xx 或单节点 3.5 秒超时才换节点（两节点合计小于插件自己的 8 秒）；2xx 按上游字节原样转发（插件按 index.json 核大小和 sha256，不能重新编码），超过 4 MiB 回 502；其他状态的 JSON 原样转发，429 带 Retry-After。插件环境 `HEYA_COURSES_URL` 指向此目录并以 `/` 结尾。

-：任务列表、tasks 帧及详情增加 closedAt：agent_tasks.closedAt，毫秒，无值为 null；closed 与 stopped 均由存储层写关闭时间。

：任务 timeline 每个自动续接的请求批次至多追加一条 kind=heya、note=auto-continue、at、text 的本地化提示「网络断了一下，已自动接着做」，不新增错误回报或用户消息；两次续接仍失败时沿用 error 回报与需要你分栏。

## 设置 → AI：API key 供应商

只限这台 Mac（`LOCAL_ROUTES`），手机一律 403 `local-only`。逻辑在 `src/providers/service.ts`，路由在 `src/channels/app/provider-routes.ts`。任何响应里都没有明文 key（只有 `keyMasked`）。

- `GET /api/ai/magpie`、`POST /api/ai/magpie/install` 已删除，返回 404。
- `GET /api/ai/presets` → `{groups: [{id, label, items: [{id, name, agents: ["claude"|"codex"]}]}]}`，读 Heya 自带地址表，不依赖 magpie。
- `GET /api/ai/providers` → `{providers: [{id, name, preset?, keyMasked?, endpoints: {chat?, responses?, anthropic?}, agentsAvailable, bound: [{agent, account, disabled, inUse}]}] | {error: "unreadable"}, legacy: [{account, label, agent, kind, legacy: true, accounts: [{account, label, agent, kind}]}], migration: {failed:[{id,name,reason,reasonCode,at}]}}`；`at` 为 ISO 时间，只返回未迁成的绑定供应商。
- `POST /api/ai/providers/migrate`（空体或 `{}`，同其它供应商写接口只限本机）→ 200 `{migrated: [id], failed: [{id,name,reason,at}], message}`；部分失败也答 200，失败账号原样保留；`message` 为「magpie 里还有 N 家没接到 Agent，没搬」。多余字段 400，迁移记录或备份读写失败 500 `config`。
- `POST /api/ai/providers` `{preset: <id>, key, agents}` 或 `{custom: {name, chat?, responses?, anthropic?}, key, agents}`，`agents` 是 `claude`/`codex` 的非空列表 → `{id, accounts}`。
- `POST /api/ai/providers/<id>/key` `{key}`；`…/models`（空体）→ `{id, models}`（不存，每次现拉）；`…/agents` `{agents}`；`…/disable`、`…/enable`（空体）；`DELETE /api/ai/providers/<id>`。除 models 外成功都答 200 `{id}`。

供应商跨机同步（工作单 414，后台）：`GET /api/ai/providers` 额外返回：

- 供应商行增加可选 `uid`，用于关联同步状态；本机 id 仍是原操作路由使用的 id。
- `sync.pending:[{uid,id?,name?,source?,remoteOnly?,state,reason,at}]`，state 为 `key-pending | keychain | config | in-use | local-missing | confirmation-pending`，at 为 Unix 毫秒。`source` 为该 key 版本来源电脑在电脑目录里的显示名，未知或来源是本机时不带。未取得 key 的条目保留在 pending，带名字供列表显示，尚不进入可用账号；在用时停用/删除显示待生效。
- `POST /api/ai/providers/<id>/sync-retry`（空体或 `{}`，同其它供应商写接口只限本机）：立即重拉对方快照，仅合并和重试该供应商，沿原验签、权限和取 key 路径。200 `{id,sync}` 返回更新后的完整同步状态；仍未应用的条目继续留在 pending。没有待处理项（含未知 id）409 `no-pending`；对方不可达或无法重拉时 502 `network`，原 pending 保留。多余字段 400 `invalid`。
- `POST /api/ai/providers/<id>/sync-keep` 确认远端待确认行继续隔离（`remoteOnly: true`），只隐藏该凭据世代的提示。若待确认行带 `archiveOnly: true`，界面按 `uid` 展示原条目，并用该行的 `id` 调用 `sync-keep` 归档旧删除。归档跨重启保留，原配置、绑定、密钥和同伴同步状态不变。`POST /api/ai/providers/<id>/sync-delete` 仅对 `canDelete: true` 的待确认供应商开放，明确删除该本机供应商及其密钥和绑定，沿用在用保护。两条路由仅限本机，使用空体或 `{}`，成功答 200 `{id,sync}`，条目已经变化或不存在答 409 `no-pending`。
- 当前保守边界：主聊天 main 仍引用待删账号时保持 `in-use` 并提示先切换账号；空闲不自动改变主聊天选择，切换后下一拍补删除（设计边界待确认）。
- `sync.legacy:[{account,reason}]`：旧账号未能纳入或只能本机使用的原因。`sync.blocked:[{computer,reason}]`：对方公钥变化等同步阻断原因。
- `sync.warnings:[{uid,name?,reason,at}]`：本机写过的密钥被另一台较新版本替代的提示（包括同时换 key 的输方），按胜出版本去重。
- `elsewhere:[{computer,kind:'claude'|'chatgpt',label,here:'missing'|'signed-out'}]`：另一台登录了而这台没登录的订阅线索，仅内存、不超过 45 秒，不能当本机登录证据；不包含凭据或路径，也不新建本机订阅账号。

仅供同账号电脑的签名 peer 路由（不用 App 身份；沿 `verifyPeer`、吊销与防重放）：

| 路由 | 请求 | 响应 |
| --- | --- | --- |
| `GET /api/computer/providers-v4` | 无 | `{providersRev,snapshot:{version:1,records:[…],retired?}}`。活动条目含 uid 及 def、key、agents、disabled、catalog、deleted，另有可选的 settings；每组为 `{value,clock:{ms,count,device}}`。key 含 keyRev、keyMasked 和可选 fingerprint；catalog 只有 agent、agentId、models；settings 是 `{claude?:{smallModel?,webSearch?},codex?:{smallModel?,webSearch?}}`（账号级非密钥设置，`webSearch:false` 只允许 codex；旧版对端不带这组，收方视为不改动）；墓碑仅含 uid、key（keyRev 和可选 fingerprint）及 deleted 两组。退役边仅含 uid、target、family 和 fingerprint。不含本机账号名、读取命令和密钥。 |
| `POST /api/computer/provider-key-v4` | `{uid,keyRev,publicKey}`，publicKey 为一次性 X25519 公钥 base64 | `{publicKey,nonce,ciphertext,tag}`，发方一次性公钥、12 字节 nonce、密文及16字节 GCM tag（均 base64）；HKDF-SHA256 info=`heya-provider-key-v1`，salt 与 AAD 同为 `uid\|keyRev\|发方\|收方`。最新版本不匹配或本机还没拿到该版本返回 409。 |

两路由均要求电脑功能开启、对方 mode=peer，未签名/名单外/重放/已吊销 401、功能关/非peer 403。固定公钥变化停止同步并要求重新确认；旧端路由 404 静默。`GET /api/computer/status` 新增 `providersRev`、`features` 中的 `provider-sync-v4`（新版供应商路由为 `/api/computer/providers-v4` 与 `/api/computer/provider-key-v4`，混合版本暂停供应商交换），以及 `subscriptions:[{kind,account,label,signedIn,identity?}]`。订阅状态不落数据库。列表 `elsewhere` 按账户归并电脑显示名，`here` 为 missing、signed-out 或 signed-in，可带本机 `localAccount` 用于将状态放在该订阅行。

取 key 要两台同时在线：换 key 后持有新 key 的电脑关机，另一台等它再次上线；不建立离线密钥队列。两台时钟差超过 60 秒验签失败，只显示连不上。ChatGPT 有已确认身份时按身份匹配，缺少本机匹配账号时仅显示来源设备。旧端不带身份时按家展示。
- 失败 `{error, message}`：`bad-key` 400、`forbidden` 403、`no-balance` 402、`network`/`other` 502、`invalid` 400、`not-found` 404、`in-use` 409、`config` 500、`exists` 409（另带 `existing: <已有的供应商 id>`，界面可让用户直接用它）。多余字段、格式不对一律 400 `{error:"invalid"}`，不带 `message`（界面自己写通用提示）。HTTP 网络故障或超时仍为 `network` 502。添加失败撤回钥匙串，换 key 验不过保留旧值；钥匙串或配置失败为 `config` 500。接口地址带查询串、片段或账号密码时 400 `invalid`。还没给任何 Agent 用的供应商，停用/启用什么也不改、照样成功。

分工页 `GET /app/agents` 额外带 `divisionSyncIssues:[{computer,labels}]`。仅当同步的主聊天或分工人选因缺少本机账号而无法应用、且能核实来源电脑和条目显示名时才返回。界面用这组显示名。

### 供应商去重

`GET /api/ai/providers` 从 `config.providers` 列出已保存的 API key 供应商，不再读取 magpie 登录型条目；带 magpie 的旧账号在启动时迁移；失败保留旧读取命令，仍可从 Agent 页管理。同家同凭据有新增接口或绑定时返回 200、已有条目 ID 和新增账号。无变更时返回 `exists` 和已有条目 ID。同一预设的不同凭据各占一条。

旧密钥行按 `apiKeyCommand` argv 原样相等分组；`/bin/cat` 和 `/usr/bin/cat` 读取同一绝对文件路径（规范化 `.`、`..`）也归一组，不执行命令、不读取密钥。每行新增 `accounts: [{account, label, agent, kind}]`，保留第一项的全部旧字段，旧版 Mac 忽略新增字段，只看到每组第一个账号。新版 Mac 列出组内账号声明的 Agent 用途（如 Claude Code、Heya 直连），一次切换全部成员；Agent 页已有的账号一起提交暂停变更，其余走账号启用/停用。任一失败显示在该行，仍尝试其他成员；有开有关时开关为开、状态写「部分停用」。两份账号数据（Agent 页与账号列表）都读到之前，不判账号找不到、不因此锁行或写原因；读齐后组内找不到的账号在行上显示问题，其余成员仍可切换。单账号找不到时保留锁定提示。不改订阅、免费行。接口仍限本机访问。

## HTTP 接口大版本

`GET /api/status` 在原有状态字段外返回 `apiMajor: 1`，常量位于 `src/channels/app/api-version.ts`。它独立于产品版本。Mac 和 iOS 仅支持第 1 代，在初次载入和每次 SSE 连接前核对。状态接口返回 404、版本字段缺失（含 null）或版本更低时，拒绝连接并提示升级 Mac 上的 Heya。版本更高时拒绝连接并提示升级客户端。版本格式无效时，Mac 报坏响应，iOS 提示升级 Mac 上的 Heya。鉴权、启动中与账号锁定错误保持原来的语义。

工作单 422：供应商取 key 接口在正在修改时返回 423/provider-busy，对端自动重试并区分离线提示；`local-missing` 表示本机配置回滚造成缺失，等待从另一台补回。同步 warnings 的 name 为供应商显示名。

### 告警关联任务和操作

`GET /api/highlights` 的告警可带 `task` 和 `actions`。安全拦截、会话启动停滞和带 `--task <n>` 的本机告警可直接进入任务。`heya alert <类别键> <标题> (<正文>|-) [--task <n>] [--action open-task]` 支持已知的界面动作，`open-task` 需要任务号。Claude 登录告警带 `copy-login` 和 `recheck-claude`，复制固定登录命令或向已配对设备的 `POST /api/highlights/recheck-claude` 发请求。204 表示已受理，由后台探测结果更新告警。旧服务端可以省略这些字段。

## 任务自动驾驶

- `POST /api/tasks` 可带 `autopilot: true` 开启。本机任务详情回传 `autopilot: { enabled, editable, grants }`，流水字段为 `id`、`at`、`kind` 和脱敏后的 `summary`。
- `PUT /api/tasks/:id/autopilot` 接收 `{ enabled: boolean }` 并回显状态，只允许已配对客户端修改本机未关闭且未锁定的任务。
- `GET /api/autopilot/report` 返回 `{ report }`，尚无日报时为 `null`。日报含 `date`、时间窗 `from` 与 `to`、`done`、`granted`、`held`、`failed`。
- `POST /api/autopilot/report` 接收日报 `date` 和选中的任务 `ids`。返回 `{ results }`，每项含 `id` 和 `status` 或跳过原因 `why`。已开启新一轮、有待处理卡或仍有工作的任务会被跳过。

### GET /api/tasks/:id/orderruns

已配对设备读取指定任务的工作单运行记录。必填查询参数 `order` 为工作单数字 ID，可选 `run` 为该工作单的运行数字 ID。参数无效返回 400，任务、工作单或运行归属不匹配返回 404。

响应为 `{runs, notice?, timeline?}`。每行含 `id, seat, startedAt, endedAt, durationMs, status, notice?`，时间为 Unix 毫秒，缺少时为 null。状态为 `running, succeeded, failed, unknown`。指定 `run` 时附上 `timeline: {source, entries}`，来源为 `transcript, summary, unavailable`，每个条目含 `at, kind, text`，其中 `kind` 是 `message, reply, command, summary`。会话返回所读转录尾部里的最近 100 条，每条最多 4,000 字符。兜底摘要可附 `exitCode` 和 `diagnosticLines`，stderr 原文留在本机。客户端用 `legacy, peer, missing, session-pending, summary` 等提示代码本地化说明。
