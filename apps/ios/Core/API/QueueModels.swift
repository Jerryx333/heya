import Foundation

/// The `queue` frame: the owner's messages not sent in yet, for the main chat and each task, and whether that
/// conversation is paused after ■ (`docs/app-api.md`「排队与打断」).
struct QueueFrame: Equatable, Decodable {
    var main = QueueView()
    var tasks: [String: QueueView] = [:]

    init(main: QueueView = QueueView(), tasks: [String: QueueView] = [:]) {
        self.main = main
        self.tasks = tasks
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        main = c.lenient(QueueView.self, .main) ?? QueueView()
        tasks = c.lenient([String: QueueView].self, .tasks) ?? [:]
    }

    enum CodingKeys: String, CodingKey { case main, tasks }

    func task(_ id: Int) -> QueueView { tasks[String(id)] ?? QueueView() }
}

struct QueueView: Equatable, Decodable {
    var paused = false
    /// What it waits on: `paused`, `waking`, `step` or `turn`; nil from a daemon before it.
    var waiting: String?
    var items: [QueueItem] = []

    init(paused: Bool = false, waiting: String? = nil, items: [QueueItem] = []) {
        self.paused = paused
        self.waiting = waiting
        self.items = items
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        paused = c.lenient(Bool.self, .paused) ?? false
        waiting = c.lenient(String.self, .waiting)
        items = (c.lenient([Lossy<QueueItem>].self, .items) ?? []).compactMap(\.value)
    }

    enum CodingKeys: String, CodingKey { case paused, waiting, items }

    /// What the bar says it waits on, as the Mac's: `paused`, `waking`, `step` or `turn`. No turn open: it goes in now,
    /// after the task wakes, a few seconds when it slept (on「goes in after this turn」with no
    /// turn to wait for). `turnOpen` stands in for `waiting` from an older daemon.
    func waits(turnOpen: Bool) -> String {
        if paused { return "paused" }
        if let waiting, ["paused", "waking", "step", "turn"].contains(waiting) { return waiting }
        return turnOpen ? "turn" : "waking"
    }
}

/// One waiting message. `id` is its handle for withdrawing and Send now; `from` is `owner`, or `heya` for the main
/// session's follow-up to a task, which cannot be taken back.
struct QueueItem: Equatable, Decodable, Identifiable {
    let id: Int64
    let from: String
    let text: String
    let attachments: [String]
    let createdAt: Int64?

    init(id: Int64, from: String = "owner", text: String, attachments: [String] = [], createdAt: Int64? = nil) {
        self.id = id
        self.from = from
        self.text = text
        self.attachments = attachments
        self.createdAt = createdAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let id = c.lenient(Int64.self, .id) else {
            throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "queue item without id")
        }
        self.id = id
        from = c.lenient(String.self, .from) ?? "owner"
        text = c.lenient(String.self, .text) ?? ""
        attachments = c.lenient([String].self, .attachments) ?? []
        createdAt = c.lenient(Int64.self, .createdAt)
    }

    enum CodingKeys: String, CodingKey { case id, from, text, attachments, createdAt }

    var canWithdraw: Bool { from == "owner" }
}

/// `DELETE /api/queue/<id>`, and an undone turn: the whole text back, and the IDs of the images it carried,
/// to put in the box. Files are not listed: the iPhone box holds images only.
struct Withdrawn: Equatable, Decodable {
    let text: String
    var attachments: [String] = []
    init(text: String, attachments: [String] = []) { self.text = text; self.attachments = attachments }
    private enum CodingKeys: String, CodingKey { case text, attachments }
    init(from decoder: Decoder) throws {
        let box = try decoder.container(keyedBy: CodingKeys.self)
        text = try box.decode(String.self, forKey: .text)
        attachments = try box.decodeIfPresent([String].self, forKey: .attachments) ?? []
    }
}
