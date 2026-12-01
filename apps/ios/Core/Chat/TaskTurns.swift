import Foundation

/// What a task's page reads from its timeline, as the Mac does (`apps/desktop/ui_tasks.go`, `ui_replies.go`): how long
/// each turn took, whether the last report asks the owner to decide, and the replies a message offers as buttons.
enum TaskTurns {
    /// The reply「按建议做」sends.
    static var suggestReply: String { L.task.suggestReply }
    /// The quick asks of an empty box: the English label and the words sent.
    static var quickAsks: [(label: String, text: String)] { [(L.task.continueLabel, L.task.continueText), (L.task.howLabel, L.task.howText)] }

    /// How long each finished turn took, by the index of the report that ended it, and when the turn under way
    /// started (nil for none). A turn starts with the earliest words it took in, but not before the report ahead
    /// of it; words of a turn cut short start nothing; a report with no words before it, no time.
    static func times(_ timeline: [TaskTimelineEntry]) -> (took: [Int: Int64], current: Int64?) {
        var took: [Int: Int64] = [:]
        var words: Int64 = 0, now: Int64 = 0, lastEnd: Int64 = 0
        func earliest(_ at: Int64, _ than: Int64) -> Int64 { than == 0 || at < than ? at : than }
        for (i, entry) in timeline.enumerated() {
            switch entry.kind {
            case "owner", "heya":
                switch entry.status ?? "" {
                case "sending", "sent": now = earliest(entry.at, now)
                case "", "answered": words = earliest(entry.at, words)
                default: break
                }
            case "report":
                let start = max(words, lastEnd)
                if words > 0, entry.at > start { took[i] = entry.at - start }
                words = 0
                lastEnd = entry.at
            default: break
            }
        }
        return (took, now > 0 ? max(now, lastEnd) : nil)
    }

    /// "56 秒", "4 分 12 秒", "1 小时 5 分", as the Mac's `tookText`.
    static func tookText(_ ms: Int64) -> String {
        let seconds = max(ms / 1000, 0)
        if seconds < 60 { return L.task.seconds(String(seconds)) }
        if seconds < 3600 { return seconds % 60 == 0 ? L.task.minutes(String(seconds / 60)) : L.task.minutesSeconds(String(seconds / 60), String(seconds % 60)) }
        return TaskBackgroundText.elapsed(ms)
    }

    /// 「还在做（已 1 分）· 最近：…」 while it runs, 「最近：…」 after; nil without either.
    static func stepText(_ detail: TaskDetail, now: Date) -> String? {
        let step = detail.task.step?.summary ?? ""
        guard detail.task.status == "running" else { return step.isEmpty ? nil : L.task.latest(String(step)) }
        var line = L.task.stillWorking
        if let start = times(detail.timeline).current {
            line += L.task.elapsed(String(TaskBackgroundText.elapsed(max(0, Int64(now.timeIntervalSince1970 * 1000) - start))))
        }
        if !step.isEmpty { line += L.task.latestSuffix(String(step)) }
        return line
    }

    /// The task waits on the owner after a report with something to decide: the report is the last entry, the
    /// task is idle and nothing of the owner's waits to go in.
    static func askedToDecide(_ detail: TaskDetail, queued: Int) -> Bool {
        guard detail.task.status == "idle", queued == 0, let last = detail.timeline.last,
              last.kind == "report" || last.kind == "review" else { return false }
        return detail.task.advice // only the server reads the words
    }

    /// The box offers「Do as suggested」once the task has reported, except while the button under the report does.
    static func offersSuggestion(_ detail: TaskDetail, queued: Int) -> Bool {
        !askedToDecide(detail, queued: queued) && detail.timeline.contains { $0.kind == "report" }
    }

    /// Entries from this index on offer their replies: what the task and heya said since anyone last spoke to it.
    static func offerFrom(_ timeline: [TaskTimelineEntry]) -> Int {
        (timeline.lastIndex { $0.kind == "owner" || $0.kind == "heya" } ?? -1) + 1
    }

    // MARK: Replies

    static let choicesMax = 4
    /// 回 (or 回一句, 回个:  「你回一句『它来开』就行」), a colon at most, then the words in 「」 or 『』 on that line.
    private static let quote = try! NSRegularExpression(pattern: "回(?:一句|句|一个|个)?[：:]?[ \\t]*[「『]([^「」『』\\n]{1,80})[」』]") // l10n:content 匹配服务端发来的文字
    /// One more choice right after: 「…」或「…」, 「…」、「…」.
    private static let also = try! NSRegularExpression(pattern: "^[ \\t]*(?:或者|或|、|/|／)[ \\t]*[「『]([^「」『』\\n]{1,80})[」』]") // l10n:content 匹配服务端发来的文字
    private static let leads = ["直接", "就", "你", "可以", "请", "里", "只需", "要", "再", "后", "完", "时", "前", "的话", "页面", "或者", "或", "推荐", "比如", "例如"] // l10n:content 匹配服务端发来的文字
    /// Also what something else answers: 命令会回「…」, 不再回「…」, 仍回「…」.
    private static let notLeads = ["之前", "以前", "此前", "先前", "当时", "那时", "不要", "不再", "不会", "会", "仍", "仍然", "依然", "照旧", "照样"] // l10n:content 匹配服务端发来的文字
    /// What may follow a reply only a bold label leads (「**：** 回『重发』」): the clause ends, 就行, 我就….
    private static let endWords = ["就", "即可", "我", "便"] // l10n:content 匹配服务端发来的文字

    /// The replies a message offers, in order, each once: 回「上线」, 回「只拦密钥」或「保持现状」.
    /// 返回「…」, 已改回「…」, quoted lines (>) and code blocks offer nothing.
    static func replyChoices(_ text: String) -> [String] {
        var choices: [String] = []
        var seen: Set<String> = []
        func add(_ raw: String) -> Bool {
            let words = raw.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "*`")).trimmingCharacters(in: .whitespaces)
            // 回「……」 is a reply's shape, not a reply.
            if !words.trimmingCharacters(in: .punctuationCharacters.union(.symbols)).isEmpty, seen.insert(words).inserted {
                choices.append(words)
            }
            return choices.count == choicesMax
        }
        var fenced = false
        for line in text.components(separatedBy: "\n") {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") { fenced.toggle(); continue }
            if fenced || trimmed.hasPrefix(">") { continue }
            let ns = line as NSString
            for match in quote.matches(in: line, range: NSRange(location: 0, length: ns.length)) {
                let (leads, byMark) = lead(ns.substring(to: match.range.location))
                guard leads else { continue }
                var words = [ns.substring(with: match.range(at: 1))]
                var rest = ns.substring(from: match.range.location + match.range.length) as NSString
                while let more = also.firstMatch(in: rest as String, range: NSRange(location: 0, length: rest.length)) {
                    words.append(rest.substring(with: more.range(at: 1)))
                    rest = rest.substring(from: more.range.location + more.range.length) as NSString
                }
                if byMark, !ends(rest as String) { continue }
                for word in words where add(word) { return choices }
            }
        }
        return choices
    }

    /// Whether what comes before 回 lets it start a reply, and whether only a bold label does (then `ends` must hold).
    private static func lead(_ before: String) -> (Bool, Bool) {
        let trimmed = before.replacingOccurrences(of: "[ \\t]+$", with: "", options: .regularExpression)
        if trimmed.isEmpty { return (true, false) }
        if notLeads.contains(where: trimmed.hasSuffix) { return (false, false) }
        if leads.contains(where: trimmed.hasSuffix) { return (true, false) }
        guard let last = trimmed.unicodeScalars.last else { return (true, false) }
        if "「『“‘\"'".unicodeScalars.contains(last) { return (false, false) } // l10n:content 匹配服务端发来的文字
        if trimmed != before, last.isASCII, CharacterSet.alphanumerics.contains(last) {
            // 在 Main chat 回「…」 says where to reply; Alex 回「…」 and 老板 01:55 回「…」 say what someone said.
            var clause = Substring(trimmed)
            if let i = trimmed.lastIndex(where: { "。；！？，：;!?,:".contains($0) }) { clause = trimmed[trimmed.index(after: i)...] } // l10n:content 匹配服务端发来的文字
            return (clause.contains("在") || clause.contains("到"), false) // l10n:content 匹配服务端发来的文字
        }
        let mark = CharacterSet.punctuationCharacters.contains(last) || CharacterSet.symbols.contains(last)
        // A bold label before 回 (「- **还没发出去就断了**：回『没执行』」) often tells what something answers.
        return (mark, mark && ["**：", "**:", "：**", ":**"].contains(where: trimmed.hasSuffix)) // l10n:content 匹配服务端发来的文字
    }

    /// Whether what follows the replies ends the clause: 「：回『没执行』（守卫不可用）」 tells what something answers.
    private static func ends(_ after: String) -> Bool {
        let rest = after.drop { " \t*`".contains($0) }
        if rest.isEmpty || endWords.contains(where: { rest.hasPrefix($0) }) { return true }
        return "。！？；，、.!?;,".contains(rest.first!) // l10n:content 匹配服务端发来的文字
    }
}
