# 设计 A：Heya 安卓版骨架（Claude）

思路：**三层、单向**。最底下是「管道」（把一个签名 HTTP 请求送到 Mac，或者开一条 SSE 流；中转/节点/握手全藏在里面）；中间是「账号」和「仓库」两个状态机（只吃事件、吐不可变状态）；最上面是 Compose 页面（只读状态、只发意图）。一个 Gradle 应用模块 + 三个纯 Kotlin/JVM 库模块（加密、协议、领域），纯逻辑全能在 JVM 单测里跑测试向量。

## 1. 调用方怎么用

```kotlin
// 页面：首页只读仓库给的快照，发意图
@Composable fun HomeScreen(store: HeyaStore) {
    val s by store.state.collectAsStateWithLifecycle()
    when (val c = s.connection) {
        is Connection.Online -> HomeLists(s.home)          // home 由 HomeLogic 从 tasks+pending 推出
        is Connection.Connecting -> HomeLists(s.home, banner = Banner.Connecting(c.attempt))
        is Connection.MacOffline -> HomeLists(s.home, banner = Banner.MacOffline(c.since))
        Connection.Idle -> Unit
    }
}
// 给任务发话：意图进 store，store 负责 clientId、排队、重发、乐观显示
store.dispatch(Intent.SendToTask(taskId = 173, text = "接着做", images = emptyList()))
// 批卡：409 decided 时 store 按返回的 status 把卡片收掉，页面不处理错误码
store.dispatch(Intent.Answer(CardRef.Approval("ab12"), Answer.Approve))
```

```kotlin
// 登录页驱动账号状态机
val acct = graph.account            // AccountMachine
acct.dispatch(AccountIntent.SendCode("a@b.com"))        // → Stage.CodeSent(flow on node cn)
acct.dispatch(AccountIntent.FinishCode("123456"))       // → Stage.SignedIn(session) → 自动选 Mac
// OAuth：Activity 收到 heya://login?r=… 深链
acct.dispatch(AccountIntent.OAuthReturned(uri))
```

```kotlin
// 管道：领域层只认识 MacPipe，不知道中转
val pipe: MacPipe = graph.pipe
val r: HeyaResponse = pipe.call(HeyaRequest.get("/api/tasks/173"))      // 自动签名、带 X-Heya-Lang
pipe.events(lastEventId = cursor.load()).collect { frame -> store.onFrame(frame) }
```

## 2. 模块和类型

模块（依赖只向下）：
- `:crypto`（纯 JVM）：X25519/HKDF/AES-GCM 握手与帧加解密、P-256 签名串、指纹。无 Android 依赖；设备私钥用接口 `DeviceSigner` 注入。
- `:protocol`（纯 JVM，依赖 :crypto）：中转帧编解码、隧道多路复用 `Tunnel`、SSE 解析、heya/云端 JSON 模型（kotlinx 不能用→ 用 `org.json`? 不在 JVM 上；决定：自写极小 JSON 读写 `Json.kt`，约 300 行，带测试）。
- `:domain`（纯 JVM，依赖 :protocol）：`AccountMachine`、`HeyaStore`、`HomeLogic`、`Timeline` 归并、卡片状态、发件队列。全部纯函数 reducer + 协程效果器。
- `:app`（Android）：Compose 页面、`AndroidKeystoreSigner`、`OkioLess` WebSocket（见理由）、存储、深链、`Graph`（手写依赖注入）。

```kotlin
// ---- :crypto
interface DeviceSigner { val publicX963: ByteArray; fun signDer(msg: ByteArray): ByteArray }
object HeyaSigning {
    /** heya-app-v1\nMETHOD\npath?query\nts\nnonce\nsha256hex(body) */
    fun canonical(method: String, pathAndQuery: String, ts: Long, nonce: String, body: ByteArray): ByteArray = TODO()
    fun headers(s: DeviceSigner, deviceId: String, method: String, pathAndQuery: String, body: ByteArray, now: Long, nonce: String): List<Pair<String,String>> = TODO()
}
class RelayHandshake(hostStaticPub: ByteArray, rng: SecureRandom) {
    fun clientHello(): ByteArray = TODO()                 // 0x01 ‖ e_pub
    fun onServerHello(b: ByteArray): SessionKeys = TODO()   // dh1,dh2 → HKDF → keys；对 testvectors.json
}
class SessionKeys internal constructor(/* c2s, s2c keys + counters */) {
    fun seal(plain: ByteArray): ByteArray = TODO()          // 计数用尽 → throw CounterExhausted
    fun open(cipher: ByteArray): ByteArray = TODO()         // 失败 → throw，会话必须断
}

// ---- :protocol
sealed interface TunnelFrame { val stream: Int
    data class ReqHead(override val stream: Int, val method: String, val path: String, val headers: List<Pair<String,String>>) : TunnelFrame
    data class ReqBody(override val stream: Int, val bytes: ByteArray) : TunnelFrame
    data class ReqEnd(override val stream: Int) : TunnelFrame
    data class RespHead(override val stream: Int, val status: Int, val headers: List<Pair<String,String>>) : TunnelFrame
    data class RespBody(override val stream: Int, val bytes: ByteArray) : TunnelFrame
    data class RespEnd(override val stream: Int) : TunnelFrame
    data class RespError(override val stream: Int, val code: String) : TunnelFrame
}
object TunnelCodec { fun encode(f: TunnelFrame): ByteArray = TODO(); fun decode(b: ByteArray): TunnelFrame? = TODO() /* 未知类型→null，忽略 */ }

/** 一条已握手的加密会话；多路复用。不会重连——重连是 MacPipe 的事。 */
interface Tunnel : AutoCloseable {
    /** 新开一个流，返回响应头 + 体的 Flow；流 ID 从 1 递增不复用。会话断了 → Flow 以 TunnelClosed 结束。 */
    fun open(method: String, path: String, headers: List<Pair<String,String>>, body: ByteArray): StreamCall
    val closed: Deferred<CloseReason>
}
class StreamCall(val head: Deferred<RespHeadInfo>, val body: Flow<ByteArray>, val cancel: () -> Unit)

/** 外部注入的 WebSocket：只要「发二进制/文本、收消息、关闭」。 */
interface Socket { suspend fun send(b: ByteArray); suspend fun sendText(s: String); val incoming: ReceiveChannel<SocketMsg>; fun close(code: Int) }
fun interface SocketFactory { suspend fun connect(url: String): Socket }

class SseParser { fun feed(chunk: ByteArray): List<SseFrame> = TODO() }
sealed interface SseFrame {
    data class Hello(val watermark: Long, val oldest: Long, val serverTime: Long) : SseFrame
    object Reset : SseFrame
    data class Event(val id: Long, val ev: HeyaEvent) : SseFrame          // 持久，推进游标
    data class Live(val name: String, val json: JsonValue) : SseFrame     // progress/tasks/pending/queue/… 不推进游标
}

// ---- :domain 管道
data class HeyaRequest(val method: String, val path: String, val body: ByteArray = ByteArray(0)) { companion object { fun get(p: String) = HeyaRequest("GET", p) } }
data class HeyaResponse(val status: Int, val headers: Map<String,String>, val body: ByteArray)
sealed interface PipeFailure { object Offline : PipeFailure; object MacOffline : PipeFailure; object SignedOut : PipeFailure /* revoked/account-removed/hostKeyChanged 全并到这一个 */; data class Server(val status: Int, val code: String?) : PipeFailure }

interface MacPipe {
    val state: StateFlow<Connection>
    /** 一次请求；会话断了且请求幂等/带 clientId 时重发一次，否则抛 PipeException(Offline)。 */
    suspend fun call(r: HeyaRequest): HeyaResponse
    /** SSE：自管重连与 Last-Event-ID，按 1/2/4/8…30s 退避，回前台立刻重连。 */
    fun events(lastEventId: Long?): Flow<SseFrame>
    fun foreground(isForeground: Boolean)
}
sealed interface Connection { object Idle : Connection; data class Connecting(val attempt: Int) : Connection; data class Online(val mac: MacRef, val node: String) : Connection; data class MacOffline(val since: Long) : Connection }

class RelayPipe(            // 唯一实现
    private val account: AccountSession, private val nodes: NodeOrder, private val sockets: SocketFactory,
    private val pins: HostPins, private val signer: DeviceSigner, private val clock: Clock,
) : MacPipe { /* dial: 两节点错开 stagger 赛跑（照 iOS V2Dialer），先握手完成的留下；SignedOut 信号发到 account.signedOut() */ }

// ---- :domain 账号
sealed interface Stage {
    object Loading : Stage
    data class SignIn(val methods: LoginMethods, val busy: Busy?, val error: String?) : Stage
    data class CodeSent(val email: String, val flow: LoginFlow) : Stage        // flow 记着节点
    data class AwaitApproval(val code: String, val flow: LoginFlow) : Stage
    data class SignedIn(val session: AccountSession, val mac: MacChoice) : Stage
}
sealed interface MacChoice { object Picking : MacChoice; data class Pinned(val mac: MacRef) : MacChoice; object NoneOnline : MacChoice }
class AccountMachine(cloud: CloudApi, store: SecureStore, keys: DeviceKeys) {
    val stage: StateFlow<Stage>
    fun dispatch(i: AccountIntent)
    /** 管道、仓库遇到吊销等只调这一个；清会话、清缓存、回 SignIn。 */
    fun signedOut(reason: SignOutReason)
}
interface CloudApi {      // heya-relay /v1/*，start/finish 钉同一节点；其余失败换节点重签
    suspend fun methods(): LoginMethods
    suspend fun codeStart(email: String): LoginFlow; suspend fun codeFinish(f: LoginFlow, code: String, key: ByteArray): CloudLogin
    suspend fun oauthStart(kind: String): Pair<LoginFlow, String /*authUrl*/>; suspend fun oauthFinish(f: LoginFlow, r: String, key: ByteArray): CloudLogin
    suspend fun deviceCodeStart(): LoginFlow; suspend fun deviceCodePoll(f: LoginFlow): CloudLogin?
    suspend fun hosts(s: AccountSession): List<HostInfo>; suspend fun devices(s: AccountSession): List<CloudDevice>
    suspend fun removeDevice(s: AccountSession, id: String); suspend fun signOut(s: AccountSession)
}

// ---- :domain 仓库
data class AppState(
    val connection: Connection,
    val tasks: Map<Int, TaskSummary>, val details: Map<Int, TaskDetail>,
    val pending: List<PendingCard>, val cards: Map<CardRef, CardState>,
    val outbox: List<Outgoing>, val home: HomeSections, val cursor: Long?,
)
sealed interface CardState { object Open : CardState; object Submitting : CardState; data class Done(val text: String) : CardState }
sealed interface Intent { data class SendToTask(val taskId: Int, val text: String, val images: List<LocalImage>) : Intent; data class NewTask(val text: String, val images: List<LocalImage>) : Intent
    data class Answer(val card: CardRef, val a: com.heya.domain.Answer) : Intent; data class Stop(val id: Int) : Intent; data class Close(val id: Int) : Intent; data class Reopen(val id: Int) : Intent; data class OpenTask(val id: Int) : Intent; object Refresh : Intent }
class HeyaStore(pipe: MacPipe, outboxStore: OutboxStore, cursorStore: CursorStore, scope: CoroutineScope) {
    val state: StateFlow<AppState>
    fun dispatch(i: Intent)
    internal fun onFrame(f: SseFrame)       // Reset → 清缓存 + 重拉 tasks/pending/打开的 detail
    companion object { fun reduce(s: AppState, e: Change): AppState = TODO() } // 纯函数，单测核心
}
object HomeLogic { fun sections(tasks: Collection<TaskSummary>, pending: List<PendingCard>, now: Long): HomeSections = TODO() } // 照 iOS HomeLogic.swift
```

## 3. 谁调谁

`:app 页面` → `HeyaStore`/`AccountMachine`（意图）→ `MacPipe`/`CloudApi` → `Tunnel` → `Socket`。
向上只有 StateFlow。吊销信号：管道/仓库/云端 API 任一处看到 401 设备不存在、403 revoked/account-*、中转 revoked、hostKeyChanged → `AccountMachine.signedOut()`，唯一出口。
`Graph`（:app）在 Application 里手写装配：一个 AccountMachine；SignedIn 且 Pinned 时建 RelayPipe+HeyaStore，退出时整组丢弃（作用域取消），保证旧会话的协程不会写新状态。

## 4. 存储

- 设备私钥：Android Keystore P-256（`setIsStrongBoxBacked` 能用就用，不能就 TEE），不可导出；JVM 测试用软件实现。
- `SecureStore`：一个 Keystore AES-GCM 钥匙加密的小 JSON 文件 `files/secure.bin`（账号会话 token、设备 ID、各 Mac 的 pin 公钥、上次用的 Mac）。不用 EncryptedSharedPreferences（已弃用）。
- `files/cache/`：SSE 游标、任务列表快照、发件队列（`outbox.json`，按 clientId 去重）——明文、App 私有目录、`allowBackup=false`。
- 图片缓存：`cacheDir/att/<id>`，LRU 50 MB。

## 5. 构建

- Gradle Kotlin DSL，AGP 8.x，Kotlin 2.x，Compose BOM；`:crypto :protocol :domain` 是 `kotlin("jvm")`，`./gradlew test` 不开模拟器跑完（含 testvectors.json、签名串、HomeLogic、reducer）。
- 包名 `ai.heya.android`；深链 intent-filter `heya://login`；`minSdk 29`、`targetSdk 35`；R8 开启；目标 APK < 6 MB。
- WebSocket：Android 没有内置 WebSocket 客户端，不加 OkHttp 的话要自写（`SSLSocket` + RFC6455 帧，约 300 行）。**我选自写**：中转只用二进制/文本帧和 ping/pong，帧格式简单，且好在 JVM 测试；风险由测试 + 和真中转联调兜底。
- 发布签名：本机 keystore `~/.config/heya/android-release.jks`（不进仓库），`apksigner` v2+v3。

## 6. 理由

- 不选「照搬 iOS 的 URLProtocol 式拦截」（让 HttpURLConnection 透明走隧道）：安卓的 URLStreamHandler 很难干净替换，且会把重连语义藏进 HTTP 栈；显式 `MacPipe.call` 更直白，追一条请求：页面 → HeyaStore → RelayPipe → Tunnel 四个文件。
- 不选「每屏一个 ViewModel 各自拉接口」：卡片、任务状态跨屏共享，各拉各的会不一致；单仓库 + reducer 让 SSE 帧和接口结果走同一条归并路径。
- 不选 Room：第一版缓存只是快照和游标，JSON 文件够用，少一个依赖和迁移。
- 并发：Tunnel 内一个写协程串行化 seal（计数严格递增），读协程按流 ID 分发；SSE 和普通请求同一会话不同流。会话断：进行中的 `call` 若是 GET 或带 clientId 的 POST 自动在新会话重发一次，其余（批卡）以 Offline 失败、卡片回 Open 让用户再点（批卡重发本身也是幂等的：200/409 都能落到正确状态，所以其实也可重发——实现时统一：所有 heya 写接口都按幂等处理，重发一次）。
- 切后台：不做前台服务，`ProcessLifecycleOwner` 进后台 30 秒后关 SSE 和会话；回前台立即重连，带游标续传，`reset` 时全量重拉。进程被杀：游标和快照从文件读回，先显示旧快照再续传。
- 两节点赛跑、NodeOrder、pin 规则全照 iOS，已在 iPhone 上跑过。
