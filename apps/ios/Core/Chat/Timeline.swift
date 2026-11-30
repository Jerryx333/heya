import Foundation

/// The conversation events this app holds, oldest first, at most one per event ID. History pages and SSE
/// frames both merge into it in whatever order they arrive; `reset` empties it when the server says the
/// app's cursor has expired.
struct Timeline: Equatable {
    private(set) var events: [ChatEvent] = []
    private var ids: Set<Int64> = []

    /// The smallest event ID the server still has (from history pages and the SSE hello).
    private(set) var serverOldest: Int64?
    /// Set when a page before our oldest event came back empty: nothing more to fetch even if the bounds disagree.
    private(set) var exhausted = false

    init() {}

    /// The highest event ID seen: the `Last-Event-ID` for the next SSE connection.
    var lastEventId: Int64? { events.last?.id }
    var oldestLoadedId: Int64? { events.first?.id }

    /// Whether scrolling to the top should fetch another page. Once the oldest loaded event is the server's
    /// oldest, the app stops paging.
    var hasOlder: Bool {
        guard !exhausted, let first = events.first?.id, let oldest = serverOldest else { return false }
        return first > oldest
    }

    func contains(_ id: Int64) -> Bool { ids.contains(id) }

    /// Inserts events not seen before (by ID), keeping ID order. Returns the newly inserted ones, oldest first.
    @discardableResult
    mutating func merge<S: Sequence>(_ incoming: S) -> [ChatEvent] where S.Element == ChatEvent {
        var added: [ChatEvent] = []
        for event in incoming where !ids.contains(event.id) {
            ids.insert(event.id)
            added.append(event)
        }
        guard !added.isEmpty else { return [] }
        added.sort { $0.id < $1.id }
        if let last = events.last, let firstNew = added.first, firstNew.id > last.id {
            events.append(contentsOf: added) // the usual case: live events after everything we have
        } else {
            events.append(contentsOf: added)
            events.sort { $0.id < $1.id }
        }
        return added
    }

    /// Records a history page: its events and the server's bounds.
    @discardableResult
    mutating func mergePage(_ page: HistoryPage, requestedBefore before: Int64?) -> [ChatEvent] {
        serverOldest = page.oldest
        if before != nil, page.events.isEmpty { exhausted = true }
        return merge(page.events)
    }

    mutating func noteServerOldest(_ oldest: Int64) {
        serverOldest = oldest
    }

    /// Drops everything (the server sent `reset`, or the stream proved our cursor wrong).
    mutating func reset() {
        self = Timeline()
    }
}
