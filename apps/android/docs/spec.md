# Android 实现索引（第二、三阶段）

本文件记录实现入口与调用约定。产品和协议决策仍以 [合成设计](design.md)、`design/skeleton-b.md` 和服务器当前合同为准。

## 业务边界

- 首页 Needs you 行保留任务摘要，优先显示任务标题；空标题显示本地化的「#编号 · 状态」。原先 `NeedRow` 只有编号和卡片，即使任务列表解析成功也会丢标题；服务端严格字段不一致的推断尚未核实。
- GET `/api/tasks`、SSE `tasks` 及缓存任务逐项解析：可空/缺失的展示字段使用空值或默认值；非法编号、状态或标题类型只跳过该项，并记录本次跳过数量。debug 日志只含固定接口路径、字段名、异常类型和计数，不含值、编号或异常正文；release 不输出。
- 首页刷新错误归同步投影持有，成功刷新或有效 tasks 快照清除；旧请求失败不得覆盖新快照或新连接的结果。连接成功本身不代表列表成功，仍保留当前真实失败。

`contracts` 是纯 JVM 模块，导出协程 StateFlow 类型。账号、会话、任务、卡片、图片均提供业务接口；`Outcome.Failed` 表示业务失败，协程取消不伪装成业务结果。未知生命周期状态保留字符串，未知 column 同时保留 `rawColumn`，未知卡片类型不可作答。

`HomeProjection` 移植 iOS `HomeLists.make`：pending 优先并按任务去重，无任务项合并一行；服务器 column 优先，旧端回退；未读回报排除途中回报和 running；Tasks 置顶不影响 Needs you；保留 Later、Closed、服务后台项等规则。首页夹具直接复制自 iOS HomeTests 并记录源提交和摘要。

## 引擎入口

文件均位于 `engine/src/main/kotlin/ai/heya/android/engine/`，按类职责分离：

| 入口 | 职责 |
|---|---|
| `HeyaEngine` | 手工装配与平台网络/生命周期桥；公开给 app 的入口 |
| `DeviceKeys` | Android Keystore P-256；65 字节未压缩 X9.63 公钥；SHA256withECDSA DER 签名 |
| `LocalStore` | noBackupFilesDir、Keystore AES-256-GCM、AtomicFile；AAD 绑定版本/类型/范围/对象 ID |
| `CloudHttp` / `CloudAccounts` | HttpsURLConnection、节点顺序、签名、邮箱/OAuth/设备码、设备列表及退出 |
| `WebSocketFrames` / `WssSocket` | RFC6455 帧、系统 TLS/主机名校验、握手头、掩码、分片、UTF-8、ping/pong/close、1 MiB 限制 |
| `RelayDialer` | v2 挑战签名与端到端握手；250ms 错开赛跑、首次两轮/重连三轮、输家及取消清理 |
| `HostTransport` | 一会话八流、递增 ID、单个加密写入者、64 KiB 正文分块、每流 4 MiB 接收预算、0x13 取消 |
| `HeyaApi` | 不变的正文与原路径签名、语言头、错误映射、starting/busy 请求内 Retry-After 后重签；图片 GET 回包限 8 MiB，普通回包仍限 1 MiB |
| `SessionController` | 上次 Mac 优先、pin、前后台、网络恢复、一个退避循环及分级吊销 |
| `EventSynchronizer` | SSE 在 GET 前打开、读取版本/连接代次、持久游标与投影原子提交、reset、decision 归并 |
| `TaskRepository` / `TaskPersistence` | 详情和 LRU、消息 outbox、未知创建结果、动作复核、卡片回答 |
| `ImageRepository` | 受限解码、EXIF 转正/去元数据、加密暂存、上传阶段保存；最多两个上传，每张最多三次尝试 |
| `AttachmentCache` | 下载图片文件头校验、cacheDir 磁盘 LRU（50 MiB）、账号/Mac 隔离；最多两个下载 |

仅 Keystore/AtomicFile、图片解码、Custom Tabs 和对象图平台桥依赖 Android API；协议、会话协调、归并、签名串、HTTP DTO 与业务状态在 JVM 测试。

## 状态和恢复

- App 构建时将 `heyaCloudCN` / `heyaCloudINTL` 写入 `BuildConfig`。默认分别为 `https://heya.hiyinni.cn` / `https://relay.hiyinni.com`，任一属性为 `off` 时引擎使用空节点表。设置任一属性后只使用显式配置的节点。
- 云请求每节点总期限 4 秒，连不上、超时或 502/503/504 换节点并重签；500 不换。按 iOS 原文保留 401 unauthorized 同步窗口例外，也询问另一节点，明确 revoked/key-revoked 不继续换节点。登录 finish/poll 始终使用加密记录中的发起节点。OAuth 回跳接收一个非空 r，或 error=flow-gone/provider（清除当前尝试并发布 Failed）；拒绝重复参数、冲突字段、错误 scheme/host 和失效尝试；回跳仍须由服务器 finish 核验。
- 存储错误保持为错误，不清 pin 重试。退出先使旧请求代次失效、停止会话，再撤销云设备，最终删除本地签名钥匙和加密数据；远端撤销失败仍完成本地退出，返回未确认标记。
- 挑 Mac 时跳过 pin 不匹配的在线主机，所有候选都不匹配才阻塞；端到端握手成功后首次保存。账号/中转 revoked 回登录；Mac API revoked 先核云账号，账号有效则避开这台 Mac；account-* 为 Mac 锁定，普通 401 不删除钥匙。
- 单一会话重连按 1/2/4/8/16/30 秒加抖动；前台、网络恢复和默认网络身份变化唤醒。页面和 outbox 不建重连循环。starting/busy 在单请求内按 Retry-After/退避重试，SSE 单流超限或收到 starting/busy 仅重开 SSE，其他请求不掉线。403 pending 使用现有 Blocked(PENDING)，不是致命失败；前台且联网时每 30 秒重试，回前台和网络恢复立即重试，后台、离线、退出时取消，确认后恢复正常会话。
- SSE tasks 为完整快照，progress 替换瞬时进度，pending 计数使卡片变陈旧并触发重拉。初始基线未完成前卡片不可操作；旧 GET 不覆盖更新后的状态。reset 清服务器投影及详情缓存，保留 pin、草稿图片和 outbox。
- 游标只随已保存的投影提交，hello 不跳过积压；坏 UTF-8/JSON 不继续消费。卡片按 `(target,id,index)` 保存终态，整题结束不覆盖已答小问题；409 decided 合并服务器状态，迟到 HTTP 回答不能覆盖更新的 SSE decision。
- 消息发送前持久保存 clientId，同一范围内按任务保持顺序，确认后出队；确定拒绝（含 image-missing）保留 rejected 给界面，与 unknown 一样阻塞本任务后续，其他任务继续发送。discardMessage(clientId) 可幂等删除 rejected/unknown；用户显式 retryMessages 可按原 clientId 重发 rejected，自动恢复不重发 rejected，有未发成功项返回 Failed；不会送到另一台 Mac。新建任务只发 prompt/附件，没有 clientId；失去确定响应后保存 unknown，不能自动再建。stop/close/reopen 不确定时先读取状态。卡片回答不入跨进程重放队列。
- `send` 的入队与 drain 共用发送锁，避免重连 drain 抢先取走新消息后，原调用误报 `queued`。发送按钮在 UI 线程固定草稿，回调再次检查当前 busy、outbox 和空草稿；新建任务也在回调检查空草稿，覆盖成功清空后迟到的点击。本地 outbox 的读取不等待连接或详情 GET 成功；退出发送临界区后仍停在 sending 的消息、进程重建读到的 sending 都按 unknown 显示，原 clientId 保留。消息 POST 总期限 30 秒（含请求内 busy/starting 重试），超时显示 unknown；2xx 必须带非空 requestId 才确认出队，错误回执保留 unknown。确认写盘失败也向已有订阅发布 unknown。JVM `SingleSendTest` 和 Compose `SingleSubmitTest` 覆盖发送竞态、取消/超时/存储失败/重建、过期详情中的队列显示、重复点击和确认后的回显。
- 账号失效回调可持 CloudAccounts 锁进入 SessionController；反向所有账号调用必须在 SessionController 锁外。隧道 revoked 回调锁内只核验会话代次并停止，锁外再撤销账号，旧会话回调不得撤销当前账号。
- 任务详情最多 40 单、合计 4 MiB；404 清对应缓存。当前服务器任务详情没有分页协议，`loadEarlier` 重新读取完整时间线，不发送虚构参数。详情按 task:<id> 的版本判定新旧；tasks 快照仅字段变化的任务触发重读，事件只通知明确关联的任务，读取期间多次变化合并成一次补读。详情的数组顺序原样保留，seen 只提交已取得的具体回报 ID。

## 与旧骨架的原文差异

- `design/skeleton-b.md` 末段写服务器只接受 ios/mac；已核实 heya-relay `cloud/auth.go:631` 允许 android，本实现如实发送 android。
- 根目录 `docs/app-api.md:313` 的 pending SSE 是 `{count}`，完整卡片走 `GET /api/pending`（同文件 264 行）。不能把计数当 pending 列表替换。
- 根目录 `docs/app-api.md:744` 的创建成功正文是 `{id}`；随后读取任务详情，不假设创建响应已经含 TaskSummary。

不包含推送、后台常驻服务、生产联调。第三阶段页面的验证边界见下文。

## 协议与安全约束

- `SseEvent.id: String?` 只属于本块；`SseParser.lastEventId` 独立保留游标。注释输出 `Comment`，引擎只以完整事件/注释刷新 45 秒活跃期限，零碎字节不能续命。
- 隧道解码保存原始类型号、ID 和 payload；编码继续严格校验。未知类型/流交上层忽略，结束帧附带数据不影响结束，响应体块接收不套用发出时的 64 KiB 分块限制。
- 握手和解密失败统一 `RelayAuthenticationException`；切片、确认明文、DH/HKDF 中间材料在 finally 擦除。JSON 拒绝孤立 UTF-16 代理项。
- WSS 在 TLS 握手后额外调用默认 HostnameVerifier；测试以本地受信自签证书覆盖不匹配主机名、显式 verifier 拒绝及 ping/close。
- 图片未知上传可重新取得附件 ID，总尝试次数（含首发）为 3，计数持久化。耗尽保留失败供界面处理；解析/上传异常隔离到所属任务队列。


## Compose 页面（第三阶段）

- `ui-kit` 提供从 iPhone Warm 抄取的浅 / 深色和 Geist 字体；官方 Material3 只作为组件基础。按钮至少 48dp，正文使用 sp，不截断标题和决定文字。Markdown 只支持段落、粗体、行内代码、代码块、列表、HTTP(S) 链接，不解析 HTML 或远程图片。
- `screens` 只拿 `HeyaServices` 中的 contracts 接口。ViewModel 持有提交状态，StateFlow 按页面生命周期收集；设备码仅前台按 interval 等待；相同操作提交中禁用，过期 / 陈旧卡片不能答，远端终态撤掉按钮。错误使用本地化类别，不打印服务端原文。
- `app` 手工组装真实引擎和系统网络显示桥；会话重连仍只由引擎控制。Activity 重建保留对象图，`heya://login` 只交账号契约核验。语言偏好保存本机，页面配置即时切换，engine 的语言头也读同一偏好。`HeyaRoot` 在替换资源 Context 前取出并显式传递 ActivityResultRegistryOwner，语言切换后新任务和详情页仍可注册照片选择器。
- 默认英文 `values`，简体中文 `values-b+zh+Hans`；工作单的 `values-zh-rHans` 不被 AAPT 接受。`scripts/check-ui.py` 检查双语键、模块边界及对比度。
- 照片通过 Activity Compose 的系统照片选择器读取；受限读取后交 Images.stage，页面不写磁盘原图。Images.load 经 HeyaApi 签名走隧道下载，只接受 32 位小写十六进制附件 ID、PNG/JPEG/GIF/WebP，核对声明大小、响应 MIME 和文件头，单张最多 8 MiB。下载缓存在 cacheDir 的 50 MiB 磁盘 LRU，按账号和 Mac 隔离，退出清理；迟到响应不能写回旧范围。页面按边长 1600 采样解码，不分配原始大图。
- 任务时间线末尾逐条显示 outbox 正文和状态，rejected（包括上传重试用尽、缺图）与 unknown 提供重发和确认后删除；重发调用现有 retryMessages，保持原 clientId（合同是当前 Mac 的队列重试，并非单条接口）。首页 PENDING 横条明确提示「在你的 Mac 上允许这台手机」。debug 的 failed-message 和 pending 演示覆盖这两种状态。
- 当前任务时间线的 owner 条目只带请求行 `id/status`，不带 `clientId`（根目录 `docs/app-api.md:473`、`src/channels/app/tasks.ts:364`），不做虚构的 clientId 归并。send 拿到 requestId（或 retryMessages 确认成功）后，页面保留「Mac 已接收」本机气泡，新的同文本 owner 出现即撤下；按发送前同文本 owner 数量计数，已有同文和用户有意重复发送的服务器条目不删。仅有相同正文不能撤下未确认 outbox。成功应用的手动详情刷新也撤下刷新开始前已确认的本机气泡，失败刷新和过时 GET 不撤；离页后已确认回显不跨页保留，持久 outbox 照常恢复。附件空文本回显只按刷新移除。
- debug 发送日志 tag 为 `HeyaSend`，记录 UI 点击/接受、send、持久入队、drain、逐次 POST 的 clientId/HTTP 状态、requestId、出队原因、失败类别和详情 owner 数量；不记录正文、附件、账号、主机标识或签名。engine release 使用空日志实现，UI 仅在 debuggable 下记录。
- 新建任务未知结果不自动重建，重新进入时读取 creationAttempts 并要求核对首页后明确确认另开。消息已进入 outbox 时清输入并显示排队 / 重试，避免失败后重复发出同一草稿。
- debug `FakeHeya` 同时供 app demo 和 screens/androidTest 使用，release 不包含假服务和演示数据。
- 依赖锁定 Compose BOM `2024.12.01`、Activity Compose `1.9.3`、Lifecycle `2.8.7`，Compose 插件与现有 Kotlin 同为 `2.0.21`。APK 白名单仅精确放行 AndroidX 传递引入的 `com.google.guava:listenablefuture:1.0`。
- 页面测试使用 `createAndroidComposeRule<ComponentActivity>()`；官方 Android Test Orchestrator `1.5.1` 仅用于测试，每例独立 Instrumentation 并清理测试包数据，单例崩溃不终止整组。`demo-pages.sh` 每页先 force-stop debug 包，保证截图来自该页新建的演示状态。

## 关闭态与发布

- 详情输入区仅对 `running` / `idle` 开放（根目录 `docs/app-api.md:486`）。其他已知或未知状态显示双语关闭说明；只有 `closed` / `stopped` 能点「重新打开」，调用原有 REOPEN 动作，不弹确认（接口原文第 507 行）。详情未加载时输入不可用；重开失败保留关闭区和错误，成功收到 idle 后恢复输入。过期发送/重试回调也检查最新状态。
- `closed-task` debug 演示打开已有第 8 单；Compose 回归覆盖关闭、停止、过渡/未知状态、重开成功/失败、运行/空闲及迟到点击。
- release 使用别名 `heya`，路径读 `HEYA_ANDROID_KEYSTORE`（默认家目录 `.config/heya/android-release.jks`）；密码只在构建进程读 `HEYA_ANDROID_KEYSTORE_PASS` 或登录钥匙串服务 `heya-android-release`。不写配置缓存；缺钥匙或密码明确失败。`scripts/release-apk.sh` 构建、验签后按 APK 的 versionName 导出到忽略的 `dist/` 并显示大小和 SHA-256；正式钥匙由主人另行生成和备份。

## 重新打开被拒

只有 `POST /api/tasks/<id>/reopen` 的 409 `task-state` 将后台非空 `note` 传给任务页显示；缺省或空白时沿用原错误文案。其他接口响应正文不透传，说明不进入 `Failure.toString()` 或异常日志。成功响应的非空 `note` 通过 `TaskActionResult` 传到详情页，重开后仍显示换模型说明；缺省、空白和其他动作不显示，不进入诊断字符串。离线测试：`TasksApiTest.reopenRefusalKeepsOnlyItsDisplayNote`、`reopenSuccessKeepsOnlyItsDisplayNote`。
