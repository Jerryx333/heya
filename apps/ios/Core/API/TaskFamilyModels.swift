import Foundation

/// A listed parent's direct children by group: `done` counts closed ones too, `total` is all four.
struct TaskChildCounts: Equatable, Decodable {
    let you: Int
    let running: Int
    let waiting: Int
    let done: Int
    let total: Int

    init(you: Int, running: Int, waiting: Int, done: Int, total: Int? = nil) {
        self.you = you; self.running = running; self.waiting = waiting; self.done = done
        self.total = total ?? you + running + waiting + done
    }

    enum CodingKeys: String, CodingKey { case you, running, waiting, done, total }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let you = c.integer(.you), let running = c.integer(.running), let waiting = c.integer(.waiting),
              let done = c.integer(.done) else {
            throw DecodingError.dataCorruptedError(forKey: .total, in: c, debugDescription: "child counts without all four groups")
        }
        self.init(you: you, running: running, waiting: waiting, done: done, total: c.integer(.total))
    }
}

/// A task another started, as its parent shows it. `column` is you, running, waiting, done or closed (you in
/// `childNeeds`, absent from older servers); `reason` why: card, error, stuck, long-command, quiet-stuck, decide, do…
struct TaskChild: Equatable, Decodable, Identifiable {
    let id: Int
    let title: String
    var column = ""
    let reason: String
    /// On a parent's page, its row opened: how far it got, what it does now, where it is stuck, on which
    /// computer. Never its prompt nor its seat.
    var plan: (done: Int, total: Int)? = nil
    var why: String? = nil
    var step: String? = nil
    var stuck: String? = nil
    var machine: String? = nil
    /// What it left running: a card in 在做 says this instead of a quiet age while anything does; empty
    /// from an older server.
    var background: [TaskBackground] = []
    /// When it last did anything: its turn, latest step, report or plan. The board ages a card by it; nil
    /// from an older server.
    var lastActionAt: Int64? = nil

    init(id: Int, title: String, column: String = "", reason: String) {
        self.id = id; self.title = title; self.column = column; self.reason = reason
    }

    enum CodingKeys: String, CodingKey { case id, title, column, reason, plan, why, step, stuck, machine, background, lastActionAt }
    private struct Plan: Decodable { let done: Int; let total: Int }

    static func == (a: TaskChild, b: TaskChild) -> Bool {
        a.id == b.id && a.title == b.title && a.column == b.column && a.reason == b.reason && a.plan?.done == b.plan?.done
            && a.why == b.why && a.plan?.total == b.plan?.total && a.step == b.step && a.stuck == b.stuck && a.machine == b.machine
            && a.background == b.background && a.lastActionAt == b.lastActionAt
    }

    /// Older servers leave `column` out in `childNeeds`: the synthesized decoder would fail the whole entry for it.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id)
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        column = c.lenient(String.self, .column) ?? ""
        reason = try c.decode(String.self, forKey: .reason)
        if let plan = c.lenient(Plan.self, .plan), plan.total > 0 { self.plan = (plan.done, plan.total) }
        why = c.lenient(String.self, .why)
        step = c.lenient(String.self, .step)
        stuck = c.lenient(String.self, .stuck)
        machine = c.lenient(String.self, .machine)
        background = (c.lenient([Lossy<TaskBackground>].self, .background) ?? []).compactMap(\.value)
        lastActionAt = c.millis(.lastActionAt)
    }

    /// The opened row's lines, in plain words.
    var detail: [String] {
        var lines: [String] = []
        if let plan { lines.append(L.task.childPlan(plan.done, plan.total)) }
        if let step, !step.isEmpty { lines.append(step) }
        if let stuck, !stuck.isEmpty { lines.append(stuck) }
        if let machine, !machine.isEmpty { lines.append(L.task.childOn(machine)) }
        return lines.isEmpty ? [state] : lines
    }

    /// Its word: why it waits on the owner, or its column. A child that asks its parent first  waits
    /// in 在等别的, but its word still says 在问主任务; other children there say their group's name.
    /// column=you 时 decide/do/reopened 写 要你定/要你做/重新打开了。
    var state: String {
        if column == "you" {
            switch reason {
            case "decide": return L.home.decideStatus
            case "do": return L.home.doStatus
            case "reopened": return L.task.childReopened
            default: break
            }
        }
        switch reason {
        case "card": return L.task.childCard
        case "error": return L.task.childError
        case "undelivered" where column == "you" || column.isEmpty: return L.task.childUndelivered
        case "stuck", "quiet-stuck", "long-command": return L.task.childStuck
        case "decide", "do":
            if column.isEmpty || column == "waiting" { return L.task.childAsks }
        default: break
        }
        switch column {
        case "you": return L.task.childYou
        case "running": return L.task.childRunning
        case "waiting": return L.task.childWaiting
        case "closed": return L.task.childClosed
        default: return L.task.childDone
        }
    }
    /// How far its plan got, as its row says it: 4/6; nil without a plan.
    var progress: String? { plan.map { "\($0.done)/\($0.total)" } }
    /// It waits on the owner, not on its parent's answer.
    var needsOwner: Bool { column == "you" }
}

struct TaskActivityWho: Equatable, Decodable, Identifiable {
    let id: Int
    let title: String
}

struct TaskActivityAction: Equatable, Decodable, Identifiable {
    struct Body: Equatable, Decodable {
        let text: String?
        let id: String?
        let action: String?
    }
    let id: String
    let label: String
    let method: String
    let path: String
    let body: Body?
    let messageId: String?
}

/// The line under a task's title, worked out by the server from the same facts as the list's column.
struct TaskActivity: Equatable, Decodable {
    let kind: String
    var step: String? = nil
    var label: String? = nil
    var startedAt: Int64? = nil
    var count: Int? = nil
    /// Whether it is at work now: a turn under way or work it left running, whatever `kind` says. Nil from
    /// an older server, whose `working`/`background` kinds decide instead.
    var moving: Bool? = nil
    /// `child`: the subtask it waits on, and what that one does now.
    var id: Int? = nil
    var title: String? = nil
    var background: [TaskBackground] = []
    /// `you`: why the owner is waited on, and how many cards.
    var reason: String? = nil
    var cards: Int? = nil
    var decide: Bool? = nil
    var who: TaskActivityWho? = nil
    var why: String? = nil
    var moreChildren: Int? = nil
    var actions: [TaskActivityAction] = []
    /// `quiet`: how long nothing moved, and whether that is past the stuck limit.
    var since: Int64? = nil
    var minutes: Int? = nil
    var stuck: Bool? = nil

    enum CodingKeys: String, CodingKey {
        case kind, step, label, startedAt, count, moving, id, title, background, reason, cards, decide, who, why, moreChildren, actions, since, minutes, stuck
    }

    init(kind: String, step: String? = nil, label: String? = nil, startedAt: Int64? = nil, count: Int? = nil, moving: Bool? = nil,
         id: Int? = nil, title: String? = nil, background: [TaskBackground] = [], reason: String? = nil, cards: Int? = nil,
         decide: Bool? = nil, minutes: Int? = nil, stuck: Bool? = nil) {
        self.kind = kind; self.step = step; self.label = label; self.startedAt = startedAt; self.count = count; self.moving = moving
        self.id = id; self.title = title; self.background = background; self.reason = reason; self.cards = cards; self.decide = decide
        self.minutes = minutes; self.stuck = stuck
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = c.lenient(String.self, .kind) ?? ""
        step = c.lenient(String.self, .step)
        label = c.lenient(String.self, .label)
        startedAt = c.millis(.startedAt)
        count = c.integer(.count)
        moving = c.lenient(Bool.self, .moving)
        id = c.integer(.id)
        title = c.lenient(String.self, .title)
        background = (c.lenient([Lossy<TaskBackground>].self, .background) ?? []).compactMap(\.value)
        reason = c.lenient(String.self, .reason)
        cards = c.integer(.cards)
        decide = c.lenient(Bool.self, .decide)
        who = c.lenient(TaskActivityWho.self, .who)
        why = c.lenient(String.self, .why)
        moreChildren = c.integer(.moreChildren)
        actions = (c.lenient([Lossy<TaskActivityAction>].self, .actions) ?? []).compactMap(\.value)
        since = c.millis(.since)
        minutes = c.integer(.minutes)
        stuck = c.lenient(Bool.self, .stuck)
    }
}
