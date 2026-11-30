import Foundation

/// A task's subtasks board: four fixed groups — 轮到你 / 在做 / 在等别的 / 做完了 — in that order,
/// each child in one of them, an empty group left out. A child still has no page of its own.
struct TaskBoardCounts: Equatable {
    var you = 0
    var running = 0
    var waiting = 0
    var done = 0

    var total: Int { you + running + waiting + done }

    init(you: Int = 0, running: Int = 0, waiting: Int = 0, done: Int = 0) {
        self.you = you; self.running = running; self.waiting = waiting; self.done = done
    }

    init(children: [TaskChild]) {
        for child in children { add(child) }
    }

    init(_ counts: TaskChildCounts) {
        you = counts.you; running = counts.running; waiting = counts.waiting; done = counts.done
    }

    mutating func add(_ child: TaskChild) {
        switch child.boardLane {
        case "you": you += 1
        case "running": running += 1
        case "waiting": waiting += 1
        default: done += 1
        }
    }

    func count(_ lane: String) -> Int {
        switch lane {
        case "you": return you
        case "running": return running
        case "waiting": return waiting
        default: return done
        }
    }
}

extension TaskChild {
    /// The board's group: a closed child is done, whatever its column.
    var boardLane: String {
        switch column {
        case "you", "running", "waiting": return column
        default: return "done"
        }
    }

    /// A card's word at its top right: why it is in 轮到你 when that says something, else its group. A card in
    /// The board words follow the service reason, with the older-server fallback.
    /// A child that asks its parent first  waits in 在等别的, but its card still says 在问主任务.
    var boardWord: String {
        switch boardLane {
        case "you":
            switch reason {
            case "card": return L.task.childCard
            case "halfway": return L.task.boardHalfwayState
            case "error": return L.task.childError
            case "undelivered": return L.task.childUndelivered
            case "stuck", "quiet-stuck", "long-command": return L.task.childStuck
            case "decide", "do", "reopened": return state
            default: return L.task.childCard
            }
        case "waiting":
            if reason == "decide" || reason == "do" { return L.task.childAsks }
        default: break
        }
        return TaskBoard.groupName(boardLane)
    }

    /// What a 在做 card says instead of a quiet age while it left something running:
    /// what runs and for how long. Only 在做; a card in 在等别的 waits on something else.
    func boardBackground(now: Date) -> String? {
        guard boardLane == "running", let item = background.first else { return nil }
        let elapsed = TaskBackgroundText.elapsed(Int64(now.timeIntervalSince1970 * 1000) - item.startedAt)
        return L.task.boardBackground(item.label, elapsed)
    }

    /// The card's quiet time (: only 在做, never 在等别的) or none for a child from an older heya;
    /// gray from 15 minutes, the accent and 「卡住」 from 30, in whole hours once it is an hour or more.
    /// Nothing running: background work says what runs instead, and a turn under way is
    /// not quiet.
    func boardQuiet(now: Date) -> (text: String, stuck: Bool)? {
        guard boardLane == "running", background.isEmpty, reason != "running", let last = lastActionAt, last > 0 else { return nil }
        let quiet = now.timeIntervalSince1970 - Double(last) / 1000
        guard quiet >= TaskBoard.quietAfter else { return nil }
        let minutes = Int(quiet / 60), hours = minutes / 60
        if quiet >= TaskBoard.stuckAfter {
            return (hours > 0 ? L.task.boardStuckHours(hours) : L.task.boardStuck(minutes), true)
        }
        return (hours > 0 ? L.task.boardQuietHours(hours) : L.task.boardQuiet(minutes), false)
    }
}

enum TaskBoard {
    /// 15 minutes: gray 「N 分钟没动静」; 30: the accent 「卡住 N 分钟」.
    static let quietAfter: TimeInterval = 15 * 60
    static let stuckAfter: TimeInterval = 30 * 60

    /// The four groups in the order the board draws them.
    static let lanes = ["you", "running", "waiting", "done"]

    static func groupName(_ lane: String) -> String {
        switch lane {
        case "you": return L.task.boardYou
        case "running": return L.task.boardRunning
        case "waiting": return L.task.boardWaiting
        default: return L.task.boardDone
        }
    }

    /// The total bar's and legend's order, as the design has it: done, running, you, waiting.
    static let legendLanes = ["done", "running", "you", "waiting"]

    /// A legend's short name: 做完, not 做完了, as the bar's row is short.
    static func legendName(_ lane: String) -> String {
        lane == "done" ? L.task.boardLegendDone : groupName(lane)
    }

    /// The folded-line parts: each non-empty group, in board order.
    static func foldedParts(_ counts: TaskBoardCounts) -> [String] {
        lanes.filter { counts.count($0) > 0 }.map { L.task.boardLegend(groupName($0), counts.count($0)) }
    }
}

/// Pure presentation shared by the board and the record header; dates are supplied by their timelines.
enum TaskDispatchActivity {
    static let cardLimit = 3

    static func running(_ dispatches: [SeatDispatch], task: Int) -> [SeatDispatch] {
        dispatches.filter { $0.owner.kind == "task" && $0.owner.task == task && $0.state == "running" }
            .sorted {
                if $0.startedAt != $1.startedAt { return $0.startedAt < $1.startedAt }
                return $0.seat.utf8.lexicographicallyPrecedes($1.seat.utf8)
            }
    }

    static func seatRow(_ dispatch: SeatDispatch, seat: Seat?, alongside: Bool = false, now: Date) -> (text: String, quiet: Bool) {
        let label = seat?.modelLabel ?? dispatch.seat
        let activity = line(dispatch, alongside: alongside, now: now)
        return (L.dispatchActivity.seatRow(label.isEmpty ? L.api.unknown : label, line: activity.text), activity.quiet)
    }

    static func minutes(since at: Int64, now: Date) -> Int {
        max(0, Int((now.timeIntervalSince1970 - Double(at) / 1000) / 60))
    }

    static func line(_ dispatch: SeatDispatch, alongside: Bool = false, now: Date) -> (text: String, quiet: Bool) {
        let idle = dispatch.activity.map { minutes(since: $0.lastAt, now: now) } ?? 0
        let quiet = idle >= 5
        let duration = L.dispatchActivity.duration(quiet ? idle : minutes(since: dispatch.startedAt, now: now), quiet: quiet)
        guard let step = dispatch.activity?.steps.first else { return (duration, quiet) }
        return (L.dispatchActivity.line(step.text, duration: duration, alongside: alongside), quiet)
    }

    static func steps(_ dispatch: SeatDispatch, now: Date) -> [String] {
        (dispatch.activity?.steps.prefix(5) ?? []).map { L.dispatchActivity.step($0.text, minutes: minutes(since: $0.at, now: now)) }
    }
}
