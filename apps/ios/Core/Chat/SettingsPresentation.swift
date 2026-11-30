import Foundation

/// Short summaries for the settings hierarchy; full details remain on the next page.
enum SettingsPresentation {
    /// Under 分工、AI、设备: every setting can be said to the AI in a task instead.
    static var askAI: String { L.settings.askAI }
    static func sources(_ roster: AIRoster?, accounts: AIAccounts?) -> String {
        guard let roster else { return L.common.loading }
        let extra = accounts?.accounts.filter { account in !roster.sources.contains { $0.id == "account:" + account.name } }.count ?? 0
        let paused = roster.sources.filter(\.paused).count
        return L.settings.sources(roster.sources.count + extra, paused: paused)
    }
    static func model(_ ai: AIModel) -> String { L.settings.modelUses(ai.costText, uses: uses(ai)) }
    static func uses(_ ai: AIModel) -> String { ai.usedBy.isEmpty ? L.settings.unused : ai.usedBy.joined(separator: "、") }
    static func rule(_ rule: TeamRule, label: (String) -> String) -> String {
        L.settings.ruleUses(rule.seats.isEmpty ? L.settings.none : rule.seats.map(label).joined(separator: " → "), count: rule.uses)
    }
    /// A lane that just followed the default split needs no mention. heya marks it (`byDefault`) in whatever
    /// language the reason is; picks kept from before are told by their Chinese words, and older tasks still say 「沿用原有分工」.
    static func isDefaultReason(_ lane: TeamRecent.Pick.Lane) -> Bool {
        let reason = lane.reason
        return lane.byDefault == true || reason.isEmpty || reason.contains("默认分工") || reason == "沿用原有分工" // l10n:content 匹配服务端发来的文字
    }
    ///: only picks that did not just follow the default split (rule, named AI, guard, Heya's own choice).
    static func unusual(_ recent: [TeamRecent]) -> [TeamRecent] {
        recent.filter { item in
            if item.pick.by == "named" || item.pick.by == "rule" { return true }
            if item.pick.by == "off" { return false }
            return item.pick.lanes.values.contains { !isDefaultReason($0) }
        }
    }
    /// One auto pick in one line: 「Codex 做｜Codex 只读 检查｜OpenCode 起草」, plus reasons that differ from the default split.
    static func recent(_ recent: TeamRecent, label: (String) -> String) -> String {
        let lanes = [("write", L.settings.recentWrite), ("review", L.settings.recentReview), ("draft", L.settings.recentDraft)]
        let line = lanes.compactMap { key, verb in recent.pick.lanes[key]?.seat.map { L.settings.recentLane(label($0), verb: verb) } }.joined(separator: "｜")
        let why = lanes.compactMap { key, verb in recent.pick.lanes[key].flatMap { isDefaultReason($0) ? nil : L.settings.recentReason(verb, reason: $0.reason) } }
        return why.isEmpty ? line : L.settings.recentReasons(line, reasons: why)
    }
    static func deviceIcon(kind: String, name: String) -> String {
        if kind == "host" { return "laptopcomputer" }
        if name.localizedCaseInsensitiveContains("iPad") { return "ipad" }
        if name.localizedCaseInsensitiveContains("iPhone") { return "iphone" }
        return "laptopcomputer"
    }
}

/// Nothing is shown until the user attempts deletion; confirmation never starts for an in-use account.
struct AccountRemovalPrompt {
    private var inUse = false
    var reason: String? { inUse ? L.account.inUse : nil }
    var confirming = false
    /// The alert was dismissed.
    mutating func dismiss() { inUse = false }
    mutating func request(_ account: AIAccount) {
        inUse = !account.canRemove
        confirming = account.canRemove
    }
}
