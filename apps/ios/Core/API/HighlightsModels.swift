import Foundation

/// `GET /api/highlights` (docs/app-api.md「要事页」): what needs the owner, today's digests and the routine
/// jobs' records, in place of the main chat. Malformed entries are dropped one by one, unknown fields ignored.
struct Highlights: Equatable, Decodable {
    struct Pending: Equatable, Decodable {
        /// The same alerts as the `alerts` frame (Claude's login, quota, token): standing while they last.
        var live: [LiveAlert] = []
        /// Alert messages of the last 24 hours not dealt with yet, newest first.
        var alerts: [HighlightEntry] = []
        /// Approvals and questions no task owns, as `GET /api/pending` lists them.
        var cards: [PendingItem] = []

        init(live: [LiveAlert] = [], alerts: [HighlightEntry] = [], cards: [PendingItem] = []) {
            self.live = live
            self.alerts = alerts
            self.cards = cards
        }

        enum CodingKeys: String, CodingKey { case live, alerts, cards }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            live = (c.lenient([Lossy<LiveAlert>].self, .live) ?? []).compactMap(\.value)
            alerts = (c.lenient([Lossy<HighlightEntry>].self, .alerts) ?? []).compactMap(\.value)
            cards = (c.lenient([Lossy<PendingItem>].self, .cards) ?? []).compactMap(\.value).filter { $0.task == nil }
        }
    }

    var pending = Pending()
    /// Today's digests, in the order they came.
    var digests: [HighlightEntry] = []
    /// The last 7 days' records, newest first.
    var records: [HighlightEntry] = []

    init(pending: Pending = Pending(), digests: [HighlightEntry] = [], records: [HighlightEntry] = []) {
        self.pending = pending
        self.digests = digests
        self.records = records
    }

    enum CodingKeys: String, CodingKey { case pending, digests, records }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        pending = c.lenient(Pending.self, .pending) ?? Pending()
        digests = (c.lenient([Lossy<HighlightEntry>].self, .digests) ?? []).compactMap(\.value)
        records = (c.lenient([Lossy<HighlightEntry>].self, .records) ?? []).compactMap(\.value)
    }
}

/// One alert, digest or record: its message's first line and the whole of it, both redacted by the server.
/// A scheduled job that ran in a task  has no message: it comes with the task and its report (`ref`) instead,
/// and `eventId` is 0.
struct HighlightEntry: Equatable, Identifiable, Decodable {
    let eventId: Int64
    let createdAt: Int64?
    /// Digests and records: the scheduled job's name; nil when the server has none.
    let title: String?
    let line: String
    let text: String
    /// The task the scheduled job ran in, and its report there.
    let task: Int?
    let ref: String?
    let actions: [String]

    var id: String { ref ?? "event-\(eventId)" }
    var date: Date? { createdAt.map { Date(timeIntervalSince1970: Double($0) / 1000) } }

    init(eventId: Int64, createdAt: Int64? = nil, title: String? = nil, line: String, text: String, task: Int? = nil, ref: String? = nil) {
        self.eventId = eventId
        self.createdAt = createdAt
        self.title = title
        self.line = line
        self.text = text
        self.task = task
        self.ref = ref
        self.actions = []
    }

    enum CodingKeys: String, CodingKey { case eventId, createdAt, title, line, text, task, ref, actions }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let task = c.lenient(Int.self, .task).flatMap { $0 > 0 ? $0 : nil }
        let ref = c.lenient(String.self, .ref).flatMap { $0.isEmpty ? nil : $0 }
        let eventId = c.millis(.eventId) ?? 0
        guard eventId > 0 || (task != nil && ref != nil) else {
            throw DecodingError.dataCorruptedError(forKey: .eventId, in: c, debugDescription: "an entry without its event")
        }
        self.eventId = eventId
        self.task = task
        self.ref = task == nil ? nil : ref
        actions = c.lenient([String].self, .actions) ?? []
        createdAt = c.millis(.createdAt)
        title = c.lenient(String.self, .title).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : $0 }
        text = c.lenient(String.self, .text) ?? ""
        let line = (c.lenient(String.self, .line) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        self.line = line.isEmpty ? (text.split(whereSeparator: \.isNewline).first.map(String.init) ?? "") : line
    }
}

/// An `alerts` frame entry: something standing in heya's way now (`claude-auth`, `claude-quota`, `claude-token`).
struct LiveAlert: Equatable, Identifiable, Decodable {
    let key: String
    /// `error` or `warn`.
    let level: String
    let title: String
    let fix: String?
    let since: Int64?
    let actions: [String]

    var id: String { key }

    init(key: String, level: String = "error", title: String, fix: String? = nil, since: Int64? = nil) {
        self.key = key
        self.level = level
        self.title = title
        self.fix = fix
        self.since = since
        self.actions = []
    }

    enum CodingKeys: String, CodingKey { case key, level, title, fix, since, actions }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let title = c.lenient(String.self, .title), !title.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .title, in: c, debugDescription: "an alert without a title")
        }
        self.title = title
        key = c.lenient(String.self, .key) ?? title
        level = c.lenient(String.self, .level) ?? "error"
        fix = c.lenient(String.self, .fix).flatMap { $0.isEmpty ? nil : $0 }
        since = c.millis(.since)
        actions = c.lenient([String].self, .actions) ?? []
    }
}
