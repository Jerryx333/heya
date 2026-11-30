import CryptoKit
import Foundation
import Observation

/// What the app is wired to: real sessions, keychain and files in the app; stubs in tests.
struct AppEnvironment {
    /// Where the old pairing (before) kept its keys: only read to say so once, then cleared.
    var secrets: SecretStore = KeychainStore()
    var outbox: OutboxStore = FileOutboxStore(url: FileOutboxStore.defaultURL)
    /// The words left in the boxes.
    var drafts: DraftStore = FileDraftStore(url: FileDraftStore.defaultURL)
    /// The queued messages' pictures.
    var outboxFiles = OutboxFiles(directory: OutboxFiles.defaultDirectory)
    /// What was last read of each task.
    var taskRecords = TaskRecords(directory: TaskRecords.defaultDirectory)
    /// Downloaded and uploaded pictures.
    var attachmentDirectory: URL = AttachmentCache.defaultDirectory
    var now: () -> Date = Date.init
    var sleep: (TimeInterval) async throws -> Void = { seconds in
        try await Task.sleep(nanoseconds: UInt64(max(0, seconds) * 1_000_000_000))
    }
    /// Away this long, the relay session is presumed dead and the next request starts a new one.
    var relayStaleAfter: TimeInterval = 15
    /// Asks heya which computers tell where the phone is (NetworkHint) and sends the circle crossings not sent yet
    /// (FenceOutbox),; tests set it to do nothing.
    var learnPlaces: (APIClient) -> Void = { NetworkHint.learn(from: $0); FenceOutbox.flush(using: $0) }
    /// The Heya account path.
    var cloud = CloudEnvironment()
}

/// Which page the app shows. Heya is used signed in to the Heya account; the
/// old pairing (a code from the Mac terminal) was taken out: a phone paired that way signs in once.
@MainActor
@Observable
final class AppModel {
    enum Phase: Equatable {
        /// The Heya account path: signing in, finding the Mac (`CloudModel.stage`).
        case cloud
        /// The chat with a Mac of the account, over the v2 relay.
        case cloudChat(CloudLink)
    }

    private(set) var phase: Phase = .cloud
    private(set) var chat: ChatModel?

    let cloud: CloudModel

    @ObservationIgnored private let env: AppEnvironment
    @ObservationIgnored private var inForeground = true
    /// Set by `start()`. Until then the model talks to nobody.
    @ObservationIgnored private var started = false
    @ObservationIgnored private var backgroundedAt: Date?
    @ObservationIgnored private var pendingNotificationURL: URL?

    /// Reads nothing but the keychain, so the first page is the right one. Nothing is started, cleared or sent before
    /// `start()`: SwiftUI may build models it then throws away, and each one that started a chat would open an
    /// event stream of its own and send the queued messages again.
    init(environment: AppEnvironment = AppEnvironment()) {
        env = environment
        cloud = CloudModel(env: environment.cloud)
        cloud.onReady = { [weak self] link, client in self?.startCloudChat(link, client: client) }
        cloud.onReconnect = { [weak self] in self?.chat?.reconnect() }
        cloud.onLeaveChat = { [weak self] in self?.leaveCloudChat() }
        cloud.onForgetMac = { [env] in env.taskRecords.forgetAll() }
    }

    /// Signs in, or connects to the Mac. Only the first call counts.
    func start() {
        guard !started else { return }
        started = true
        cloud.start()
    }

    static let maxDeviceNameLength = 40

    /// Checks a device name against the contract's 1–40 characters (counted in UTF-16 units, never fewer than the
    /// server's count). Returns the trimmed name or nil.
    static func validDeviceName(_ raw: String) -> String? {
        let name = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name.utf16.count <= maxDeviceNameLength else { return nil }
        return name
    }

    /// A `heya://` link (a Bark reminder, a widget row): shown in the chat once connected; before, it waits there.
    func open(_ url: URL) {
        let task = WidgetLink.task(url), page = DeepLink.page(url), card = DeepLink.parse(url)
        guard task != nil || page != nil || card != nil else { return }
        start()
        guard case .cloudChat = phase, let chat else {
            pendingNotificationURL = url
            return
        }
        if let task { chat.openTask(task) }
        else if let page { chat.openNotificationPage(page) }
        else if let card { chat.open(card) }
    }

    func scenePhaseChanged(active: Bool) {
        inForeground = active
        if active {
            // iOS may have dropped the relay's WebSocket while the app was suspended without telling it.
            let stale = backgroundedAt.map { env.now().timeIntervalSince($0) >= env.relayStaleAfter } ?? false
            RelayTrace.log("foreground away=\(backgroundedAt.map { Int(env.now().timeIntervalSince($0)) }.map(String.init) ?? "-")s stale=\(stale)")
            cloud.scenePhaseChanged(active: true, stale: stale)
            backgroundedAt = nil
            chat?.foreground()
            if let chat { env.learnPlaces(chat.client) }
        } else {
            backgroundedAt = env.now()
            RelayTrace.log("background")
            cloud.scenePhaseChanged(active: false, stale: false)
            chat?.background()
        }
    }

    /// Nothing of the conversation stays: the unsent queue, its pictures, the pictures seen, the words in the boxes
    /// and the tasks' records kept.
    private func forgetConversation() {
        env.outbox.save([])
        env.taskRecords.forgetAll()
        env.outboxFiles.removeAll()
        env.drafts.save(SavedDrafts())
        try? FileManager.default.removeItem(at: env.attachmentDirectory)
    }

    private func startCloudChat(_ link: CloudLink, client: APIClient) {
        chat?.stop()
        forgetIfOtherHost(link)
        env.learnPlaces(client)
        let model = ChatModel(client: client, queue: SendQueue(store: env.outbox, files: env.outboxFiles), sleep: env.sleep,
                              now: env.now, attachmentDirectory: env.attachmentDirectory, drafts: env.drafts,
                              taskRecords: env.taskRecords)
        // Revoked or pending again: the cloud model sorts out whether the account or the Mac turned it away.
        model.onFatal = { [weak self, weak model] _ in
            guard let self, let model, self.chat === model else { return }
            self.cloud.handle(.heyaRefused(link.host))
        }
        model.macName = link.hostName
        chat = model
        phase = .cloudChat(link)
        model.start()
        if let url = pendingNotificationURL {
            pendingNotificationURL = nil
            open(url)
        }
        if !inForeground { model.background() }
    }

    static let lastCloudHostKey = "cloud.lastHost"

    /// The queue, drafts and pictures belong to one Mac: kept for the Mac used last, dropped for another.
    private func forgetIfOtherHost(_ link: CloudLink) {
        if UserDefaults.standard.string(forKey: Self.lastCloudHostKey) != link.host {
            forgetConversation()
            UserDefaults.standard.set(link.host, forKey: Self.lastCloudHostKey)
        }
    }

    private func leaveCloudChat() {
        chat?.stop()
        chat = nil
        if case .cloudChat = phase { phase = .cloud }
        if !cloud.isSignedIn {
            forgetConversation()
            UserDefaults.standard.removeObject(forKey: Self.lastCloudHostKey)
        }
    }
}
