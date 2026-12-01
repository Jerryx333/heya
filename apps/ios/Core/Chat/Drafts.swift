import Foundation
import Observation

/// What the boxes hold on disk, as the Mac's drafts.json (`apps/desktop/drafts.go`): words only, and only boxes with
/// words in them.
struct SavedDrafts: Codable, Equatable {
    /// 完整记录's box.
    var chat: String?
    /// New task's "What should Heya do?".
    var newTask: String?
    /// Each task's box, by task ID.
    var tasks: [String: String]?
    /// What was typed on a card (an approval's change, a question's Other answer), by `CardKey.stringValue`.
    var cards: [String: String]?
}

/// Where the words survive the App going.
protocol DraftStore {
    func load() -> SavedDrafts
    func save(_ drafts: SavedDrafts)
}

/// A JSON file, by default `Application Support/heya/drafts.json` next to the outbox, protected until first unlock.
struct FileDraftStore: DraftStore {
    let url: URL

    static var defaultURL: URL {
        FileOutboxStore.defaultURL.deletingLastPathComponent().appendingPathComponent("drafts.json")
    }

    func load() -> SavedDrafts {
        guard let data = try? Data(contentsOf: url) else { return SavedDrafts() }
        return (try? JSONDecoder().decode(SavedDrafts.self, from: data)) ?? SavedDrafts()
    }

    func save(_ drafts: SavedDrafts) {
        do {
            if drafts == SavedDrafts() {
                try? FileManager.default.removeItem(at: url)
                return
            }
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            let data = try JSONEncoder().encode(drafts)
            try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } catch {
            // Nothing sensible to do: the words still live in memory for this run.
        }
    }
}

final class MemoryDraftStore: DraftStore {
    var saved: SavedDrafts
    init(_ saved: SavedDrafts = SavedDrafts()) { self.saved = saved }
    func load() -> SavedDrafts { saved }
    func save(_ drafts: SavedDrafts) { saved = drafts }
}

/// The words left in the boxes, kept when their page goes (back to Home, another tab) and when the App does (/// 「我打的字返回就没了，需要跟 Mac app 一样，不要没掉」). As on the Mac, only words go to disk; a task
/// box's pictures, the report it answers and the message being written again stay while the App runs.
/// A change is written half a second later, or at once when the App goes to the background or the chat stops.
@MainActor
@Observable
final class Drafts {
    /// 完整记录's box.
    var chat: String { didSet { changed() } }
    /// New task's "What should Heya do?".
    var newTask: String { didSet { changed() } }
    /// What the owner has typed on each card.
    var cards: [CardKey: String] { didSet { changed() } }

    /// Not observed: a page asking for its task's box the first time must not change what views read.
    @ObservationIgnored private var tasks: [Int: TaskDraft] = [:]
    @ObservationIgnored private let store: DraftStore
    @ObservationIgnored private let delay: Duration
    /// What the store holds, so unchanged words are not written again.
    @ObservationIgnored private var last: SavedDrafts
    @ObservationIgnored private var saveTask: Task<Void, Never>?

    init(store: DraftStore = MemoryDraftStore(), delay: Duration = .milliseconds(500)) {
        let saved = store.load()
        self.store = store
        self.delay = delay
        last = saved
        // Set once here, so loading writes nothing back.
        chat = saved.chat ?? ""
        newTask = saved.newTask ?? ""
        cards = Dictionary((saved.cards ?? [:]).compactMap { key, text in CardKey(stringValue: key).map { ($0, text) } }) { $1 }
        for (key, text) in saved.tasks ?? [:] {
            if let id = Int(key) { tasks[id] = TaskDraft(text: text) { [weak self] in self?.changed() } }
        }
    }

    /// The box of task `id`, made empty the first time it is asked for.
    func task(_ id: Int) -> TaskDraft {
        if let draft = tasks[id] { return draft }
        let draft = TaskDraft(text: "") { [weak self] in self?.changed() }
        tasks[id] = draft
        return draft
    }

    /// Writes what the boxes hold now, if it changed.
    func flush() {
        saveTask?.cancel()
        saveTask = nil
        let now = saved
        guard now != last else { return }
        last = now
        store.save(now)
    }

    /// Unpaired: nothing of the conversation stays, the words neither.
    func clear() {
        chat = ""
        newTask = ""
        cards = [:]
        tasks = [:]
        saveTask?.cancel()
        saveTask = nil
        last = SavedDrafts()
        store.save(last)
    }

    /// What the store should hold: boxes with more than spaces in them, as typed.
    var saved: SavedDrafts {
        func kept(_ text: String) -> String? { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : text }
        var tasks: [String: String] = [:]
        for (id, draft) in self.tasks { if let text = kept(draft.text) { tasks[String(id)] = text } }
        var cards: [String: String] = [:]
        for (card, text) in self.cards { if let text = kept(text) { cards[card.stringValue] = text } }
        return SavedDrafts(chat: kept(chat), newTask: kept(newTask), tasks: tasks.isEmpty ? nil : tasks, cards: cards.isEmpty ? nil : cards)
    }

    private func changed() {
        saveTask?.cancel()
        saveTask = Task { [weak self, delay] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            self?.flush()
        }
    }
}

/// One task's box: its words, and while the App runs, the pictures picked, the report the words answer  and
/// the message being written again after ■.
@MainActor
@Observable
final class TaskDraft {
    var text: String {
        didSet {
            guard text != oldValue else { return }
            let now = Self.isBlank(text)
            if now != blank { blank = now }
            onChange()
        }
    }
    /// Only spaces in the box, changing only when that does: the task page reads this instead of `text`, so typing
    /// redraws the box alone and not the whole timeline.
    private(set) var blank: Bool
    let images = ImageDraft()
    var replying: TaskReply?
    /// The owner's words being written again after ■: when they were said.
    var editing: Int64?
    @ObservationIgnored private let onChange: () -> Void

    init(text: String, onChange: @escaping () -> Void) {
        self.text = text
        blank = Self.isBlank(text)
        self.onChange = onChange
    }

    private static func isBlank(_ text: String) -> Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
}

extension CardKey {
    /// Back from `stringValue`: "a-<id>-0" or "q-<id>-<index>"; the ID may hold dashes of its own.
    init?(stringValue: String) {
        let target: Target
        if stringValue.hasPrefix("a-") { target = .approval } else if stringValue.hasPrefix("q-") { target = .question } else { return nil }
        let rest = stringValue.dropFirst(2)
        guard let dash = rest.lastIndex(of: "-"), let index = Int(rest[rest.index(after: dash)...]), index >= 0 else { return nil }
        let id = String(rest[..<dash])
        guard !id.isEmpty else { return nil }
        self.init(target: target, id: id, index: index)
    }
}
