import Foundation

/// The pictures ticked in Heya's own photo picker: in the order they were ticked, never
/// more than `limit`. Ids are the library's local identifiers; the picker hands them back in this order.
struct PhotoSelection: Equatable {
    let limit: Int
    private(set) var ids: [String] = []

    init(limit: Int) { self.limit = max(limit, 0) }

    enum Toggle: Equatable { case added, removed, full }

    var isFull: Bool { ids.count >= limit }

    /// 1-based place in the order ticked, nil when not ticked: the number in the corner circle.
    func number(of id: String) -> Int? { ids.firstIndex(of: id).map { $0 + 1 } }

    func contains(_ id: String) -> Bool { ids.contains(id) }

    /// Ticks or unticks one; a tick past the limit changes nothing and says `.full`.
    @discardableResult
    mutating func toggle(_ id: String) -> Toggle {
        if let index = ids.firstIndex(of: id) {
            ids.remove(at: index)
            return .removed
        }
        guard !isFull else { return .full }
        ids.append(id)
        return .added
    }
}
