import Foundation

/// While the owner practises in a feature's tab, what changed among the tasks (「我总担心练习的时候有待办
/// 任务，心里会想着任务」): the shell, not the feature, keeps it, from what the home page already knows. Counted from
/// the moment the tab was entered: needs that were not there then, tasks whose latest report is not the one they had.
struct FeatureWatch: Equatable {
    enum Phase: Equatable {
        /// Just entered: the line on top says what waits.
        case entered
        /// A round under way: only a dot in the corner when something new waits.
        case practising
        /// A round done: the line says what came meanwhile.
        case finished
    }

    let since: Date
    private let needsBefore: Set<String>
    private let reportsBefore: [Int: String]
    private(set) var phase: Phase = .entered

    init(since: Date, lists: HomeLists, tasks: [TaskSummary]) {
        self.since = since
        needsBefore = Set(lists.needs.map(\.id))
        reportsBefore = Dictionary(tasks.compactMap { task in task.latestReportId.map { (task.id, $0) } }, uniquingKeysWith: { first, _ in first })
    }

    mutating func hear(_ event: FeatureEvent) {
        switch event {
        case .started: phase = .practising
        // Left mid-round: what waits, as on entering. After a round, its summary stays.
        case .home: if phase == .practising { phase = .entered }
        case .finished: phase = .finished
        }
    }

    /// Needs that came since the tab was entered.
    func newNeeds(_ lists: HomeLists) -> Int { lists.needs.filter { !needsBefore.contains($0.id) }.count }

    /// Tasks with a report they did not have when the tab was entered.
    func newReports(_ tasks: [TaskSummary]) -> Int {
        tasks.filter { task in task.latestReportId.map { $0 != reportsBefore[task.id] } ?? false }.count
    }

    /// Whole minutes since the tab was entered, at least one.
    func minutes(now: Date) -> Int { max(1, Int(now.timeIntervalSince(since) / 60)) }

    /// 「练的这 N 分钟里：X 个任务有新回报，Y 件等你定」.
    func summary(now: Date, lists: HomeLists, tasks: [TaskSummary]) -> String {
        let reports = newReports(tasks), needs = newNeeds(lists)
        if reports == 0 && needs == 0 { return L.home.practiceQuiet(String(minutes(now: now))) }
        return L.home.practiceNews(String(minutes(now: now)), String(reports), String(needs))
    }

    /// Something new to go and look at.
    func hasNews(lists: HomeLists, tasks: [TaskSummary]) -> Bool { newNeeds(lists) > 0 || newReports(tasks) > 0 }

    /// The line on entering: 「现在没有等你的事」 or 「有 N 件等你定」.
    static func headline(_ lists: HomeLists) -> String {
        lists.needs.isEmpty ? L.home.nothingWaiting : L.home.needsCount(String(lists.needs.count))
    }
}
