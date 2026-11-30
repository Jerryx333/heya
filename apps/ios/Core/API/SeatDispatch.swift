import Foundation

/// Retain the seat name and public activity for the task board and record.
struct SeatDispatch: Decodable, Equatable, Identifiable {
    struct ID: Hashable {
        let seat: String
        let startedAt: Int64
    }

    var id: ID { ID(seat: seat, startedAt: startedAt) }

    struct Owner: Decodable, Equatable {
        let kind: String
        var task: Int? = nil
        var session: String? = nil
    }
    struct Step: Decodable, Equatable {
        let text: String
        let at: Int64
    }
    struct Activity: Decodable, Equatable {
        let steps: [Step]
        let lastAt: Int64
    }
    let owner: Owner
    var seat: String
    var state: String
    var startedAt: Int64
    var timeout: Int64? = nil
    var endedAt: Int64? = nil
    var activity: Activity? = nil

    enum CodingKeys: String, CodingKey { case owner, seat, state, startedAt, timeout, endedAt, activity }

    init(owner: Owner, state: String, startedAt: Int64, seat: String = "", activity: Activity? = nil) {
        self.owner = owner; self.seat = seat; self.state = state; self.startedAt = startedAt; self.activity = activity
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        owner = try c.decode(Owner.self, forKey: .owner)
        seat = c.lenient(String.self, .seat) ?? ""
        state = try c.decode(String.self, forKey: .state)
        startedAt = try c.decode(Int64.self, forKey: .startedAt)
        timeout = c.millis(.timeout)
        endedAt = c.millis(.endedAt)
        activity = c.lenient(Activity.self, .activity)
    }
}
