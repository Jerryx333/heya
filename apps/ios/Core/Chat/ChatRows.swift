import Foundation

/// How one event looks in the chat. `nil` from `EventDisplay.of` means the event is not shown (an unknown
/// `kind` or `type`, a decision), but it still counts for event IDs.
struct EventDisplay: Equatable {
    enum Side: Equatable {
        /// The owner's message: a sand bubble on the right.
        case owner
        /// heya's message: Markdown straight on the page, no bubble.
        case heya
        /// A thin rule across the page, e.g. a new session.
        case divider
    }

    let side: Side
    /// Small muted labels: where it came from when that was not the App.
    let tags: [String]
    /// A muted line above heya's text, for messages this version can only show as text.
    let note: String?
    let text: String
    /// Owner messages: a late answer's question, shown above the answer in `text`.
    var quote: String? = nil
    /// Owner messages: a muted word after the time, e.g. "等 Heya 换好再处理".
    var status: String? = nil
    /// Pictures that came with it.
    var pictures: [ChatPicture] = []
    /// heya's long reply to scheduled jobs: the start, shown until the owner opens the whole.
    var excerpt: String? = nil

    static func of(_ event: ChatEvent) -> EventDisplay? {
        let pictures = event.attachments.map { ChatPicture.attachment($0.id) }
        switch event.kind {
        case .incoming:
            var tags = outletTags(event.outlet)
            if event.via == "schedule" { tags.append(L.chat.scheduledTask) }
            return EventDisplay(side: .owner, tags: tags, note: nil, text: event.text, pictures: pictures)
        case .outgoing:
            let note: String?
            switch event.type {
            case .reply?, .notice?, nil: note = nil
            // Cards need the structured fields; without them (older events) the text is all there is.
            case .approval?: note = L.chat.approval
            case .question?: note = L.chat.question
            // `text` is the caption; an image sent before the App could fetch pictures has none to show.
            case .image?: note = pictures.isEmpty ? L.chat.imageUnavailable : nil
            case .unknown?: return nil
            }
            // Where it was sent is left out: nearly all of it goes to the owner's channel, and a tag on each was
            // noise.
            return EventDisplay(side: .heya, tags: [], note: note, text: event.text, pictures: pictures,
                                excerpt: event.type == .reply ? event.excerpt : nil)
        case .session:
            return EventDisplay(side: .divider, tags: [], note: nil, text: sessionText(event.reason))
        case .decision, .unknown:
            return nil
        }
    }

    /// The rule for a new session, by why the old one was replaced (contract 2b). Without a reason it is not a
    /// switch heya made: the first session, or one started again after a crash.
    static func sessionText(_ reason: String?) -> String {
        switch reason {
        case "new"?: return L.chat.sessionRestarted
        case "context"?: return L.chat.sessionContext
        case "idle"?: return L.chat.sessionIdle
        case nil: return L.chat.sessionStarted
        default: return L.chat.sessionChanged
        }
    }

    static var rotatingText: String { L.chat.rotating }
    static var heldText: String { L.chat.held }

    static func outletTags(_ outlet: ChatEvent.Outlet?) -> [String] {
        switch outlet {
        case .discordDM?: return [L.chat.discordDM]
        case .discordHome?: return [L.chat.discordHome]
        case .app?, .unknown?, nil: return []
        }
    }
}

/// A picture in a chat row: an attachment on the server, by ID, or a file of a message still in the queue; or one
/// picked above a field and not sent yet, to look at in the viewer.
enum ChatPicture: Equatable, Identifiable {
    case attachment(String)
    case file(URL, width: Int, height: Int)
    case draft(UUID, PreparedImage)

    var id: String {
        switch self {
        case let .attachment(id): return "a-" + id
        case let .file(url, _, _): return "f-" + url.lastPathComponent
        case let .draft(id, _): return "d-" + id.uuidString
        }
    }

    /// The picked pictures that are ready, as the viewer takes them; one still converting or failed has none.
    static func of(_ drafts: [DraftImage]) -> [ChatPicture] {
        drafts.compactMap { image in
            if case let .ready(prepared) = image.state { return .draft(image.id, prepared) }
            return nil
        }
    }

    /// A queued message's pictures: uploaded ones by ID (their bytes are in the cache), the rest from their files.
    static func of(_ message: OutgoingMessage, files: OutboxFiles) -> [ChatPicture] {
        message.pictures.compactMap { image in
            if let id = image.uploadedId { return .attachment(id) }
            return files.url(image.file).map { .file($0, width: image.width, height: image.height) }
        }
    }
}

/// A command the owner sent (`/stop`, `/new`, …): one muted line instead of a bubble.
struct CommandLine: Equatable {
    enum Status: Equatable {
        case sent
        case sending
        case failed(String)
    }

    let text: String
    let tags: [String]
    let date: Date?
    let status: Status
    /// For a failed one, which queued message to delete.
    let clientId: String?
}

/// The session is being replaced: since when, and the newest event at that moment.
struct RotationMark: Equatable {
    let reason: String?
    let afterEventId: Int64?
    let since: Date
}

/// A row of the chat list, in display order.
enum ChatRow: Identifiable, Equatable {
    /// "今天", "昨天", "10月21日" before the first row of each day.
    case day(key: String, label: String)
    case event(ChatEvent, EventDisplay)
    /// The owner's message that has no event yet: still queued, failed, or accepted and waiting for its echo.
    case outgoing(OutgoingMessage, OutgoingStatus)
    /// An approval, question or plan, where its `out` event is; settled, it is drawn as a quiet line.
    case card(CardItem)
    case command(id: String, CommandLine)
    /// heya's replies about tasks in a row: a line per task saying what the reply said, each opening its task
    ///.
    case taskBlock(id: String, lines: [TaskReplyLine])
    /// One muted centered line: a scheduled job's run, or a task's card that was settled.
    case note(id: String, text: String, date: Date?)
    /// A thin rule with a few words: a new session (`busy` while it is being started).
    case divider(id: String, text: String, busy: Bool)

    var id: String {
        switch self {
        case let .day(key, _): return "day-" + key
        case let .event(event, _): return "event-\(event.id)"
        case let .outgoing(message, _): return "out-" + message.clientId
        case let .card(card): return card.eventId.map { "event-\($0)" } ?? "card-" + card.id
        case let .command(id, _): return id
        case let .taskBlock(id, _): return id
        case let .note(id, _, _): return id
        case let .divider(id, _, _): return id
        }
    }

    var isDay: Bool { if case .day = self { return true } else { return false } }
    /// One of the owner's messages that went in: the last of them can be stopped and written again.
    var isOwnerMessage: Bool {
        if case let .event(_, display) = self { return display.side == .owner }
        return false
    }

    /// Builds the rows: shown events in ID order, each accepted-but-unechoed message right after the event that
    /// was newest when it was accepted, then the queue (sending or failed) at the bottom.
    ///
    /// A new-session rule sits where its event is: the server writes it the moment the old session ends. While
    /// heya is switching, a busy rule stands in for it at the end of what has arrived, where it will appear.
    static func build(timeline: Timeline, queue: [OutgoingMessage], delivered: [DeliveredMessage],
                      cards context: CardContext = CardContext(), rotation: RotationMark? = nil,
                      calendar: Calendar = .current, now: Date = Date()) -> [ChatRow] {
        let book = CardBook(timeline: timeline)
        var body: [(row: ChatRow, date: Date?)] = []
        // Accepted while nothing was loaded: after everything.
        func anchor(_ m: DeliveredMessage) -> Int64 { m.afterEventId ?? .max }
        var pendingDelivered = delivered.sorted {
            (anchor($0), $0.message.createdAt) < (anchor($1), $1.message.createdAt)
        }[...]

        func held(_ message: OutgoingMessage) -> Bool {
            guard let rotation else { return false }
            return message.createdAt >= rotation.since
        }

        func flushDelivered(upTo id: Int64) {
            while let next = pendingDelivered.first, anchor(next) <= id {
                body.append((outgoingRow(next.message, held(next.message) ? .held : .delivered), next.message.createdAt))
                pendingDelivered = pendingDelivered.dropFirst()
            }
        }

        // Each task's newest reply, the only one it keeps a line for.
        var latest: [Int: Int64] = [:]
        for event in timeline.events where isTaskReply(event) {
            for task in event.tasks { latest[task] = event.id }
        }
        for event in timeline.events {
            if isTaskReply(event) {
                // Read in the tasks; the chat keeps what it said about each, and the lines in a row of one day are
                // one block.
                let lines = TaskLine.replyLines(event, tasks: event.tasks.filter { latest[$0] == event.id }, titles: context.taskTitles)
                if !lines.isEmpty, case let .taskBlock(id, previous)? = body.last?.row, let first = body.last?.date, let date = event.date,
                   dayKey(first, calendar: calendar) == dayKey(date, calendar: calendar) {
                    body[body.count - 1].row = .taskBlock(id: id, lines: previous + lines)
                } else if let first = lines.first {
                    body.append((.taskBlock(id: "tasks-" + first.id, lines: lines), event.date))
                }
            } else if let row = row(for: event, book: book, context: context, rotation: rotation) {
                body.append((row, event.date))
            }
            flushDelivered(upTo: event.id)
        }
        flushDelivered(upTo: .max)
        if let rotation, (book.lastSessionId ?? .min) <= (rotation.afterEventId ?? .min) {
            body.append((.divider(id: "rotating", text: EventDisplay.rotatingText, busy: true), nil))
        }
        for message in queue {
            body.append((outgoingRow(message, message.failure == nil ? .sending : .failed), message.createdAt))
        }

        var rows: [ChatRow] = []
        var lastDay: String?
        for item in body {
            if let date = item.date {
                let key = dayKey(date, calendar: calendar)
                if key != lastDay {
                    rows.append(.day(key: key, label: dayLabel(date, calendar: calendar, now: now)))
                    lastDay = key
                }
            }
            rows.append(item.row)
        }
        return rows
    }

    /// heya's reply to task reports only (contract `tasks`).
    static func isTaskReply(_ event: ChatEvent) -> Bool {
        event.kind == .outgoing && event.type == .reply && !event.tasks.isEmpty
    }

    private static func row(for event: ChatEvent, book: CardBook, context: CardContext, rotation: RotationMark?) -> ChatRow? {
        let id = "event-\(event.id)"
        // Its name, not its prompt, which is the owner's config rather than their words.
        if event.kind == .incoming, event.via == "schedule" { return .note(id: id, text: TaskLine.schedule(event), date: event.date) }
        if let card = card(for: event, book: book, context: context) {
            // A task's approval is answered in the task (its page and Needs you list it): the full record keeps no
            // copy of it (before, one line while it waited and a quiet line once settled).
            return card.task == nil ? .card(card) : nil
        }
        guard var display = EventDisplay.of(event) else { return nil }
        switch display.side {
        case .divider:
            return .divider(id: "event-\(event.id)", text: display.text, busy: false)
        case .heya:
            return .event(event, display)
        case .owner:
            if event.handled == "command" {
                return .command(id: "event-\(event.id)", CommandLine(text: event.text, tags: display.tags, date: event.date,
                                                                      status: .sent, clientId: nil))
            }
            if let split = lateAnswerSplit(event, book: book, context: context) {
                display = EventDisplay(side: .owner, tags: display.tags, note: nil, text: split.answer, quote: split.quote,
                                       pictures: display.pictures)
            }
            if let rotation, event.id > (rotation.afterEventId ?? .min) { display.status = EventDisplay.heldText }
            return .event(event, display)
        }
    }

    /// An approval or question with its structured fields becomes a card; without them it stays text.
    static func card(for event: ChatEvent, book: CardBook, context: CardContext) -> CardItem? {
        guard event.kind == .outgoing else { return nil }
        let content: CardContent
        switch event.type {
        case .approval?:
            guard let approval = event.approval else { return nil }
            content = .approval(approval)
        case .question?:
            guard let question = event.question else { return nil }
            content = .question(question)
        default:
            return nil
        }
        return item(content, eventId: event.id, createdAt: event.createdAt, outlet: event.outlet, book: book, context: context)
    }

    static func item(_ content: CardContent, eventId: Int64?, createdAt: Int64?, outlet: ChatEvent.Outlet?, book: CardBook,
                     context: CardContext, serverAnswered: Bool = false, gone: Bool = false) -> CardItem {
        var title: String?
        if case let .approval(info) = content, let task = info.task { title = context.taskTitles[task] }
        return CardItem(content: content, eventId: eventId, createdAt: createdAt, outlet: outlet,
                        state: book.state(for: content.key, context: context, serverAnswered: serverAnswered, gone: gone),
                        taskTitle: title)
    }

    private static func lateAnswerSplit(_ event: ChatEvent, book: CardBook, context: CardContext) -> (quote: String, answer: String)? {
        if let clientId = event.clientId, let quoted = context.quotedByClientId[clientId] {
            return CardText.split(event.text, quoted: quoted)
        }
        if let quote = event.quote, quote.target == "question",
           let question = book.questionText(.question(quote.id, quote.index ?? 0)) {
            return CardText.split(event.text, quoted: CardText.quoted(question))
        }
        return nil
    }

    private static func outgoingRow(_ message: OutgoingMessage, _ status: OutgoingStatus) -> ChatRow {
        guard message.isCommand else { return .outgoing(message, status) }
        let line: CommandLine.Status
        switch status {
        case .sending: line = .sending
        case .failed: line = .failed(message.failure ?? L.chat.refused)
        case .delivered, .held: line = .sent
        }
        return .command(id: "out-" + message.clientId, CommandLine(text: message.text, tags: [], date: message.createdAt,
                                                                    status: line, clientId: message.clientId))
    }

    static func dayKey(_ date: Date, calendar: Calendar) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    static func dayLabel(_ date: Date, calendar: Calendar, now: Date) -> String {
        if calendar.isDate(date, inSameDayAs: now) { return L.chat.today }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) {
            return L.chat.yesterday
        }
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        let thisYear = calendar.component(.year, from: now)
        if c.year == thisYear { return L.chat.monthDay(String(c.month ?? 0), String(c.day ?? 0)) }
        return L.chat.yearMonthDay(String(c.year ?? 0), String(c.month ?? 0), String(c.day ?? 0))
    }
}

enum OutgoingStatus: Equatable {
    case sending
    case failed
    case delivered
    /// Accepted while heya is switching sessions: "等 Heya 换好再处理".
    case held
}

/// A line of a block about tasks: what heya's reply said about them, which opens the first.
struct TaskReplyLine: Equatable, Identifiable {
    /// "<event>/<task>": the reply and its first task here.
    let id: String
    var tasks: [Int]
    let text: String
    let date: Date?

    /// The block's first column: " ".
    var numbers: String { tasks.map { "#\($0)" }.joined(separator: " ") }

    /// The sentence beside the numbers: without the number it starts with, when it is about that task alone.
    var sentence: String {
        guard tasks.count == 1, let rest = TaskLine.afterNumber(text, tasks[0]), !rest.isEmpty else { return text }
        return rest
    }
}

/// The words of the chat's quiet lines: about tasks, scheduled jobs and settled cards; the same as the Mac App's.
enum TaskLine {
    /// A scheduled job's run: "定时任务 · GitHub 每日精选", or "定时任务" without a name.
    static func schedule(_ event: ChatEvent) -> String {
        event.schedule.map { L.chat.schedule(String($0)) } ?? L.chat.scheduledTask
    }

    /// The lines of heya's reply about these tasks: what it says about each, the tasks it says the same of on one line
    /// (「这批回报我核对完了：、 都已完成。」).
    static func replyLines(_ event: ChatEvent, tasks: [Int], titles: [Int: String]) -> [TaskReplyLine] {
        var lines: [TaskReplyLine] = []
        for task in tasks {
            let text = reply(event, task: task, titles: titles)
            if let i = lines.firstIndex(where: { $0.text == text }) {
                lines[i].tasks.append(task)
            } else {
                lines.append(TaskReplyLine(id: "\(event.id)/\(task)", tasks: [task], text: text, date: event.date))
            }
        }
        return lines
    }

    /// What the reply says about a task, in the server's sentence (「有新回报」 said nothing), or from a server that sends
    /// none, which task has news.
    static func reply(_ event: ChatEvent, task: Int, titles: [Int: String]) -> String {
        if let line = event.taskLines[task] { return line }
        if let title = titles[task], !title.isEmpty { return L.chat.taskReportTitle(String(task), String(title)) }
        return L.chat.taskReport(String(task))
    }

    /// A settled card: what it was about and how it ended, "关掉 · 过期没批，这条命令没有执行".
    static func settled(_ card: CardItem) -> String {
        let outcome: String
        switch card.state.phase {
        case let .decided(result): outcome = result.text
        case let .answeredLate(answer): outcome = L.chat.lateAnswer(String(answer))
        case .missed: outcome = CardText.missed
        case .open, .ended: outcome = L.chat.turnEnded
        }
        return about(card) + " · " + outcome
    }

    /// What a card was about, with its task: the approval's summary or the question, or which card it was when it
    /// says neither (「 的审批」).
    static func about(_ card: CardItem) -> String {
        if let what = what(card) { return card.task.map { withTask(what, $0) } ?? what }
        let who = card.task.map { "#\($0)" } ?? "Heya"
        switch card.content {
        case .approval: return L.chat.approvalAbout(String(who))
        case let .question(info): return info.kind == .plan ? L.chat.planAbout(String(who)) : L.chat.questionAbout(String(who))
        }
    }

    /// The approval's summary or the question, in one line (: 「 的审批已处理」
    /// did not say what); nil when the card has neither.
    static func what(_ card: CardItem) -> String? {
        let text: String
        switch card.content {
        case let .approval(info): text = oneLine(info.summary ?? "")
        case let .question(info): text = oneLine(info.item.question)
        }
        return text.isEmpty ? nil : text
    }

    /// A line that names its task, for where it stands alone.
    static func withTask(_ line: String, _ task: Int) -> String {
        line.range(of: "#\(task)(?![0-9])", options: .regularExpression) != nil ? line : "#\(task) " + line
    }

    /// The rest of a line after the number it starts with: " 停在页底" → "停在页底"; nil when it does not start with it.
    static func afterNumber(_ line: String, _ task: Int) -> String? {
        let number = "#\(task)"
        guard line.hasPrefix(number) else { return nil }
        let rest = line.dropFirst(number.count)
        if let next = rest.first, next.isASCII, next.isNumber { return nil }
        return rest.trimmingCharacters(in: .whitespaces)
    }

    private static func oneLine(_ text: String) -> String {
        text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " ")
    }
}
