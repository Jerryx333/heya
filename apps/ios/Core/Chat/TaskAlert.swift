import Foundation

/// What the open task page tells the owner, by a buzz and a sound ( the turn ended;  「会话详情如果有新消息
/// 就震动一下，也支持声音提示…在设置里面支持关闭」).
enum TaskAlert: Equatable {
    /// A report, a review or heya's word came in.
    case message
    /// The turn ended.
    case done
    /// The turn ended in an error.
    case failed

    /// Settings → 新消息提醒; both on unless the owner turned them off.
    static let vibrateKey = "heya.taskAlert.vibrate"
    static let soundKey = "heya.taskAlert.sound"
}

/// One alert to play; `serial` tells two of the same kind apart.
struct TaskAlertEvent: Equatable {
    let kind: TaskAlert
    let serial: Int
}

/// The bits of the task page an alert compares before and after each read.
struct TaskAlertState: Equatable {
    let id: Int
    /// Read from heya, not the record kept on the phone (that one may be hours old) nor nothing yet.
    let fresh: Bool
    let status: String?
    let state: String?
    /// When the newest entry not the owner's own came in.
    let lastIncoming: Int64?
    /// Where the timeline was read from (the `from` of that read): when the owner reads further back, entries written late about old reports
    /// come in with new times, so that read alerts nothing (codex-sol 评审).
    let from: Int64?

    init(id: Int, detail: TaskDetail?, stale: Bool, from: Int64? = nil) {
        self.id = id
        fresh = detail != nil && !stale
        status = detail?.task.status
        state = detail?.task.displayState
        lastIncoming = detail?.timeline.lazy.filter(Self.incoming).map(\.at).max()
        self.from = from
    }

    /// Still at work: running, or stopping / closing, which heya shows as working until it is done (codex-sol 评审).
    var busy: Bool {
        status == "running" || (status == "stopping" || status == "closing") && state == "working"
    }

    /// Entries that are someone else's words: not the owner's, nor heya only changing who the task may hand work to.
    static func incoming(_ entry: TaskTimelineEntry) -> Bool {
        entry.kind != "owner" && entry.note != "allow"
    }

    /// The alert for going from `old` to this; nil on opening, on the kept record turning into the read one, and on
    /// another task.
    func alert(after old: TaskAlertState) -> TaskAlert? {
        guard old.id == id, old.fresh, fresh, old.from == from else { return nil }
        let ended = old.busy && status != nil && !busy
        if ended && state == "error" { return .failed }
        if let now = lastIncoming, now > (old.lastIncoming ?? .min) { return .message }
        return ended ? .done : nil
    }
}

/// Follows the page's state and says when to alert. A report and the turn's end usually come a read or two apart:
/// one buzz for both, not two in a row.
struct TaskAlertWatch {
    static let quiet: TimeInterval = 8
    private var last: TaskAlertState?
    private var alertedAt: Date?
    /// The owner closed or stopped the task here: its winding down is the owner's own doing, not news (    /// 「关闭会话不要震动」). Reopening lifts it.
    private(set) var hushed = false

    /// Takes `state` as what is already shown, without alerting.
    mutating func rebase(_ state: TaskAlertState) { last = state }

    mutating func hush(_ on: Bool = true) { hushed = on }

    mutating func see(_ state: TaskAlertState, now: Date = Date()) -> TaskAlert? {
        defer { last = state }
        guard !hushed, let old = last, let alert = state.alert(after: old) else { return nil }
        if let alertedAt, now.timeIntervalSince(alertedAt) < Self.quiet, alert != .failed { return nil }
        alertedAt = now
        return alert
    }
}
