import Foundation

/// Search, as the Mac's ⌘K / ⌘F: This conversation searches the main chat
/// as loaded or the task shown, its whole timeline; All searches the tasks' titles (with their numbers) and the main
/// chat as loaded, and the task shown whole. heya answers for the rest once the typing stops (`GET /api/search`:
/// the main chat as far back as kept, every task's whole timeline), merged with what is loaded. The phone has no
/// Sessions page, so no sessions.
enum Find {
    /// The most results listed.
    static let shown = 60

    enum Scope: Equatable {
        case here
        case all
    }

    /// The conversation a search starts from.
    enum Place: Equatable {
        case chat
        case task(id: Int, title: String?)

        var label: String {
            switch self {
            case .chat: return L.find.fullHistory
            case let .task(id, title): return title.map { L.find.taskTitle(String(id), String($0)) } ?? L.find.taskNumber(String(id))
            }
        }
    }

    /// What a result opens.
    enum Target: Hashable {
        /// The main chat, scrolled to this event; `folded` when its long reply shows only its start.
        case chatEvent(Int64, folded: Bool)
        case task(Int)
        /// A task's timeline, scrolled to the entry at this index.
        case taskEntry(task: Int, index: Int)
        /// A task's timeline, scrolled to the entry heya found at this time, of this kind.
        case taskAt(task: Int, at: Int64, kind: String)
    }

    struct Hit: Identifiable, Equatable {
        /// Where it is, shown in All; nil within the conversation searched.
        var place: String?
        let who: String
        let at: Int64?
        let snippet: String
        let target: Target
        /// `chat:<event>` or `task:<id>:<at>:<kind>`: the same words found here and by heya.
        var key: String? = nil
        var id: Target { target }
    }

    struct Results: Equatable {
        var hits: [Hit] = []
        /// This conversation had none, so these are All's.
        var wider = false
    }

    /// The query's words, folded; every one must be in a match.
    static func terms(_ query: String) -> [String] {
        query.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
    }

    /// Whether text holds every term, ignoring case.
    static func matches(_ text: String, _ terms: [String]) -> Bool {
        guard !terms.isEmpty else { return false }
        let folded = text.lowercased()
        return terms.allSatisfy { folded.contains($0) }
    }

    /// Text on one line around the first term found: some words before it and more after, with an ellipsis where it
    /// was cut.
    static func snippet(_ text: String, _ terms: [String]) -> String {
        let line = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        let chars = Array(line)
        let folded = Array(line.lowercased())
        var first: Int?
        if folded.count == chars.count {
            for term in terms {
                if let i = index(of: Array(term), in: folded), first.map({ i < $0 }) ?? true { first = i }
            }
        }
        let before = 30, length = 140
        let start = max(0, (first ?? 0) - before)
        let end = min(chars.count, start + length)
        var out = String(chars[start..<end])
        if start > 0 { out = "…" + out }
        if end < chars.count { out += "…" }
        return out
    }

    /// The ranges of the snippet that match a term, for highlighting.
    static func marks(_ snippet: String, _ terms: [String]) -> [Range<Int>] {
        let folded = Array(snippet.lowercased())
        guard folded.count == snippet.count else { return [] }
        var marked = [Bool](repeating: false, count: folded.count)
        for term in terms {
            let t = Array(term)
            var i = 0
            while i + t.count <= folded.count, let j = index(of: t, in: Array(folded[i...])) {
                for k in 0..<t.count { marked[i + j + k] = true }
                i += j + t.count
            }
        }
        var ranges: [Range<Int>] = []
        var i = 0
        while i < marked.count {
            guard marked[i] else { i += 1; continue }
            var j = i
            while j < marked.count, marked[j] { j += 1 }
            ranges.append(i..<j)
            i = j
        }
        return ranges
    }

    private static func index(of term: [Character], in text: [Character]) -> Int? {
        guard !term.isEmpty, term.count <= text.count else { return nil }
        for i in 0...(text.count - term.count) where text[i] == term[0] {
            if Array(text[i..<(i + term.count)]) == term { return i }
        }
        return nil
    }

    // MARK: Searching

    /// The results for a query: This conversation's, or with none (or in All) the titles, the task shown and the
    /// main chat, at most `shown`.
    static func results(query: String, scope: Scope, place: Place?, tasks: [TaskSummary], chat: [ChatRow],
                        timeline: [TaskTimelineEntry]?, remote: [SearchHit] = []) -> Results {
        let terms = terms(query)
        guard !terms.isEmpty else { return Results() }
        var here: [Hit] = []
        switch place {
        case .chat: here = merge(chatHits(chat, terms, place: nil), remoteHits(remote, terms, here: place))
        case let .task(id, _): here = merge(taskHits(id: id, timeline ?? [], terms), remoteHits(remote, terms, here: place))
        case nil: break
        }
        var out = Results(hits: here)
        if scope == .all || place == nil || here.isEmpty {
            out.wider = scope == .here && place != nil
            var words = chatHits(chat, terms, place: Place.chat.label)
            if case .task = place, let place {
                words += here.map { var hit = $0; hit.place = hit.place ?? place.label; return hit }
            }
            // Titles first, then the words, newest first.
            out.hits = merge(titleHits(tasks, terms), remoteTitles(remote, terms, tasks: tasks)) + merge(words, remoteHits(remote, terms, here: nil))
        }
        out.hits = Array(out.hits.prefix(shown))
        return out
    }

    /// Local then remote, each match once (the loaded copy kept), newest first.
    static func merge(_ local: [Hit], _ remote: [Hit]) -> [Hit] {
        var seen = Set<String>()
        let hits = (local + remote).filter { hit in
            guard let key = hit.key else { return true }
            return seen.insert(key).inserted
        }
        return hits.enumerated().sorted { ($0.element.at ?? 0, -$0.offset) > ($1.element.at ?? 0, -$1.offset) }.map(\.element)
    }

    /// heya's hits; with `here` only those in that conversation, which need no place.
    static func remoteHits(_ hits: [SearchHit], _ terms: [String], here: Place?) -> [Hit] {
        let current: Int? = { if case let .task(id, _) = here { return id }; return nil }()
        return hits.compactMap { hit in
            switch hit.kind {
            case "chat":
                guard let id = hit.id, here == nil || here == .chat else { return nil }
                return Hit(place: here == nil ? Place.chat.label : nil, who: hit.who == "owner" ? L.find.you : "Heya", at: hit.at,
                           snippet: snippet(hit.text, terms), target: .chatEvent(id, folded: true), key: "chat:\(id)")
            case "task":
                guard let task = hit.task, hit.who != "title" else { return nil }
                if here != nil, task != current { return nil }
                let place = task == current ? nil : Place.task(id: task, title: hit.title).label
                return Hit(place: place, who: who(hit.who), at: hit.at, snippet: snippet(hit.text, terms),
                           target: .taskAt(task: task, at: hit.at, kind: hit.who), key: "task:\(task):\(hit.at):\(hit.who)")
            default:
                return nil
            }
        }
    }

    /// The owner's words and heya's in the main chat as loaded, newest first.
    static func chatHits(_ rows: [ChatRow], _ terms: [String], place: String?) -> [Hit] {
        rows.reversed().compactMap { row in
            guard case let .event(event, display) = row else { return nil }
            let who: String
            switch display.side {
            case .owner: who = L.find.you
            case .heya: who = "Heya"
            case .divider: return nil
            }
            guard matches(event.text, terms) else { return nil }
            return Hit(place: place, who: who, at: event.createdAt, snippet: snippet(event.text, terms),
                       target: .chatEvent(event.id, folded: display.excerpt != nil), key: "chat:\(event.id)")
        }
    }

    /// A task's whole timeline, newest first.
    static func taskHits(id: Int, _ timeline: [TaskTimelineEntry], _ terms: [String]) -> [Hit] {
        timeline.enumerated().reversed().compactMap { index, entry in
            guard matches(entry.text, terms) else { return nil }
            return Hit(place: nil, who: who(entry.kind), at: entry.at, snippet: snippet(entry.text, terms),
                       target: .taskEntry(task: id, index: index), key: "task:\(id):\(entry.at):\(entry.kind)")
        }
    }

    /// The tasks whose number, title or folder hold the words; one found by its folder names the folder, as the Mac's
    /// ⌘K.
    static func titleHits(_ tasks: [TaskSummary], _ terms: [String]) -> [Hit] {
        tasks.compactMap { task in
            let title = task.title
            guard titleMatches(task.id, title + " " + (task.dir ?? ""), terms) else { return nil }
            var place = "#\(task.id)"
            if !titleMatches(task.id, title, terms), let dir = task.dir {
                place += " · " + (dir as NSString).lastPathComponent
            }
            return Hit(place: place, who: closed(task.status) ? L.find.closedTask : L.find.task, at: task.lastAt,
                       snippet: task.title, target: .task(task.id), key: "title:\(task.id)")
        }
    }

    /// Titles returned by heya also include closed tasks outside the recent task list.
    static func remoteTitles(_ hits: [SearchHit], _ terms: [String], tasks: [TaskSummary] = []) -> [Hit] {
        hits.compactMap { hit in
            guard hit.kind == "task", hit.who == "title", let task = hit.task else { return nil }
            let live = tasks.first { $0.id == task }
            let title = live?.title ?? hit.title ?? hit.text
            var place = "#\(task)"
            if !titleMatches(task, title, terms), let dir = live?.dir ?? hit.dir, !dir.isEmpty {
                place += " · " + (dir as NSString).lastPathComponent
            }
            return Hit(place: place, who: closed(live?.status ?? hit.status) ? L.find.closedTask : L.find.task, at: live != nil ? live?.lastAt : hit.at,
                       snippet: title, target: .task(task), key: "title:\(task)")
        }
    }

    static func closed(_ status: String?) -> Bool { status == "closed" || status == "stopped" }

    static func titleMatches(_ id: Int, _ text: String, _ terms: [String]) -> Bool {
        !terms.isEmpty && terms.allSatisfy { $0 == String(id) || $0 == "#\(id)" || matches(text, [$0]) }
    }

    static func who(_ kind: String) -> String {
        switch kind {
        case "owner": return L.find.you
        case "heya": return "Heya"
        case "report": return L.find.report
        case "review": return L.find.review
        default: return kind
        }
    }
}
