# English 与同伴

## 模块与入口

| 位置 | 作用 |
| --- | --- |
| `src/free/` | 免费来源（`docs/proposals/free-sources.md`）：没有模型的朋友装小浣熊、用自己的账号登录，Claude Code 经 daemon 的本机桥用它的免费模型。`sources.ts` 来源表（地址、准入的免费模型、登录文件，每次现读）；`translate.ts` Anthropic Messages ⇄ OpenAI chat（含流式）和出错时说的话；`bridge.ts` 127.0.0.1 上 app 端口 + 7 的监听，本机钥匙、拒浏览器、只放免费模型、一个来源一次一个上游请求，出错一律回 400（Claude Code 对 401/403/429 会重试不停）；`daemon.ts` 只有 api 账号带 `free` 时才起；`probe.ts` 是 `heya free probe`，引导里的「试一下」：真 Claude Code 只给 Read/Edit/Write 改练习文件，核对文件。`heya init --free xhz` 写这种账号 |

## English 按键特效

- 设置「手感」新增独立 `keyEffect`：`shockwave`、`power`、`confetti`（默认）、`fireworks`、`off`；缺失或未知旧值迁移到默认。答对彩纸 `particles` 保持独立，删除旧 party 火花。
- 两端共用参数：原强度公式 1–5；60fps 参数按时间推进；最多 500 个粒子（含环和残影）。光标处出生，覆盖层裁在工具栏/键盘上沿；减少动态效果全部不画、POWER MODE 不抖；离页清空。设置选择即在行下预览。
- 冲击波按 dsh-power-type 浅色版固定配色，移植火星、每 3 键的环、逐键余烬、十字打击、当前行热纹与单个旋转描边字形残影；每到新的 25 连击档爆发一次；POWER MODE 为 3×3 方点和 75ms 的 1–3 点整页轻抖；小彩纸移植 canvas-confetti 翻转物理和默认色板；烟花用原创代码生成 1–3 朵带拖尾的放射线，寿命 0.8–1.2 秒，不使用 gif 素材。
- 纯生成/物理与绘制分离：Mac `key_effect_particles.go` / `key_sparks.go`（冲击波 `key_shockwave*.go`），iPhone `EnglishSparkParticles.swift` / `EnglishKeySpark.swift`（冲击波 `EnglishShockwave*.swift`）。许可证见 `docs/key-effects-licenses.md`。离线验收：两端 EnglishSpark 测试和 Mac 四样式固定时钟截图及 30fps GIF（4 秒，含 25 连击爆发）。

- Mac English Ava 引导：功能模块独立读取 sample-language-plugin `/api/audio/voice`，进入页面/窗口重新激活复查，非 Ava Premium 时给出安装步骤和本机隐藏偏好；旧服务/错误不影响练习，不改 daemon/iPhone。实现与待验收项见 `apps/desktop/docs/spec/english.md` 和 `docs/design/app.md` 英语节。

- 要事页（ 定、 做，，见 design.md「要事页」）：Store 写每条老板出口的 `out` 事件时由 `src/store/categories.ts` 的 `categorize` 在 data 里记 `category`（`alert`、`approval`、`question`、`digest`、`record`、`receipt`、`chatter`，任务的审批和提问算 `chatter`），旧事件在 daemon 启动时补（`backfillCategories`）；哪些定时算例行记录、页面上叫什么由配置 `app.highlights.records`、`names` 定。`GET /api/highlights`（`src/channels/app/highlights.ts`）给待处理（Claude 告警、没处理完的告警消息、不属于任务的审批和提问）、今日简报、7 天记录（放在任务里跑的定时按它那一轮的任务回报进简报或记录，带 `task`、`ref`，；定时的回复或回报第一行标了「有问题：」的进待处理），`POST /api/highlights/dismiss` 按 `eventId` 或 `ref` 关告警。Heya Mac、iPhone 用「要事」页替代主聊天入口，旧主聊天挪到设置里的「完整记录」，不再显示任务审批卡的副本。

## 通用同伴（ 第一期）

- `src/channels/app/signal.ts` 严格解析插件 `X-Heya-Signal` 的四个整数；`plugins.ts` 通过注入回调交给 `src/cloud/circle.ts`，头不回客户端。`app.plugins[].title` 可选，提醒中使用它，未配用 name；核心不包含具体功能逻辑。
- `CircleClient` 沿用云身份和 `signedFetch`，按 cloud.json 节点顺序请求；active 0→1 立即上报，其余合并为最多每 20 秒一次，失败重发最新值，seq 发送前原子写入 `$HEYA_HOME/circle.json`。后台查询缓存 30 秒；页面查询带 here=1 且不缓存，页面开着但空闲 ≥5 分钟或锁屏时带 here=2（云端记 away）；页面查询还转带 idle 秒数，云端用收到时间减 idle 作 seen；读不到空闲数据当这里有操作，不误判。未入网/已撤销时不上报，查询返回空列表。
- 三个 `/api/circle` 接口沿用设备签名鉴权；GET 只接受已配置插件，profile 转发云端资料修改，prefs 将 `{notifyStarts}` 原子存到 `$HEYA_HOME/circle-prefs.json`（默认 true）。配置加载层没有通用写回接口，故采用独立偏好文件，不重写配置正本。
- daemon 为已配置插件启动 `circle-watch.ts`，每分钟后台查询，首轮只建立基线；观察到 peer 从 false→true 时按本机日期每日一次，先原子写 `$HEYA_HOME/circle-notified.json` 再提醒。关闭时不发也不记，重启不补发。配置 `app.notify` 时走 NotifyHub，否则向已连接客户端广播 `notice {title,body}`。同一账号两台同时运行的 Mac 可能各提醒一次，是第一期已知限制。
- 第二期插件 runtime、ai.once 见下节「随包插件与 AI 单次调用」。完整设计见 `docs/design/english-circle.md`；接口见 `docs/app-api.md`。

## 随包插件与 AI 单次调用（ 第二期 B）

- `src/plugins/runtime.ts` 按朋友版引擎的 `plugins/<name>/plugin.json` 发现服务，用引擎 Node 起独立进程组。入口仅 `main.js` / `main.jsc`（后者用随包的公共 `load.cjs`），运行时只有通用 `PLUGIN_PORT`、`PLUGIN_DATA`、`HEYA_AI_URL`、`HEYA_PLUGIN_TOKEN`，数据放 `~/Library/Application Support/Heya/plugins/<name>`。没有插件目录时不起进程、不建数据目录；配置同名优先。清单只在内存并入 App 插件列表，也用于 circle 查询和提醒，不写配置、不改首次引导。`heya plugins [--json]` 只读列出配置和引擎清单合并后的名字、标题和地址（`pluginAddresses`），会话要用某个功能时照它取地址，不猜端口。
- 每次启动随机 32 字节令牌；仅子进程已启动到退出期间有效，退出立即失效。崩溃按 1、2、4…60 秒退避；连续运行一分钟后清零。daemon 的正常停机和失败清理都取消重启并结束插件进程组。
- `src/daemon/plugins.ts` 连接运行时和 `src/channels/app/ai-once-routes.ts`：`POST /internal/ai/once` 只收 127.0.0.1 且无转发标记的请求，再以常量时间比较正在运行的插件令牌；不经设备签名。没有随包插件时不启用此入口。全局最多一个调用，忙或插件滚动一小时已调用 60 次都回 429。
- `src/agent/once.ts` 使用既有登录 shell 查找 Claude/Codex，prompt 经 stdin、输出仅内存；Claude 禁工具、hook、MCP 和会话持久化，Codex 按合同用 ephemeral/read-only，并从 JSON 事件提取最终 agent_message。沿用解析后的 `agent.kind/model/api` 和账号 CODEX_HOME（禁用账号不可用）；默认/最大超时 180 秒，取消/超时杀进程组。错误只回固定码，原文不进入日志、数据库、反馈或崩溃报告。
- `scripts/engine-bytecode.ts` 的 `compileBundles` 共用于 heya 与插件。`scripts/engine-plugins.ts` 从 `ENGLISH_LEARN_DIR`（默认 `~/code/ai/sample-language-plugin`）已提交的 `node/` 组装字节码、清单 build 提交号与 starter JSON；入口不存在明确失败。`build-dist.sh` 在组装引擎后调用它，App 打包后再扫描插件目录；除逐字匹配的公共加载器外不准源码、source map、符号链接。最小离线组装/旧引擎入口回归在 `test/plugin-runtime-build.test.ts`；不需要签名或联网。
- 隐私核查：`src/channels/app/http.ts` 只记固定路由和状态；插件 stdout/stderr 丢弃、AI stderr 丢弃，错误不带原始 Error。实际报告白名单在 `apps/desktop/internal/report/report.go`（报告源为 Go/macOS 崩溃记录及 heya.log），`src/agent/feedback.ts` / `src/channels/app/feedback.ts` 不读取这个单次调用的内容。

## 一起练扔东西 v2

- `src/cloud/circle.ts` 对接五种道具（含 coffee）、批量 n=1/3/10、gifts、sent 与 seen；缺 n 的旧云响应按 1 处理。
- `src/channels/app/circle-state.ts` 维护 `$HEYA_HOME/circle-inbox.json` 的 delivered / acked（按插件隔离，25 小时）和待重试的云回执；迁移旧平面 ID 表为已播。`circle-log.json` 按插件存最近 50 条进出记录，GET 返回最近 20 条。
- SSE 握手 `GET /api/events` 带 `X-Heya-Circle-Version: 2` 时，在接纳连接的同步步骤为已装插件登记新版能力；已验签设备仍可用 `GET /api/circle?app=…&v=2` 登记能力（设备+插件，daemon 本次生命周期）；每条新版 SSE 连接补发一次未播件，旧连接不收补发。无新版连接时仍广播即 acked，并向云上报 seen，后续 ack 不重复上报。`POST /api/circle/seen` 只确认已投递件，云失败留盘重试；`circle-seen` 每个 ID 广播一次。扔东西不发手机推送。
- `Ammo.take(app,n)` 不足不扣，失败 `refund(app,n)`。接口合同见 `docs/app-api.md`，手感标准见 `docs/design/english-throw-v2.md` 和同名 demo。

Mac 功能通用口子补齐：`Context.WindowKey`、`OverlayMotion.OverlayOffset`、`internal/ui/presence.go` 只读前台判断，连接时向已注册 Overlay 发 connected；未知 SSE 帧交功能注册表过滤，HTTP circle v2/seen 走已签名本机接口。English 的动画、记录、批量动作和回执解释均在模块内。详见 Mac spec；无 iPhone 改动。

## 一起练投掷数量与间隔

本机后台与 Mac、iPhone 不限制三秒投掷间隔，客户端保留发送中防重复。`POST /api/circle/throw` 的 n 为 1..10 整数，默认 1；收件与汇总保留数量。Mac 有道具即可扔/送一筐（min(道具数,10)），按住 0.9 秒发送 min(道具数,3)。每打对一屏 +1、上限 10 不变；旧 heya 的单件兼容不变。

## 登录后下载英语课程

- 内置插件环境增加 `HEYA_COURSES_URL=http://127.0.0.1:<App端口>/internal/courses/`，沿用每进程轮换的 `HEYA_PLUGIN_TOKEN`。`GET /internal/courses/<路径>` 只接受本机、无转发头、`X-Heya-Plugin-Token` 经 runtime.authenticate 验证的请求。
- 清单 `index.json` 与课程 `<课程>/<文件>.json` 只接受课程协议的 ID（`[a-z][a-z0-9-]{1,39}`）；拒绝查询串与编码路径。每次读取本机 `cloud.json`，未登录、损坏或已撤销回固定 401 `account-required`。
- 用本机云设备身份 signedFetch 请求 `/v1/courses/<路径>`，按 cloud.json 节点顺序，网络错误或 5xx 换下个节点；单节点 3.5 秒超时也换（两节点合计小于插件的 8 秒）；4xx 不换。2xx 按上游字节原样转发（插件按 index.json 核大小和 sha256），超过 4 MiB 回 502；其他状态原样回 JSON，429 带 Retry-After。全节点连不上回 503 `courses-unavailable`。禁止重定向，不向云端发送插件口令。
- sample-language-plugin Node 同时有 URL 和口令时只走内部接口（含旧缓存后的安装），故障沿用 store unavailable 和已有课程缓存；开发环境维持原镜像。Python 不改。测试 `test/app-courses.test.ts`、`test/plugin-runtime.test.ts`。

- Mac English：打字时只保留中文题目和格子，默认隐藏答案；显示答案/第三次判错打开题目上方的绝对定位浮卡（英文及可用音标），可再次隐藏。格宽只按答案词加左右留白，输入居中裁切，第三次错的逐字对照也不撑宽。格下音标和释义一直预留空间，答对才显示，分别受 ShowIPA/ShowMeaning 控制。整句英文与单词/短语同为 26×gameScale，换行且每行居中，取代 Mac 的旧整句小字靠左版式；单词/短语沿原 settle 计时，整句答对等空格/回车/下一题。记法卡在同一句的单词、短语、整句各屏及答对态均显示于格下固定可滚区域：中文分块常亮，英文块和对应记法只随实际打过的块亮出，当前块圈出，不受显示答案开关控制；未打过的块保持虚线短横和原占位文案。英文与短横叠放取最大宽高，记法按真文字隐形占位，计数单行定高，同一句卡框位置和大小不变。设置「显示「这句怎么记」」（showMemory）默认开启，旧设置缺字段也开启；关闭仅留空区域，不移动题目与格子。旧 hint 字段忽略，不再提供档位设置；iPhone 不变。
- English 撇号：词内撇号占一格、能输入，漏打可过且自动跳格；整屏判对后补齐，错位或多打仍判错。两端一致，错词统计保留旧键；iPhone 仅数字页第二排加撇号键。细节见 `docs/design/app.md`「English 改版」。
