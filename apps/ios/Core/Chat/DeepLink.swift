import Foundation

/// `heya://approval/<id>` and `heya://question/<id>`: what a Bark reminder opens. The chat opens and, if the card
/// still waits for the owner, scrolls to it and lights it.
enum DeepLink: Equatable {
    case approval(String)
    case question(String)

    static let scheme = "heya"

    enum Page: String { case highlights, toolkit, circle }

    static func page(_ url: URL) -> Page? {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme?.lowercased() == scheme,
              parts.user == nil, parts.password == nil, parts.port == nil, parts.fragment == nil,
              parts.query == nil, parts.path.isEmpty, let host = parts.host?.lowercased() else { return nil }
        return Page(rawValue: host)
    }

    /// nil for anything else: another scheme or kind, a missing or odd ID, extra path parts, a query.
    static func parse(_ url: URL) -> DeepLink? {
        guard url.scheme?.lowercased() == scheme,
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.query == nil, parts.fragment == nil, parts.user == nil, parts.password == nil, parts.port == nil,
              let host = parts.host?.lowercased() else {
            return nil
        }
        let path = parts.percentEncodedPath
        guard path.hasPrefix("/") else { return nil }
        var id = String(path.dropFirst())
        if id.hasSuffix("/") { id.removeLast() }
        guard (try? APIClient.pathSegment(id)) != nil else { return nil }
        switch host {
        case "approval": return .approval(id)
        case "question": return .question(id)
        default: return nil
        }
    }

    var target: Decision.Target {
        switch self {
        case .approval: return .approval
        case .question: return .question
        }
    }

    var id: String {
        switch self {
        case let .approval(id), let .question(id): return id
        }
    }
}

/// "Scroll to this card and light it once"; a new request each time, even for the same card.
struct JumpRequest: Equatable {
    let eventId: Int64
    let token = UUID()
    /// The chat row of the card's event.
    var rowId: String { "event-\(eventId)" }
}

/// A task's timeline entry to scroll to and light once, from a search result: by its index in the timeline
/// shown, or (one heya found) by its time and kind, read from then on (`from`).
struct FindSpot: Equatable {
    let task: Int
    var index: Int? = nil
    var at: Int64? = nil
    var kind: String? = nil
    let token = UUID()

    /// Where it is in this timeline, nil while not in it.
    func index(in timeline: [TaskTimelineEntry]) -> Int? {
        if let index { return timeline.indices.contains(index) ? index : nil }
        return timeline.lastIndex { $0.at == at && $0.kind == kind }
    }
}

struct NotificationPageRequest: Equatable {
    let page: DeepLink.Page
    let token = UUID()
}

extension ChatModel {
    /// Use the frame's pending count, or the unanswered items before it arrives.
    var pendingCount: Int { pendingFrameCount ?? pendingItems.waitingCount }

    func openNotificationPage(_ page: DeepLink.Page) {
        closeInbox()
        notificationPage = NotificationPageRequest(page: page)
    }
}
