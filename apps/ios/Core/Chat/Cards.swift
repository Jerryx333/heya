import Foundation

/// One card: an approval, or one sub-question of a question (a plan is a question with one item).
struct CardKey: Hashable {
    enum Target: Hashable {
        case approval
        case question
    }

    let target: Target
    let id: String
    /// The sub-question; always 0 for approvals.
    let index: Int

    static func approval(_ id: String) -> CardKey { CardKey(target: .approval, id: id, index: 0) }
    static func question(_ id: String, _ index: Int) -> CardKey { CardKey(target: .question, id: id, index: index) }

    var stringValue: String { (target == .approval ? "a-" : "q-") + id + "-\(index)" }
}

enum CardContent: Equatable {
    case approval(ApprovalInfo)
    case question(QuestionInfo)

    var key: CardKey {
        switch self {
        case let .approval(info): return .approval(info.id)
        case let .question(info): return .question(info.id, info.index)
        }
    }
}

/// What a card shows and allows.
enum CardPhase: Equatable {
    /// Waiting for the owner: buttons and fields work.
    case open
    /// Settled: no buttons, one line saying how.
    case decided(CardOutcome)
    /// The round ended before an answer; answering now sends a new message that quotes the question.
    case ended
    /// The owner answered after the round ended; this went out as a new message.
    case answeredLate(String)
    /// The round ended and heya has since started a new session: the late answer is withdrawn.
    case missed

    var isOpen: Bool { self == .open }
    /// Buttons and fields are shown (to answer, or to answer late).
    var takesAnswers: Bool { self == .open || self == .ended }
}

struct CardOutcome: Equatable {
    let status: String
    let text: String
    /// Shown with ✓ rather than ✕.
    let positive: Bool
}

struct CardState: Equatable {
    var phase: CardPhase
    /// An answer is on its way to the server.
    var submitting = false
    /// The last answer did not get through (network, server busy…); the buttons stay.
    var error: String?
}

/// A card as the chat or the pending list shows it.
struct CardItem: Equatable, Identifiable {
    let content: CardContent
    /// Its `out` event, if known: the chat row, and where the pending list jumps to.
    let eventId: Int64?
    let createdAt: Int64?
    let outlet: ChatEvent.Outlet?
    var state: CardState
    /// For a task's approval: the task's title, when the app knows it.
    var taskTitle: String?
    /// For a task's question, known from the pending list: the task that asks.
    var askingTask: Int?

    var key: CardKey { content.key }
    var id: String { key.stringValue }
    /// The task it belongs to, which answers it on its own page; nil for heya's own.
    var task: Int? {
        if case let .approval(info) = content { return info.task }
        return askingTask
    }
    var date: Date? { createdAt.map { Date(timeIntervalSince1970: Double($0) / 1000) } }

    /// The warm-gray first line: who asks.
    var source: String {
        switch content {
        case let .approval(info):
            guard let task = info.task else { return L.card.heyaApproval }
            if let title = taskTitle, !title.isEmpty { return L.card.taskTitle(String(task), String(title)) }
            return L.card.taskApproval(String(task))
        case let .question(info):
            switch info.kind {
            case .plan: return L.card.heyaPlan
            case .ask, .unknown:
                if let task = askingTask {
                    if let title = taskTitle, !title.isEmpty { return L.card.taskTitle(String(task), String(title)) }
                    return L.card.taskQuestion(String(task))
                }
                let header = info.item.header.trimmingCharacters(in: .whitespacesAndNewlines)
                return header.isEmpty ? L.card.heyaQuestion : L.card.heyaQuestionHeader(String(header))
            }
        }
    }

    /// The card's heading. An approval a guard rule asked for is headed by the rule's name, as in its reminder.
    var title: String {
        switch content {
        case let .approval(info): return info.label ?? CardText.approvalTitle(tool: info.tool)
        case let .question(info): return info.item.question
        }
    }
}

/// A result this app got from answering a card (the 200 or 409), until a `decision` event says more.
struct LocalCardResult: Equatable {
    let status: String
    /// The line to show; nil means the default wording for `status`.
    let text: String?
    var answer: String? = nil
    var planning = false
    var imageCount = 0
    var agreed = false
    var renderedText: String? {
        if agreed { return L.chat.agreed }
        guard var answer else { return text }
        if imageCount > 0 { answer = L.chat.attachedImages(answer.isEmpty ? "" : answer + " ", String(imageCount)) }
        return planning ? L.chat.continuePlanning(answer) : L.chat.answeredText(answer)
    }
    /// The newest decision event for this card when the result came (nil: none). A later one overrides this.
    let decisionAnchor: Int64?
    /// The newest event at the time, to tell whether a new session started afterwards.
    let seenThrough: Int64?
}

/// Everything about cards that is not in the timeline: answers this app sent and what came back.
struct CardContext: Equatable {
    var local: [CardKey: LocalCardResult] = [:]
    /// Late answers sent from here, by card: the answer part.
    var late: [CardKey: String] = [:]
    var submitting: Set<CardKey> = []
    var errors: [CardKey: String] = [:]
    var errorNotices: [CardKey: ChatFailure] = [:]
    var taskTitles: [Int: String] = [:]
    /// Late answers sent from here, by `clientId`: the quoted question exactly as sent, to show it apart.
    var quotedByClientId: [String: String] = [:]
}

/// Card results as the timeline has them: the decisions per card and the latest new session.
struct CardBook {
    struct Record: Equatable {
        let eventId: Int64
        let status: String
        let index: Int?
        let text: String
    }

    private var approvals: [String: [Record]] = [:]
    private var questions: [String: [Record]] = [:]
    private var questionTexts: [CardKey: String] = [:]
    private(set) var lastSessionId: Int64?

    init(timeline: Timeline) {
        for event in timeline.events {
            switch event.kind {
            case .decision:
                guard let decision = event.decision else { continue }
                let record = Record(eventId: event.id, status: decision.status, index: decision.index, text: event.text)
                switch decision.target {
                case .approval: approvals[decision.targetId, default: []].append(record)
                case .question: questions[decision.targetId, default: []].append(record)
                case .unknown: break
                }
            case .session:
                lastSessionId = event.id
            case .outgoing:
                if let question = event.question { questionTexts[.question(question.id, question.index)] = question.item.question }
            case .incoming, .unknown:
                break
            }
        }
    }

    /// The decision that counts for this card: the last one for an approval; for a sub-question the last one
    /// naming its index, or a later one without index while it was not answered.
    func latestDecision(_ key: CardKey) -> Record? {
        switch key.target {
        case .approval:
            return approvals[key.id]?.last
        case .question:
            var current: Record?
            for record in questions[key.id] ?? [] {
                if let index = record.index {
                    if index == key.index { current = record }
                } else if current?.status != "answered" {
                    current = record
                }
            }
            return current
        }
    }

    func questionText(_ key: CardKey) -> String? { questionTexts[key] }

    /// `serverAnswered`: the pending list says this sub-question is answered. `gone`: the pending list no longer
    /// has it, so it was settled somewhere this app has not heard of.
    func state(for key: CardKey, context: CardContext, serverAnswered: Bool = false, gone: Bool = false) -> CardState {
        let decision = latestDecision(key)
        var status: String?
        var text: String?
        var position: Int64?
        if let local = context.local[key], decision.map({ $0.eventId <= (local.decisionAnchor ?? .min) }) ?? true {
            status = local.status
            text = local.renderedText
            position = local.seenThrough
        } else if let decision {
            status = decision.status
            text = decision.text
            position = decision.eventId
        } else if serverAnswered {
            status = "answered"
        } else if gone {
            status = "handled"
        }

        var state = CardState(phase: .open, submitting: context.submitting.contains(key), error: context.errorNotices[key]?.text ?? context.errors[key])
        if let late = context.late[key], status != "answered" {
            state.phase = .answeredLate(late)
        } else if let status {
            if status == "ended", key.target == .question {
                let newSession = lastSessionId.map { $0 > (position ?? .min) } ?? false
                state.phase = newSession ? .missed : .ended
            } else {
                state.phase = .decided(CardText.outcome(status: status, text: text, target: key.target))
            }
        }
        if !state.phase.takesAnswers { state.error = nil }
        return state
    }
}

/// Wording on cards.
enum CardText {
    static var endedNote: String { L.card.endedNote }
    static var missed: String { L.card.missed }

    static func approvalTitle(tool: String) -> String {
        switch tool {
        case "Bash": return L.card.allowCommand
        case "Edit", "MultiEdit", "Write", "NotebookEdit": return L.card.allowEdit
        case "Read": return L.card.allowRead
        case "WebFetch": return L.card.allowWeb
        case "": return L.card.allowStep
        default: return L.card.allowTool(String(tool))
        }
    }

    /// The result line. The server's own sentence wins (without its leading emoji: the app draws its own pale
    /// mark); an unknown status counts as handled.
    static func outcome(status: String, text: String?, target: CardKey.Target) -> CardOutcome {
        let given = text.map(stripLeadingSymbols).flatMap { $0.isEmpty ? nil : $0 }
        switch status {
        // Older servers said `used` for an approval that was carried out; it was approved.
        case "approved", "used": return CardOutcome(status: status, text: given ?? L.card.approved, positive: true)
        case "rejected": return CardOutcome(status: status, text: given ?? L.card.rejected, positive: false)
        case "answered": return CardOutcome(status: status, text: given ?? L.card.answered, positive: true)
        case "expired":
            return CardOutcome(status: status, text: given ?? (target == .approval ? L.card.approvalExpired : L.card.questionExpired),
                               positive: false)
        case "voided":
            return CardOutcome(status: status, text: given ?? (target == .approval ? L.card.approvalVoided : L.card.voided),
                               positive: false)
        case "gone": return CardOutcome(status: status, text: given ?? L.card.gone, positive: false)
        default: return CardOutcome(status: status, text: given ?? L.card.handled, positive: true)
        }
    }

    /// Drops emoji and symbols the server puts first ("✅ 已批准" → "已批准").
    static func stripLeadingSymbols(_ text: String) -> String {
        var rest = Substring(text)
        while let first = rest.first, isDecoration(first) || first.isWhitespace {
            rest = rest.dropFirst()
        }
        return String(rest)
    }

    private static func isDecoration(_ character: Character) -> Bool {
        guard let scalar = character.unicodeScalars.first else { return false }
        if scalar.isASCII { return false } // digits, # and * can be emoji too
        return scalar.properties.isEmoji || scalar.properties.generalCategory == .otherSymbol
    }

    /// How much of the question a late answer quotes, in Unicode code points (the server's count).
    static let quoteLimit = 300

    /// The question as a late answer quotes it: trimmed, and past `quoteLimit` cut there with "…".
    static func quoted(_ question: String) -> String {
        let text = question.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.unicodeScalars.count > quoteLimit else { return text }
        let cut = String(String.UnicodeScalarView(text.unicodeScalars.prefix(quoteLimit)))
        return cut.trimmingCharacters(in: .whitespacesAndNewlines) + "…"
    }

    /// A late answer: the quoted question, a newline, the answer (contract 2b). Returns the text and the question
    /// part as sent. An answer is at most 2000 characters, so this stays far below the message limit.
    static func lateAnswer(question: String, answer: String) -> (text: String, quoted: String) {
        let quoted = quoted(question)
        return (quoted.isEmpty ? answer : quoted + "\n" + answer, quoted)
    }

    /// Splits a late answer's text into the quoted question and the answer, when it starts with `quoted`.
    static func split(_ text: String, quoted: String) -> (quote: String, answer: String)? {
        guard !quoted.isEmpty, let range = text.range(of: quoted + "\n", options: [.anchored, .literal]) else { return nil }
        return (quoted, String(text[range.upperBound...]))
    }
}

/// What an approval card shows under its title: a Bash command by itself and plain lines, never JSON.
struct ApprovalBody: Equatable {
    /// Shown in monospace on one line until opened.
    var command: String?
    var lines: [String] = []

    static let argumentLimit = 6

    init(command: String? = nil, lines: [String] = []) {
        self.command = command
        self.lines = lines
    }

    init(_ info: ApprovalInfo) {
        if info.command != nil || info.detail != nil {
            self.init(command: info.command, lines: Self.lines(info.detail ?? ""))
            return
        }
        // Older servers: light mode sent the arguments as JSON, the agent cards a laid-out text.
        let preview = info.preview.trimmingCharacters(in: .whitespacesAndNewlines)
        guard preview.hasPrefix("{") else {
            self.init(command: preview.isEmpty ? nil : preview)
            return
        }
        // Past 500 characters the JSON is cut and does not parse; the summary above says what the step is.
        guard let data = preview.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            self.init()
            return
        }
        if let command = object["command"] as? String {
            let trimmed = command.trimmingCharacters(in: .whitespacesAndNewlines)
            self.init(command: trimmed.isEmpty ? nil : trimmed)
            return
        }
        let keys = object.keys.sorted()
        var lines = keys.prefix(Self.argumentLimit).map { key in
            L.card.argument(String(key), String(Self.oneLine(Self.text(object[key]))))
        }
        if keys.count > Self.argumentLimit { lines.append(L.card.moreArguments(String(keys.count - Self.argumentLimit))) }
        self.init(lines: lines)
    }

    /// A line's leading spaces are its own (an indented line of a message to send); only trailing ones go.
    private static func lines(_ text: String) -> [String] {
        text.components(separatedBy: .newlines)
            .map { $0.replacingOccurrences(of: "[ \\t]+$", with: "", options: .regularExpression) }
            .filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
    }

    private static func text(_ value: Any?) -> String {
        switch value {
        case let string as String: return string
        case let number as NSNumber:
            return CFGetTypeID(number) == CFBooleanGetTypeID() ? (number.boolValue ? "true" : "false") : number.stringValue
        case let value?:
            guard JSONSerialization.isValidJSONObject(value),
                  let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) else { return "" }
            return String(decoding: data, as: UTF8.self)
        case nil: return ""
        }
    }

    private static func oneLine(_ text: String) -> String {
        let line = text.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
        return line.count > 120 ? String(line.prefix(119)) + "…" : line
    }

    /// Long enough that one line may cut it: the card offers to open it.
    static func isLong(_ command: String) -> Bool { command.contains("\n") || command.count > 36 }
}

/// Local notices keep a typed key and arguments, never a sentence in yesterday’s language.
enum ChatNotice: Equatable {
    case content(String)
    case api(APIError)
    case taskConflict(String, reopen: Bool)
    case chatImageSaveFailed
    case taskNewConversation
    case taskMessageLength
    case taskReplyGone
    case taskHandoffGone
    case taskSwitchModel
    case taskSwitchKind
    case taskSwitchEnded
    case taskSwitchLocked
    case taskSwitchDisabled
    case taskSwitchUnavailable
    case taskSwitchThere
    case taskSwitchSelectionRefused
    case taskSwitchOldBackend
    case taskAlreadySent
    case taskTaskGone
    case taskTaskLoadFailed

    var text: String {
        switch self {
        case let .content(text): return text
        case let .api(error): return error.userMessage
        case let .taskConflict(status, reopen):
            let label = Self.taskLabel(status)
            return reopen ? L.task.cannotReopen(label) : L.task.taskState(label)
        case .chatImageSaveFailed: return L.chat.imageSaveFailed
        case .taskNewConversation: return L.task.newConversation
        case .taskMessageLength: return L.task.messageLength
        case .taskReplyGone: return L.task.replyGone
        case .taskHandoffGone: return L.task.handoffGone
        case .taskSwitchModel: return L.task.switchModel
        case .taskSwitchKind: return L.task.switchKind
        case .taskSwitchEnded: return L.task.switchEnded
        case .taskSwitchLocked: return L.task.switchLocked
        case .taskSwitchDisabled: return L.task.switchDisabled
        case .taskSwitchUnavailable: return L.task.switchUnavailable
        case .taskSwitchThere: return L.task.switchThere
        case .taskSwitchSelectionRefused: return L.task.switchSelectionRefused
        case .taskSwitchOldBackend: return L.task.switchOldBackend
        case .taskAlreadySent: return L.task.alreadySent
        case .taskTaskGone: return L.task.taskGone
        case .taskTaskLoadFailed: return L.task.taskLoadFailed
        }
    }
    private static func taskLabel(_ status: String) -> String {
        switch status {
        case "running": return L.task.runningLabel
        case "idle": return L.task.idleLabel
        case "closing": return L.home.closingStatus
        case "stopping": return L.home.stoppingStatus
        case "closed": return L.home.closedStatus
        case "stopped": return L.home.stoppedWord
        default: return L.task.unknownLabel
        }
    }

}

/// A failed request retains its code until the user reads it in their current language.
enum ChatFailure: Equatable {
    case send(APIError?)
    case highlights(APIError?)
    case dismiss(APIError?)
    var text: String {
        switch self {
        case let .send(api): return L.chat.sendFailed(api?.userMessage ?? L.chat.tryAgain)
        case let .highlights(api): return api?.userMessage ?? L.highlights.loadFailed
        case let .dismiss(api): return L.highlights.dismissFailed(api?.userMessage ?? L.highlights.tryAgain)
        }
    }
}
