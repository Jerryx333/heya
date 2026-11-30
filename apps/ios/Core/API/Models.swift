import Foundation

/// One row of the server's conversation event table, as `/api/history` and the SSE `event` frames carry it.
/// Decoding is lenient: unknown fields are ignored, an unknown `kind`, `outlet` or `type` is kept as
/// `.unknown(…)` (and not shown), a field of the wrong type counts as missing, and only `id` and `kind` are
/// required.
struct ChatEvent: Identifiable, Equatable, Decodable {
    enum Kind: Equatable {
        /// A message into the main session: the owner's (Discord or App) or a scheduled job.
        case incoming
        /// A message heya wrote to its outbox: reply, notice, approval, question, image.
        case outgoing
        /// The agent started a new session.
        case session
        /// An approval or question reached its result (phase 2); not shown itself, it updates the card.
        case decision
        case unknown(String)

        init(raw: String) {
            switch raw {
            case "in": self = .incoming
            case "out": self = .outgoing
            case "session": self = .session
            case "decision": self = .decision
            default: self = .unknown(raw)
            }
        }
    }

    enum Outlet: Equatable {
        case app
        case discordDM
        case discordHome
        case unknown(String)

        init(raw: String) {
            switch raw {
            case "app": self = .app
            case "discord-dm": self = .discordDM
            case "discord-home": self = .discordHome
            default: self = .unknown(raw)
            }
        }
    }

    enum OutType: Equatable {
        case reply
        case notice
        case approval
        case question
        case image
        case unknown(String)

        init(raw: String) {
            switch raw {
            case "reply": self = .reply
            case "notice": self = .notice
            case "approval": self = .approval
            case "question": self = .question
            case "image": self = .image
            default: self = .unknown(raw)
            }
        }
    }

    let id: Int64
    let kind: Kind
    /// Absent on `session` events.
    let outlet: Outlet?
    let text: String
    /// Milliseconds since 1970.
    let createdAt: Int64?
    /// `in` only: `discord`, `app` or `schedule`.
    let via: String?
    /// `in` only, when `via` is `app`: the `clientId` the app sent the message with.
    let clientId: String?
    /// `out` only.
    let type: OutType?
    /// `out` only, reserved for phase 2 (which request this answers); phase 1 servers do not send it.
    let replyTo: String?
    /// `in` only: the message was taken as a command (`"command"`) or as an answer typed in Discord
    /// (`"approval"`, `"question"`) instead of going to heya.
    let handled: String?
    /// `session` only: why the session was replaced (`new`, `context`, `idle`).
    let reason: String?
    /// `out` with type `approval`: what the card shows.
    let approval: ApprovalInfo?
    /// `out` with type `question`: one sub-question, or a plan to confirm.
    let question: QuestionInfo?
    /// `kind: "decision"`: which card it settles and how.
    let decision: Decision?
    /// `in` only, if the server echoes it: the card a late answer was sent for.
    let quote: MessageQuote?
    /// Images: the owner's (`in`) or heya's (`out`, type `image`), fetched by ID.
    let attachments: [EventAttachment]
    /// `out` with type `reply`: the tasks whose reports it answers. The chat shows one line, the tasks the whole reply.
    let tasks: [Int]
    /// With `tasks`: what the reply says about each, in a sentence, by task (the chat's line about it).
    let taskLines: [Int: String]
    /// `in` with `via` `schedule`: the job's name, which the chat shows instead of its prompt.
    let schedule: String?
    /// `out` with type `reply`: the start of a long reply to scheduled jobs, which the chat shows until opened.
    let excerpt: String?
    /// `out` only: which kind of message it is, for the 要事 page; nil from an older server.
    let category: Category?

    /// Contract `category`. A value this version does not know counts as `chatter`.
    enum Category: Equatable {
        case alert, approval, question, digest, record, receipt, chatter

        init(raw: String) {
            switch raw {
            case "alert": self = .alert
            case "approval": self = .approval
            case "question": self = .question
            case "digest": self = .digest
            case "record": self = .record
            case "receipt": self = .receipt
            default: self = .chatter
            }
        }
    }

    init(id: Int64, kind: Kind, outlet: Outlet? = nil, text: String = "", createdAt: Int64? = nil,
         via: String? = nil, clientId: String? = nil, type: OutType? = nil, replyTo: String? = nil,
         handled: String? = nil, reason: String? = nil, approval: ApprovalInfo? = nil, question: QuestionInfo? = nil,
         decision: Decision? = nil, quote: MessageQuote? = nil, attachments: [EventAttachment] = [], tasks: [Int] = [],
         taskLines: [Int: String] = [:], schedule: String? = nil, excerpt: String? = nil,
         category: Category? = nil) {
        self.id = id
        self.kind = kind
        self.outlet = outlet
        self.text = text
        self.createdAt = createdAt
        self.via = via
        self.clientId = clientId
        self.type = type
        self.replyTo = replyTo
        self.handled = handled
        self.reason = reason
        self.approval = approval
        self.question = question
        self.decision = decision
        self.quote = quote
        self.attachments = attachments
        self.tasks = tasks
        self.taskLines = taskLines
        self.schedule = schedule
        self.excerpt = excerpt
        self.category = category
    }

    enum CodingKeys: String, CodingKey {
        case id, kind, outlet, text, createdAt, via, clientId, type, replyTo, handled, reason, approval, question, quote, attachments, tasks
        case taskLines, schedule, excerpt, category
        case target, targetId, status, index, answer
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int64.self, forKey: .id)
        kind = Kind(raw: try c.decode(String.self, forKey: .kind))
        // Optional fields of the wrong type are treated as missing rather than failing the whole event.
        outlet = c.lenient(String.self, .outlet).map(Outlet.init(raw:))
        text = c.lenient(String.self, .text) ?? ""
        createdAt = c.millis(.createdAt)
        via = c.lenient(String.self, .via)
        clientId = c.lenient(String.self, .clientId)
        type = c.lenient(String.self, .type).map(OutType.init(raw:))
        replyTo = c.lenient(String.self, .replyTo)
        handled = c.lenient(String.self, .handled)
        reason = c.lenient(String.self, .reason)
        approval = c.lenient(ApprovalInfo.self, .approval)
        question = c.lenient(QuestionInfo.self, .question)
        quote = c.lenient(MessageQuote.self, .quote)
        attachments = (c.lenient([Lossy<EventAttachment>].self, .attachments) ?? []).compactMap(\.value)
        tasks = (c.lenient([Lossy<Int>].self, .tasks) ?? []).compactMap(\.value).filter { $0 > 0 }
        taskLines = Dictionary((c.lenient([Lossy<TaskSentence>].self, .taskLines) ?? []).compactMap(\.value).map { ($0.task, $0.line) },
                               uniquingKeysWith: { first, _ in first })
        schedule = c.lenient(String.self, .schedule).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : $0 }
        excerpt = c.lenient(String.self, .excerpt).flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        category = c.lenient(String.self, .category).map(Category.init(raw:))
        if kind == .decision, let targetId = c.lenient(String.self, .targetId), !targetId.isEmpty {
            decision = Decision(target: Decision.Target(raw: c.lenient(String.self, .target) ?? ""), targetId: targetId,
                                status: c.lenient(String.self, .status) ?? "", index: c.integer(.index),
                                answer: c.lenient(String.self, .answer))
        } else {
            decision = nil
        }
    }

    var date: Date? { createdAt.map { Date(timeIntervalSince1970: Double($0) / 1000) } }
}

/// One of a reply's `taskLines`: `{ task, line }`, a positive task and a sentence.
struct TaskSentence: Decodable {
    let task: Int
    let line: String

    enum CodingKeys: String, CodingKey { case task, line }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let task = c.integer(.task), task > 0,
              let line = c.lenient(String.self, .line)?.trimmingCharacters(in: .whitespacesAndNewlines), !line.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .task, in: c, debugDescription: "a task line without a task or a sentence")
        }
        self.task = task
        self.line = line
    }
}

/// An image on an event: `{ id, mime, size }`, plus `name` on heya's.
struct EventAttachment: Equatable, Decodable {
    let id: String
    let mime: String?
    let size: Int?
    let name: String?

    init(id: String, mime: String? = "image/jpeg", size: Int? = nil, name: String? = nil) {
        self.id = id
        self.mime = mime
        self.size = size
        self.name = name
    }

    enum CodingKeys: String, CodingKey { case id, mime, size, name }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // The ID goes into a request path and a file name: plain ID characters only.
        guard let id = c.lenient(String.self, .id), (try? APIClient.pathSegment(id)) != nil else {
            throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "attachment without a usable id")
        }
        self.id = id
        mime = c.lenient(String.self, .mime)
        size = c.integer(.size)
        name = c.lenient(String.self, .name)
    }
}

/// What a `decision` event says about one approval or question (contract 2a).
struct Decision: Equatable {
    enum Target: Equatable {
        case approval
        case question
        case unknown(String)

        init(raw: String) {
            switch raw {
            case "approval": self = .approval
            case "question": self = .question
            default: self = .unknown(raw)
            }
        }
    }

    let target: Target
    let targetId: String
    /// approved, rejected, expired, voided, answered, ended, … (anything else counts as "handled").
    let status: String
    /// Questions only: the sub-question answered. Absent: every sub-question not answered yet.
    let index: Int?
    let answer: String?
}

extension KeyedDecodingContainer {
    /// The value, or nil when it is missing, null or of another type.
    func lenient<T: Decodable>(_ type: T.Type, _ key: Key) -> T? {
        (try? decodeIfPresent(type, forKey: key)) ?? nil
    }

    /// Milliseconds since 1970, also from a JSON number with a fraction; nil when out of range.
    func millis(_ key: Key) -> Int64? {
        if let value = try? decodeIfPresent(Int64.self, forKey: key) { return value }
        if let value = try? decodeIfPresent(Double.self, forKey: key), value.isFinite, abs(value) < 9e18 { return Int64(value) }
        return nil
    }

    /// A whole number, also from `3.0`; nil for fractions, out-of-range values and other types.
    func integer(_ key: Key) -> Int? {
        if let value = try? decodeIfPresent(Int.self, forKey: key) { return value }
        if let value = try? decodeIfPresent(Double.self, forKey: key), value.isFinite, value.rounded() == value,
           abs(value) < 9e15 { return Int(value) }
        return nil
    }
}

/// `GET /api/history`: events newest first, plus the table's current bounds.
struct HistoryPage: Equatable, Decodable {
    let events: [ChatEvent]
    let oldest: Int64
    let watermark: Int64

    enum CodingKeys: String, CodingKey { case events, oldest, watermark }

    init(events: [ChatEvent], oldest: Int64, watermark: Int64) {
        self.events = events
        self.oldest = oldest
        self.watermark = watermark
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // One bad element must not cost the whole page.
        events = try c.decode([Lossy<ChatEvent>].self, forKey: .events).compactMap(\.value)
        oldest = try c.decode(Int64.self, forKey: .oldest)
        watermark = try c.decode(Int64.self, forKey: .watermark)
    }
}

/// The first SSE frame, `event: hello`.
struct StreamHello: Equatable, Decodable {
    let watermark: Int64
    let oldest: Int64
    let serverTime: Int64?

    init(watermark: Int64, oldest: Int64, serverTime: Int64?) {
        self.watermark = watermark
        self.oldest = oldest
        self.serverTime = serverTime
    }

    enum CodingKeys: String, CodingKey { case watermark, oldest, serverTime }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        watermark = try c.decode(Int64.self, forKey: .watermark)
        oldest = try c.decode(Int64.self, forKey: .oldest)
        serverTime = c.millis(.serverTime)
    }
}

struct MeResponse: Equatable, Decodable {
    let deviceId: String
    let name: String
    let fingerprint: String
    let status: String
    /// `host:port` of the computers that say where the phone is (NetworkHint); absent from an older heya.
    var probes: [String]? = nil
}

struct SendResponse: Equatable, Decodable {
    let requestId: String
}

struct ErrorBody: Decodable {
    let error: String
}

/// Decodes `T` or yields nil, so arrays survive elements this app cannot read.
struct Lossy<T: Decodable>: Decodable {
    let value: T?

    init(from decoder: Decoder) throws {
        value = try? T(from: decoder)
    }
}
