import Foundation

/// Claude's and Codex's weekly quota in words (:, as the Mac's seats page shows it): the task
/// header's short "额度 42%", and a line per account with when it resets.
enum QuotaFormat {
    /// At this share used or more the header's figure goes red.
    static let warnAt = 80

    struct Line: Equatable {
        let account: String
        let window: QuotaAccount.Window
        let at: Int64
        let now: Date
        let calendar: Calendar
        var title: String { QuotaFormat.name(account) + " " + QuotaFormat.span(window.window) }
        var used: String { QuotaFormat.passed(window, now: now) ? L.quota.reset : L.quota.used(window.used) }
        var reset: String {
            QuotaFormat.passed(window, now: now) ? "" : window.resetsAt.map { L.quota.resetAt(QuotaFormat.when($0, now: now, calendar: calendar)) } ?? ""
        }
        var age: String { QuotaFormat.age(at, now: now, calendar: calendar) }
        var warn: Bool { !QuotaFormat.passed(window, now: now) && window.used >= QuotaFormat.warnAt }
    }

    /// Whose quota a task runs on: claude for Claude models and seats, codex for GPT and Codex; nil for the rest
    /// (free seats through aiw), which have no quota to show.
    static func provider(model: String?, seat: String?) -> String? {
        for text in [model, seat].compactMap({ $0?.lowercased() }) where !text.isEmpty {
            if ["claude", "opus", "sonnet", "haiku", "fable"].contains(where: text.contains) { return "claude" }
            if text.hasPrefix("gpt") || text.contains("codex") { return "codex" }
            return nil
        }
        // The default seat is Claude.
        return seat?.isEmpty != false && model?.isEmpty != false ? "claude" : nil
    }

    /// That account's weekly window (its first one when it has no weekly).
    static func window(_ quota: [QuotaAccount], provider: String?) -> QuotaAccount.Window? {
        guard let account = quota.first(where: { $0.name == provider }) else { return nil }
        return account.windows.first { $0.window == "week" } ?? account.windows.first
    }

    /// The header's "额度 42%"; nil without that account's quota.
    static func short(_ quota: [QuotaAccount], provider: String?, now: Date = Date()) -> (text: String, warn: Bool)? {
        guard let window = window(quota, provider: provider) else { return nil }
        let used = passed(window, now: now) ? 0 : window.used
        return (L.quota.short(used), used >= warnAt)
    }

    /// A line per window, the task's own account first.
    static func lines(_ quota: [QuotaAccount], first provider: String? = nil, now: Date = Date(), calendar: Calendar = .current) -> [Line] {
        let ordered = quota.filter { $0.name == provider } + quota.filter { $0.name != provider }
        return ordered.flatMap { account in
            account.windows.map { window in
                Line(account: account.name, window: window, at: account.at, now: now, calendar: calendar)
            }
        }
    }

    static func name(_ account: String) -> String {
        switch account {
        case "claude": return "Claude"
        case "codex": return "Codex"
        default: return account
        }
    }

    static func span(_ window: String) -> String {
        switch window {
        case "week": return L.quota.week
        case "5h": return L.quota.fiveHours
        default: return window
        }
    }

    private static func passed(_ window: QuotaAccount.Window, now: Date) -> Bool {
        window.resetsAt.map { Double($0) / 1000 <= now.timeIntervalSince1970 } ?? false
    }

    /// "今天 15:00", "明天 03:00", "周四 03:00" within a week, else "11月12日 03:00".
    static func when(_ millis: Int64, now: Date, calendar: Calendar) -> String {
        let at = Date(timeIntervalSince1970: Double(millis) / 1000)
        let clock = ClockFormat.time(hour: calendar.component(.hour, from: at), minute: calendar.component(.minute, from: at))
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: at)).day ?? 99
        switch days {
        case 0: return L.quota.today(clock)
        case 1: return L.quota.tomorrow(clock)
        case 2..<7:
            return L.quota.weekday(calendar.component(.weekday, from: at), time: clock)
        default:
            return L.quota.monthDay(calendar.component(.month, from: at), day: calendar.component(.day, from: at), time: clock)
        }
    }

    /// heya shows a reading up to a week old when the source is rate-limited; one over 30 minutes says when.
    private static func age(_ at: Int64, now: Date, calendar: Calendar) -> String {
        guard at > 0 else { return "" }
        let read = Date(timeIntervalSince1970: Double(at) / 1000)
        guard now.timeIntervalSince(read) > 1800 else { return "" }
        let clock = ClockFormat.time(hour: calendar.component(.hour, from: read), minute: calendar.component(.minute, from: read))
        if calendar.isDate(read, inSameDayAs: now) { return L.quota.reading(clock) }
        if let day = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(read, inSameDayAs: day) { return L.quota.yesterdayReading(clock) }
        return L.quota.datedReading(calendar.component(.month, from: read), day: calendar.component(.day, from: read), time: clock)
    }
}
