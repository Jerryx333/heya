import Foundation

extension PendingItem {
    /// The card this item is; nil for a target this app does not know, or an item without its payload.
    var card: CardContent? {
        switch target {
        case .approval: return approval.map(CardContent.approval)
        case .question:
            guard let question else { return nil }
            // The item's own index is the sub-question; the payload should agree, but the item says which one.
            guard let index, index != question.index else { return .question(question) }
            return .question(QuestionInfo(id: question.id, index: index, kind: question.kind, item: question.item,
                                          expiresAt: question.expiresAt))
        case .unknown: return nil
        }
    }
}

/// The "N 件事等你回" list while it is open. It starts from `GET /api/pending` and keeps every card it has
/// shown, so answered ones stay with a check; cards that come up later are added at the end.
struct PendingInbox: Equatable {
    struct Entry: Equatable {
        let item: PendingItem
        let content: CardContent
        var key: CardKey { content.key }
    }

    private(set) var entries: [Entry] = []
    /// Keys the server listed last time; an entry missing from it has been settled.
    private(set) var listed: Set<CardKey> = []
    /// The first fetch after opening has not come back yet.
    private(set) var loading: Bool

    init(items: [PendingItem], loading: Bool) {
        self.loading = loading
        merge(items)
    }

    /// A newer `GET /api/pending`: updates what is there, appends what is new, keeps what has gone.
    mutating func refresh(with items: [PendingItem]) {
        loading = false
        merge(items)
    }

    private mutating func merge(_ items: [PendingItem]) {
        listed = []
        for item in items {
            guard let content = item.card else { continue }
            let entry = Entry(item: item, content: content)
            listed.insert(entry.key)
            if let at = entries.firstIndex(where: { $0.key == entry.key }) {
                entries[at] = entry
            } else {
                entries.append(entry)
            }
        }
    }

    func isListed(_ key: CardKey) -> Bool { listed.contains(key) }

    /// How many in this list still wait (for the header): listed and not answered.
    func waitingCount(states: [CardKey: CardState]) -> Int {
        entries.filter { states[$0.key]?.phase.isOpen ?? true }.count
    }
}

extension Array where Element == PendingItem {
    /// The N in "N 件事等你回" from a fetched list: items not answered yet.
    var waitingCount: Int { filter { !$0.answered && $0.card != nil }.count }
}
