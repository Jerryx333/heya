import Foundation
import Observation

/// A message the owner wrote in the App that has no event yet.
struct OutgoingMessage: Codable, Equatable, Identifiable {
    /// Lower-case UUID v4; the same one on every retry, so the server keeps only the first.
    let clientId: String
    let text: String
    let createdAt: Date
    /// Set when the server refused the message for good (400, 413, …). It stays on screen until deleted.
    private var storedFailure: String?
    var failure: String? {
        get { storedFailure.map(Self.failureText) }
        set { storedFailure = newValue }
    }
    enum CodingKeys: String, CodingKey {
        case clientId, text, createdAt, quote, quoted, command, images, reuploads
        case storedFailure = "failure"
    }
    init(clientId: String, text: String, createdAt: Date, failure: String? = nil, quote: MessageQuote? = nil,
         quoted: String? = nil, command: Bool? = nil, images: [OutgoingImage]? = nil, reuploads: Int? = nil) {
        self.clientId = clientId; self.text = text; self.createdAt = createdAt; storedFailure = failure
        self.quote = quote; self.quoted = quoted; self.command = command; self.images = images; self.reuploads = reuploads
    }
    static func failureText(_ code: String) -> String {
        switch code {
        case "l10n:invalidContent": return L.chat.invalidContent
        case "l10n:contentTooLong": return L.chat.contentTooLong
        case "l10n:invalidImage": return L.chat.invalidImage
        case "l10n:imageTooLarge": return L.chat.imageTooLarge
        case "l10n:imageMissing": return L.chat.imageMissing
        case "l10n:imageUploadFailed": return L.chat.imageUploadFailed
        default: return code
        }
    }
    /// A late answer: the card it answers (sent along), and the question part of `text` (for display).
    var quote: MessageQuote?
    var quoted: String?
    /// A command such as `/stop`: shown as a muted line, not a bubble. Optional so older outboxes still load.
    var command: Bool?
    /// Pictures going with it, in order; each is uploaded once and keeps its ID for every retry.
    var images: [OutgoingImage]?
    /// How many times the server turned the uploaded pictures down (409 `attachment`) and they went up again.
    var reuploads: Int?

    var id: String { clientId }
    var isCommand: Bool { command == true }
    var pictures: [OutgoingImage] { images ?? [] }
}

/// A picture of a queued message: a JPEG file in the outbox folder until it is uploaded and the message has gone.
struct OutgoingImage: Codable, Equatable, Identifiable {
    /// The file's name in `OutboxFiles`.
    let file: String
    let mime: String
    let size: Int
    let width: Int
    let height: Int
    /// The server's attachment ID once uploaded.
    var uploadedId: String?

    var id: String { file }
}

/// Where queued messages keep their pictures: `Application Support/heya/outbox-images/`, protected until first
/// unlock, each file removed once its message has gone.
struct OutboxFiles {
    let directory: URL

    static var defaultDirectory: URL {
        FileOutboxStore.defaultURL.deletingLastPathComponent().appendingPathComponent("outbox-images", isDirectory: true)
    }

    /// Stores the bytes under a new name and returns it.
    func write(_ data: Data) throws -> String {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let name = UUID().uuidString.lowercased() + ".jpg"
        try data.write(to: directory.appendingPathComponent(name), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        return name
    }

    /// Only names this type made: no paths.
    func url(_ name: String) -> URL? {
        guard !name.isEmpty, !name.contains("/"), !name.hasPrefix(".") else { return nil }
        return directory.appendingPathComponent(name)
    }

    func read(_ name: String) -> Data? {
        url(name).flatMap { try? Data(contentsOf: $0) }
    }

    func remove(_ name: String) {
        if let url = url(name) { try? FileManager.default.removeItem(at: url) }
    }

    func removeAll() {
        try? FileManager.default.removeItem(at: directory)
    }

    /// Files no queued message refers to (left by a crash between writing a picture and saving the queue).
    func removeAll(except keep: Set<String>) {
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: directory.path) else { return }
        for name in names where !keep.contains(name) { remove(name) }
    }
}

/// Accepted with 200 but its `in` event has not arrived yet; shown right after the event that was newest then.
struct DeliveredMessage: Equatable {
    let message: OutgoingMessage
    let afterEventId: Int64?
}

/// Where the queue survives app restarts.
protocol OutboxStore {
    func load() -> [OutgoingMessage]
    func save(_ items: [OutgoingMessage])
}

/// A JSON file, by default `Application Support/heya/outbox.json`, protected until first unlock.
struct FileOutboxStore: OutboxStore {
    let url: URL

    static var defaultURL: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("heya", isDirectory: true).appendingPathComponent("outbox.json")
    }

    func load() -> [OutgoingMessage] {
        guard let data = try? Data(contentsOf: url) else { return [] }
        return (try? JSONDecoder().decode([OutgoingMessage].self, from: data)) ?? []
    }

    func save(_ items: [OutgoingMessage]) {
        do {
            if items.isEmpty {
                try? FileManager.default.removeItem(at: url)
                return
            }
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            let data = try JSONEncoder().encode(items)
            try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } catch {
            // Nothing sensible to do: the queue still lives in memory for this run.
        }
    }
}

final class MemoryOutboxStore: OutboxStore {
    var items: [OutgoingMessage]
    init(_ items: [OutgoingMessage] = []) { self.items = items }
    func load() -> [OutgoingMessage] { items }
    func save(_ items: [OutgoingMessage]) { self.items = items }
}

/// What one `POST /api/messages` attempt came to.
enum SendResult: Equatable {
    case accepted
    /// 503, offline, timeouts…: try the same message again later, keeping the order.
    case retry(after: TimeInterval?)
    /// 400, 413…: will never go through; mark it failed and move on to the next one.
    case rejected(reason: String)
    /// Revoked or no longer confirmed: stop sending and let the app deal with it.
    case stop(APIError)

    static func classify(_ error: Error) -> SendResult {
        guard let api = error as? APIError else { return .retry(after: nil) }
        if api.isRevoked || api.isPending { return .stop(api) }
        if api.isTransient { return .retry(after: api.retryAfter) }
        switch api.status {
        case 400?: return .rejected(reason: "l10n:invalidContent")
        case 413?: return .rejected(reason: "l10n:contentTooLong")
        default: return .rejected(reason: api.userMessage)
        }
    }
}

extension SendResult {
    /// An upload that failed: wrong or oversized pictures will never go; the rest as for messages.
    static func classifyUpload(_ error: Error) -> SendResult {
        if let api = error as? APIError, !api.isTransient, !api.isRevoked, !api.isPending {
            switch api.status {
            case 400?, 415?: return .rejected(reason: "l10n:invalidImage")
            case 413?: return .rejected(reason: "l10n:imageTooLarge")
            default: break
            }
        }
        return classify(error)
    }
}

/// A picture picked for the next message.
struct DraftImage: Identifiable, Equatable {
    enum State: Equatable {
        /// Being converted.
        case preparing
        case ready(PreparedImage)
        /// Could not be converted: shown with the reason, never sent.
        case failed(String)
    }

    let id: UUID
    private var rawState: State
    var state: State {
        get {
            if case let .failed(reason) = rawState {
                if reason == "l10n:imageUnsupported" { return .failed(L.chat.imageUnsupported) }
                if reason == "l10n:imageUnreadable" { return .failed(L.share.imageUnreadable) }
                if reason == "l10n:imageTooLarge" { return .failed(L.share.imageTooLarge) }
                if reason == "l10n:imageReadFailed" { return .failed(L.chat.imageReadFailed) }
            }
            return rawState
        }
        set { rawState = newValue }
    }
    init(id: UUID, state: State) { self.id = id; rawState = state }
}

enum DrainOutcome: Equatable {
    /// Nothing left that can be sent now.
    case idle
    /// The head of the queue must wait this long.
    case retry(after: TimeInterval)
    case stopped(APIError)
    /// Another drain is already running; it will pick up anything new.
    case busy
}

/// The owner's outgoing messages, persisted until the server accepts them, sent strictly in order.
@MainActor
@Observable
final class SendQueue {
    /// Queued and failed messages, in the order they were written. Persisted.
    private(set) var items: [OutgoingMessage]
    /// Accepted messages still waiting for their `in` event. Memory only: after a restart history has them.
    private(set) var delivered: [DeliveredMessage] = []
    private(set) var isDraining = false
    /// Consecutive retryable failures of the head message, for the back-off.
    private(set) var failures = 0

    @ObservationIgnored private let store: OutboxStore
    /// The queued messages' pictures.
    @ObservationIgnored let files: OutboxFiles
    @ObservationIgnored private var inFlight: String?
    @ObservationIgnored private var inFlightEchoed = false

    init(store: OutboxStore, files: OutboxFiles = OutboxFiles(directory: OutboxFiles.defaultDirectory)) {
        self.store = store
        self.files = files
        items = store.load()
        files.removeAll(except: Set(items.flatMap { $0.pictures.map(\.file) }))
    }


    @discardableResult
    func enqueue(_ text: String, now: Date = Date(), clientId: String = UUID().uuidString.lowercased(),
                 quote: MessageQuote? = nil, quoted: String? = nil, command: Bool = false) -> OutgoingMessage {
        let message = OutgoingMessage(clientId: clientId, text: text, createdAt: now, failure: nil, quote: quote, quoted: quoted,
                                      command: command ? true : nil)
        items.append(message)
        store.save(items)
        return message
    }

    /// Queues a message with pictures; they are written to the outbox folder first, so they survive a restart.
    @discardableResult
    func enqueue(_ text: String, images: [PreparedImage], now: Date = Date(),
                 clientId: String = UUID().uuidString.lowercased()) throws -> OutgoingMessage {
        var stored: [OutgoingImage] = []
        do {
            for image in images {
                stored.append(OutgoingImage(file: try files.write(image.data), mime: image.mime, size: image.data.count,
                                            width: image.width, height: image.height))
            }
        } catch {
            for image in stored { files.remove(image.file) }
            throw error
        }
        let message = OutgoingMessage(clientId: clientId, text: text, createdAt: now, failure: nil,
                                      images: stored.isEmpty ? nil : stored)
        items.append(message)
        store.save(items)
        return message
    }

    /// The server gave picture `index` of this message an ID: kept, so a retry (or a restart) does not upload it again.
    func setUploaded(clientId: String, index: Int, id: String) {
        guard let at = items.firstIndex(where: { $0.clientId == clientId }), var images = items[at].images,
              images.indices.contains(index) else { return }
        images[index].uploadedId = id
        items[at].images = images
        store.save(items)
    }

    /// The server would not take this message's uploaded pictures (409 `attachment`, e.g. a day went by and they were
    /// cleaned up): forget their IDs so they go up again. Only once per message; false when that was already done.
    func resetUploads(clientId: String) -> Bool {
        guard let at = items.firstIndex(where: { $0.clientId == clientId }), (items[at].reuploads ?? 0) < 1 else { return false }
        items[at].reuploads = (items[at].reuploads ?? 0) + 1
        items[at].images = items[at].images?.map { image in
            var copy = image
            copy.uploadedId = nil
            return copy
        }
        store.save(items)
        return true
    }

    /// Deletes a message from the queue (the UI offers it for failed ones).
    func remove(clientId: String) {
        let gone = items.filter { $0.clientId == clientId }
        guard !gone.isEmpty else { return }
        items.removeAll { $0.clientId == clientId }
        store.save(items)
        dropFiles(of: gone)
    }

    /// Events arrived (live or from history): an `in` event carrying one of our `clientId`s replaces the local
    /// bubble, and a message still queued for it is known to be accepted, so it need not be sent again.
    func acknowledge(_ events: [ChatEvent]) {
        let ids = Set(events.compactMap { $0.kind == .incoming ? $0.clientId : nil })
        guard !ids.isEmpty else { return }
        if let inFlight, ids.contains(inFlight) { inFlightEchoed = true }
        delivered.removeAll { ids.contains($0.message.clientId) }
        let gone = items.filter { ids.contains($0.clientId) && $0.failure == nil }
        guard !gone.isEmpty else { return }
        items.removeAll { ids.contains($0.clientId) && $0.failure == nil }
        store.save(items)
        dropFiles(of: gone)
    }

    /// The server has the message: its pictures are on the server (and in the attachment cache).
    private func dropFiles(of messages: [OutgoingMessage]) {
        for message in messages {
            for image in message.pictures { files.remove(image.file) }
        }
    }

    /// Sends queued messages one at a time, oldest first, until the queue is empty or the head has to wait.
    /// A failed message does not block the ones after it; a retryable one does, so order is kept.
    /// `anchor` gives the newest event ID at the moment a message is accepted.
    func drain(send: (OutgoingMessage) async -> SendResult, anchor: () -> Int64?) async -> DrainOutcome {
        guard !isDraining else { return .busy }
        isDraining = true
        defer {
            isDraining = false
            inFlight = nil
        }
        while let next = items.first(where: { $0.failure == nil }) {
            inFlight = next.clientId
            inFlightEchoed = false
            var result = await send(next)
            // Its event arrived while we waited, so the server has it whatever became of the response.
            if inFlightEchoed, case .retry = result { result = .accepted }
            switch result {
            case .accepted:
                failures = 0
                // As it is now: the pictures got their IDs while it was being sent.
                let sent = items.first { $0.clientId == next.clientId } ?? next
                let before = items.count
                items.removeAll { $0.clientId == next.clientId }
                if items.count != before {
                    store.save(items)
                    dropFiles(of: [sent])
                }
                if !inFlightEchoed, !delivered.contains(where: { $0.message.clientId == next.clientId }) {
                    delivered.append(DeliveredMessage(message: sent, afterEventId: anchor()))
                }
            case let .retry(after):
                failures += 1
                return .retry(after: max(after ?? 0, Backoff.delay(attempt: failures - 1)))
            case let .rejected(reason):
                failures = 0
                if let index = items.firstIndex(where: { $0.clientId == next.clientId }) {
                    items[index].failure = reason
                    store.save(items)
                }
            case let .stop(error):
                return .stopped(error)
            }
        }
        return .idle
    }

    /// Forgets everything (unpairing).
    func clear() {
        items = []
        delivered = []
        failures = 0
        store.save([])
        files.removeAll()
    }
}

/// 1, 2, 4, 8, 16 seconds, then 30 seconds at most.
enum Backoff {
    static func delay(attempt: Int) -> TimeInterval {
        guard attempt >= 0 else { return 1 }
        return attempt >= 5 ? 30 : min(30, pow(2, Double(attempt)))
    }
}
