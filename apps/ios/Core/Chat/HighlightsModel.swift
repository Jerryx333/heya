import Foundation
import Observation

/// The 要事 page's state: `GET /api/highlights`, fetched when the page opens,
/// on a pull, and again after live frames that may change it (`event`, `pending`, `alerts`, and `tasks` with a new
/// report), at most once a second.
/// The main chat itself moved to Settings' 完整记录.
@MainActor
@Observable
final class HighlightsModel {
    enum Phase: Equatable {
        /// Nothing fetched yet.
        case loading
        case ready
        /// The heya answered 404: it has no 要事 page yet.
        case outdated
        /// The first fetch failed, with why; a later failure keeps what was shown and sets `error`.
        case failed(String)
    }

    /// The frames after which the page is fetched again (contract).
    static let refetchFrames: Set<String> = ["event", "pending", "alerts"]
    /// Frames within this many seconds of the first make one fetch.
    static let frameWindow: TimeInterval = 1

    private var storedPhase: Phase = .loading
    private var loadFailure: ChatFailure?
    var phase: Phase {
        get { if case .failed = storedPhase, let loadFailure { return .failed(loadFailure.text) }; return storedPhase }
        set { storedPhase = newValue }
    }
    private(set) var data = Highlights()
    /// Why the latest fetch failed while older content is still shown.
    private var refreshFailure: ChatFailure?
    var error: String? { refreshFailure?.text }
    private(set) var loading = false
    /// Alerts the owner marked seen whose request is on its way, by `HighlightEntry.id`.
    private(set) var dismissing: Set<String> = []
    private var dismissFailures: [String: ChatFailure] = [:]
    var dismissErrors: [String: String] { dismissFailures.mapValues(\.text) }
    /// Alerts, digests and records opened whole, by `HighlightsModel.key`.
    var expanded: Set<String> = []

    @ObservationIgnored private let client: APIClient
    @ObservationIgnored private let sleep: (TimeInterval) async throws -> Void
    @ObservationIgnored private var fetchTask: Task<Void, Never>?
    @ObservationIgnored private var fetchAgain = false
    /// The fetch waiting out the frame window; frames meanwhile join it.
    @ObservationIgnored private(set) var frameTask: Task<Void, Never>?
    /// Alerts dismissed here: kept off the list even if a fetch that started before the dismissal brings them back.
    @ObservationIgnored private var dismissed: Set<String> = []

    init(client: APIClient, sleep: @escaping (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }) {
        self.client = client
        self.sleep = sleep
    }

    #if DEBUG
    /// Static preview state for the design demo.
    func configureDesignDemo(_ data: Highlights, expanded: Set<String>) {
        self.data = data
        self.expanded = expanded
        phase = .ready
    }
    #endif

    /// The open/closed key of an entry in a section.
    static func key(_ section: String, _ entry: HighlightEntry) -> String { "\(section)-\(entry.id)" }

    func toggle(_ key: String) {
        if expanded.remove(key) == nil { expanded.insert(key) }
    }

    /// Nothing for the owner to do: no live alert, no alert message, no card still taking an answer.
    func pendingIsEmpty(cards: [CardItem]) -> Bool {
        data.pending.live.isEmpty && data.pending.alerts.isEmpty && cards.isEmpty
    }

    /// The cards to answer, with the state the chat keeps for them (answered here, they leave at once).
    func cards(_ chat: ChatModel) -> [CardItem] {
        data.pending.cards.compactMap(chat.pendingCard).filter { $0.state.phase.takesAnswers || $0.state.submitting }
    }

    // MARK: Fetching

    /// Fetches the page; a call while one runs makes it fetch once more afterwards. Returns when done.
    func load() async {
        if let fetchTask {
            fetchAgain = true
            await fetchTask.value
            return
        }
        let task = Task { [weak self] in guard let self else { return }; await self.fetchLoop() }
        fetchTask = task
        await task.value
    }

    /// A live frame came: refetch after the ones that may change the page, one fetch for those in the same second.
    /// `reported`: a `tasks` frame with a report the last list did not have (a scheduled turn in a task is a digest).
    func frame(_ name: String, reported: Bool = false) {
        guard Self.refetchFrames.contains(name) || reported, frameTask == nil else { return }
        frameTask = Task { [weak self, sleep] in
            try? await sleep(Self.frameWindow)
            guard let self, !Task.isCancelled else { return }
            self.frameTask = nil
            await self.load()
        }
    }

    /// Whether a `tasks` frame has a task report the list before it did not.
    static func newReport(_ data: String, before tasks: [TaskSummary]) -> Bool {
        guard let list = try? JSONDecoder().decode(TaskList.self, from: Data(data.utf8)) else { return false }
        let before = Dictionary(tasks.map { ($0.id, $0.latestReportId) }, uniquingKeysWith: { a, _ in a })
        return list.tasks.contains { task in task.latestReportId.map { $0 != before[task.id] ?? nil } ?? false }
    }

    func stop() {
        frameTask?.cancel()
        frameTask = nil
    }

    private func fetchLoop() async {
        loading = true
        repeat {
            fetchAgain = false
            do {
                var fresh = try await client.highlights()
                fresh.pending.alerts.removeAll { dismissed.contains($0.id) }
                data = fresh
                phase = .ready
                refreshFailure = nil
            } catch let failure as APIError where failure.status == 404 {
                phase = .outdated
                refreshFailure = nil
            } catch is CancellationError {
                break
            } catch {
                let failure = ChatFailure.highlights(error as? APIError)
                if phase == .ready { refreshFailure = failure }
                else { loadFailure = failure; phase = .failed("") }
            }
        } while fetchAgain
        loading = false
        fetchTask = nil
    }

    // MARK: 知道了

    /// The owner has seen this alert: it leaves once the server says so (also when it says the alert is gone). A task's
    /// scheduled run that flagged a problem  goes by its report's `ref`.
    func dismiss(_ entry: HighlightEntry) async {
        let key = entry.id
        guard !dismissing.contains(key) else { return }
        dismissing.insert(key)
        dismissFailures[key] = nil
        defer { dismissing.remove(key) }
        do {
            try await client.dismissHighlight(entry)
        } catch let failure as APIError where failure.status == 404 {
            // Not an alert any more (or never was): nothing left to dismiss.
        } catch is CancellationError {
            return
        } catch {
            dismissFailures[key] = .dismiss(error as? APIError)
            return
        }
        dismissed.insert(key)
        data.pending.alerts.removeAll { $0.id == key }
    }
}

/// When an entry came, as the 要事 page writes it: the clock for today (「09:05」), otherwise month and day (「11/3」).
enum HighlightTime {
    static func label(_ date: Date?, now: Date = Date(), calendar: Calendar = .current) -> String {
        guard let date else { return "" }
        if calendar.isDate(date, inSameDayAs: now) {
            let c = calendar.dateComponents([.hour, .minute], from: date)
            return ClockFormat.time(hour: c.hour ?? 0, minute: c.minute ?? 0)
        }
        let c = calendar.dateComponents([.month, .day], from: date)
        return "\(c.month ?? 0)/\(c.day ?? 0)"
    }
}
