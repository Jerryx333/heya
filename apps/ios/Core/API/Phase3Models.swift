import Foundation

struct TaskStep: Equatable, Decodable {
    let summary: String
    let at: Int64
}

/// A command a task runs in the background, which goes on after the turn ends and the task stands by.
struct TaskBackground: Equatable, Decodable {
    let label: String
    let startedAt: Int64
    /// `command` or `agent` (a background subagent); nil from an older daemon, which lists commands only.
    var kind: String? = nil
    /// A command left up on purpose (a dev server, a watcher) or up past an hour: listed, but no work under way.
    var service: Bool? = nil
}

/// What a task's session really runs on, read from its transcript (the detail's only). `switchedFrom` is set while
/// that model is the one Opus's safeguards put in instead:  ran on Opus 4.8 at low that way, unseen.
struct TaskActual: Equatable, Decodable {
    let model: String
    let effort: String?
    let switchedFrom: String?

    enum CodingKeys: String, CodingKey { case model, effort, switched }
    private enum SwitchedKeys: String, CodingKey { case from }

    init(model: String, effort: String? = nil, switchedFrom: String? = nil) {
        self.model = model
        self.effort = effort
        self.switchedFrom = switchedFrom
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        model = try c.decode(String.self, forKey: .model)
        effort = c.lenient(String.self, .effort)
        switchedFrom = (try? c.nestedContainer(keyedBy: SwitchedKeys.self, forKey: .switched))?.lenient(String.self, .from)
    }

    /// As the Mac says it: "Opus 5.5 · max", "Opus 4.8（被安全机制换的）· low".
    var label: String {
        var text = Self.name(model)
        if switchedFrom != nil { text += L.api.switched }
        if let effort, !effort.isEmpty { text += (switchedFrom == nil ? " · " : "· ") + effort }
        return text
    }

    /// A model ID as people say it: claude-opus-4-8 is Opus 4.8, gpt-6.1-sol is GPT-6.1-Sol; anything else as it is.
    static func name(_ id: String) -> String {
        let lower = id.lowercased()
        if let match = lower.wholeMatch(of: #/(?:claude-)?(opus|sonnet|haiku|fable)(?:-(\d+)(?:-(\d{1,2}))?)?(?:-\d{8})?/#) {
            var name = match.1.prefix(1).uppercased() + match.1.dropFirst()
            if let major = match.2 {
                name += " \(major)"
                if let minor = match.3 { name += ".\(minor)" }
            }
            return name
        }
        if lower.hasPrefix("gpt-"), lower.count > 4 {
            let parts = lower.dropFirst(4).split(separator: "-", omittingEmptySubsequences: false).map { part in
                part.first?.isLetter == true ? part.prefix(1).uppercased() + part.dropFirst() : String(part)
            }
            return "GPT-" + parts.joined(separator: "-")
        }
        return id
    }
}

extension TaskSummary: Identifiable {
    var canSend: Bool { status == "running" || status == "idle" }
    var canReopen: Bool { status == "closed" || status == "stopped" }
    /// Standing by, yet what it started still runs: not done.
    /// A server it left up is not.
    /// A failed turn is not under way, whatever it left behind: Needs you has it, as on the Mac.
    var stillRunning: Bool { status == "idle" && displayState != "error" && background.contains { $0.service != true } }
    /// A report said on the way while what the turn started runs on, asking nothing: the task wakes by itself when
    /// that ends, so it stays in Running and is no new report yet, as the Mac's `Task.Interim` (    /// 「任务跳上来又自己跳下去」).
    var interim: Bool { stillRunning && displayState == "done" && !decide }
    /// A report to read: unseen and not interim.
    /// With the server's column, a report while it is still 进行中 is not news yet, as on the Mac.
    var unread: Bool { unseen && !interim && !(hasColumn && column == "running") }
    /// Shown as working: running, or standing by with commands still running.
    var looksWorking: Bool { status == "running" || stillRunning }
    var statusLabel: String { stillRunning ? L.api.backgroundRunning : Self.label(status) }
    static func label(_ status: String) -> String {
        switch status {
        case "running": return L.api.taskWorking
        case "idle": return L.api.taskIdle
        case "closing": return L.api.taskClosing
        case "stopping": return L.api.taskStopping
        case "closed": return L.api.taskClosed
        case "stopped": return L.api.taskStopped
        default: return L.api.unknownState
        }
    }
}

/// One match of `GET /api/search`: words in the main chat (`chat`: `id` is the event, `who` owner or heya) or
/// an entry of a task's timeline (`task`: `task`, its `title`, `who` the entry's kind); `text` is the match on one
/// line, cut around it.
struct SearchHit: Equatable, Decodable {
    let kind: String
    var id: Int64? = nil
    var task: Int? = nil
    var title: String? = nil
    var status: String? = nil
    var dir: String? = nil
    let at: Int64
    let who: String
    let text: String
}

struct SearchResult: Equatable, Decodable {
    let hits: [SearchHit]
    let total: Int
}

struct TaskUndo: Equatable, Codable {
    var mode: String? = nil
    let supported: Bool
    var request: String? = nil
    var revision: String? = nil
    var tools: [String] = []
    var reason: String? = nil
    var autoWakeups: Int? = nil
}

struct TaskUndoOffer: Equatable, Decodable {
    let supported: Bool
    var request: String? = nil
    var revision: String? = nil
    var tools: [String] = []
    var reason: String? = nil
    var autoWakeups: Int? = nil
    var step: TaskUndo? = nil
    var turn: TaskUndo? = nil
    var turnOffer: TaskUndo { turn ?? TaskUndo(mode: "turn", supported: supported, request: request, revision: revision, tools: tools, reason: reason, autoWakeups: autoWakeups) }
}

struct TaskDetail: Equatable, Decodable {
    var autopilot: TaskAutopilot? = nil
    var undo: TaskUndoOffer? = nil
    let task: TaskSummary
    let timeline: [TaskTimelineEntry]
}

struct TaskTimelineEntry: Equatable, Decodable {
    let kind: String
    let at: Int64
    let text: String
    /// Reports only: the changes heya checked in the repository, as heya wrote them.
    var changes: String? = nil
    var attachments: [EventAttachment]? = nil
    /// `heya` and `owner` entries: the request's handle, the same as the queue frame's `id`.
    var id: Int64? = nil
    /// `heya` and `owner` entries: queued, sending, sent, answered, interrupted, uncertain.
    var status: String? = nil
    /// `heya` entries heya added to a running task: `relay` passed something on, `allow` changed
    /// who it may hand work to (then `text` is the new list only). The first `heya` entry (the brief) has none, nor
    /// does an older daemon.
    var note: String? = nil
    /// The owner's chat message that heya was answering when it added this, when it was in that round.
    var cause: TaskEntryCause? = nil
    /// `report` and `review` entries: what the owner's words name to answer this one.
    var ref: String? = nil
    /// `owner` entries: the report (or heya's word on one) these words answer; only `ref` once it left the page.
    var reply: TaskReply? = nil
    /// `report` entries: the command it hands to heya under 「交给 heya：」; a button sends it to the main chat.
    var handoff: String? = nil
}

/// A report, or heya's word on one, that the owner's words in a task answer.
struct TaskReply: Equatable, Decodable {
    let ref: String
    var kind: String? = nil
    var at: Int64? = nil
    /// The start of its words, on one line.
    var text: String? = nil
    /// The part of it the owner selected to answer, whole; nil when they answered all of it.
    var quote: String? = nil
}

extension TaskReply {
    /// The entry to answer, from the timeline, or only `quote` of it, what the owner selected.
    init(_ entry: TaskTimelineEntry, quote: String? = nil) {
        let part = quote.map { String($0.trimmingCharacters(in: .whitespacesAndNewlines).prefix(2000)) }
        self.init(ref: entry.ref ?? "", kind: entry.kind, at: entry.at,
                  text: entry.text.split(whereSeparator: \.isWhitespace).joined(separator: " "),
                  quote: part?.isEmpty == false ? part : nil)
    }
}

/// The owner's message in the chat (an `in` event) that led heya to add a task entry.
struct TaskEntryCause: Equatable, Decodable {
    let eventId: Int64
    let at: Int64
}

extension TaskTimelineEntry {
    /// What heya did, for an entry shown as a muted line instead of a message; nil for any other entry.
    var noteLead: String? {
        guard kind == "heya" else { return nil }
        switch note {
        case "relay": return L.api.noteRelay
        case "allow": return L.api.noteAllow
        default: return nil
        }
    }

    /// "heya 补充：…" or "heya 改了派单名单：…", the whole text.
    var noteLine: String? { noteLead.map { L.api.noteLine($0, text: text) } }

    /// "你在聊天 14:05 说的" (local time; with the day when not today), when the entry has a cause.
    func causeLine(now: Date = Date(), calendar: Calendar = .current) -> String? {
        guard noteLead != nil, let cause else { return nil }
        let date = Date(timeIntervalSince1970: Double(cause.at) / 1000)
        let parts = calendar.dateComponents([.month, .day, .hour, .minute], from: date)
        let time = ClockFormat.time(hour: parts.hour ?? 0, minute: parts.minute ?? 0)
        let when = calendar.isDate(date, inSameDayAs: now) ? time : L.api.monthDayTime(parts.month ?? 0, day: parts.day ?? 0, time: time)
        return L.api.causeLine(when)
    }
}

/// `reopen`: a closed or stopped task opens again, on its old conversation when heya can go on with it.
enum TaskAction: String { case stop, close, reopen, warm }

extension TaskTimelineEntry {
    /// The word over the owner's message, as on the Mac (`entryState`): what the turn did with it.
    var stateWord: String? {
        switch status {
        case "sending", "sent": return L.api.workingOnThis
        case "interrupted", "uncertain": return L.api.interrupted
        case "queued": return L.api.queued
        default: return nil
        }
    }
}
enum TaskMessageSource: String, Encodable { case composer, action }
struct TaskMessage: Encodable { let clientId: String; let text: String; var source: TaskMessageSource? = nil; var attachments: [String]? = nil; var reply: String? = nil; var quote: String? = nil }
/// `PUT /api/tasks/<id>/seat`: what the task's next turn runs on; `resume` false when a new session starts.
struct TaskSeatChange: Codable, Equatable {
    var seat: String
    var effort: String?
    /// This task's own model on the seat; nil: the seat's.
    var model: String? = nil
    /// The owner's yes to a seat billed by use, for this task only; nil (left out) otherwise, as an older
    /// server refuses the field.
    var meteredOk: Bool? = nil
}
struct TaskSeatSwitched: Decodable, Equatable {
    let seat: String
    let effort: String?
    let changed: Bool
    let resume: Bool
}

/// The body of a cross-computer exact task's model change: `{"selection":{model,effort}}`.
struct TaskSelectionChange: Encodable, Equatable {
    var selection: TaskSelection
    /// The owner confirmed a model that computer runs only billed by use: this task, this switch only.
    var meteredOk: Bool? = nil
}

/// A cross-computer exact task's model after a change; the computer running it has it or gets it.
struct TaskSelectionSwitched: Decodable, Equatable {
    let selection: TaskSelection
    let changed: Bool
}

struct TaskMutation: Decodable {
    var text: String? = nil
    /// Undo only: the images of the owner's message a whole turn took back.
    var attachments: [String]? = nil
    let requestId: String?
    let status: String?
    let error: String?
    /// Reopen only: false when heya could not go on with the old conversation, said in `note`.
    var resumed: Bool? = nil
    var note: String? = nil
    var isConflict: Bool { error == "task-state" }
}

struct MemoryCard: Equatable, Decodable, Identifiable {
    let id: Int
    let kind: String
    let subject: String
    let content: String
    let when: String?
    let createdAt: Int64
    let hits: Int
    let lastHitAt: Int64?
    let archivedAt: Int64?
    let purgeAt: Int64?

    func remainingDays(now: Date = Date()) -> Int {
        guard let purgeAt else { return 0 }
        return max(0, Int(ceil((Double(purgeAt) / 1000 - now.timeIntervalSince1970) / 86400)))
    }
    var kindLabel: String {
        switch kind {
        case "preference": return L.api.preference
        case "fact": return L.api.fact
        case "event": return L.api.event
        default: return L.api.unknownKind
        }
    }
}
struct MemoryList: Decodable { let cards: [MemoryCard] }
struct MemoryResponse: Decodable { let card: MemoryCard }
struct MemoryPatch: Encodable {
    var kind: String?
    var subject: String?
    var content: String?
    var when: String?
}

struct TerminalScreen: Decodable { let session: String; let text: String; let at: Int64 }
struct TerminalEnded: Decodable {
    let reason: String
    var message: String {
        switch reason {
        case "replaced": return L.api.terminalReplaced
        case "gone": return L.api.sessionEnded
        case "closed": return L.api.heyaClosed
        default: return L.api.terminalEnded
        }
    }
}
