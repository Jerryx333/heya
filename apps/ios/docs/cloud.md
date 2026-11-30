# iPhone 接云账号：设计骨架

>  后续：老配对从 App 里删掉了，下面「和老配对平级、互不读写」「老配对手机什么都不变」的说法都作废；现在只有账号一条路。起连清理老配对钥匙串项的代码也删了，旧钥匙串项不再处理。

两份独立骨架比过（design-twice）：A 由 Claude 写，B 由 opencode 写。用 A 做底子：老配对一条路不动、AppModel 只多一个阶段、能分清「被踢出账号」和「这台 Mac 没允许」。从 B 补进来：拨号两种耐心（初拨每节点 4 秒，用着断了先原节点 12 秒重拨两次再换）、同一台 Mac 两节点给的 hostKey 不一致按钥匙变了拒连。否掉 B 的：把老配对和云账号并成一个 AppPhase、把签名挪进 RelayURLProtocol（都要改老配对的路）、手机端验签节点表（两节点写死够用）。

## 0. 一句话

云账号是第二条「怎么找到 heya」的路，和老配对平级、互不读写：新代码全在 `Core/Cloud/`（网络、存储、核对）和一个无界面的 `CloudModel`（登录、自动连 Mac、核对、被踢）里；`AppModel` 只多一个阶段 `.cloud(CloudModel)`，聊天阶段从 `.chat(PairingRecord)` 改成 `.chat(ChatLink)`。经 v2 的连接复用现有 `RelayTransport` / `RelayURLProtocol`，只把「怎么拨号」抽成 `RelayDialer`（v1 一种、v2 一种）。

## 1. 调用方怎么用

### 1.1 新手机：登录 → 自动连上开着的 Mac → 聊天

> 产品逻辑见根目录 `docs/design/app.md`「Heya 账号的产品逻辑」。登录账号就能用，**不再核对 6 位数字、不再在 Mac 上点允许**。heya 把账号里的新手机直接放行，Mac 上的 Heya 事后提醒「新设备加入了你的账号」、可移除；手机第一次连某台 Mac 记下账号列出的主机公钥（之后变了照旧不连）。`Verification`、`JoinCode`、`MeProbe`（挪进测试当隧道探针）、`CloudVerifyView` 已删；下文讲核对、confirmPin、「Mac 没有允许」的部分作废。首屏也不再有配对码。

> 不再有选 Mac 的列表：登录后、打开时、回前台时，按「上次用的 → 核对过的 → 任意一台」挑账号里在线的 Mac 自动连（`CloudModel.pick`）；钥匙和钉的不一样的、这次说了不行或取消了的不自动挑。一台都连不上时只显示原因和「重新连接」（清掉这次跳过的，再挑一次）。账号页不再有「换一台 Mac」。下文写「选 Mac」的地方都按这条读。

```swift
// 首屏 PairingView 多一个主按钮「登录 Heya 账号」，老的「用配对码连接」降为次要。
app.beginCloud()                                  // phase =.cloud(cloud)，cloud.stage =.login(LoginState)
let methods = await cloud.loadMethods()           // GET /v1/auth/methods（按地区先 cn）→ [.email,.github(via: intl),.google(via: intl)]
try await cloud.sendCode(to: "a@qq.com")          // flow 绑在答话的节点上
try await cloud.finishCode("123456")              // 先把新钥匙存进 "cloud-pending-key"，再 finish；成功后写 "cloud-session"
// 或 try await cloud.oauth(.github, presenter)   // ASWebAuthenticationSession(callbackURLScheme: "heya")，intl 节点
// → stage =.hosts([HostInfo])（GET /v1/hosts）；只有一台 Mac 时直接 choose
cloud.choose(host)                                 // 没钉过 → stage =.verify(Verification)
// Verification.code == JoinCode.of(device: 本机公钥, host: host.hostKey) == "482913"
// 这期间只有 MeProbe 在跑：每 2 秒经 v2 隧道 GET /api/me，别的请求在类型上发不出去
// /api/me.status == "active" → verification.macAllowed = true；按钮「Mac 上也是 482913，点了允许」亮起
cloud.confirmPin()                                 // 钉住 hostKey（写 "cloud-pins"），stage 结束
// → AppModel 收到 onReady(ChatLink.cloud(CloudLink)) → phase =.chat(.cloud(link))，ChatModel 照旧
```

### 1.2 被踢 / 被拒

```swift
// 任一信号都进同一个口子 cloud.handle(.revoked(source))：
//   v2 hello 被拒 "revoked"、会话中收到关闭码 4003、云 API 回 revoked / key-revoked、
//   heya 回 403 revoked 且 GET /v1/account 也回 revoked、本机在账号页踢自己。
// → 停聊天、关 transport、删 cloud-session / cloud-pins / cloud-pending-key、清对话缓存
// → phase =.cloud(stage:.login)，提示「这台手机已被移出账号，重新登录要在 Mac 上再点一次允许」
// heya 回 revoked 但账号还在（Mac 上点了拒绝）：只删这台 Mac 的钉，回.hosts，提示「那台 Mac 没有允许这台手机」。
```

### 1.3 节点切换（对调用方不可见）

```swift
// CloudClient：每个请求按 NodeOrder.current() 试；4 秒没回、连不上、502/503/504 → 下一个节点；4xx 是答复，不换。
// V2Dialer：拨号顺序同上。初拨：每个节点 4 秒内没 ready 就换下一个。用着断了：先在原节点重拨 2 次（每次等 12 秒，
//   间隔 0.5s、1.5s；国内到海外偶尔卡十几秒），都不行再换另一个；换过去以后它就是「上次能用的」。"unauthorized"（新设备还没复制到这个节点）当作连不上换节点，"revoked" 不换直接上报。
```

### 1.4 老配对手机

```swift
// 什么都不变：CredentialStore 只读写 device-key / pairing / access / relay / route，CloudStore 只读写 cloud-*。
// 启动顺序：有老配对 → 老路；否则有 cloud-session →.cloud（直接到 hosts 或已钉住的那台 → chat）；都没有 → 首屏。
// 已配对的手机这一版不在设置里给「登录 Heya 账号」（复用旧钥匙、旧设备 ID 的迁移留到下一单），首屏的入口只在没配对时出现。
```

## 2. 类型和签名

```swift
// Core/Cloud/CloudNodes.swift
struct CloudNode: Equatable, Sendable { let id: String; let api: URL; var ws: URL { /* https→wss */ fatalError() } }
enum CloudNodes {
    static let builtin: [CloudNode]               // cn https://cloud.example.com、intl https://relay.example.com
    static func region(locale: Locale, zone: TimeZone) -> String   // "cn" | "intl"，同 Mac nodes.go Region
}
/// 线程安全的「先试谁」：地区那个在前；最近答过话的提到最前。HTTP 和 WS 共用一份，所以一边换了另一边也跟着。
final class NodeOrder: @unchecked Sendable {
    init(nodes: [CloudNode], region: String)
    func current() -> [CloudNode]
    func answered(_ id: String)
    func node(_ id: String) -> CloudNode?
}

// Core/Cloud/CloudClient.swift   （照 Mac internal/cloud/client.go、login.go）
struct CloudError: Error, Equatable { let status: Int; let code: String; let node: String? }
enum CloudFailure: Error { case unreachable, unreadable }
struct LoginFlow: Equatable, Sendable { let node: CloudNode; let id: String; let kind: String; let url: URL? }
struct CloudLogin: Decodable, Equatable { let account: String; let device: String; let new: Bool }
struct CloudDevice: Decodable, Equatable, Identifiable { let id, kind, name: String; let added: Int64; let `self`: Bool?; let online: Bool? }
struct HostInfo: Decodable, Equatable, Identifiable { let id, name: String; let hostKey: Data; let online: Bool }
struct LoginMethods: Equatable { let methods: [String]; let via: [String: String] }
struct CloudSigner { let device: String; let key: DeviceKey; var now: () -> Date }

actor CloudClient {
    init(order: NodeOrder, session: URLSession, wait: TimeInterval = 4)
    func methods() async throws -> (LoginMethods, CloudNode)
    func startCode(email: String) async throws -> LoginFlow
    func finishCode(_ f: LoginFlow, code: String, name: String, key: DeviceKey) async throws -> CloudLogin   // 只打 f.node
    func oauthStart(_ kind: String) async throws -> LoginFlow                                                 // 只打 intl
    func oauthFinish(_ f: LoginFlow, result: String, name: String, key: DeviceKey) async throws -> CloudLogin
    func account(_ s: CloudSigner) async throws -> CloudAccount
    func hosts(_ s: CloudSigner) async throws -> [HostInfo]
    func devices(_ s: CloudSigner) async throws -> [CloudDevice]
    func rename(_ s: CloudSigner, id: String, name: String) async throws
    func revoke(_ s: CloudSigner, id: String) async throws
    func linkStart(_ s: CloudSigner, email: String) async throws -> LoginFlow
    func linkFinish(_ s: CloudSigner, _ f: LoginFlow, code: String) async throws
    // 不变量：签名串带节点 ID（heya-cloud-v1\n<node>\n…），所以重试换节点时每次重签。
    static func signedString(node: String, method: String, path: String, ts: String, nonce: String, body: Data) -> Data
    static func joinMessage(flow: String, key: Data) -> Data
}
enum OAuthLink { static func result(_ url: URL) throws -> String }   // 只认 heya://login?r=… / ?error=flow-gone|provider

// Core/Cloud/JoinCode.swift
enum JoinCode { static func of(device: Data, host: Data) -> String }   // 6 位；heya test/cloud.test.ts 的固定向量

// Core/Cloud/CloudStore.swift
struct CloudSession: Codable, Equatable { let account, device, name: String; var who: String; var region: String; let key: StoredDeviceKey }
struct HostPin: Codable, Equatable { let hostKey: Data; var name: String; let pinnedAt: Date }
struct CloudHosts: Codable, Equatable { var pins: [String: HostPin]; var selected: String? }
struct CloudStore {
    let secrets: SecretStore
    // 项名：cloud-session、cloud-hosts、cloud-pending-key。和 CredentialStore 的项名不相交。
    func loadSession() -> (CloudSession, DeviceKey)?
    func saveSession(_ s: CloudSession) throws
    func pendingKey(generate: () throws -> DeviceKey) throws -> DeviceKey   // 有就复用（finish 重试同一台设备）
    func clearPendingKey()
    func loadHosts() -> CloudHosts
    func saveHosts(_ h: CloudHosts) throws
    func clear()                                   // 只删 cloud-*
}

// Core/Relay/RelayDialer.swift（新）——RelayConnection.dial 拆成「第一层」+「第二、三层」
protocol RelayDialer: Sendable {
    /// 第一层：连上并拿到 ready（v1 发 hello；v2 收 challenge、签名、发 hello）。返回 socket、宿主 X25519 公钥、ready 里的 hosts。
    func open(makeSocket: RelaySocketFactory) async throws -> (RelaySocket, hostKey: Data, hosts: [RelayHostInfo])
    var identity: String { get }                   // transport 判断配置变了没有
}
struct V1Dialer: RelayDialer { let config: RelayConfig }   // 2026-11-10 随老配对删掉，只剩 V2Dialer
struct V2Dialer: RelayDialer {
    let order: NodeOrder; let device: String; let key: DeviceKey; let host: String
    let pinned: Data                               // 钉住的或待核对的 hostKey：第二层握手只认它；ready 里的 hostKey 和它不同 →.hostKeyChanged
}
// RelayTransport.init(dialer:makeSocket:)；RelayConnection.dial(dialer:…) 第二、三层原样。
// RelayError 加.revoked（hello 拒绝 revoked、或会话中关闭码 4003）和.hostKeyChanged。
// RelaySocket.receive 抛错时带上关闭码：URLSessionRelaySocket 读 task.closeCode。
// RelayTransport 加 nonisolated let events: AsyncStream<RelayError>，只发.revoked /.hostKeyChanged，CloudModel 订阅。

// Core/Cloud/MeProbe.swift
/// 核对期唯一能发出去的请求：经 V2 transport 的 GET /api/me，heya-app-v1 签名，X-Heya-Device = 云端设备 ID。
/// 它不是 APIClient，也拿不到 APIClient；核对期间 RelayURLProtocol 的登记只给它这个地址。
struct MeProbe { init(transport: RelayTransport, device: String, key: DeviceKey, now: @escaping () -> Date); func me() async throws -> MeResponse }

// Core/Session/CloudModel.swift（@MainActor @Observable，无界面）
struct Verification: Equatable { let host: HostInfo; let code: String; var macAllowed: Bool; var error: String? }
struct CloudLink: Equatable { let account: String; let device: String; let host: String; let hostName: String; let hostKey: Data }
enum CloudStage: Equatable {
    case login(LoginState)                         // 方式、邮箱、已发码的 flow、错误、提交中
    case hosts([HostInfo], error: String?)
    case verify(Verification)
    case connecting(CloudLink)                     // 已钉住，等 AppModel 起聊天
}
@MainActor @Observable final class CloudModel {
    private(set) var stage: CloudStage
    private(set) var session: CloudSession?
    var onReady: (CloudLink, APIClient) -> Void     // AppModel 起 ChatModel
    var onLeft: (_ notice: String) -> Void          // AppModel 回首屏 / 登录
    init(env: CloudEnvironment)
    func start()                                    // 读 cloud-session → hosts 或直接已钉住的那台
    func loadMethods() async; func sendCode(to: String) async; func finishCode(_ code: String) async
    func oauth(_ kind: String, presenter: OAuthPresenter) async
    func refreshHosts() async; func choose(_ host: HostInfo); func confirmPin(); func cancelVerify()
    // 账号页
    func devices() async throws -> [CloudDevice]; func rename(_ id: String, to: String) async throws
    func revoke(_ id: String) async throws          // id == session.device → 走 handle(.revoked(.self))
    func signOut() async                            // DELETE 自己；连不上也照样本地烧钥匙（界面写明）
    func handle(_ event: CloudEvent)                // 唯一的「被踢 / 被拒 / 钥匙变了」口子
    func makeClient(for link: CloudLink) -> APIClient   // 合成地址 https://<host>.cloud.invalid，登记 V2 transport
}
enum CloudEvent { case revoked(RevokeSource); case heyaRefused(host: String); case hostKeyChanged(host: String) }
protocol OAuthPresenter { func open(_ url: URL) async throws -> URL }   // App 里用 ASWebAuthenticationSession 实现

// Core/Session/AppModel.swift 改动（约 +70 行）
enum Phase { case pairing; case waiting(PairingRecord); case cloud(CloudModel); case chat(ChatLink) }
enum ChatLink: Equatable { case paired(PairingRecord); case cloud(CloudLink) }
// beginCloud()、云账号 onReady → startChat(link, client)；chatFailed 在.cloud 链接上转给 cloud.handle(.heyaRefused)。
```

## 3. 模块划分

```
App/Views/Cloud/  LoginView、HostsView、VerifyView、AccountView（设置里一行「Heya 账号」进它）
   │ 只读 CloudModel 的 stage、调它的方法；OAuthPresenter 的 ASWebAuthenticationSession 实现放这里
Core/Session/CloudModel.swift ──> Core/Cloud/{CloudClient, CloudStore, JoinCode, MeProbe, NodeOrder}
        │                         └─> Core/Relay/{RelayTransport(dialer: V2Dialer), RelayURLProtocol}
        └─ onReady / onLeft ──> Core/Session/AppModel.swift ──> ChatModel(APIClient) 原样
```

- `Core/Cloud` 不认识 AppModel 和界面；`CloudModel` 不认识 PairingRecord；`AppModel` 不认识节点、签名、hostKey。
- 小组件、分享扩展经 `Core/Cloud/MacLink.swift` 连 Mac：有账号会话就用 App 钉住的 `cloud-hosts.selected` 那台的主机钥匙自己拨 v2 中转，每条连接一个独立的假地址（同一台 Mac 开两条互不影响），用完关掉；没有账号会话就返回 `MacLink.Missing.signedOut`（老配对已删，没有别的路）。被移出账号、钥匙对不上时什么都不发，并照实说。

## 4. 存储（钥匙串，service heya.app，AfterFirstUnlockThisDeviceOnly）

| 项 | 内容 | 写入时机 |
|---|---|---|
| cloud-pending-key | StoredDeviceKey JSON | 第一次 finish 前；登录成功写 session 后删 |
| cloud-session | `{"account","device","name","who","region","key":{kind,data}}` | finish 成功 |
| cloud-hosts | `{"pins":{"d_…":{"hostKey":b64,"name","pinnedAt"}},"selected":"d_…"}` | 选 Mac（selected）、confirmPin（pins） |

旧版本没有这些项：读成「没登录」。老配对留下的五项不读也不清（ 删掉了清理代码）。

## 5. 理由

- **整体方案比较**：(a) 把云账号塞进 PairingRecord（多个 `origin` 字段）：老路的 poll、repair、checkRelay 都得判断，最容易被改坏，否。(b) 云账号做成第二个 App 外壳、自己的 ChatModel 生命周期：重复 AppModel 里一大段起聊天、前后台、队列，否。(c) 本方案：只在「怎么找到 heya」这一层分叉，聊天以下全复用。
- **核对期只发 /api/me**：靠类型保证——核对期间不存在 APIClient，只有 MeProbe；ChatModel 只能在 confirmPin 之后由 onReady 造出来。
- **钉 hostKey**：V2Dialer 第二层握手用钉住的 hostKey，不用 ready 里给的；ready 里给的不同 → hostKeyChanged，红字，不连。云端换钥匙就进不了隧道。
- **同时写**：HTTP 和 WS 共用 NodeOrder，最后答话的赢，无害。两个节点名册不一：新设备 unauthorized → 换节点；revoked 只要一个节点说了就信（墓碑不回退）。后台回来：沿用 relayStaleAfter 标 stale 重拨。
- **崩溃再跑**：登录到一半——flow 只在节点内存，重来；钥匙在 cloud-pending-key，重新 finish 是同一台设备，不留孤儿。核对到一半——selected 在，pins 没写，重开回到 verify 重新算同一个数字。钉住之后、onReady 之前——重开读到 pins 直接 connecting。
- **否掉**：手机自己维护 SignedNodes（两节点写死够用，节点表签名验证留到真要加第三个节点时）；登录前选地区的下拉（按系统地区自动排序，失败自动换，不让用户选）。
