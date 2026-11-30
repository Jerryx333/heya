import Foundation

/// What the home-screen widget shows: the home page's lists cut down to three counts and a few rows (/// 「ios 桌面小组件」). Built from the same `GET /api/pending` and `GET /api/tasks` the home page reads.
struct WidgetSnapshot: Codable, Equatable {
    struct Row: Codable, Equatable {
        enum Kind: String, Codable {
            case needs, report, running
        }

        let kind: Kind
        /// The task a tap opens; nil for one of heya's own cards in the main chat.
        let task: Int?
        let rawTitle: String
        let content: String
        /// A stable reason, never a sentence from the current language. Required so old caches are discarded.
        let detailKind: DetailKind
        enum DetailKind: String, Codable { case content, heya, waiting, question, decision, error, approval, heyaApproval }
        var title: String { rawTitle.isEmpty ? task.map { L.home.taskNumber(String($0)) } ?? L.home.highlights : rawTitle }
        var detail: String {
            switch detailKind {
            case .content: return content
            case .approval: return CardText.approvalTitle(tool: content)
            case .heyaApproval: return L.home.heyaAsks(CardText.approvalTitle(tool: content))
            case .heya: return L.home.heyaAsks(content)
            case .waiting: return L.home.waitingForYou
            case .question: return L.home.hasQuestion
            case .decision: return L.home.reportDecision
            case .error: return L.home.errorStatus
            }
        }
    }

    let needs: Int
    let reports: Int
    let running: Int
    /// What needs the owner first, then new reports, then what runs; more than the largest widget has room for, so
    /// each size shows as many as fit.
    let rows: [Row]
    let at: Date

    static let maxRows = 16

    static func make(tasks: [TaskSummary], pending: [PendingItem], now: Date) -> WidgetSnapshot {
        let lists = HomeLists.make(tasks: tasks, pending: pending)
        let shown = Set(lists.needs.compactMap(\.task)).union(lists.reports.map(\.id))
        let running = tasks.filter { $0.isOpen && $0.widgetRunning }
            .sorted { $0.listsBefore($1) }
        // Needs first, followed by unopened reports and running tasks.
        var rows = lists.needs.map { need -> Row in
            let item = pending.first { !$0.answered && $0.task == need.task }
            let task = tasks.first { $0.id == need.task }
            if let approval = item?.approval, approval.label == nil, approval.summary == nil {
                return Row(kind: .needs, task: need.task, rawTitle: need.task == nil ? "" : need.title,
                           content: approval.tool, detailKind: need.task == nil ? .heyaApproval : .approval)
            }
            let content = item?.headline ?? task?.step?.summary ?? (task?.displayState == "error" ? task?.stuck : nil)
            let reason: Row.DetailKind = need.task == nil ? .heya : content != nil ? .content
                : task?.displayState == "error" ? .error : task?.displayState == "waiting" ? .waiting
                : task?.asks == true ? .question : .decision
            return Row(kind: .needs, task: need.task, rawTitle: need.task == nil ? "" : need.title,
                       content: content ?? "", detailKind: reason)
        }
        rows += lists.reports.map { Row(kind: .report, task: $0.id, rawTitle: $0.title, content: $0.step?.summary ?? "", detailKind: .content) }
        rows += running.filter { !shown.contains($0.id) }
            .map { Row(kind: .running, task: $0.id, rawTitle: $0.title, content: $0.step?.summary ?? "", detailKind: .content) }
        rows = Array(rows.prefix(maxRows))
        return WidgetSnapshot(needs: lists.needs.count, reports: lists.reports.count, running: running.count, rows: rows, at: now)
    }
}

/// `heya://task/<id>`: what a widget row opens, the task's page over the home page.
enum WidgetLink {
    static func url(task id: Int) -> URL { URL(string: "\(DeepLink.scheme)://task/\(id)")! }

    /// The task ID, or nil for anything else (Bark's links included).
    static func task(_ url: URL) -> Int? {
        guard url.scheme?.lowercased() == DeepLink.scheme,
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.host?.lowercased() == "task", parts.query == nil, parts.fragment == nil,
              parts.user == nil, parts.password == nil, parts.port == nil else {
            return nil
        }
        var path = parts.percentEncodedPath
        if path.hasSuffix("/") { path.removeLast() }
        guard path.hasPrefix("/"), let id = Int(path.dropFirst()), id > 0, String(id) == path.dropFirst() else { return nil }
        return id
    }
}
