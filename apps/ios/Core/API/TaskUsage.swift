import Foundation

/// What a task spent (老板在  定「按单统计花费」): the detail's `usage`, its own sessions and the runs they
/// dispatched. `tokens` is nil when no part could be read — unknown, never 0; `unknown` counts what could not be.
struct TaskUsage: Equatable, Decodable {
    struct Part: Equatable, Decodable {
        /// task (its own sessions) or dispatch (aiw runs).
        let kind: String
        let seat: String?
        let model: String?
        let runs: Int
        let unknown: Int
        let tokens: Int?
        let input: Int
        let output: Int
        let cacheRead: Int
        let cacheWrite: Int
        let activeMs: Int?
        /// Its tokens at the model's API list price; nil without tokens or a price.
        let costUsd: Double?
        /// "seat" when only the seat's configured model priced it (a run that recorded `default`).
        let costFrom: String?

        enum CodingKeys: String, CodingKey { case kind, seat, model, runs, unknown, tokens, input, output, cacheRead, cacheWrite, activeMs, costUsd, costFrom }

        init(kind: String, seat: String?, model: String?, runs: Int = 1, unknown: Int = 0, tokens: Int?, input: Int = 0, output: Int = 0,
             cacheRead: Int = 0, cacheWrite: Int = 0, activeMs: Int?, costUsd: Double? = nil, costFrom: String? = nil) {
            self.kind = kind; self.seat = seat; self.model = model; self.runs = runs; self.unknown = unknown; self.tokens = tokens
            self.input = input; self.output = output; self.cacheRead = cacheRead; self.cacheWrite = cacheWrite; self.activeMs = activeMs
            self.costUsd = costUsd; self.costFrom = costFrom
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            kind = c.lenient(String.self, .kind) ?? "task"
            seat = c.lenient(String.self, .seat)
            model = c.lenient(String.self, .model)
            runs = c.integer(.runs) ?? 0
            unknown = c.integer(.unknown) ?? 0
            tokens = c.integer(.tokens)
            input = c.integer(.input) ?? 0
            output = c.integer(.output) ?? 0
            cacheRead = c.integer(.cacheRead) ?? 0
            cacheWrite = c.integer(.cacheWrite) ?? 0
            activeMs = c.integer(.activeMs)
            costUsd = c.lenient(Double.self, .costUsd)
            costFrom = c.lenient(String.self, .costFrom)
        }

        /// "任务 · claude-opus · Opus 5.5", "派单 · codex-sol（2 次）".
        var name: String {
            let seat = seat?.isEmpty == false ? seat! : L.api.defaultSeat
            var text = (kind == "dispatch" ? L.api.dispatch : L.api.task) + " · " + seat
            if let model, !model.isEmpty { text += " · " + TaskActual.name(model) }
            if runs > 1 { text += kind == "dispatch" ? L.api.runCount(runs) : L.api.sessionCount(runs) }
            return text
        }

        /// "3.1M · 1小时 00分", "未知 · 5分".
        var total: String {
            var text = tokens.map(TaskUsage.count) ?? L.api.unknown
            if let activeMs, activeMs > 0 { text += " · " + TaskUsage.time(activeMs) }
            if let costUsd { text += " · " + TaskUsage.usd(costUsd) }
            return text
        }

        var detail: String {
            guard tokens != nil else { return L.api.unrecordedTokens }
            var text = L.api.tokenDetail(TaskUsage.count(input), output: TaskUsage.count(output), read: TaskUsage.count(cacheRead), write: TaskUsage.count(cacheWrite))
            if unknown > 0 { text += L.api.unknownParts(unknown) }
            return text
        }
    }

    let tokens: Int?
    let activeMs: Int
    let unknown: Int
    let parts: [Part]
    /// The newest session's context as of its latest call, new at every step
    ///; nil before its first call.
    let context: Int?
    /// The priced parts at the providers' API list prices, not money paid; nil when none is priced.
    let costUsd: Double?
    /// The tokens of parts with no price.
    let unpriced: Int

    enum CodingKeys: String, CodingKey { case tokens, activeMs, unknown, parts, context, costUsd, unpriced }

    init(tokens: Int?, activeMs: Int, unknown: Int, parts: [Part], context: Int? = nil, costUsd: Double? = nil, unpriced: Int = 0) {
        self.tokens = tokens; self.activeMs = activeMs; self.unknown = unknown; self.parts = parts; self.context = context
        self.costUsd = costUsd; self.unpriced = unpriced
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        tokens = c.integer(.tokens)
        activeMs = c.integer(.activeMs) ?? 0
        unknown = c.integer(.unknown) ?? 0
        parts = (c.lenient([Lossy<Part>].self, .parts) ?? []).compactMap(\.value)
        context = c.integer(.context)
        costUsd = c.lenient(Double.self, .costUsd)
        unpriced = c.integer(.unpriced) ?? 0
    }

    /// The header's small line (: 老板 read the total there as the context, 「会话刚开就 50k，然后马上就上快两百了」):
    /// "上下文 58K"; nil before a call.
    var contextShort: String? { context.flatMap { $0 > 0 ? L.api.contextShort(Self.count($0)) : nil } }

    /// "当前上下文 58K"; nil before a call.
    var contextLine: String? { context.flatMap { $0 > 0 ? L.api.contextLine(Self.count($0)) : nil } }

    /// A context past this many tokens shows in red (老板在  定、 改成 30 万（「25w吧」，「改成超过30w吧」）), whatever the model.
    static let contextRedAbove = 300_000

    /// Whether the context line goes red.
    var contextOver: Bool { (context ?? 0) > Self.contextRedAbove }

    /// The popover's line over the parts, the total (: not in the header any more): "累计 3.2M token · 运行 1小时 05分 · 另有 2 处未知".
    var summary: String {
        var text = tokens.map { L.api.totalTokens(Self.count($0)) } ?? L.api.unknownTokens
        if activeMs > 0 { text += L.api.runtime(Self.time(activeMs)) }
        if unknown > 0, tokens != nil { text += L.api.moreUnknown(unknown) }
        return text
    }

    /// "按官方接口价折算约 $12.34 · 另有 1.5K token 没法折算"; nil with nothing priced.
    var costLine: String? {
        guard let costUsd else { return nil }
        var text = L.api.costEstimate(Self.usd(costUsd))
        if unpriced > 0 { text += L.api.unpricedTokens(Self.count(unpriced)) }
        return text
    }

    /// Under the parts when there is a price: what it is, and when a seat's configured model priced a run.
    var costNote: String? {
        guard costUsd != nil else { return nil }
        var text = L.api.costNote
        if parts.contains(where: { $0.costFrom == "seat" }) { text += L.api.costSeatNote }
        return text
    }

    /// $0.42, $12.34, $1,234; under a cent "<$0.01".
    static func usd(_ v: Double) -> String {
        switch v {
        case ...0: return "$0"
        case ..<0.01: return "<$0.01"
        case ..<1000: return String(format: "$%.2f", v)
        default:
            let n = Int(v.rounded())
            return "$\(n / 1000)," + String(format: "%03d", n % 1000)
        }
    }

    /// 980, 1.2K, 12K, 3.2M, 210M.
    static func count(_ n: Int) -> String {
        switch n {
        case 10_000_000...: return "\((n + 500_000) / 1_000_000)M"
        case 1_000_000...: return String(format: "%.1fM", Double(n) / 1e6)
        case 10_000...: return "\((n + 500) / 1000)K"
        case 1000...: return String(format: "%.1fK", Double(n) / 1e3)
        default: return "\(n)"
        }
    }

    /// 「35秒」「42分」「1小时 05分」 in Chinese; "35s", "42m", "1h 05m" in English (the Mac writes the same).
    static func time(_ ms: Int) -> String {
        let s = ms / 1000
        if s < 60 { return L.api.usageSeconds(s) }
        if s < 3600 { return L.api.usageMinutes(s / 60) }
        return L.api.usageHours(s / 3600, minutes: String(format: "%02d", s % 3600 / 60))
    }
}
