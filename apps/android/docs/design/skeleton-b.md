这份骨架选择：**单一会话控制器、显式加密隧道、串行状态归并、页面只读投影**。已核对两份规格、相关 Swift 实现、App API 和中转协议；未修改文件。

有一个无法绕过的约束冲突：Android 官方将 `KeyAgreement("XDH")` 和 XDH 密钥生成标为 **API 33 起支持**。因此，“完整支持 minSdk 29、沿用现有 X25519 协议、只用系统加密”不能同时保证成立。下面保留 minSdk 29，不私自引入兼容库；API 29–32 的加密适配明确阻塞，不以“安装后提示不支持”冒充支持。[KeyAgreement](https://developer.android.com/reference/javax/crypto/KeyAgreement)、[KeyPairGenerator](https://developer.android.com/reference/java/security/KeyPairGenerator)

假设：“不做 English”指不做英语学习功能；界面仍提供简体中文、英文及跟随系统。

1. **调用方怎么用**

以下都是设计签名。函数体统一 `TODO()`；注释展示实际调用顺序，不包含实现。

首页与任务页面只依赖业务入口，不接触签名、节点、WebSocket：

```kotlin
class HomeViewModel(
    private val tasks: Tasks,
    private val connection: Connection
) : ViewModel() {
    val state: LiveData<HomeState> get() = TODO()

    fun refresh(): Unit = TODO()
    // tasks.refreshHome().enqueue(...)
    // 观察 tasks.home 与 connection.state，在主线程发布界面状态。
}

class TaskViewModel(
    private val scope: HostScope,
    private val taskId: Long,
    private val tasks: Tasks
) : ViewModel() {
    val state: LiveData<TaskPageState> get() = TODO()

    fun send(text: String): Unit = TODO()
    // tasks.send(scope, taskId, MessageDraft(text, emptyList(), null))
    // 先持久保存 clientId 和原文，再开始发送。
    // 页面退出只停止观察，不把已经持久入队的消息撤回。
}

@Composable
fun HomeRoute(vm: HomeViewModel, openTask: (Long) -> Unit): Unit = TODO()
// val state by vm.state.observeAsState()
// HomeScreen(state, onRefresh = vm::refresh, onTask = openTask)
```

登录页驱动一个明确绑定节点的登录尝试：

```kotlin
class LoginViewModel(
    private val auth: Accounts,
    private val browser: BrowserLauncher
) : ViewModel() {
    val state: LiveData<LoginState> get() = TODO()

    fun email(address: String): Unit = TODO()
    // auth.startEmail(address) → 保存 LoginAttempt → 展示验证码输入框。

    fun verify(code: String): Unit = TODO()
    // auth.finishEmail(attemptId, code)，沿用发起节点和待登录设备钥匙。

    fun github(): Unit = TODO()
    // auth.startOAuth(GITHUB) → 先保存尝试 → browser.open(authorizationUrl)。

    fun callback(uri: Uri): Unit = TODO()
    // 校验 heya://login；交给 auth.acceptRedirect。
    // 回跳本身不算登录成功，finish 成功并持久提交账号身份才算。

    fun approveOnMac(): Unit = TODO()
    // auth.startDeviceApproval() → 展示 userCode。
    // 仅前台按服务端 interval 轮询原节点，直到成功、取消或过期。
}
```

连接层发送一个签名请求：

```kotlin
class HeyaApi(
    private val signer: RequestSigner,
    private val tunnel: HostTransport
) {
    fun task(scope: HostScope, taskId: Long): Call<TaskDetail> = TODO()
    // 固定原始 path="/api/tasks/$taskId"，构造空请求体。
    // signer.heya(...) 生成新 timestamp、nonce 和 DER 签名。
    // tunnel.open(scope, signedRequest, sink)：
    //   0x10 请求头 → 0x12 请求结束；
    //   0x20 响应头 → 多个 0x21 → 0x22。
    // 校验 HTTP 状态后解码；断线重试 GET 时必须重新签名。
}
```

2. **核心类型、签名和状态边界**

异步接口使用可取消调用与只读观察接口。底层用 JDK executor，界面用 AndroidX `ViewModel`、`LiveData`。不为网络层额外引入协程、响应式或 DI 库。

```kotlin
interface Cancellation {
    fun cancel(): Unit = TODO()
}

interface Call<T> {
    fun enqueue(done: (Outcome<T>) -> Unit): Cancellation = TODO()
}

sealed interface Outcome<out T> {
    data class Success<T>(val value: T) : Outcome<T>
    data class Failed(val failure: Failure) : Outcome<Nothing>
}

interface ReadModel<T> {
    fun current(): T = TODO()
    fun observe(observer: (T) -> Unit): AutoCloseable = TODO()
}

enum class FailureKind {
    NETWORK, TIMEOUT, PROTOCOL, UNAUTHORIZED, REVOKED,
    HOST_OFFLINE, HOST_KEY_CHANGED, MAC_LOCKED,
    STARTING, CONFLICT, STORAGE, CRYPTO_UNAVAILABLE
}

enum class Delivery {
    NOT_SENT, MAY_HAVE_EXECUTED, CONFIRMED
}

data class Failure(
    val kind: FailureKind,
    val code: String?,
    val retryAfterMillis: Long?,
    val delivery: Delivery
)

// 防止账号切换、Mac 切换、重连后旧响应污染新页面。
data class HostScope(
    val accountId: String,
    val hostId: String,
    val identityEpoch: Long
)

// 拥有自己的字节副本；按内容比较；toString 不输出内容。
class Bytes private constructor() {
    fun copy(): ByteArray = TODO()
}

data class Host(
    val id: String,
    val name: String,
    val publicKey: Bytes,
    val online: Boolean
)

data class CloudIdentity(
    val accountId: String,
    val deviceId: String,
    val signingKeyAlias: String
)

enum class UiLanguage { SYSTEM, ZH_HANS, EN }

sealed interface SessionState {
    data object SignedOut : SessionState
    data class Authenticating(val attemptId: String) : SessionState
    data class FindingMac(val accountId: String) : SessionState
    data class MacsOffline(val hosts: List<Host>) : SessionState
    data class Connecting(val host: Host) : SessionState
    data class Ready(val scope: HostScope, val host: Host) : SessionState
    data class Reconnecting(val scope: HostScope) : SessionState
    data class Blocked(val failure: Failure) : SessionState
}
```

**账号与连接。** 账号身份是设备 ID 加 Keystore 钥匙引用，不虚构 access token、refresh token。

```kotlin
enum class CloudNodeId { CN, INTL }
enum class OAuthProvider { GITHUB, GOOGLE }
enum class LoginKind { EMAIL, OAUTH, DEVICE_APPROVAL }

data class LoginAttempt(
    val id: String,
    val node: CloudNodeId,
    val kind: LoginKind,
    val flowId: String?,
    val keyAlias: String,
    val expiresAtMillis: Long?
)

data class OAuthStart(
    val attempt: LoginAttempt,
    val authorizationUrl: String
)

data class DeviceApprovalStart(
    val attempt: LoginAttempt,
    val userCode: String,
    val pollIntervalMillis: Long
)
// deviceCode 只存在 engine 的加密记录，不进入界面模型。

data class AccountDevice(
    val id: String,
    val kind: String,
    val platform: String?,
    val name: String,
    val self: Boolean,
    val online: Boolean?
)

interface Accounts {
    val login: ReadModel<LoginState>
    fun startEmail(address: String): Call<LoginAttempt> = TODO()
    fun finishEmail(attemptId: String, code: String): Call<CloudIdentity> = TODO()
    fun startOAuth(provider: OAuthProvider): Call<OAuthStart> = TODO()
    fun acceptRedirect(uri: String): Call<CloudIdentity> = TODO()
    fun startDeviceApproval(): Call<DeviceApprovalStart> = TODO()
    fun cancelLogin(attemptId: String): Unit = TODO()
    fun devices(): Call<List<AccountDevice>> = TODO()
    fun removeDevice(id: String): Call<Unit> = TODO()
    fun signOut(): Call<SignOutResult> = TODO()
}

data class SignOutResult(val remoteRevocationConfirmed: Boolean)

interface Connection {
    val state: ReadModel<SessionState>
    fun foreground(): Unit = TODO()
    fun background(): Unit = TODO()
    fun retryNow(): Unit = TODO()
}
```

登录和选 Mac 的规则：

- 先读登录方式与 `via` 路由；Google 等方式按服务器指定节点发起。邮箱、OAuth、设备码的后续步骤始终绑定原节点；节点丢失 flow 时重新发起，不把旧 flow 送给另一节点。
- 普通云请求失败时换节点，重新计算包含节点 ID 的签名。实现还对 `unauthorized` 尝试另一节点，以覆盖设备名单刚同步时的窗口；不把它直接当全局吊销。[CloudClient.swift:253](/Users/example/code/ai/heya/apps/ios/Core/Cloud/CloudClient.swift:253)
- 上次成功使用的 Mac 优先，其次已 pin 且在线的 Mac，再其次其他在线 Mac。对选定 Mac 进行 cn、intl 赛跑；不会同时把业务写请求发给两台 Mac。
- 首次使用的公钥在验证握手后持久 pin；已有 pin 不允许自动替换。发现变化停止本次连接，不能通过换节点或清缓存绕过。
- 名单确认全离线才显示“你的 Mac 没开着或 Heya 未运行”；两节点都不可达显示网络错误，不能据此断言 Mac 已关机。
- 云端 `revoked`／`key-revoked`、中转撤销事件使手机回登录页并销毁身份。单台 Mac 的 `403 revoked` 先核对云账号，云账号仍有效则离开这台 Mac；这是现有 iPhone 的区别处理。[CloudModel.swift:429](/Users/example/code/ai/heya/apps/ios/Core/Session/CloudModel.swift:429)
- `account-removed/offline/unjoined` 表示 Mac 引擎锁定，展示对应停用原因与重新登录入口，不把 `account-offline` 误报为手机已被删除。普通 `401 unauthorized` 也不自动删除钥匙。[app-api.md:15](/Users/example/code/ai/heya/docs/app-api.md:15)

**任务和首页。** DTO 与展示模型分开；未知字段可忽略，未知状态保留原码。生命周期 `status` 与首页 `column` 是不同字段。

```kotlin
enum class TaskColumn { YOU, RUNNING, WAITING, DONE, CLOSED, UNKNOWN }

data class TaskSummary(
    val id: Long,
    val title: String,
    val status: String,
    val column: TaskColumn?,
    val columnReason: String?,
    val displayState: String?,
    val createdAt: Long?,
    val reportedAt: Long?,
    val latestReport: String?,
    val unseen: Boolean,
    val pinned: Boolean,
    val later: Boolean,
    val incomplete: Boolean,
    val decide: Boolean,
    val asks: Boolean,
    val step: TaskStep?,
    val background: List<BackgroundItem>,
    val directoryWaiting: Boolean
)

data class TaskStep(val summary: String, val at: Long)
data class BackgroundItem(
    val kind: String,
    val label: String,
    val startedAt: Long,
    val service: Boolean
)

data class HomeState(
    val needs: List<NeedRow>,
    val newReports: List<TaskSummary>,
    val running: List<TaskSummary>,
    val waiting: List<TaskSummary>,
    val done: List<TaskSummary>,
    val later: List<TaskSummary>,
    val closed: List<TaskSummary>,
    val stale: Boolean
)

data class NeedRow(val taskId: Long?, val cards: List<CardKey>)

class HomeProjection {
    fun project(
        tasks: List<TaskSummary>,
        pending: List<PendingCard>
    ): HomeState = TODO()
}

data class TimelineEntry(
    val key: String,
    val kind: String,
    val at: Long,
    val text: String,
    val reportRef: String?,
    val attachments: List<Attachment>
)

data class TaskDetail(
    val task: TaskSummary,
    val timeline: List<TimelineEntry>,
    val hasEarlier: Boolean
)

data class Attachment(val id: String, val mime: String, val size: Long)
data class StagedImage(val localId: String, val mime: String, val size: Long)
data class NewTaskDraft(val prompt: String, val images: List<StagedImage>)
data class MessageDraft(
    val text: String,
    val images: List<StagedImage>,
    val replyRef: String?
)

data class MessageReceipt(val clientId: String, val requestId: String)
enum class TaskAction { STOP, CLOSE, REOPEN }

sealed interface CreateResult {
    data class Created(val task: TaskSummary) : CreateResult
    data class Uncertain(val localAttemptId: String) : CreateResult
}

interface Tasks {
    val home: ReadModel<HomeState>
    fun refreshHome(): Call<Unit> = TODO()
    fun observe(scope: HostScope, id: Long): ReadModel<TaskPageState> = TODO()
    fun refresh(scope: HostScope, id: Long): Call<TaskDetail> = TODO()
    fun loadEarlier(scope: HostScope, id: Long, from: Long): Call<TaskDetail> = TODO()
    fun create(scope: HostScope, draft: NewTaskDraft): Call<CreateResult> = TODO()
    fun send(scope: HostScope, id: Long, draft: MessageDraft): Call<MessageReceipt> = TODO()
    fun act(scope: HostScope, id: Long, action: TaskAction): Call<Unit> = TODO()
    fun markSeen(scope: HostScope, id: Long, reportId: String): Call<Unit> = TODO()
}
```

`HomeProjection` 按 [HomeLogic.swift:390](/Users/example/code/ai/heya/apps/ios/Core/Chat/HomeLogic.swift:390) 移植并做固定夹具对照：

- 未答 pending 优先，一个任务一行；无任务卡片汇总一行，安卓点开本地卡片面板，不增加要事页。
- `column=you` 进入“等你的”；新回报是未读且 `column` 为 `done/waiting`，并排除已在“等你的”的任务。
- `running` 的未读回报仍留在进行中。`later`、置顶状态保留显示语义，首版不增加编辑这些状态的入口。
- Tasks 内按置顶、既有排序规则排列；Needs you 不因置顶改变顺序。缺失 `column` 时沿用 iPhone 的旧字段回退规则。
- 打开并取得详情后，提交具体 `latestReport` 到 `/seen`；不能把“现在最新的任意回报”一并标已读。[app-api.md:817](/Users/example/code/ai/heya/docs/app-api.md:817)

时间线保留服务器数组顺序，不按时间戳重排。没有统一事件 ID 的条目使用响应内稳定键；刷新整页时替换服务器投影，不凭文本猜测合并。

新任务只提交 `prompt`、附件 ID；目录、座位和分工使用服务器默认值。图片先用系统选择器取入，受限解码、重新编码去除元数据，单张不超过合同的 8 MiB，上传原始文件字节，携带准确长度与摘要；不是 multipart。[app-api.md:377](/Users/example/code/ai/heya/docs/app-api.md:377)

**卡片。** 用类型表达互斥答案，禁止把聊天框文字转换成审批。

```kotlin
data class CardKey(
    val target: String,
    val id: String,
    val questionIndex: Int?
)

data class PendingCard(
    val key: CardKey,
    val taskId: Long?,
    val eventId: Long,
    val expiresAt: Long?,
    val answered: Boolean,
    val content: CardContent
)

sealed interface CardContent {
    data class Approval(val summary: String, val detail: String?) : CardContent
    data class Question(
        val question: String,
        val options: List<String>,
        val multiple: Boolean
    ) : CardContent
    data class Plan(val text: String) : CardContent
    data class Unknown(val text: String) : CardContent
}

sealed interface CardAnswer {
    data object Approve : CardAnswer
    data class Reject(val reason: String?) : CardAnswer
    data class Select(val indices: Set<Int>) : CardAnswer
    data class Text(val text: String, val images: List<StagedImage>) : CardAnswer
    data object AcceptPlan : CardAnswer
    data class ChangePlan(val text: String, val images: List<StagedImage>) : CardAnswer
}

interface Cards {
    fun answer(scope: HostScope, key: CardKey, answer: CardAnswer): Call<Unit> = TODO()
    fun refresh(scope: HostScope): Call<Unit> = TODO()
}
```

收到 `decision` 后立即移除相应操作按钮，保留历史结果。小问题按 `(id,index)` 更新；整题结束只终结尚未作答项，已答项仍为 answered。`409 decided` 同样归并服务器终态。未知终态一律视作已处理、不可操作。pending 快照里已回答的小问题可能保留到整题结束，不能误计为“还等你答”。[app-api.md:164](/Users/example/code/ai/heya/docs/app-api.md:164)、[app-api.md:264](/Users/example/code/ai/heya/docs/app-api.md:264)

3. **模块、传输和依赖方向**

放在 `apps/android/`，采用五个 Gradle module：

| 模块 | 职责 | 可以依赖 |
|---|---|---|
| `:contracts` | 业务类型、只读状态、业务接口、纯首页归组 | Kotlin/JDK |
| `:engine` | 账号、签名、连接、隧道、SSE、缓存和发送队列 | `contracts`、Android/AndroidX |
| `:ui-kit` | 固定主题、文字、按钮、卡片容器、无障碍 | Compose/AndroidX |
| `:screens` | login/home/task/newtask/settings 各 package 的 ViewModel 与页面 | `contracts`、`ui-kit` |
| `:app` | Application、Activity、生命周期、深链、手工装配和页面注册 | 上述模块 |

方向是：

```text
app ──→ screens ──→ contracts
 │         └─────→ ui-kit
 └────→ engine ──→ contracts
```

`engine` 的实现类保持 `internal`。页面不能引用 `engine`、Keystore 或网络连接。`app` 手工构造对象图，不用 Hilt，也不建立全局可变服务定位器。

`engine` 内部分为 `account`、`session`、`transport`、`protocol`、`crypto`、`api`、`sync`、`storage`、`media`。只有 `session` 决定连接生灭；只有 `sync` 修改服务器状态投影。

未来功能独立增加 module，依赖 `contracts/ui-kit`，由 `app` 注册。通用功能入口只授予其路径范围内的 HTTP/流能力，不授予签名钥匙或整个 Tasks 服务；推送等生命周期入口也只调用同一个会话控制器，不另建第二套账号和连接。

**网络选型：云 HTTP 用 `HttpsURLConnection`；中转用 `SSLSocket` 上的有限范围 RFC 6455 客户端。** 第一版只实现自身需要的 WSS 客户端，拒绝扩展和压缩，不做通用网络库。

```kotlin
data class HttpHead(
    val method: String,
    val rawPathAndQuery: String,
    val headers: List<Pair<String, String>>
)

interface BodySource {
    val length: Long
    fun sha256(): Bytes = TODO()
    fun open(): java.io.InputStream = TODO()
}

data class SignedRequest(val head: HttpHead, val body: BodySource)

interface ResponseSink {
    fun head(status: Int, headers: List<Pair<String, String>>): Unit = TODO()
    fun bytes(chunk: Bytes): Unit = TODO()
    fun complete(): Unit = TODO()
    fun failed(failure: Failure): Unit = TODO()
}

interface HostTransport {
    fun open(
        scope: HostScope,
        request: SignedRequest,
        sink: ResponseSink
    ): Cancellation = TODO()
}

interface RelaySocket : AutoCloseable {
    fun sendText(text: String): Call<Unit> = TODO()
    fun sendBinary(bytes: Bytes): Call<Unit> = TODO()
    fun ping(payload: Bytes): Call<Unit> = TODO()
    fun receive(listener: SocketListener): Cancellation = TODO()
}

interface SocketListener {
    fun text(value: String): Unit = TODO()
    fun binary(value: Bytes): Unit = TODO()
    fun closed(code: Int, failure: Failure?): Unit = TODO()
}

interface RequestSigner {
    fun heya(identity: CloudIdentity, request: HttpHead, body: BodySource): SignedRequest = TODO()
    fun cloud(
        identity: CloudIdentity,
        node: CloudNodeId,
        request: HttpHead,
        body: BodySource
    ): SignedRequest = TODO()
    fun challenge(identity: CloudIdentity, node: CloudNodeId, challenge: String): Bytes = TODO()
}

interface DeviceKeys {
    fun createP256(): String = TODO()
    fun publicX963(alias: String): Bytes = TODO()
    fun signSha256Der(alias: String, message: Bytes): Bytes = TODO()
    fun delete(alias: String): Unit = TODO()
}

interface X25519Provider {
    fun newEphemeral(): EphemeralKey = TODO()
    fun sharedSecret(key: EphemeralKey, peerRawPublic: Bytes): Bytes = TODO()
}

interface EphemeralKey : AutoCloseable {
    val publicRaw: Bytes
}

class RelayHandshake {
    fun clientHello(hostPublic: Bytes, ephemeral: EphemeralKey): Bytes = TODO()
    fun finish(hostHello: Bytes): RelayCipher = TODO()
}

interface RelayCipher : AutoCloseable {
    fun encrypt(frame: Bytes): Bytes = TODO()
    fun decrypt(frame: Bytes): Bytes = TODO()
}
```

WSS 必须包括这些协议责任：

- 系统信任链、SNI、HTTPS 主机名校验；禁止“信任所有证书”。`SSLParameters` 的端点身份校验 API 可用于所定 minSdk。[Android SSLParameters](https://developer.android.com/reference/javax/net/ssl/SSLParameters)
- 验证 `101`、Upgrade、Connection 和 `Sec-WebSocket-Accept`；拒绝未请求的扩展、意外重定向和超长响应头。
- 客户端帧随机 masking；处理拆包、粘包、continuation、分片中的 ping/pong、close、文本 UTF-8 校验；控制帧与数据帧分别限长。消息聚合上限按中转 1 MiB，不因分片绕过。
- 单写入者保证帧不交错；25 秒保活、及时回应服务器 ping，超时关闭。以上按 [RFC 6455](https://www.rfc-editor.org/rfc/rfc6455) 实现和离线测试。

三种签名明确分开：

| 用途 | 签名域 |
|---|---|
| heya 请求 | `heya-app-v1\nMETHOD\nrawPathAndQuery\ntimestamp\nnonce\nbodySha256` |
| 云请求 | `heya-cloud-v1\nnode\nMETHOD\npath\ntimestamp\nnonce\nbodySha256` |
| 中转挑战 | `heya-relay-v2\nnode\nchallenge\nclient` |

P-256 公钥编码为 65 字节 X9.63，不能直接上传 X.509/SPKI。签名使用 `SHA256withECDSA` 的 DER 结果加标准 base64；HTTP 正文只编码一次，签名和发送读取同一份不可变字节。语言头使用 `zh-Hans/en`，不进入签名串。

加密严格复用协议：两次 X25519 DH，按协议构造 transcript hash，用 `HmacSHA256` 完成 HKDF，导出双向 AES-256-GCM 密钥；确认包消耗接收方向 nonce 0，因此业务发送从 0、接收从 1 起。拒绝全零共享秘密、错误长度、确认明文不符、认证失败和计数溢出。[protocol.md:91](/Users/example/code/ai/heya-relay/docs/protocol.md:91)

`X25519Provider` 的系统实现限定 API 33+。API 29–32 适配目前没有符合全部约束的实现，不能以反射系统私有接口、换成 P-256 ECDH 或自行编写曲线算法填补。

4. **本地存储**

选择 **Android Keystore + 自定义 AES-GCM 文件封装 + AtomicFile**。不用 EncryptedFile，不加数据库；首版缓存量小，按对象读写足够，也避免数据库 WAL、索引中残留明文。

| 内容 | 位置与格式 | 生命周期 |
|---|---|---|
| P-256 设备私钥 | Android Keystore，EC/secp256r1，不导出 | 登录前生成；退出、明确吊销后销毁 |
| 本地加密钥匙 | Keystore AES-256，每次登录身份独立 alias | 销毁即使旧文件不可解密 |
| 账号身份 | `noBackupFilesDir` 加密 JSON：account/device/keyAlias/schema | 登录完成原子提交 |
| 未完成登录 | 加密 JSON：节点、flow、钥匙引用、期限、设备轮询 secret | 完成、取消、过期清理；验证码和 OAuth result 不持久化 |
| 主机 pin、上次 Mac | 加密 JSON；键为 accountId+hostId | 名字、32 字节公钥、首次记录时间 |
| SSE 游标与首页投影 | 同一加密 checkpoint，按账号和 Mac 隔离 | 游标只能和已归并状态一起提交 |
| 任务详情 | 加密 JSON LRU；最多 40 单、合计 4 MiB | 404 删除，退出清理；陈旧记录只读 |
| 待发送消息 | 加密 outbox：scope、clientId、正文、附件、阶段 | 收到确定成功才删除 |
| 新建任务尝试 | 加密记录：本地 attemptId、正文摘要、发送阶段 | 本地 ID 不冒充服务器幂等键 |
| 草稿、待上传图 | 加密文件；持久保存规范化后的图片字节 | 成功、明确丢弃、退出时清理 |
| 语言、版本 | 语言用普通本地偏好；版本取包元数据 | 无需保存会话内容 |

```kotlin
data class Checkpoint(
    val schema: Int,
    val scope: HostScope,
    val lastAppliedEventId: Long?,
    val tasks: List<TaskSummary>,
    val pending: List<PendingCard>,
    val savedAt: Long
)

interface LocalStore {
    fun readIdentity(): CloudIdentity? = TODO()
    fun commitIdentity(identity: CloudIdentity): Unit = TODO()
    fun readCheckpoint(scope: HostScope): Checkpoint? = TODO()
    fun commitCheckpoint(value: Checkpoint): Unit = TODO()
    fun pin(scope: HostScope, host: Host): Unit = TODO()
    fun enqueueMessage(scope: HostScope, draft: MessageDraft): String = TODO()
    fun markMessageConfirmed(clientId: String): Unit = TODO()
    fun destroyIdentity(): Unit = TODO()
}
```

文件封装为 `magic | formatVersion | nonce | ciphertext+tag`，每次写入使用新的随机 96-bit nonce、128-bit tag。AAD 绑定格式版本、对象类型、账号/Mac 存储范围和对象 ID，避免密文被挪到另一对象下使用。先加密，再通过 AtomicFile 提交；不产生明文临时文件。

Keystore 不要求每次签名弹生物识别；不强制要求 StrongBox，也不把软件密钥声称为硬件密钥。Keystore 不可用时明确失败，不能回退到文件私钥。

禁止 Android 云备份和设备迁移带走这些文件；重新安装生成新身份。解密失败、身份钥匙缺失不能自动“重新接受主机 pin”，须进入存储恢复错误状态。

退出先停止发送并提升 identity epoch，再尝试云端撤销自身，最终销毁本地钥匙和数据。离线退出仍完成本地退出，但明确提示远端移除未确认；不声称服务器已完成撤销。

5. **配置、构建和验收**

- 工程采用 Gradle Kotlin DSL、version catalog、依赖锁及校验元数据。`compileSdk=35`、`targetSdk=35`、`minSdk=29`；XDH 阻塞单独列为发布门槛。
- 可选构建基线为 AGP 8.7.3、Gradle 8.9、JDK 17。官方确认 AGP 8.7 支持 API 35，要求 Gradle 8.9、JDK 17；这不是“最新版”声明。Kotlin、Compose BOM 与其余 AndroidX 的精确组合仍需首次实际构建核实并锁定。[AGP 8.7](https://developer.android.com/build/releases/agp-8-7-0-release-notes)
- 直接运行时依赖限定 AndroidX/Compose 和 Kotlin 必需运行时。JSON 使用 Android `JsonReader/JsonWriter`，图片使用平台解码编码；不加 Retrofit、OkHttp、Hilt、Tink、BouncyCastle、第三方 Markdown 或图片库。测试采用 AndroidX Test，其必需测试传递依赖不进入 APK。
- 包名提案 `app.heya.android`，debug 后缀 `.debug`；正式分发标识是否已占用**未核实**。cn、intl 地址通过构建配置注入，仓库放占位模板，不让深链任意指定服务器。
- release 使用长期保存的应用签名钥匙；它与每台手机的 P-256 设备钥匙完全分离。签名材料经安全通道提供，密码不写 Gradle 文件或命令参数。
- 仅需要 INTERNET、ACCESS_NETWORK_STATE。照片使用系统选择器及旧版本文档选择回退，不申请整个相册读取权限。
- Activity 注册 `VIEW + DEFAULT + BROWSABLE`、`scheme=heya`、`host=login`。冷启动和 `onNewIntent` 共用入口；校验参数唯一性、长度及 `r/error` 互斥，并且必须存在未过期 OAuth 尝试。
- 浏览器使用 AndroidX Custom Tabs，无可用浏览器时明确报错；回跳仍由原节点核验 flow/result。自定义 scheme 存在被其他 App 声明的固有限制，不能把“收到 URL”当身份凭证；未来 HTTPS App Link 需要服务器配合，首版不擅自改协议。
- R8 与资源缩减开启。显式 JSON codec 不依赖反射；不使用整包 keep。固定一套主题，中英资源覆盖全部页面与错误；支持系统字号、TalkBack、48dp 点击区及系统栏/键盘 inset。
- release APK 目标 **≤12 MiB**，是预算而非实测值；无 NDK、内置浏览器、全量图标包和大字体资产。

拟定的验收入口，在实现后于 `apps/android/` 运行；本次没有创建这些任务，也没有运行测试：

```sh
./gradlew --max-workers=2 :contracts:test :engine:testDebugUnitTest
./gradlew --max-workers=2 :engine:connectedDebugAndroidTest :screens:connectedDebugAndroidTest
./gradlew --max-workers=2 :app:lintRelease :app:assembleRelease
```

测试全部离线，假时钟、假随机源、假中转、临时存储目录。核心验收证据包括：

| 测试 | 要证明什么 |
|---|---|
| 跨语言向量 | 固定 `testvectors.json` 的 hello、确认包、双向首帧逐字节一致；不能只测自己加密自己解密 |
| Android 系统加密 | 真正运行 Android provider 与 Keystore；桌面 JDK 通过不能代替 Android 29 的可用性 |
| WSS 编解码 | 拆包、分片、掩码、ping 插入、非法长度、TLS 名字不符、关闭码 |
| 签名 | 原路径、查询编码、正文摘要、DER、公钥编码；重发生成新 nonce |
| 两节点竞态 | 后完成者关闭；取消后不得复活；撤销、pin 变化不能被成功分支掩盖 |
| 首页与卡片 | 对照 HomeTests 夹具；别处先答、重复 decision、整题结束、旧 pending 晚到 |
| 重连与崩溃 | 创建结果未知不重发；消息同 UUID 重发；游标不越过未保存状态 |
| 生命周期与深链 | OAuth 期间进程被杀后回跳；无 flow 回跳拒绝；退出后迟到响应无效 |

测试向量来源固定为 [heya-relay/docs/testvectors.json](/Users/example/code/ai/heya-relay/docs/testvectors.json)，实现时复制到测试资源并记录来源提交与文件摘要。测试钥匙只出现在测试产物。

6. **并发、恢复与方案取舍**

**一条会话，多条流。** 稳态只保留一个获胜的中转会话。连接赛跑采用 iPhone 的 250ms 错开策略，以完成端到端握手为胜利条件，不以 TCP 建连为准。[RelayDialer.swift:19](/Users/example/code/ai/heya/apps/ios/Core/Relay/RelayDialer.swift:19)

流 ID 从 1 单调递增、不复用；耗尽前建立新会话。每个会话一个读取者、一个写入者；发送方向的加密计数分配、加密、入 socket 顺序由同一个写入者拥有。业务状态由单一串行归并器修改，页面只能观察不可变快照。

首版限制同时 8 个业务流，其中最多一个全局 SSE、两个附件上传，给读取与卡片动作留容量。请求体每帧不超过 64 KiB，上传帧轮流调度，避免大图片阻塞卡片回答。各流有有界缓冲；慢消费者超限就取消该流，SSE 则重连补齐，不能停止读取整个 socket。

工作单省略了协议已有的 **`0x13` 取消帧**，骨架补上；离页取消读取不会误关其他流。[protocol.md:119](/Users/example/code/ai/heya-relay/docs/protocol.md:119)

**重连不等于重发。**

| 请求 | 连接断开后的处理 |
|---|---|
| GET | 同一 scope 下重新签名，有限次数重试 |
| SSE | 新签名、新流，带最后已提交游标 |
| 任务消息 | 持久保留原 clientId，按同一任务顺序恢复 |
| 新建任务 | 已交付给传输后没有确定响应，就显示结果未知；刷新列表供核对，不自动再建 |
| 审批、提问、计划 | 不跨进程自动重放；先刷新卡片。收到确定 409 采用服务器终态 |
| stop/close/reopen | 连接不确定时先读状态，避免旧动作在新一轮任务上迟到执行 |
| 附件上传 | 记录不确定阶段，避免无界重复上传；明确附件失效才受控重传 |

新建任务没有 `clientId`，本地 attemptId 不能改变服务器语义。[app-api.md:738](/Users/example/code/ai/heya/docs/app-api.md:738) `503 starting` 按 `Retry-After` 等待并重新签名；不能把所有 503 都归为已安全拒绝。

重连使用一个统一调度器，按 1、2、4、8、16、30 秒并加入抖动；网络恢复和前台事件立即唤醒。任务页、SSE、首页不得各自启动重连循环。

**SSE 是同步入口，不是任务数据库。**

```kotlin
data class SseFrame(
    val event: String,
    val id: String?,
    val data: String
)

class EventSynchronizer {
    fun connected(scope: HostScope, generation: Long): Unit = TODO()
    fun receive(scope: HostScope, generation: Long, frame: SseFrame): Unit = TODO()
    fun reset(scope: HostScope): Unit = TODO()
    fun checkpoint(): Unit = TODO()
    // 持久 event：按 id 去重 → 归并 → 状态和游标一起提交。
    // tasks/progress/pending 等无 id 快照：替换对应瞬时状态，不推动持久游标。
    // GET 返回前已有更新的快照/decision：旧响应不能覆盖新状态。
}
```

- 解析器按增量 UTF-8 处理多行 data、空行分帧、CRLF 与注释心跳，不能假设一个 HTTP 分块就是一个 SSE 事件。
- 恢复时先接通 SSE 并缓冲，再拉任务、pending、当前详情；通过连接 generation、实体更新序号和 decision 终态记录，防止旧 GET 把已消失卡片重新画出来。
- `tasks` 帧是完整列表快照，不能当增量追加；任务详情由相关变化触发合并刷新，同一任务最多一个读取，读取中再变化只标记需要重读一次。
- `reset` 清理服务器投影与游标，重拉列表、pending、当前详情及需要的事件历史；不清主机 pin、未发送草稿和消息 outbox。
- hello 的 watermark 不能无条件覆盖尚未处理的积压游标。初次基线完成后才提交相应检查点。
- 未知事件忽略其业务含义；合法持久事件经过解析后可以推进消费游标。解析损坏的事件不能静默跳过并声称同步完成。

**进程与后台。** 不做前台服务、不加 WorkManager 保活、不承诺后台实时。

进入后台时提交草稿和已归并检查点，停止新发送，取消 SSE/轮询并关闭会话；已在发送的写操作按上表保存结果不确定状态。打开 OAuth 浏览器时也不保持后台轮询，但登录尝试独立持久保存。

回前台先显示带陈旧标记的缓存、禁用尚未复核的卡片，再检查网络、重新认证、握手、续传 SSE 和刷新当前页面。进程被杀后同样恢复，绝不恢复旧 AES 会话钥匙或 nonce 计数。消息 outbox 在原账号、原 Mac 范围内恢复；自动换 Mac 后旧消息不能送给新 Mac。

**不选的整体方案。**

| 方案 | 不选的理由 |
|---|---|
| 照搬 iPhone 的 URLProtocol 拦截 | Android 端不需要假 URL 和全局拦截；显式 HostTransport 更容易证明哪些请求经隧道 |
| 一个巨大 AppModel 同管页面、连接、缓存 | 迟到响应、退出清理与重连职责容易交叉；用会话控制器和串行归并器分别拥有生命周期与数据 |
| 每页面一条 WebSocket/SSE | 重复握手、争抢两条 SSE 限额、同一卡片存在多个状态来源 |
| 所有 POST 一律 outbox 自动重试 | 与新建任务无幂等键、审批即时性和任务轮次变化冲突 |
| WebView 承载 WebSocket/加密 | 将核心安全链路绑定浏览器实现和 JS 桥，不满足本单指定的系统加密路径 |
| 更换曲线或自写 X25519 兼容层 | 前者破坏协议，后者违反只用系统加密的约束 |
| 后台长驻服务 | 超出首版范围；以前台恢复补齐保证正确性 |

这份设计最需要先解决的不是页面，而是 **API 29–32 的加密能力约束**。我倾向保留现有协议与系统加密要求、把完整功能下限改为 API 33，但本单没有授权改变 minSdk，因此仅记录，不当作已批准方案。服务器接受 `platform=android` 也是联调前置项，当前校验仍只接受 ios/mac。[auth.go:631](/Users/example/code/ai/heya-relay/cloud/auth.go:631)

六项骨架已给出；由于目标系统范围的硬约束未满足，不能标记为可直接实施并通过验收。

