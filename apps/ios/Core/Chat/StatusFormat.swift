import Foundation

/// Turns `GET /api/status` into labelled rows. The router's `statusData()` gets its own layout, worded like the
/// Discord `/status`; any other JSON (an older or newer server) still lays out: known keys get Chinese labels,
/// anything else shows as it is.
enum StatusFormat {
    struct Row: Equatable {
        let label: String
        let value: String
        /// Times, numbers and model names read better in Geist Mono.
        var mono: Bool = false
        /// A thin bar under the row: how full the context is, and where heya switches sessions.
        var meter: Meter? = nil
        /// A muted line under the row.
        var note: String? = nil
        /// A status dot before the value.
        var dot: Dot? = nil
    }

    struct Meter: Equatable {
        /// 0…1.
        let fraction: Double
        /// 0…1: the switch threshold.
        let mark: Double?
    }

    enum Dot: Equatable {
        /// Gray-green: running.
        case online
        /// Gray: starting, idle.
        case quiet
    }

    struct Section: Equatable {
        let title: String?
        let rows: [Row]
    }

    static func sections(_ report: StatusReport, calendar: Calendar = .current, now: Date = Date()) -> [Section] {
        switch report {
        case let .agent(status): return sections(status, calendar: calendar, now: now)
        case let .other(value): return sections(value, calendar: calendar, now: now)
        }
    }

    // MARK: The router's status

    static func sections(_ status: AgentStatus, calendar: Calendar = .current, now: Date = Date()) -> [Section] {
        var result: [Section] = []
        if let session = status.session {
            let agent = agentName(session.kind)
            var rows: [Row] = []
            rows.append(Row(label: L.status.state, value: session.status == "active" ? L.status.active : L.status.starting,
                            dot: session.status == "active" ? .online : .quiet))
            rows.append(Row(label: L.status.model, value: session.model ?? L.status.agentDefault(String(agent)), mono: session.model != nil))
            rows.append(Row(label: L.status.effort, value: session.effort ?? L.status.agentDefault(String(agent)), mono: session.effort != nil))
            rows.append(context(session))
            rows.append(Row(label: L.status.startedAt, value: session.createdAt.map { time($0, calendar: calendar, now: now) } ?? "—", mono: true))
            rows.append(Row(label: L.status.lastTurnAt, value: session.lastTurnAt.map { time($0, calendar: calendar, now: now) } ?? "—",
                            mono: session.lastTurnAt != nil))
            if let action = session.pendingAction {
                rows.append(Row(label: L.status.pendingAction, value: action == "new" ? L.status.newSession : action == "restart" ? L.status.restartSettings : action))
            }
            result.append(Section(title: L.status.session, rows: rows))
        } else {
            result.append(Section(title: L.status.session, rows: [Row(label: L.status.session, value: L.status.noSession)]))
        }

        let turn = status.turn
        result.append(Section(title: L.status.turn, rows: [
            Row(label: L.status.state, value: turn.inFlight > 0 ? L.status.inFlight(String(turn.inFlight)) : L.status.idle,
                dot: turn.inFlight > 0 ? .online : .quiet),
            Row(label: L.status.queued, value: L.status.messages(String(turn.queued))),
            Row(label: L.status.approvals, value: L.status.items(String(turn.approvals))),
            Row(label: L.status.questions, value: L.status.items(String(turn.questions))),
        ]))

        let tasks = status.tasks
        if tasks.total == 0 {
            result.append(Section(title: L.status.taskSessions, rows: [Row(label: L.status.taskSessions, value: L.status.none)]))
        } else {
            result.append(Section(title: L.status.taskSessions, rows: [
                Row(label: L.status.running, value: L.status.items(String(tasks.running))),
                Row(label: L.status.standingBy, value: L.status.items(String(tasks.idle))),
                Row(label: L.status.total, value: L.status.items(String(tasks.total))),
            ]))
        }
        return result
    }

    static func agentName(_ kind: String) -> String {
        switch kind {
        case "claude", "": return "Claude"
        default: return kind
        }
    }

    /// "约 84k / 200k（42%）", with a bar and the switch threshold, as the Discord `/status` puts it.
    static func context(_ session: AgentStatus.Session) -> Row {
        guard let used = session.contextTokens else {
            return Row(label: L.status.context, value: L.status.notCounted, note: threshold(session.contextRatio))
        }
        guard let window = session.windowTokens else {
            return Row(label: L.status.context, value: L.status.approxTokens(String(kilo(used))), note: threshold(session.contextRatio))
        }
        let share = Double(used) / Double(window)
        return Row(label: L.status.context, value: L.status.contextUsage(String(kilo(used)), String(kilo(window)), String(Int((share * 100).rounded()))),
                   meter: Meter(fraction: min(max(share, 0), 1), mark: session.contextRatio),
                   note: threshold(session.contextRatio))
    }

    private static func kilo(_ tokens: Int) -> Int { Int((Double(tokens) / 1000).rounded()) }

    private static func threshold(_ ratio: Double?) -> String? {
        ratio.map { L.status.contextThreshold(String(Int(($0 * 100).rounded()))) }
    }

    private static func time(_ millis: Int64, calendar: Calendar, now: Date) -> String {
        time(Date(timeIntervalSince1970: Double(millis) / 1000), calendar: calendar, now: now)
    }

    // MARK: Any other JSON

    static var labels: [String: String] { [
        "session": L.status.session, "agent": "Heya", "model": L.status.model, "effort": L.status.effort, "kind": L.status.kind, "status": L.status.state,
        "state": L.status.state, "createdAt": L.status.startedAt, "startedAt": L.status.startedAt, "lastTurnAt": L.status.lastTurnAt, "updatedAt": L.status.updatedAt,
        "endedAt": L.status.endedAt, "contextTokens": L.status.context, "windowTokens": L.status.contextWindow, "contextRatio": L.status.contextRatio,
        "pendingAction": L.status.pendingAction, "turn": L.status.turn, "round": L.status.turn, "inFlight": L.status.runningMessages, "queued": L.status.queued,
        "approvals": L.status.approvals, "questions": L.status.questions, "tasks": L.status.taskSessions, "running": L.status.running, "idle": L.status.standingBy,
        "defaults": L.status.defaults, "rotate": L.status.rotate, "id": L.status.identifier, "title": L.status.title, "dir": L.status.directory, "outlet": L.status.outlet,
        "phase": L.status.phase, "counts": L.status.counts,
    ] }

    /// Values the router uses, in words.
    static var words: [String: String] { [
        "active": L.status.active, "starting": L.status.starting, "running": L.status.running, "idle": L.status.idle, "done": L.status.finished, "closed": L.status.closed,
        "stopped": L.status.stoppedStatus, "new": L.status.newSession, "restart": L.status.restart, "claude": "Claude", "codex": "codex",
        "working": L.status.running, "waiting": L.status.needsYou, "paused": L.status.paused, "uncertain": L.status.uncertain,
    ] }

    static func label(_ key: String) -> String { labels[key] ?? key }

    /// Known keys first in a sensible order, then the rest alphabetically.
    static func orderedKeys(_ object: [String: JSONValue]) -> [String] {
        let preferred = ["session", "agent", "model", "effort", "kind", "status", "state", "contextTokens", "windowTokens",
                         "contextRatio", "createdAt", "startedAt", "lastTurnAt", "pendingAction", "turn", "round", "inFlight",
                         "queued", "approvals", "questions", "tasks"]
        return object.keys.sorted { a, b in
            let ia = preferred.firstIndex(of: a) ?? Int.max
            let ib = preferred.firstIndex(of: b) ?? Int.max
            return ia != ib ? ia < ib : a < b
        }
    }

    static func sections(_ value: JSONValue, calendar: Calendar = .current, now: Date = Date()) -> [Section] {
        guard case let .object(object) = value else {
            return [Section(title: nil, rows: [Row(label: L.status.state, value: text(value, key: "", calendar: calendar, now: now), mono: false)])]
        }
        var top: [Row] = []
        var sections: [Section] = []
        for key in orderedKeys(object) {
            let item = object[key] ?? .null
            switch item {
            case let .object(inner):
                sections.append(Section(title: label(key), rows: rows(inner, prefix: nil, calendar: calendar, now: now)))
            case let .array(elements) where elements.contains(where: { if case .object = $0 { return true } else { return false } }):
                for (i, element) in elements.enumerated() {
                    if case let .object(inner) = element {
                        sections.append(Section(title: "\(label(key)) \(i + 1)", rows: rows(inner, prefix: nil, calendar: calendar, now: now)))
                    } else {
                        sections.append(Section(title: "\(label(key)) \(i + 1)",
                                                rows: [Row(label: label(key), value: text(element, key: key, calendar: calendar, now: now), mono: false)]))
                    }
                }
            default:
                top.append(row(key, item, label: label(key), calendar: calendar, now: now))
            }
        }
        if !top.isEmpty { sections.insert(Section(title: nil, rows: top), at: 0) }
        return sections.filter { !$0.rows.isEmpty }
    }

    /// Nested objects inside a section are flattened as "外层 · 内层".
    private static func rows(_ object: [String: JSONValue], prefix: String?, calendar: Calendar, now: Date) -> [Row] {
        var out: [Row] = []
        for key in orderedKeys(object) {
            let name = prefix.map { "\($0) · \(label(key))" } ?? label(key)
            let item = object[key] ?? .null
            if case let .object(inner) = item {
                out += rows(inner, prefix: name, calendar: calendar, now: now)
            } else {
                out.append(row(key, item, label: name, calendar: calendar, now: now))
            }
        }
        return out
    }

    private static func row(_ key: String, _ value: JSONValue, label: String, calendar: Calendar, now: Date) -> Row {
        let mono: Bool
        switch value {
        case .number: mono = true
        case .string: mono = key == "model" || key == "dir"
        default: mono = false
        }
        return Row(label: label, value: text(value, key: key, calendar: calendar, now: now), mono: mono)
    }

    static func text(_ value: JSONValue, key: String, calendar: Calendar = .current, now: Date = Date()) -> String {
        switch value {
        case .null: return "—"
        case let .bool(flag): return flag ? L.status.yes : L.status.no
        case let .string(string): return words[string] ?? string
        case let .array(elements): return elements.isEmpty ? L.status.empty : elements.map { text($0, key: key, calendar: calendar, now: now) }.joined(separator: "、")
        case .object: return "…"
        case let .number(number):
            guard number.isFinite else { return "—" }
            if isTime(key), number > 1e11, number < 1e14 {
                return time(Date(timeIntervalSince1970: number / 1000), calendar: calendar, now: now)
            }
            if key.lowercased().contains("ratio"), number >= 0, number <= 1 { return "\(Int((number * 100).rounded()))%" }
            if key.lowercased().hasSuffix("tokens"), number >= 1000 { return L.status.approxTokens(String(Int((number / 1000).rounded()))) }
            if number.rounded() == number, abs(number) < 1e15 { return String(Int64(number)) }
            return abs(number) < 1e15 ? String(format: "%.2f", number) : String(number)
        }
    }

    private static func isTime(_ key: String) -> Bool {
        key.hasSuffix("At") || key == "time" || key == "since" || key == "serverTime"
    }

    private static func time(_ date: Date, calendar: Calendar, now: Date) -> String {
        return ClockFormat.stamp(date, calendar.isDate(date, inSameDayAs: now) ? "HH:mm" : L.status.dateFormat, calendar: calendar)
    }
}
