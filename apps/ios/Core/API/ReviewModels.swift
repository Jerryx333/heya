import Foundation

/// A to-do from the daily review (`GET /api/todos`, docs/app-api.md「复盘」): open ones and those closed in the last 7 days.
struct TodoItem: Decodable, Equatable, Identifiable {
    let id: Int
    let title: String
    let detail: String
    /// Where it was noted, 「mac-b 2026-10-20 14:32」; nil for none.
    let origin: String?
    let createdAt: Int64
    let closedAt: Int64?
    let closeNote: String?

    var isOpen: Bool { closedAt == nil }

    init(id: Int, title: String, detail: String = "", origin: String? = nil, createdAt: Int64 = 0, closedAt: Int64? = nil, closeNote: String? = nil) {
        self.id = id; self.title = title; self.detail = detail; self.origin = origin
        self.createdAt = createdAt; self.closedAt = closedAt; self.closeNote = closeNote
    }

    enum CodingKeys: String, CodingKey { case id, title, detail, origin, createdAt, closedAt, closeNote }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id)
        title = try c.decode(String.self, forKey: .title)
        detail = c.lenient(String.self, .detail) ?? ""
        origin = c.lenient(String.self, .origin)
        createdAt = c.lenient(Int64.self, .createdAt) ?? 0
        closedAt = c.lenient(Int64.self, .closedAt)
        closeNote = c.lenient(String.self, .closeNote)
    }
}

/// `pages`: the Review pages beyond the to-dos this heya has (`research`, `toolkit`, …). A heya too old to say
/// leaves it out: then it has them all, as on the Mac.
struct TodoList: Decodable {
    let items: [TodoItem]
    var pages: [String]? = nil
}
struct TodoClosed: Decodable { let item: TodoItem }

/// A research-use report (`GET /api/research`).
struct ResearchReport: Decodable, Equatable, Identifiable, Hashable {
    let slug: String
    let title: String
    let question: String
    /// "draft" or "published".
    let status: String
    let created: String
    let published: String
    /// The published report's address; "" for a draft.
    let url: String
    /// The Markdown body, from `GET /api/research/<slug>` only.
    let body: String?

    var id: String { slug }
    var isPublished: Bool { status == "published" }

    enum CodingKeys: String, CodingKey { case slug, title, question, status, created, published, url, body }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        slug = try c.decode(String.self, forKey: .slug)
        title = c.lenient(String.self, .title) ?? slug
        question = c.lenient(String.self, .question) ?? ""
        status = c.lenient(String.self, .status) ?? "draft"
        created = c.lenient(String.self, .created) ?? ""
        published = c.lenient(String.self, .published) ?? ""
        url = c.lenient(String.self, .url) ?? ""
        body = c.lenient(String.self, .body)
    }
}

struct ResearchList: Decodable { let reports: [ResearchReport] }
struct ResearchStarted: Decodable { let id: Int }
struct ResearchSaved: Decodable { let report: ResearchReport; let changed: Bool; let deployed: Bool }
struct ResearchPublished: Decodable { let live: Bool }

/// What taking a report off the site left there, as heya's check after the deploy found it: `gone`, `cached` (with
/// `expires`, RFC 3339), `unknown` or `still-up`; no `site` when nothing was deployed.
struct ResearchTakedown: Decodable, Equatable {
    let deployed: Bool
    var site: String?
    var expires: String?

    /// Says what an unpublish or a delete left on the site, as the Mac's note does.
    func note(_ done: String) -> String {
        guard deployed else { return done }
        switch site {
        case "still-up": return L.review.takedownStillUp(done)
        case "cached":
            var until: String?
            if let expires, let at = ISO8601DateFormatter().date(from: expires) {
                until = ClockFormat.stamp(at, "yyyy-MM-dd HH:mm")
            }
            return L.review.takedownCached(done, until: until)
        case "unknown": return L.review.takedownUnchecked(done)
        default: return done
        }
    }
}
struct ResearchOne: Decodable { let report: ResearchReport }

/// The to-dos as the Mac's To-do page groups them: by the origin's first word (the Mac or tool), one starting with a
/// digit or none is Other (said in the language shown); open first in each, then by number.
enum TodoGroups {
    static func make(_ items: [TodoItem]) -> [(name: String, items: [TodoItem])] {
        let other = L.review.otherGroup
        var groups: [String: [TodoItem]] = [:]
        var order: [String] = []
        for item in items {
            let word = item.origin?.split(separator: " ").first.map(String.init) ?? ""
            let name = word.isEmpty || word.first?.isNumber == true ? other : word
            if groups[name] == nil { order.append(name) }
            groups[name, default: []].append(item)
        }
        let names = order.filter { $0 != other } + (groups[other] == nil ? [] : [other])
        return names.map { name in
            (name, groups[name]!.sorted { ($0.isOpen ? 0 : 1, $0.id) < ($1.isOpen ? 0 : 1, $1.id) })
        }
    }
}
