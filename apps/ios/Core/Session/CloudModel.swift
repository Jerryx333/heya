import CryptoKit
import Foundation
import Observation

/// What the cloud account path is wired to: the keychain and the two nodes in the app; stubs in tests.
struct CloudEnvironment {
    var secrets: SecretStore = KeychainStore()
    var nodes: [CloudNode] = CloudNodes.builtin
    var region: String = CloudNodes.region()
    var session: URLSession = CloudClient.defaultSession
    var wait: TimeInterval = CloudClient.defaultWait
    var relaySocket: RelaySocketFactory = URLSessionRelaySocket.factory
    /// The v2 dialer's waits: a node's first try, and a reconnect's patience (tests shorten them).
    var firstWait: TimeInterval = 4
    var patientWait: TimeInterval = 12
    var useSecureEnclave: Bool = SecureEnclave.isAvailable
    var now: () -> Date = Date.init
    var sleep: (TimeInterval) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64(max(0, $0) * 1_000_000_000)) }
}

/// A Mac of the account this phone checked and pinned: what the chat runs on.
struct CloudLink: Equatable {
    let account: String
    let device: String
    let host: String
    let hostName: String
    let hostKey: Data

    /// The made-up address the chat's client uses: only its host matters, to find the transport (`RelayURLProtocol`).
    var baseURL: URL { URL(string: "https://\(host.lowercased().filter { $0.isLetter || $0.isNumber }).cloud.heya.invalid")! }
}

/// The Heya account path (heya-relay cloud-account.md §1.2–§1.4, design `apps/ios/docs/cloud.md`, product logic
/// `docs/design/app.md`「Heya 账号的产品逻辑」): sign in, connect to whichever Mac of the account is on (its host key
/// pinned the first time, as the account lists it: signing in is enough), and hand a client to `AppModel`. It never reads or
/// writes the old pairing's keychain items. Every "this phone is out" signal comes to `handle(_:)`.
@MainActor
@Observable
final class CloudModel {
    enum Stage: Equatable {
        case login
        case hosts
        /// Pinned; `AppModel` runs the chat.
        case ready(CloudLink)
    }

    enum Busy: Equatable { case methods, sending, finishing, oauth(String), approval, hosts, leaving }

    private(set) var stage: Stage = .login
    private(set) var session: CloudSession?
    // Sign-in
    private(set) var methods: LoginMethods?
    var email = ""
    var code = ""
    private(set) var flow: LoginFlow?
    private(set) var busy: Busy?
    private var errorText: DeferredText?
    var error: String? {
        get { errorText?.value }
        set { errorText = newValue.map { DeferredText(verbatim: $0) } }
    }
    /// Shown on the sign-in page after the phone was sent back to it.
    private var noticeText: DeferredText?
    var notice: String? {
        get { noticeText?.value }
        set { noticeText = newValue.map { DeferredText(verbatim: $0) } }
    }
    /// Signing in by a code a Mac approves: the code, shown while it waits.
    private(set) var deviceCode: DeviceCodeFlow?
    @ObservationIgnored private var approvalTask: Task<Void, Never>?
    // Macs
    private(set) var hosts: [HostInfo] = []
    private var hostsErrorText: DeferredText?
    var hostsError: String? {
        get { hostsErrorText?.value }
        set { hostsErrorText = newValue.map { DeferredText(verbatim: $0) } }
    }
    // Account page
    private(set) var devices: [CloudDevice] = []
    /// Who the account is: its ways to sign in.
    private(set) var account: CloudAccount?
    /// An address being added: the code was mailed.
    private(set) var linkFlow: LoginFlow?
    /// What was just proved is another Heya account's: the question before the two become one.
    var mergeOffer: MergeOffer? {
        didSet { if oldValue?.token != mergeOffer?.token { mergeSentTo = nil } }
    }
    /// The offer needs a code (`codeTo`) and it was mailed here (masked); nil before.
    private(set) var mergeSentTo: String?
    /// A merge answer is on its way to the node.
    private(set) var mergeBusy = false
    /// GitHub's verified address on no account: the account page offers to add it by email code.
    var suggestEmail: String?

    /// The chat can start on `link` with `client`.
    @ObservationIgnored var onReady: (CloudLink, APIClient) -> Void = { _, _ in }
    /// The chat has to stop (back to the Macs, or signed out).
    @ObservationIgnored var onLeaveChat: () -> Void = {}
    @ObservationIgnored var onReconnect: () -> Void = {}
    /// A Mac turned this phone away for good (removed it there): what the phone kept of its tasks goes.
    @ObservationIgnored var onForgetMac: () -> Void = {}

    @ObservationIgnored private let env: CloudEnvironment
    @ObservationIgnored private let store: CloudStore
    @ObservationIgnored let order: NodeOrder
    @ObservationIgnored let client: CloudClient
    @ObservationIgnored private var key: DeviceKey?
    @ObservationIgnored private var methodsNode: CloudNode?
    @ObservationIgnored private var transport: RelayTransport?
    @ObservationIgnored private var hostClient: APIClient?
    @ObservationIgnored private var transportGeneration: UUID?
    /// Macs left this session (refused this phone, key changed): not picked again on their own.
    @ObservationIgnored private var skipped: Set<String> = []
    @ObservationIgnored private var relaySessions: (session: URLSession, stream: URLSession)?

    init(env: CloudEnvironment = CloudEnvironment()) {
        self.env = env
        store = CloudStore(secrets: env.secrets)
        order = NodeOrder(nodes: env.nodes, region: env.region)
        client = CloudClient(order: order, session: env.session, wait: env.wait)
        if let (session, key) = store.loadSession() {
            self.session = session
            self.key = key
            stage = .hosts
        }
    }

    var isSignedIn: Bool { session != nil }

    /// Signed in: straight to the Mac used last if it is pinned (no network needed), else whichever Mac is on.
    func start() {
        guard session != nil else {
            stage = .login
            return
        }
        let saved = store.loadHosts()
        if let id = saved.selected, let pin = saved.pins[id] {
            connect(HostInfo(id: id, name: pin.name, hostKey: pin.hostKey, online: true))
        } else {
            stage = .hosts
            Task { await refreshHosts(autoPick: true) }
        }
    }

    // MARK: Sign-in

    func loadMethods() async {
        guard busy == nil else { return }
        busy = .methods
        defer { busy = nil }
        do {
            let (found, node) = try await client.methods()
            methods = found
            methodsNode = node
        } catch {
            // The page still offers email; a node that answers later lists the rest.
            if methods == nil { methods = LoginMethods(methods: ["email"]) }
        }
    }

    func sendCode() async {
        let to = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard busy == nil else { return }
        guard to.contains("@"), to.count <= 254, !to.contains(" ") else {
            errorText = DeferredText(L.cloud.invalidEmail)
            return
        }
        busy = .sending
        defer { busy = nil }
        error = nil
        do {
            flow = try await client.startCode(email: to)
            code = ""
        } catch {
            self.errorText = DeferredText(CloudError.describe(error))
        }
    }

    /// Back from the code box to the email.
    func changeEmail() {
        flow = nil
        code = ""
        error = nil
    }

    func finishCode() async {
        guard let flow, busy == nil else { return }
        let digits = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !digits.isEmpty else { return }
        busy = .finishing
        defer { busy = nil }
        await signIn(who: Self.mask(flow.to)) { [client] key in
            try await client.finishCode(flow, code: digits, name: Self.deviceName, key: key)
        }
    }

    /// GitHub or Google: the browser page, then the result it brings back.
    func oauth(_ kind: String, open: (URL) async throws -> URL) async {
        guard busy == nil else { return }
        busy = .oauth(kind)
        defer { busy = nil }
        error = nil
        do {
            let node = methods?.via?[kind].flatMap(order.node) ?? methodsNode ?? order.current()[0]
            let flow = try await client.oauthStart(kind, on: node)
            guard let url = flow.url else { throw CloudFailure.unreadable }
            let callback = try await open(url)
            let result = try OAuthLink.result(callback)
            await signIn(who: kind == "github" ? "GitHub" : kind == "google" ? "Google" : kind) { [client] key in
                try await client.oauthFinish(flow, result: result, name: Self.deviceName, key: key)
            }
        } catch is CancellationError {
            // Closed the browser page: nothing to say.
        } catch {
            self.errorText = DeferredText(CloudError.describe(error))
        }
    }

    static let deviceName = "iPhone"

    /// 「用已登录的 Mac 批准」: a code to type on a Mac signed in to Heya; signed in once that Mac approves it, or
    /// until it expires (10 minutes) or is cancelled.
    func signInByApproval() {
        guard busy == nil, approvalTask == nil, !isSignedIn else { return }
        error = nil
        busy = .approval
        approvalTask = Task { [weak self] in await self?.waitForApproval() }
    }

    func cancelApproval() {
        approvalTask?.cancel()
        approvalTask = nil
        deviceCode = nil
        if busy == .approval { busy = nil }
        error = nil
    }

    private func waitForApproval() async {
        var expired = false
        await signIn(who: "mac-approval") { [client, env] key in
            let flow = try await client.startDeviceCode(name: Self.deviceName, key: key, now: env.now())
            self.deviceCode = flow
            while true {
                try Task.checkCancellation()
                if env.now() >= flow.expires { expired = true; throw CloudError(status: 410, code: "flow-gone") }
                do {
                    if let login = try await client.pollDeviceCode(flow) { return login }
                } catch let e as CloudError where e.code == "flow-gone" {
                    expired = true
                    throw e
                }
                try await env.sleep(flow.interval)
            }
        }
        guard !Task.isCancelled else { return }
        if expired { errorText = DeferredText(L.cloud.codeExpired) }
        deviceCode = nil
        approvalTask = nil
        if busy == .approval { busy = nil }
    }

    private func signIn(who: String, finish: (DeviceKey) async throws -> CloudLogin) async {
        let key: DeviceKey
        do {
            key = try store.pendingKey { try DeviceKeys.generate(secureEnclave: env.useSecureEnclave) }
        } catch {
            self.errorText = DeferredText(L.cloud.keyGenerationFailed)
            return
        }
        do {
            let login = try await finish(key)
            let session = CloudSession(account: login.account, device: login.device, name: Self.deviceName, who: who, key: key.stored)
            try store.saveSession(session)
            self.session = session
            self.key = key
            flow = nil
            code = ""
            error = nil
            notice = nil
            // The address this sign-in proved signs in to another account: ask.
            mergeOffer = login.merge
            suggestEmail = login.suggestEmail
            stage = .hosts
            await refreshHosts(autoPick: true)
        } catch let e as CloudError where e.code == "key-revoked" {
            store.dropPendingKey()
            self.errorText = DeferredText(L.cloud.keyReplaced)
        } catch is CancellationError {
            // Cancelled (the approval's 取消): nothing to say.
        } catch is KeychainError {
            self.errorText = DeferredText(L.cloud.sessionSaveFailed)
        } catch {
            self.errorText = DeferredText(CloudError.describe(error))
        }
    }

    // MARK: Macs

    private var signer: CloudSigner? {
        guard let session, let key else { return nil }
        return CloudSigner(device: session.device, key: key, now: env.now)
    }

    /// `GET /v1/hosts`. With `autoPick` it connects on its own (: the phone uses one Mac, whichever is on,
    /// there is no list to choose from): see `pick`. Without, it only says why nothing is connected.
    func refreshHosts(autoPick: Bool = false) async {
        guard let signer else { return }
        busy = .hosts
        defer { if busy == .hosts { busy = nil } }
        do {
            hosts = try await client.hosts(signer)
            if autoPick, stage == .hosts {
                if let host = Self.pick(hosts, saved: store.loadHosts(), skip: skipped) {
                    hostsError = nil
                    choose(host)
                } else if !hosts.isEmpty, hostsError == nil {
                    hostsErrorText = hosts.contains(where: \.online) ? nil : DeferredText(L.cloud.macsOffline)
                }
            }
        } catch {
            if await signedOutBy(error) { return }
            hostsErrorText = DeferredText(CloudError.describe(error))
        }
    }

    /// 「重新连接」: tries every Mac again, the ones left this session too (the Mac may have allowed it since).
    func reconnect() async {
        if case .ready = stage { onReconnect(); return }
        skipped = []
        hostsError = nil
        await refreshHosts(autoPick: true)
    }

    /// The Mac to use: the one used last, else one already checked, else any; only ones that are on, not left this
    /// session (it said no, its key changed) and whose key is the pinned one.
    static func pick(_ hosts: [HostInfo], saved: CloudHosts, skip: Set<String>) -> HostInfo? {
        let usable = hosts.filter { host in
            host.online && !skip.contains(host.id) && saved.pins[host.id].map { $0.hostKey == host.hostKey } != false
        }
        return usable.first { $0.id == saved.selected } ?? usable.first { saved.pins[$0.id] != nil } ?? usable.first
    }

    /// Connects to a Mac of the account. The first time its host key (as the account lists it) is pinned; after,
    /// a Mac listed with another key is not connected (someone in the middle, or the Mac was set up again).
    func choose(_ host: HostInfo) {
        var saved = store.loadHosts()
        if let pin = saved.pins[host.id], pin.hostKey != host.hostKey {
            skipped.insert(host.id)
            hostsErrorText = DeferredText(L.cloud.namedHostKeyChanged(host.name))
            return
        }
        if saved.pins[host.id] == nil {
            saved.pins[host.id] = HostPin(hostKey: host.hostKey, name: host.name, pinnedAt: env.now())
        }
        saved.selected = host.id
        do { try store.saveHosts(saved) } catch {
            hostsErrorText = DeferredText(L.cloud.hostSaveFailed)
            return
        }
        connect(host)
    }

    // MARK: Chat

    private func connect(_ host: HostInfo) {
        guard let session, let key else { return }
        if case let .ready(link) = stage, link.host == host.id { onReconnect(); return }
        dropTransport()
        let link = CloudLink(account: session.account, device: session.device, host: host.id, hostName: host.name, hostKey: host.hostKey)
        let transport = makeTransport(host: host.id, hostKey: host.hostKey)
        RelayURLProtocol.register(transport, for: link.baseURL)
        let sessions = relaySessions ?? {
            func make(_ idle: TimeInterval) -> URLSession {
                let config = APIClient.configuration(idleTimeout: idle)
                config.protocolClasses = [RelayURLProtocol.self]
                return URLSession(configuration: config)
            }
            return (make(30), make(70))
        }()
        relaySessions = sessions
        let client = APIClient(baseURL: link.baseURL, signer: RequestSigner(key: key, now: env.now), deviceId: session.device,
                               session: sessions.session, streamSession: sessions.stream)
        hostClient = client
        stage = .ready(link)
        onReady(link, client)
    }


    func scenePhaseChanged(active: Bool, stale: Bool) {
        if stale { transport?.markStale() }
        // Not connected: a Mac may have come on meanwhile.
        if active, stage == .hosts, busy == nil, session != nil { Task { await refreshHosts(autoPick: true) } }
    }

    private func makeTransport(host: String, hostKey: Data) -> RelayTransport {
        let dialer = V2Dialer(order: order, device: session?.device ?? "", key: key!, host: host, hostKey: hostKey,
                              firstWait: env.firstWait, patientWait: env.patientWait)
        let generation = UUID()
        transportGeneration = generation
        let made = RelayTransport(dialer: dialer, makeSocket: env.relaySocket) { [weak self] error in
            Task { @MainActor in
                guard let self, self.transportGeneration == generation else { return }
                self.handle(error == .revoked ? .revoked : .hostKeyChanged(host))
            }
        }
        transport = made
        return made
    }

    private func dropTransport() {
        hostClient?.versionGate?.retire()
        hostClient = nil
        guard let old = transport else { return }
        transport = nil
        transportGeneration = nil
        if case let .ready(link) = stage { RelayURLProtocol.unregister(link.baseURL) }
        Task { await old.shutDown() }
    }

    // MARK: Out

    enum Event: Equatable {
        /// The relay or the cloud says this device is out of the account.
        case revoked
        /// The relay lists another key for this Mac than the one pinned or being checked.
        case hostKeyChanged(String)
        /// heya refused this phone (403 revoked): out of the account, or the Mac said no.
        case heyaRefused(String)
    }

    /// The one way out of the chat and the checking.
    func handle(_ event: Event) {
        switch event {
        case .revoked:
            signOutHere(notice: DeferredText(L.cloud.phoneRemoved))
        case let .hostKeyChanged(host):
            leaveHost(host, forget: false, why: L.cloud.hostKeyChanged)
        case let .heyaRefused(host):
            Task { await macRefused(host) }
        }
    }

    /// heya turned the phone away: ask the cloud whether the phone is still in the account. Out: sign out here.
    /// In: that Mac said no (or removed it); forget its pin and go back to the list. No answer: leave the Mac but keep
    /// its pin, nothing is known. An answer that comes after the phone moved on (another Mac, signed out) is dropped.
    private func macRefused(_ host: String) async {
        let asked = transport
        var known = signer == nil
        if let signer {
            do {
                _ = try await client.account(signer)
                known = true
            } catch {
                if await signedOutBy(error) { return }
            }
        }
        guard session != nil, transport === asked else { return }
        if known {
            leaveHost(host, forget: true, why: L.cloud.macRefused)
        } else {
            leaveHost(host, forget: false, why: L.cloud.macRefusedUnknown)
        }
    }

    private func leaveHost(_ host: String, forget: Bool, why: @autoclosure @escaping () -> String) {
        skipped.insert(host)
        onLeaveChat()
        dropTransport()
        if forget {
            // What this phone kept of that Mac's tasks goes with it.
            onForgetMac()
            var saved = store.loadHosts()
            saved.pins[host] = nil
            if saved.selected == host { saved.selected = nil }
            try? store.saveHosts(saved)
        }
        hostsErrorText = DeferredText(why())
        stage = .hosts
    }

    /// A refusal that means this device is out of the account signs out here and returns true.
    private func signedOutBy(_ error: Error) async -> Bool {
        guard let e = error as? CloudError, e.code == "revoked" || e.code == "key-revoked" else { return false }
        handle(.revoked)
        return true
    }

    /// Burns the key here: the session, the pins, the chat. Back to the sign-in page.
    private func signOutHere(notice: DeferredText?) {
        store.clear()
        skipped = []
        session = nil
        key = nil
        // Signed out before the chat hears it, so it forgets what was left to send.
        onLeaveChat()
        dropTransport()
        hosts = []
        devices = []
        account = nil
        linkFlow = nil
        mergeOffer = nil
        suggestEmail = nil
        hostsError = nil
        flow = nil
        self.noticeText = notice
        stage = .login
    }

    // MARK: Account page

    func loadDevices() async throws {
        guard let signer else { return }
        do {
            devices = try await client.devices(signer)
        } catch {
            if await signedOutBy(error) { return }
            throw error
        }
    }

    /// The code a new device shows, as typed (spaces, lower case): `ABCD-EFGH`.
    static func normalizedCode(_ typed: String) -> String {
        typed.uppercased().filter { !$0.isWhitespace }
    }

    /// Approving a new device from this phone (; on the Mac it is 设置 → Heya 账号 → 批准新设备):
    /// which device shows the code. Nothing is let in yet.
    func showApproval(_ typed: String) async throws -> DeviceApproval {
        guard let signer else { throw CloudError(status: 401, code: "unauthorized") }
        let code = Self.normalizedCode(typed)
        guard !code.isEmpty else { throw CloudError(status: 400, code: "invalid") }
        do {
            let (asking, node) = try await client.showDeviceCode(signer, userCode: code)
            return DeviceApproval(asking: asking, node: node, code: code)
        } catch {
            if await signedOutBy(error) { throw CancellationError() }
            throw error
        }
    }

    /// Lets the device shown in, on the node that has its code; the account's device list is read again.
    func approve(_ approval: DeviceApproval) async throws {
        guard let signer else { throw CloudError(status: 401, code: "unauthorized") }
        do {
            try await client.approveDeviceCode(signer, approval)
        } catch {
            if await signedOutBy(error) { throw CancellationError() }
            throw error
        }
        try? await loadDevices()
    }

    // MARK: Ways to sign in

    func loadAccount() async throws {
        guard let signer else { return }
        do {
            let read = try await client.account(signer)
            account = read
            if var s = session, read.account != s.account, s.device == signer.device {
                // Merged with another account: this is the account it is now.
                s.account = read.account
                try? store.saveSession(s)
                session = s
            }
        } catch {
            if await signedOutBy(error) { return }
            throw error
        }
    }

    /// Mails a code to `email` to add it to the account.
    func linkEmail(_ email: String) async throws {
        guard let signer else { return }
        let to = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard to.contains("@"), to.count <= 254, !to.contains(" ") else { throw CloudError(status: 400, code: "invalid") }
        linkFlow = try await client.linkCodeStart(signer, email: to)
    }

    /// Adds the address with the code mailed to it; returns whether it was added (else a merge is offered).
    @discardableResult
    func finishLinkEmail(code: String) async throws -> Bool {
        guard let signer, let flow = linkFlow else { return false }
        let result = try await client.linkCodeFinish(signer, flow, code: code)
        linkFlow = nil
        return await linked(result)
    }

    func cancelLink() { linkFlow = nil }

    /// GitHub or Google: the browser page, then the result it brings back.
    @discardableResult
    func linkOAuth(_ kind: String, open: (URL) async throws -> URL) async throws -> Bool {
        guard let signer else { return false }
        let node = order.node("intl") ?? order.current()[0]
        let flow = try await client.linkOAuthStart(signer, kind: kind, on: node)
        guard let url = flow.url else { throw CloudFailure.unreadable }
        let result = try OAuthLink.result(try await open(url))
        return await linked(try await client.linkOAuthFinish(signer, flow, result: result))
    }

    private func linked(_ result: LinkResult) async -> Bool {
        suggestEmail = result.suggestEmail
        if let offer = result.merge { mergeOffer = offer }
        if result.linked { try? await loadAccount() }
        return result.linked
    }

    /// Adds GitHub's address: mails it a code, as 添加邮箱 does.
    func addSuggestedEmail() async throws {
        guard let email = suggestEmail else { return }
        suggestEmail = nil
        try await linkEmail(email)
    }

    /// Yes makes the two accounts one, and the account's devices are read again; no leaves both as they were. For an
    /// offer with `codeTo`, the first yes mails the code (returns false, `mergeSentTo` set); the next brings `code`, or
    /// none to mail it again. Returns whether the two are one now.
    @discardableResult
    func answerMerge(_ yes: Bool, code: String? = nil) async throws -> Bool {
        guard let offer = mergeOffer else { return false }
        guard yes, let signer else {
            mergeOffer = nil
            return false
        }
        mergeBusy = true
        defer { mergeBusy = false }
        do {
            let answer = try await client.merge(signer, offer, code: offer.codeTo != nil && mergeSentTo != nil ? code : nil)
            guard case let .merged(merged) = answer else {
                if case let .codeSent(to) = answer { mergeSentTo = to }
                return false
            }
            mergeOffer = nil
            if var s = session, s.device == signer.device {
                s.account = merged
                try? store.saveSession(s)
                session = s
            }
        } catch {
            if let e = error as? CloudError, e.code == "flow-gone" { mergeOffer = nil }
            throw error
        }
        try? await loadAccount()
        try? await loadDevices()
        // The other account's Macs are this one's now.
        if stage == .hosts { await refreshHosts(autoPick: true) }
        return true
    }

    /// Mails the offer's code again.
    func resendMergeCode() async throws {
        guard mergeOffer?.codeTo != nil, mergeSentTo != nil else { return }
        try await answerMerge(true, code: nil)
    }

    func rename(_ id: String, to name: String) async throws {
        guard let signer, let valid = AppModel.validDeviceName(name) else { throw CloudError(status: 400, code: "invalid") }
        do {
            try await client.rename(signer, id: id, name: valid)
        } catch {
            if await signedOutBy(error) { return }
            throw error
        }
        if id == session?.device, var s = session {
            s.name = valid
            try? store.saveSession(s)
            session = s
        }
        try await loadDevices()
    }

    /// Removes a device from the account; it is cut off at once. This phone: signing out.
    func remove(_ id: String) async throws {
        guard let signer else { return }
        if id == session?.device {
            await signOut()
            return
        }
        do {
            try await client.revoke(signer, id: id)
        } catch {
            if await signedOutBy(error) { return }
            throw error
        }
        try await loadDevices()
    }

    /// Removes this phone from the account and burns its key here, even when no node answers (the account page says
    /// so): signing in again is a new device, allowed on the Mac once more.
    func signOut() async {
        guard let signer else { return }
        busy = .leaving
        defer { busy = nil }
        try? await client.revoke(signer, id: signer.device)
        signOutHere(notice: nil)
    }

    static func mask(_ email: String) -> String {
        let parts = email.split(separator: "@", maxSplits: 1)
        guard parts.count == 2, let first = parts[0].first else { return email }
        return "\(first)***@\(parts[1])"
    }

    #if DEBUG
    /// Design demo only (`-HeyaDesignDemo cloud-…`): a page as it looks, without the network behind it.
    func showDemo(_ stage: Stage, methods: LoginMethods? = nil, flow: LoginFlow? = nil, hosts: [HostInfo] = [], hostsError: String? = nil,
                  deviceCode: DeviceCodeFlow? = nil, notice: String? = nil) {
        self.stage = stage
        self.deviceCode = deviceCode
        self.notice = notice
        self.methods = methods
        self.flow = flow
        self.hosts = hosts
        self.hostsError = hostsError
    }
    #endif
}
