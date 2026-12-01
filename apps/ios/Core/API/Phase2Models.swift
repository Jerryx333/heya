import Foundation

// Phase 2 payloads (contract drafts 2a and 2b). Decoding is lenient like `ChatEvent`: a field of the wrong type
// counts as missing, unknown values are kept as `.unknown`, and only the IDs a card cannot do without are required.

/// `out` events of type `approval` carry this.
struct ApprovalInfo: Equatable, Decodable {
    let id: String
    /// The tool heya wants to use, e.g. `Bash`.
    let tool: String
    /// The arguments, redacted by the server, at most 500 characters.
    let preview: String
    let expiresAt: Int64?
    /// Set when a task session asked, not heya's main session.
    let task: Int?
    /// One line saying what the step does (for Bash, its description), when the server has one.
    let summary: String?
    /// The name of the guard rule that stopped the step (say, 递归删除), when one did.
    let label: String?
    /// Why the owner is asked, in plain words: the rule it hit and what the step would do. Older servers send none.
    let why: String?
    /// A Bash command by itself, shown instead of `preview` (2026-10-27).
    let command: String?
    /// Plain lines shown instead of `preview`: what it deletes, the file, one line per argument. May be empty;
    /// nil from older servers.
    let detail: String?

    init(id: String, tool: String = "", preview: String = "", expiresAt: Int64? = nil, task: Int? = nil, summary: String? = nil,
         label: String? = nil, why: String? = nil, command: String? = nil, detail: String? = nil) {
        self.id = id
        self.tool = tool
        self.preview = preview
        self.expiresAt = expiresAt
        self.task = task
        self.summary = summary
        self.label = label
        self.why = why
        self.command = command
        self.detail = detail
    }

    enum CodingKeys: String, CodingKey { case id, tool, preview, expiresAt, task, summary, label, why, command, detail }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let id = c.lenient(String.self, .id), !id.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "approval without id")
        }
        self.id = id
        tool = c.lenient(String.self, .tool) ?? ""
        preview = c.lenient(String.self, .preview) ?? ""
        expiresAt = c.millis(.expiresAt)
        task = c.integer(.task)
        func line(_ key: CodingKeys) -> String? {
            c.lenient(String.self, key).flatMap {
                let line = $0.trimmingCharacters(in: .whitespacesAndNewlines)
                return line.isEmpty ? nil : line
            }
        }
        summary = line(.summary)
        label = line(.label)
        why = line(.why)
        command = line(.command)
        detail = c.lenient(String.self, .detail)
    }
}

struct QuestionOption: Equatable, Decodable {
    let label: String
    let description: String

    init(label: String, description: String = "") {
        self.label = label
        self.description = description
    }

    enum CodingKeys: String, CodingKey { case label, description }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        label = c.lenient(String.self, .label) ?? ""
        description = c.lenient(String.self, .description) ?? ""
    }
}

struct QuestionItem: Equatable, Decodable {
    /// The question; for a plan, the plan itself in Markdown.
    let question: String
    /// A short label for the question (may be empty).
    let header: String
    let options: [QuestionOption]
    let multiSelect: Bool

    init(question: String, header: String = "", options: [QuestionOption] = [], multiSelect: Bool = false) {
        self.question = question
        self.header = header
        self.options = options
        self.multiSelect = multiSelect
    }

    enum CodingKeys: String, CodingKey { case question, header, options, multiSelect }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        question = c.lenient(String.self, .question) ?? ""
        header = c.lenient(String.self, .header) ?? ""
        options = (c.lenient([Lossy<QuestionOption>].self, .options) ?? []).compactMap(\.value)
        multiSelect = c.lenient(Bool.self, .multiSelect) ?? false
    }
}

/// `out` events of type `question` carry this: one sub-question of an ask, or the one item of a plan.
struct QuestionInfo: Equatable, Decodable {
    enum Kind: Equatable {
        case ask
        case plan
        case unknown(String)

        init(raw: String) {
            switch raw {
            case "ask": self = .ask
            case "plan": self = .plan
            default: self = .unknown(raw)
            }
        }
    }

    let id: String
    let index: Int
    let kind: Kind
    let item: QuestionItem
    let expiresAt: Int64?

    init(id: String, index: Int = 0, kind: Kind = .ask, item: QuestionItem, expiresAt: Int64? = nil) {
        self.id = id
        self.index = index
        self.kind = kind
        self.item = item
        self.expiresAt = expiresAt
    }

    enum CodingKeys: String, CodingKey { case id, index, kind, item, expiresAt }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let id = c.lenient(String.self, .id), !id.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "question without id")
        }
        self.id = id
        index = max(0, c.integer(.index) ?? 0)
        kind = Kind(raw: c.lenient(String.self, .kind) ?? "ask")
        item = c.lenient(QuestionItem.self, .item) ?? QuestionItem(question: "")
        expiresAt = c.millis(.expiresAt)
    }
}

/// Sent with a late answer (`POST /api/messages`), and possibly echoed on its `in` event.
struct MessageQuote: Codable, Equatable {
    let target: String
    let id: String
    let index: Int?

    init(target: String = "question", id: String, index: Int?) {
        self.target = target
        self.id = id
        self.index = index
    }

    enum CodingKeys: String, CodingKey { case target, id, index }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let id = c.lenient(String.self, .id) else {
            throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "quote without id")
        }
        self.id = id
        target = c.lenient(String.self, .target) ?? ""
        index = c.integer(.index)
    }
}

/// One entry of `GET /api/pending`: an approval without a result, or one sub-question of an unfinished question.
struct PendingItem: Equatable, Decodable {
    let target: Decision.Target
    let id: String
    let index: Int?
    let outlet: ChatEvent.Outlet?
    let createdAt: Int64?
    let expiresAt: Int64?
    /// The card's `out` event, for jumping to it in the chat.
    let eventId: Int64?
    let approval: ApprovalInfo?
    let question: QuestionInfo?
    /// Sub-questions only: answered already, listed until the rest of the question is answered.
    let answered: Bool
    /// The task that asked; nil for heya's own.
    let task: Int?
    /// The subtask that asked, when `task` is its top ancestor, which shows the card; nil for the task's own.
    let child: Int?

    init(target: Decision.Target, id: String, index: Int? = nil, outlet: ChatEvent.Outlet? = nil, createdAt: Int64? = nil,
         expiresAt: Int64? = nil, eventId: Int64? = nil, approval: ApprovalInfo? = nil, question: QuestionInfo? = nil,
         answered: Bool = false, task: Int? = nil, child: Int? = nil) {
        self.target = target
        self.id = id
        self.index = index
        self.outlet = outlet
        self.createdAt = createdAt
        self.expiresAt = expiresAt
        self.eventId = eventId
        self.approval = approval
        self.question = question
        self.answered = answered
        self.task = task
        self.child = child
    }

    enum CodingKeys: String, CodingKey { case target, id, index, outlet, createdAt, expiresAt, eventId, approval, question, answered, task, child }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let id = c.lenient(String.self, .id), !id.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "pending item without id")
        }
        self.id = id
        target = Decision.Target(raw: c.lenient(String.self, .target) ?? "")
        index = c.integer(.index)
        outlet = c.lenient(String.self, .outlet).map(ChatEvent.Outlet.init(raw:))
        createdAt = c.millis(.createdAt)
        expiresAt = c.millis(.expiresAt)
        eventId = c.millis(.eventId)
        approval = c.lenient(ApprovalInfo.self, .approval)
        question = c.lenient(QuestionInfo.self, .question)
        answered = c.lenient(Bool.self, .answered) ?? false
        let shown = c.integer(.task) ?? approval?.task
        task = shown
        // An approval names the subtask itself when the item names its parent.
        if let named = c.integer(.child) { child = named }
        else if let asker = approval?.task, asker != shown { child = asker }
        else { child = nil }
    }

    /// The cards a task's page shows, parted: those under a listed subtask's row, and those by themselves,
    /// which are the task's own and a subtask's whose row the page does not have, so none is lost.
    static func part(_ items: [PendingItem], listed: Set<Int>) -> (alone: [PendingItem], under: [Int: [PendingItem]]) {
        var alone: [PendingItem] = [], under: [Int: [PendingItem]] = [:]
        for item in items {
            if let child = item.child, listed.contains(child) { under[child, default: []].append(item) } else { alone.append(item) }
        }
        return (alone, under)
    }
}

struct PendingList: Equatable, Decodable {
    let items: [PendingItem]

    init(items: [PendingItem]) { self.items = items }

    enum CodingKeys: String, CodingKey { case items }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        items = (c.lenient([Lossy<PendingItem>].self, .items) ?? []).compactMap(\.value)
    }
}

/// Task list fields, also used by task detail (which adds the current step).
struct TaskSummary: Equatable, Decodable {
    let id: Int
    let title: String
    let status: String
    let createdAt: Int64?
    let dir: String?
    let kind: String?
    /// The seat leading it; nil for tasks started before seats.
    let seat: String?
    /// The tier it was started or last switched on; nil for the seat's default or from an older server.
    let effort: String?
    /// The model it was started or last switched on: the seat's or one picked for it; nil from an
    /// older server.
    var model: String? = nil
    let step: TaskStep?
    /// When a running task's turn began (ms), kept across a daemon restart that forgets the steps; nil when it
    /// is not running or from an older server.
    let turnAt: Int64?
    /// Shell commands the task left running after its turn: the list's for an idle task, the detail's for a running
    /// or idle one; none from an older server.
    let background: [TaskBackground]
    /// The latest report's request ID, which `POST /api/tasks/<id>/seen` acknowledges; nil without one.
    let latestReportId: String?
    /// When it closed or stopped (ms); nil for older tasks.
    let closedAt: Int64?
    /// When that report came (ms); nil without one, or from an older server.
    let reportedAt: Int64?
    /// A report the owner has not opened yet.
    let unseen: Bool
    /// The server's display state: working, done, waiting (a card or a held queue), error; "" from an older server.
    let displayState: String
    /// Done, but its last report asks the owner to decide (「要你定」) and nothing was said to it since; false from
    /// an older server.
    let decide: Bool
    /// Why its last turn errored, in a line, while `displayState` is error; nil otherwise or from an older server.
    let stuck: String?
    /// What its session really runs on: the detail's only; nil before its first message or from an older server.
    let actual: TaskActual?
    /// What it spent, tokens and time: the detail's only; nil with nothing to read or from an older server.
    let usage: TaskUsage?
    /// The other Mac it runs on; nil on this one or from an older server.
    let machine: String?
    /// The owner pinned it to the top of the task list, on every device; false from an older server.
    let pinned: Bool
    /// It waits for another task to finish with its directory: idle, yet the server calls it working; Heya
    /// lists it under Running with 「等目录」. Only whether it waits is read; false from an older server.
    let dirWait: Bool
    /// What `decide` waits on is a question (「问你：」): the row says Question; false from an older server.
    var asks = false
    /// The report has a line opening with 「要你定：」, so 「按建议做」 goes under it: the server alone reads
    /// the words; false from an older server.
    var advice = false
    /// The steps the task reported and how many are done; nil when it reported none. Then: what runs once it
    /// is done (the detail's only).
    var orders: [TaskOrder] = []
    var handsoff: [HandsOffEvent] = []
    var plan: TaskPlan? = nil
    var then: [TaskThen] = []

    var locked: TaskLock? = nil
    /// The model contract of a task another computer runs exactly: its model and tier, with no seat here;
    /// nil on this Mac's tasks and from an older server.
    var selection: TaskSelection? = nil
    /// The owner kept it for later, under Later, on every device; false from an older server.
    var later = false
    /// Idle with its plan not all ticked: `displayState` is waiting, yet it does not wait on the owner; the
    /// Mac lists it under Waiting, not Done or Needs you. False from an older server.
    var incomplete = false
    /// A task another started is part of it while it is open: `parent` names it on the child's
    /// detail, `children` lists a parent's on its detail, `childNeeds` says which child put a parent in Needs you.
    var parent: Int? = nil
    var children: [TaskChild] = []
    var childNeeds: [TaskChild] = []
    /// How many direct children each of the four groups has: a listed parent's row draws its bar and
    /// 子任务 done/total. Nil without children and from an older server.
    var childCounts: TaskChildCounts? = nil
    /// The child that keeps this task under way after its own turn ended, with the step that child is on
    /// when the server knows it; nil elsewhere and from an older server.
    var childRunning: TaskChildRunning? = nil
    /// What it is doing now, from the detail: the line under its title, read by the server from the same
    /// facts and rules as the list's column. Nil from an older server.
    var activity: TaskActivity? = nil
    /// Heya's group for it, worked out by the server: you, running, waiting, done or closed, and why
    /// (`columnReason`: card, error, stuck, decide, do, halfway, asking, scheduled…). Empty from an older server: the
    /// rules here group it as before.
    var icon: String? = nil
    var column = ""
    var columnReason = ""
    var waitReason: TaskWaitReason?
    /// What it waits for in 在等别的: its soonest schedule. Nil elsewhere and from an older server.
    var waitingFor: TaskWaitingFor? = nil

    enum CodingKeys: String, CodingKey {
        case orders, handsoff, locked, id, title, status, createdAt, dir, kind, seat, effort, model, selection, step, turnAt, background, closedAt, reportedAt, unseen, displayState, decide, stuck, actual, usage, machine, pinned, later, dirWait, asks, advice, plan, then, incomplete, parent, children, childNeeds, childCounts, childRunning, activity, icon, column, columnReason, waitReason, waitingFor
        case latestReportId = "latestReport"
    }

    init(id: Int, title: String, status: String = "", createdAt: Int64? = nil, dir: String? = nil, kind: String? = nil,
         seat: String? = nil, effort: String? = nil, step: TaskStep? = nil, turnAt: Int64? = nil, background: [TaskBackground] = [], latestReportId: String? = nil,
         reportedAt: Int64? = nil, closedAt: Int64? = nil, unseen: Bool = false, displayState: String = "", decide: Bool = false, stuck: String? = nil, actual: TaskActual? = nil,
         usage: TaskUsage? = nil, machine: String? = nil, pinned: Bool = false, dirWait: Bool = false, locked: TaskLock? = nil) {
        self.id = id
        self.title = title
        self.status = status
        self.createdAt = createdAt
        self.dir = dir
        self.kind = kind
        self.seat = seat
        self.effort = effort
        self.step = step
        self.turnAt = turnAt
        self.background = background
        self.latestReportId = latestReportId
        self.reportedAt = reportedAt
        self.closedAt = closedAt
        self.unseen = unseen
        self.displayState = displayState
        self.decide = decide
        self.stuck = stuck
        self.actual = actual
        self.usage = usage
        self.machine = machine
        self.pinned = pinned
        self.dirWait = dirWait
        self.locked = locked
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let id = c.integer(.id) else {
            throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "task without number")
        }
        self.id = id
        title = c.lenient(String.self, .title) ?? ""
        status = c.lenient(String.self, .status) ?? ""
        createdAt = c.lenient(Int64.self, .createdAt)
        dir = c.lenient(String.self, .dir)
        kind = c.lenient(String.self, .kind)
        seat = c.lenient(String.self, .seat)
        effort = c.lenient(String.self, .effort)
        model = c.lenient(String.self, .model)
        // A task another computer runs exactly: the custom decoder must read it too, or Heya shows
        // 「默认」 and its model menu never opens (the list and the detail both carry it).
        selection = c.lenient(TaskSelection.self, .selection)
        step = c.lenient(TaskStep.self, .step)
        turnAt = c.lenient(Int64.self, .turnAt)
        background = (c.lenient([Lossy<TaskBackground>].self, .background) ?? []).compactMap(\.value)
        latestReportId = c.lenient(String.self, .latestReportId)
        reportedAt = c.lenient(Int64.self, .reportedAt)
        closedAt = c.lenient(Int64.self, .closedAt)
        unseen = c.lenient(Bool.self, .unseen) ?? false
        displayState = c.lenient(String.self, .displayState) ?? ""
        decide = c.lenient(Bool.self, .decide) ?? false
        stuck = c.lenient(String.self, .stuck)
        actual = c.lenient(TaskActual.self, .actual)
        usage = c.lenient(TaskUsage.self, .usage)
        machine = c.lenient(String.self, .machine)
        pinned = c.lenient(Bool.self, .pinned) ?? false
        later = c.lenient(Bool.self, .later) ?? false
        incomplete = c.lenient(Bool.self, .incomplete) ?? false
        dirWait = (try? c.decodeNil(forKey: .dirWait)) == false
        locked = c.lenient(TaskLock.self, .locked)
        asks = c.lenient(Bool.self, .asks) ?? false
        advice = c.lenient(Bool.self, .advice) ?? false
        orders = (c.lenient([Lossy<TaskOrder>].self, .orders) ?? []).compactMap(\.value)
        handsoff = (c.lenient([Lossy<HandsOffEvent>].self, .handsoff) ?? []).compactMap(\.value)
        plan = c.lenient(TaskPlan.self, .plan)
        then = (c.lenient([Lossy<TaskThen>].self, .then) ?? []).compactMap(\.value)
        parent = c.integer(.parent)
        children = (c.lenient([Lossy<TaskChild>].self, .children) ?? []).compactMap(\.value)
        childNeeds = (c.lenient([Lossy<TaskChild>].self, .childNeeds) ?? []).compactMap(\.value)
        childCounts = c.lenient(TaskChildCounts.self, .childCounts)
        childRunning = c.lenient(TaskChildRunning.self, .childRunning)
        activity = c.lenient(TaskActivity.self, .activity)
        icon = c.lenient(String.self, .icon)
        column = c.lenient(String.self, .column) ?? ""
        columnReason = c.lenient(String.self, .columnReason) ?? ""
        waitReason = c.lenient(TaskWaitReason.self, .waitReason)
        waitingFor = c.lenient(TaskWaitingFor.self, .waitingFor)
    }
}

/// A schedule a task in 在等别的 waits on: when it comes next (`at`, ms), or the task it waits to finish (`after`).
struct TaskWaitingFor: Equatable, Decodable {
    let title: String
    var at: Int64? = nil
    var after: Int? = nil
}

/// The running or eligible waiting descendant keeping its parent under way.
/// Waiting means delivery/asking or only one-shot schedules not waiting on an ancestor; step is omitted.
/// column is running/waiting; an absent column from an older server means running.
struct TaskChildRunning: Equatable, Decodable {
    var column: String? = nil
    let id: Int
    let title: String
    var step: String? = nil
}

struct TaskList: Equatable, Decodable {
    let tasks: [TaskSummary]

    enum CodingKeys: String, CodingKey { case tasks }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        tasks = (c.lenient([Lossy<TaskSummary>].self, .tasks) ?? []).compactMap(\.value)
    }
}

/// The SSE `progress` frame: the main session's current round, or nothing (`{}`).
struct RoundProgress: Equatable, Decodable {
    enum Phase: Equatable {
        case working
        case waiting
        case done
        case paused
        case uncertain
        case unknown(String)

        init(raw: String) {
            switch raw {
            case "working": self = .working
            case "waiting": self = .waiting
            case "done": self = .done
            case "paused": self = .paused
            case "uncertain": self = .uncertain
            default: self = .unknown(raw)
            }
        }

        var isRunning: Bool { self == .working || self == .waiting }
    }

    struct Step: Equatable {
        let summary: String
        let at: Int64?
    }

    let outlet: ChatEvent.Outlet?
    let startedAt: Int64?
    let phase: Phase
    let step: Step?
    /// What the round waits for, e.g. "等你批准：…".
    let waiting: String?
    let waitingApprovalId: String?
    /// The first relays to task sessions in this round (the server keeps 5), and how many there were.
    let relays: [String]
    let relayTotal: Int
    let endedAt: Int64?
    /// The owner's new message cut this round short (phase is then `done`).
    let interrupted: Bool

    init(outlet: ChatEvent.Outlet? = nil, startedAt: Int64? = nil, phase: Phase, step: Step? = nil, waiting: String? = nil,
         waitingApprovalId: String? = nil, relays: [String] = [], relayTotal: Int = 0, endedAt: Int64? = nil,
         interrupted: Bool = false) {
        self.outlet = outlet
        self.startedAt = startedAt
        self.phase = phase
        self.step = step
        self.waiting = waiting
        self.waitingApprovalId = waitingApprovalId
        self.relays = relays
        self.relayTotal = relayTotal
        self.endedAt = endedAt
        self.interrupted = interrupted
    }

    enum CodingKeys: String, CodingKey { case outlet, startedAt, phase, step, waiting, relays, endedAt, interrupted }
    enum StepKeys: String, CodingKey { case summary, at }
    enum WaitingKeys: String, CodingKey { case summary, approvalId }
    enum RelayKeys: String, CodingKey { case first, total }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let phase = c.lenient(String.self, .phase) else {
            throw DecodingError.dataCorruptedError(forKey: .phase, in: c, debugDescription: "no round")
        }
        self.phase = Phase(raw: phase)
        outlet = c.lenient(String.self, .outlet).map(ChatEvent.Outlet.init(raw:))
        startedAt = c.millis(.startedAt)
        endedAt = c.millis(.endedAt)
        interrupted = c.lenient(Bool.self, .interrupted) ?? false
        if let s = try? c.nestedContainer(keyedBy: StepKeys.self, forKey: .step),
           let summary = s.lenient(String.self, .summary), !summary.isEmpty {
            step = Step(summary: summary, at: s.millis(.at))
        } else {
            step = nil
        }
        if let w = try? c.nestedContainer(keyedBy: WaitingKeys.self, forKey: .waiting) {
            waiting = w.lenient(String.self, .summary)
            waitingApprovalId = w.lenient(String.self, .approvalId)
        } else {
            waiting = nil
            waitingApprovalId = nil
        }
        if let r = try? c.nestedContainer(keyedBy: RelayKeys.self, forKey: .relays) {
            relays = (r.lenient([Lossy<String>].self, .first) ?? []).compactMap(\.value)
            relayTotal = max(r.integer(.total) ?? 0, relays.count)
        } else {
            relays = []
            relayTotal = 0
        }
    }

    /// nil for `{}` (no round running), for data without a phase, and for anything unreadable.
    static func parse(_ data: String) -> RoundProgress? {
        try? JSONDecoder().decode(RoundProgress.self, from: Data(data.utf8))
    }
}

/// The SSE `pending` frame: how many things wait for the owner.
enum PendingFrame {
    static func count(_ data: String) -> Int? {
        struct Body: Decodable {
            let count: Int?
            enum CodingKeys: String, CodingKey { case count }
            init(from decoder: Decoder) throws {
                count = try decoder.container(keyedBy: CodingKeys.self).integer(.count)
            }
        }
        guard let count = (try? JSONDecoder().decode(Body.self, from: Data(data.utf8)))?.count else { return nil }
        return max(0, count)
    }
}

/// The SSE `session` frame: the session is being replaced, or ready again.
enum SessionFrame: Equatable {
    case rotating(reason: String?)
    case ready

    /// nil for an unknown state or unreadable data.
    static func parse(_ data: String) -> SessionFrame? {
        struct Body: Decodable {
            let state: String?
            let reason: String?
            enum CodingKeys: String, CodingKey { case state, reason }
            init(from decoder: Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                state = c.lenient(String.self, .state)
                reason = c.lenient(String.self, .reason)
            }
        }
        guard let body = try? JSONDecoder().decode(Body.self, from: Data(data.utf8)) else { return nil }
        switch body.state {
        case "rotating"?: return .rotating(reason: body.reason)
        case "ready"?: return .ready
        default: return nil
        }
    }
}

/// Any JSON, for `GET /api/status`, whose shape the contract leaves to the server.
indirect enum JSONValue: Equatable, Decodable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let value = try? c.decode(Bool.self) { self = .bool(value) }
        else if let value = try? c.decode(Double.self) { self = .number(value) }
        else if let value = try? c.decode(String.self) { self = .string(value) }
        else if let value = try? c.decode([JSONValue].self) { self = .array(value) }
        else { self = .object(try c.decode([String: JSONValue].self)) }
    }
}

/// `GET /api/status`, the router's `statusData()`: heya's main session, the current round and the task sessions.
/// Times are milliseconds. Fields inside are read leniently; the three parts themselves must have this shape, or
/// the page falls back to laying out whatever came (`StatusReport.other`).
struct AgentStatus: Equatable, Decodable {
    struct Session: Equatable {
        /// `claude` or `codex`.
        var kind: String
        /// nil: the agent's own default.
        var model: String?
        var effort: String?
        /// Input tokens of the last answer; nil before the first one.
        var contextTokens: Int?
        var windowTokens: Int?
        /// Above this share of the window heya switches to a new session before the next message.
        var contextRatio: Double?
        /// `active` or `starting`.
        var status: String
        var createdAt: Int64?
        var lastTurnAt: Int64?
        /// `new` (switch session) or `restart` (restart the agent for a new model or effort), when one waits.
        var pendingAction: String?
    }

    struct Turn: Equatable {
        var inFlight: Int
        var queued: Int
        var approvals: Int
        var questions: Int
    }

    struct Tasks: Equatable {
        var running: Int
        var idle: Int
        var total: Int
    }

    /// nil: no session yet.
    var session: Session?
    var turn: Turn
    var tasks: Tasks

    init(session: Session?, turn: Turn, tasks: Tasks) {
        self.session = session
        self.turn = turn
        self.tasks = tasks
    }

    enum CodingKeys: String, CodingKey { case session, turn, tasks }
    enum SessionKeys: String, CodingKey {
        case kind, model, effort, contextTokens, windowTokens, contextRatio, status, createdAt, lastTurnAt, pendingAction
    }
    enum TurnKeys: String, CodingKey { case inFlight, queued, approvals, questions }
    enum TaskKeys: String, CodingKey { case running, idle, total }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard c.contains(.session) else {
            throw DecodingError.keyNotFound(CodingKeys.session, .init(codingPath: c.codingPath, debugDescription: "no session"))
        }
        if try c.decodeNil(forKey: .session) {
            session = nil
        } else {
            let s = try c.nestedContainer(keyedBy: SessionKeys.self, forKey: .session)
            func text(_ key: SessionKeys) -> String? {
                s.lenient(String.self, key).flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 }
            }
            let ratio = s.lenient(Double.self, .contextRatio)
            session = Session(kind: text(.kind) ?? "", model: text(.model), effort: text(.effort),
                              contextTokens: s.integer(.contextTokens).flatMap { $0 >= 0 ? $0 : nil },
                              windowTokens: s.integer(.windowTokens).flatMap { $0 > 0 ? $0 : nil },
                              contextRatio: ratio.flatMap { $0.isFinite && $0 > 0 && $0 <= 1 ? $0 : nil },
                              status: text(.status) ?? "", createdAt: s.millis(.createdAt), lastTurnAt: s.millis(.lastTurnAt),
                              pendingAction: text(.pendingAction))
        }
        let t = try c.nestedContainer(keyedBy: TurnKeys.self, forKey: .turn)
        let k = try c.nestedContainer(keyedBy: TaskKeys.self, forKey: .tasks)
        func count<K: CodingKey>(_ container: KeyedDecodingContainer<K>, _ key: K) throws -> Int {
            guard let value = container.integer(key) else {
                throw DecodingError.dataCorruptedError(forKey: key, in: container, debugDescription: "not a count")
            }
            return max(0, value)
        }
        turn = Turn(inFlight: try count(t, .inFlight), queued: try count(t, .queued), approvals: try count(t, .approvals),
                    questions: try count(t, .questions))
        tasks = Tasks(running: try count(k, .running), idle: try count(k, .idle), total: try count(k, .total))
    }
}

/// What `GET /api/status` returned: the known shape, or anything else (laid out as it is).
enum StatusReport: Equatable {
    case agent(AgentStatus)
    case other(JSONValue)

    static func parse(_ data: Data) throws -> StatusReport {
        if let status = try? JSONDecoder().decode(AgentStatus.self, from: data) { return .agent(status) }
        return .other(try JSONDecoder().decode(JSONValue.self, from: data))
    }
}
