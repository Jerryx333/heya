import Foundation

/// What the home page, the task list and a task's page derive from the server's data; no views here.

extension TaskSummary {
    /// Candidates already eligible to lead, restricted to the lead seats of this task's lock's makers.
    /// Seats carry no maker; `GET /api/tasks/lock` lists each maker's seats, as the Mac reads it. None while
    /// that has not loaded: the server refuses the rest anyway.
    func switchSeats(from seats: [Seat], lock options: TaskLockOptions?) -> [Seat] {
        guard let locked else { return seats }
        let lead = Set((options?.makers ?? []).filter { locked.makers.contains($0.maker) }.flatMap(\.lead))
        return seats.filter { lead.contains($0.name) }
    }

    /// Still going: working or standing by for more.
    var isActive: Bool { status == "running" || status == "idle" }
    /// The seat leading it; tasks from before seats go by their kind (claude, codex).
    var seatKey: String { seat ?? kind ?? "" }
    var folder: String { dir.flatMap { $0.isEmpty ? nil : $0 } ?? L.home.noFolder }
    /// Where it runs, for the row's watermark: the folder's name, and the other Mac when it is on one; nil with
    /// neither.
    var place: TaskPlace? {
        let place = TaskPlace(dir: dir.flatMap { $0.isEmpty ? nil : ($0 as NSString).lastPathComponent },
                              machine: machine.flatMap { $0.isEmpty ? nil : $0 })
        return place.dir == nil && place.machine == nil ? nil : place
    }

    /// When it last moved: its latest report, else its start. The time its row shows, as on the Mac.
    var lastAt: Int64? { [createdAt, reportedAt].compactMap { $0 }.max() }

    var closedOrderAt: Int64? { closedAt ?? lastAt }
    var rowAt: Int64? { !isOpen && !later ? closedOrderAt : lastAt }

    /// Waits on the owner: a card or a held queue, or a report asking them to decide (    /// 「如果是待我做需要高亮」).
    /// An unfinished plan (`incomplete`) also reads waiting but asks nothing of the owner.
    /// With the server's column  it is only that: 等你, read or not (reading moves nothing).
    var needsOwner: Bool { hasColumn ? column == "you" : displayState == "waiting" && !incomplete || decide }

    /// With the server's column: finished (做完了 or 在等别的) with a report not opened, so under 需要你 as New reports
    ///.
    var newReport: Bool { hasColumn && unread && (column == "done" || column == "waiting") }

    /// The server says which of the four groups it is in (等你, 进行中, 在等别的, 做完了); false from an older one.
    var hasColumn: Bool { !column.isEmpty }
    var allowsOwnerBadge: Bool { column == "you" || rowIcon == nil }

    /// Nil selects the legacy row rendering for servers without either field.
    var rowIcon: String? {
        switch icon {
        case "hand", "spinner", "clock", "check", "closed": return icon
        default: break
        }
        switch column {
        case "": return (icon ?? "").isEmpty ? nil : "unknown"
        case "you": return "hand"
        case "running": return "spinner"
        case "waiting": return "clock"
        case "done": return "check"
        case "closed": return "closed"
        default: return "unknown"
        }
    }

    var rowSymbol: String? {
        guard let rowIcon else { return nil }
        switch rowIcon {
        case "hand": return "hand.raised"
        case "spinner": return "circle.dotted"
        case "clock": return "clock"
        case "check": return "checkmark.circle.fill"
        case "closed": return "stop.circle"
        default: return "questionmark"
        }
    }

    var waitWord: String? {
        guard let reason = waitReason else { return nil }
        let word: String
        switch reason.kind {
        case .approval: word = L.home.waitApproval
        case .question: word = L.home.waitQuestion
        case .do: word = L.home.waitDo
        case .auth:
            guard let machine = reason.machineName else { return nil }
            word = L.home.waitAuth(machine)
        case .error: word = L.home.errorStatus
        case .stuck: word = L.home.stuckStatus
        case .external: word = L.home.waitExternal
        }
        return reason.stale ? L.home.waitStale(word) : word
    }

    /// The word for why it is in 等你, by the server's reason, as the Mac's pill.
    var youWord: String {
        if let activity, activity.kind == "you", let why = activity.why, !why.isEmpty { return why }
        if waitReason?.kind == .auth || waitReason?.stale == true, let waitWord { return waitWord }
        switch columnReason {
        case "card": return L.home.needsApproval
        case "error": return L.home.errorStatus
        case "undelivered": return L.task.childUndelivered
        case "stuck", "quiet-stuck", "long-command": return L.home.stuckStatus
        case "decide": return asks ? L.chat.question : L.home.decideStatus
        case "do": return L.home.doStatus
        case "halfway": return L.home.halfwayStatus
        default: return L.home.needsYouStatus
        }
    }

    /// Idle with its plan not all ticked: Waiting, as the Mac's group, not Done or Needs you.
    var planUnfinished: Bool { incomplete && displayState == "waiting" && !decide }

    /// Where the task list puts it: what waits on the owner or failed, then what still runs or has a new report,
    /// then what stands by, then the rest (running and new
    /// reports share a rank since, so a task just started no longer sits under last night's reports).
    var rank: Int {
        if needsOwner || displayState == "error" { return 0 }
        if unread || looksWorking { return 1 }
        return isActive ? 2 : 3
    }

    /// Pinned to the top of the list and still open: a closed one lists only under Closed.
    var pinnedOpen: Bool { pinned && isOpen }

    /// Whether the task list puts it above `other`: by rank, then the one that moved last, then the newer.
    func listsBefore(_ other: TaskSummary) -> Bool {
        if rank != other.rank { return rank < other.rank }
        let at = lastAt ?? 0, otherAt = other.lastAt ?? 0
        return at != otherAt ? at > otherAt : id > other.id
    }

    /// Whether it lists above `other` in Running, Done and Closed in the order chosen: `listsBefore` (for the
    /// closed, closure time with last activity as fallback), or the one started last first, the number breaking a tie.
    func listsBefore(_ other: TaskSummary, sort: TaskSort) -> Bool {
        switch sort {
        case .recent:
            return isOpen ? listsBefore(other) : (closedOrderAt ?? 0, id) > (other.closedOrderAt ?? 0, other.id)
        case .created:
            return (createdAt ?? 0, id) > (other.createdAt ?? 0, other.id)
        }
    }

    /// Under way, for the Running group: a turn running, closing or stopping, or what it started still runs.
    var underway: Bool {
        hasColumn ? column == "running" : status == "running" || status == "closing" || status == "stopping" || stillRunning || dirWait
    }

    /// How long a running turn has gone without anything new, in ms: since its latest step, or since the turn began
    /// when no step is known (a daemon restart forgets them, `turnAt` is kept); nil when not running or nothing says.
    func quietMs(now: Date) -> Int64? {
        guard status == "running" else { return nil }
        let last = max(turnAt ?? 0, step?.at ?? 0)
        guard last > 0 else { return nil }
        return max(0, Int64(now.timeIntervalSince1970 * 1000) - last)
    }

    /// Nothing new for half an hour:  sat 10 hours as Running after its reply was lost.
    static let staleMs: Int64 = 30 * 60 * 1000

    /// Waiting for its directory is not going quiet: it starts once the other is done.
    func stale(now: Date) -> Bool { !dirWait && (quietMs(now: now) ?? 0) >= Self.staleMs }

    /// A Running row's line in place of the word, as the Mac's `taskUnderwayLine`: which child keeps an idle task at
    /// work, the step, how long nothing new happened once that is a while, what it left running, or the word for
    /// closing and stopping.
    func underwayLine(now: Date) -> String {
        if dirWait { return L.home.waitingFolder }
        // Stopped halfway: Heya asks it once where it stopped before it is the owner's.
        if columnReason == "asking" { return L.home.askingWhereStopped }
        // Its own turn ended but a child still works: say that, not the 做完了 its own status would give.
        if columnReason == "child", let child = childRunning {
            if child.column == "waiting" { return L.home.childWaiting(child.title) }
            if let step = child.step, !step.isEmpty { return L.home.childRunningStep(child.title, step) }
            return L.home.childRunning(child.title)
        }
        guard status == "running" else { return stillRunning ? TaskBackgroundText.make(self, now: now) ?? L.home.backgroundRunning : statusWord }
        let summary = step?.summary ?? ""
        if let quiet = quietMs(now: now), quiet >= Self.staleMs {
            let line = L.home.quietElapsed(String(TaskBackgroundText.elapsed(quiet)))
            return summary.isEmpty ? line : line + " · " + summary
        }
        return summary.isEmpty ? L.home.stillWorking : summary
    }

    func rowDetail(now: Date, grouped: Bool) -> String? {
        if column == "waiting", let line = waitingLine(now: now) { return line }
        if column == "waiting", columnReason == "asking" { return underwayLine(now: now) }
        if !needsOwner, let word = waitWord {
            switch (allowsOwnerBadge, waitReason?.kind) {
            case (false, .approval), (false, .question), (false, .do): break
            default: return word
            }
        }
        // Waiting for its directory says so in its word instead.
        if grouped && underway { return dirWait ? nil : underwayLine(now: now) }
        return isActive ? step?.summary : nil
    }

    /// A 在等别的 row's line, as the Mac's `waitingForLine`: when it looks again, then what for.
    func waitingLine(now: Date, calendar: Calendar = .current) -> String? {
        guard let wait = waitingFor else { return nil }
        if let after = wait.after { return L.home.waitingAfter(after, wait.title) }
        guard let at = wait.at, at > 0 else { return wait.title }
        let date = Date(timeIntervalSince1970: TimeInterval(at) / 1000), clock = ClockFormat.time(date, timeZone: calendar.timeZone)
        let when = calendar.isDate(date, inSameDayAs: now) ? L.home.waitingToday(clock)
            : calendar.date(byAdding: .day, value: 1, to: now).map { calendar.isDate(date, inSameDayAs: $0) } == true ? L.home.waitingTomorrow(clock)
            : ClockFormat.stamp(date, "MM-dd HH:mm", timeZone: calendar.timeZone, calendar: calendar)
        return L.home.waitingAt(when, wait.title)
    }

    /// The word a row shows for what needs the owner; nil for none.
    var attention: String? {
        if displayState == "error" { return L.home.error }
        if needsOwner { return L.home.needsYou }
        // An unread report is a dot on its row, not a word, with the server's column.
        return unread && !hasColumn ? L.home.newReport : nil
    }
}

/// A task's folder name and the other Mac it runs on, for its row's watermark.
struct TaskPlace: Equatable {
    let dir: String?
    let machine: String?
}

/// A seat's avatar: one capital letter (or the first character) of its name. No pictures, no colors.
enum SeatAvatar {
    static func letter(_ label: String) -> String {
        guard let first = label.trimmingCharacters(in: .whitespacesAndNewlines).first else { return "?" }
        return String(first).uppercased()
    }

    /// The seat's short name; a name the table does not know (an old task's kind): its name, capitalized.
    static func label(for name: String, table: [Seat]) -> String {
        if let seat = table.first(where: { $0.name == name }) { return seat.shortName }
        switch name {
        case "claude": return "Claude"
        case "codex": return "Codex"
        case "": return L.home.unknown
        default: return name
        }
    }
}

extension SeatStatus {
    /// The words next to the dot.
    var stateText: String {
        if disabled { return L.home.disabled }
        switch state {
        case .working: return working > 1 ? L.home.workingCount(String(working)) : L.home.working
        case .idle: return L.home.idle
        case .error: return error.map { L.home.errorDetail(String($0)) } ?? L.home.error
        case .paused: return L.home.dispatchPaused
        }
    }

    /// The words on a seat's row: "已停用", "暂停至 22:18", "登录失效", else `stateText`.
    func rowText(now: Date, calendar: Calendar = .current) -> String {
        if disabled { return stateText }
        if state == .paused {
            return until.map { L.home.pausedUntil(String(HomeTime.short(Date(timeIntervalSince1970: Double($0) / 1000), now: now, calendar: calendar))) } ?? L.home.dispatchPaused
        }
        return error == "登录失效" ? error! : stateText // l10n:content 匹配服务端发来的文字
    }

    /// The second line: when a paused seat comes back, or what failed while it works on.
    func detail(now: Date, calendar: Calendar = .current) -> String? {
        if disabled { return working > 0 ? L.home.stillHasWork(String(working)) : switchable ? L.home.holdToEnable : nil }
        switch state {
        case .paused:
            guard let until else { return L.home.manualResume }
            return L.home.resumeAt(String(HomeTime.short(Date(timeIntervalSince1970: Double(until) / 1000), now: now, calendar: calendar)))
        case .working, .idle:
            return error.map { L.home.previousError(String($0)) }
        case .error:
            return nil
        }
    }
}

enum HomeTime {
    /// "14:30" today, "明天 09:00", else "10月29日 09:00".
    static func short(_ date: Date, now: Date, calendar: Calendar = .current) -> String {
        let time = ClockFormat.time(date)
        if calendar.isDate(date, inSameDayAs: now) { return time }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(date, inSameDayAs: tomorrow) {
            return L.home.tomorrow(String(time))
        }
        let parts = calendar.dateComponents([.month, .day], from: date)
        return L.home.dayTime(String(parts.month ?? 0), String(parts.day ?? 0), String(time))
    }
}

extension DispatchState {
    /// When an off switch ends: "到今晚 12 点", "到 14:30", "到明天 09:00", or "直到你打开".
    func untilText(now: Date, calendar: Calendar = .current) -> String {
        guard let until else { return L.home.untilEnabled }
        let date = Date(timeIntervalSince1970: Double(until) / 1000)
        let time = calendar.dateComponents([.hour, .minute, .second], from: date)
        if time.hour == 0, time.minute == 0, time.second == 0, date > now, date.timeIntervalSince(now) <= 86400 { return L.home.untilMidnight }
        return L.home.untilTime(String(HomeTime.short(date, now: now, calendar: calendar)))
    }
}

/// What a task left running after its turn, with how long each has run, as the Mac App says it:
/// 「后台在跑 2 个：xcodebuild 31 分 · tsc 9 分」; none, nil.
enum TaskBackgroundText {
    static func make(_ task: TaskSummary, now: Date) -> String? {
        guard !task.background.isEmpty else { return nil }
        let nowMs = Int64(now.timeIntervalSince1970 * 1000)
        let parts = task.background.map { $0.label + " " + elapsed(nowMs - $0.startedAt) }
        return L.home.backgroundItems(String(parts.count), String(parts.joined(separator: " · ")))
    }

    static func elapsed(_ ms: Int64) -> String {
        let seconds = max(ms / 1000, 0)
        if seconds < 60 { return L.home.seconds(String(seconds)) }
        if seconds < 3600 { return L.home.minutes(String(seconds / 60)) }
        let minutes = seconds % 3600 / 60
        return minutes == 0 ? L.home.hours(String(seconds / 3600)) : L.home.hoursMinutes(String(seconds / 3600), String(minutes))
    }
}

extension TaskDetail {
    /// The newest report, for the folded full text and the changes.
    var latestReport: TaskTimelineEntry? { timeline.last(where: { $0.kind == "report" }) }
}

extension PendingItem {
    /// The home page's line for this item: who asks.
    func source(taskTitles: [Int: String]) -> String {
        if let task {
            if let title = taskTitles[task], !title.isEmpty { return L.home.taskTitle(String(task), String(title)) }
            return L.home.taskNumber(String(task))
        }
        switch target {
        case .approval: return L.home.heyaApproval
        case .question: return question?.kind == .plan ? L.home.heyaPlan : L.home.heyaQuestion
        case .unknown: return "Heya"
        }
    }

    /// What is asked, in one line.
    var headline: String {
        if let approval { return approval.label ?? approval.summary ?? CardText.approvalTitle(tool: approval.tool) }
        if target == .approval { return task.map { L.home.taskNumber(String($0)) } ?? L.home.heyaApproval }
        return question?.item.question ?? ""
    }
}

extension TaskSummary {
    /// The state in the one English word the Mac uses (`taskStatusWord`); an idle task with work left in the
    /// background reads Running, as there.
    var hasError: Bool { displayState == "error" || status == "error" || status == "failed" }
    var widgetRunning: Bool { !hasError && !needsOwner && (looksWorking || status == "running") }

    var statusWord: String {
        if columnReason == "accepted" { return L.autopilot.accepted }
        if columnReason == "autopilot-held" { return L.autopilot.dailyHold }
        if displayState == "error" { return L.home.errorStatus }
        if needsOwner { return L.home.needsYouStatus }
        if looksWorking { return L.home.runningStatus }
        if planUnfinished { return L.home.waitingStatus }
        switch status {
        case "running": return L.home.runningStatus
        case "idle": return L.home.doneStatus
        case "closing": return L.home.closingStatus
        case "stopping": return L.home.stoppingStatus
        case "closed": return L.home.closedStatus
        case "stopped": return L.home.stoppedWord
        case "error", "failed": return L.home.errorStatus
        case "waiting", "blocked": return L.home.waitingStatus
        default: return status.isEmpty ? L.home.unknownStatus : status.prefix(1).uppercased() + status.dropFirst()
        }
    }

    /// Resting open after a turn that errored: in Needs you, not Done.
    /// With the server's column: in 等你 for an error.
    var failed: Bool { hasColumn ? column == "you" && hasError : isOpen && !underway && displayState == "error" }

    /// The server column decides the group even for closed parents with open descendants.
    /// Older servers fall back to status, as on the Mac.
    var isOpen: Bool { hasColumn ? column != "closed" : isActive || status == "closing" || status == "stopping" }
}

/// The order Running, Done and Closed list in, the owner's to choose at the first group's heading (/// 「加一个时间的排序选择，作为可选项」, as the Mac's `ui_task_sort.go`): by what moved last, as it was, or by
/// start, so a row keeps its place when its task reports. Needs you and New reports stay by what moved last
/// (「这俩还是按照现在的方式」); the pinned still come first.
enum TaskSort: String, CaseIterable, Identifiable {
    case recent, created
    static let storageKey = "heya.tasks.sort"
    var id: String { rawValue }
    /// On the heading.
    var short: String { self == .recent ? L.home.recent : L.home.created }
    /// In the menu.
    var title: String { self == .recent ? L.home.recentActivity : L.home.dateCreated }
}

/// The home page's lists, as the Mac's left column: what needs the owner (cards waiting, tasks waiting or failed while
/// still open: a failed task already closed is only under Closed),
/// the tasks with a report not opened yet, the open tasks by folder, and the closed ones (/// 「按照我们现在 mac app 做一版 ios app」, home shows Needs you and New reports first).
struct HomeLists: Equatable {
    struct Need: Equatable, Identifiable {
        /// The task it is about; nil for a card no task owns, answered on the 要事 page.
        let task: Int?
        private let rawTitle: String
        private let rawDetail: String
        private var taskSummary: TaskSummary? = nil
        private var pendingItem: PendingItem? = nil
        var title: String { task == nil ? L.home.highlights : rawTitle }
        private var ownerItem: String? {
            guard pendingItem == nil, let task = taskSummary, task.column == "you",
                  task.waitReason?.kind != .auth, task.waitReason?.kind != .external,
                  let activity = task.activity, activity.kind == "you",
                  activity.reason == "do" || activity.reason == "decide",
                  let why = activity.why, !why.isEmpty else { return nil }
            return why
        }
        var detail: String {
            if let ownerItem { return ownerItem }
            if let pendingItem { return task == nil ? L.home.heyaAsks(pendingItem.headline) : pendingItem.headline }
            if task == nil { return L.home.heyaAsks(rawDetail) }
            guard let task = taskSummary else { return rawDetail }
            // A child waits on the owner: which, and why.
            if task.column == "you", let activity = task.activity, activity.kind == "you", activity.why?.isEmpty == false {
                if let who = activity.who, who.id != task.id { return who.title }
                return task.step?.summary ?? task.stuck ?? ""
            }
            if let need = task.childNeeds.first { return L.task.childNeed(need.id, need.state) }
            return task.step?.summary ?? (task.displayState == "error" ? task.stuck ?? task.statusWord
                : task.displayState == "waiting" ? L.home.waitingForYou : task.asks ? L.home.hasQuestion : L.home.reportDecision)
        }
        init(task: Int?, title: String, detail: String, place: TaskPlace?, failed: Bool = false, asks: Bool = false, summary: TaskSummary? = nil, pending: PendingItem? = nil) {
            self.task = task; rawTitle = title; rawDetail = detail; self.place = place
            self.failed = failed; self.asks = asks; taskSummary = summary; pendingItem = pending
        }
        /// The task's `place`; nil for the main chat.
        let place: TaskPlace?
        /// Here because the task failed, not because it asks something: shown as a failure, not a question.
        var failed = false
        /// Its report opens with 「问你：」: the row's word is Question, as on the Mac.
        var asks = false
        var id: String { task.map { "task:\($0)" } ?? "chat" }
        /// The task's current reason, falling back to the existing card or column wording.
        var word: String? {
            guard let task = taskSummary, task.hasColumn else { return nil }
            if ownerItem != nil {
                if task.activity?.reason == "do" { return L.home.doStatus }
                return task.asks ? L.chat.question : L.home.decideStatus
            }
            if pendingItem == nil { return task.youWord }
            guard task.column == "you" else { return nil }
            if task.activity?.kind == "you", task.activity?.why?.isEmpty == false { return task.youWord }
            return task.waitReason?.kind == .auth || task.waitReason?.stale == true ? task.youWord : nil
        }
        var rowPill: String? {
            guard pendingItem != nil || taskSummary?.allowsOwnerBadge != false else { return nil }
            return word ?? (failed ? L.home.errorStatus : asks ? L.chat.question : L.home.needsYouStatus)
        }
        var rowSymbol: String {
            if pendingItem != nil { return "hand.raised" }
            return taskSummary?.rowSymbol ?? (failed ? "exclamationmark.triangle" : task == nil ? "bubble.left" : "tray")
        }
        var rowSpinning: Bool { pendingItem == nil && taskSummary?.rowIcon == "spinner" }
        /// A report not read on it: the row's dot.
        var unread: Bool { pendingItem == nil && taskSummary?.hasColumn == true && taskSummary?.unread == true }
    }

    let needs: [Need]
    /// New reports, under 需要你 and out of its count: a finished task's report not opened yet, until it is (    /// which undoes 's dot in 做完了). One still 进行中 keeps its report there.
    let reports: [TaskSummary]
    /// One list, by `listsBefore`: no heading per folder, each row names its own.
    let open: [TaskSummary]
    /// The closed ones not kept for later.
    let closed: [TaskSummary]
    /// Kept for later, under Done: open and resting, or closed, in the chosen order. One
    /// under way stays in Running, one errored in Needs you, until it is done.
    var later: [TaskSummary] = []
    /// `open` in two groups, Running then Done, each in `open`'s order, so the pinned first in each (    /// 「done 我没办法一眼看出来；running 也没法一眼看出来」,, as the Mac).
    /// Done keeps only what is finished: an open task whose last turn errored is in `needs` instead.
    var running: [TaskSummary] { open.filter(\.underway) }
    /// 在等别的: waiting on a schedule or another's turn, with the server's column; none from an older server.
    var waiting: [TaskSummary] { open.filter { $0.column == "waiting" && !$0.later && !$0.newReport } }
    /// 做完了, in `open`'s order; the unread are in `reports` until read.
    var done: [TaskSummary] {
        open.filter { $0.hasColumn ? $0.column != "you" && $0.column != "running" && $0.column != "waiting" && !$0.later && !$0.newReport
            : !$0.underway && !$0.failed && !$0.later }
    }

    static func make(tasks: [TaskSummary], pending: [PendingItem], sort: TaskSort = .recent) -> HomeLists {
        let byId = Dictionary(tasks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var needs: [Need] = []
        var seen: Set<String> = []
        func add(_ need: Need) {
            if seen.insert(need.id).inserted { needs.append(need) }
        }
        for item in pending where !item.answered {
            if let id = item.task {
                let task = byId[id]
                add(Need(task: id, title: task?.title ?? "", detail: "", place: task?.place, summary: task, pending: item))
            } else {
                add(Need(task: nil, title: "", detail: "", place: nil, pending: item))
            }
        }
        for task in tasks.sorted(by: { $0.listsBefore($1) }) where task.needsOwner || !task.hasColumn && task.isOpen && task.displayState == "error" {
            add(Need(task: task.id, title: task.title, detail: "", place: task.place, failed: task.hasColumn ? task.failed : !task.needsOwner,
                     asks: task.needsOwner && task.asks, summary: task))
        }
        let reports = tasks.filter { ($0.hasColumn ? $0.newReport : $0.unread) && !seen.contains("task:\($0.id)") }
            .sorted { ($0.lastAt ?? 0, $0.id) > ($1.lastAt ?? 0, $1.id) }
        // The pinned first in Tasks only; Needs you and the widget keep their order.
        let open = tasks.filter(\.isOpen).sorted { $0.pinnedOpen != $1.pinnedOpen ? $0.pinnedOpen : $0.listsBefore($1, sort: sort) }
        let closed = tasks.filter { !$0.isOpen }.sorted { $0.listsBefore($1, sort: sort) }
        let later = tasks.filter { $0.later && !$0.newReport && ($0.isOpen ? !$0.underway && !$0.failed && !($0.hasColumn && $0.needsOwner) : true) }.sorted {
            if sort == .recent && !$0.isOpen { return ($0.lastAt ?? 0, $0.id) > ($1.lastAt ?? 0, $1.id) }
            return $0.listsBefore($1, sort: sort)
        }
        return HomeLists(needs: needs, reports: reports, open: open, closed: closed.filter { !$0.later }, later: later)
    }
}

enum RelativeTime {
    /// "now", "5m ago", "3h ago", "2d ago", as the Mac's rows say it.
    static func short(_ at: Int64, now: Date) -> String {
        let seconds = Int64(now.timeIntervalSince1970) - at / 1000
        if seconds < 60 { return L.home.now }
        if seconds < 3600 { return L.home.minutesAgo(String(seconds / 60)) }
        if seconds < 86400 { return L.home.hoursAgo(String(seconds / 3600)) }
        return L.home.daysAgo(String(seconds / 86400))
    }
}
