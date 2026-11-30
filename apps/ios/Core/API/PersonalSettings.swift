import Foundation

struct PersonalName: Codable { var callName: String; var callNameManaged: Bool }
struct PersonalHabits: Codable { var text: String; var limit: Int; var base: String }
enum PersonalSaveResult {
    case name(PersonalName)
    case habits(PersonalHabits)

    var message: String {
        switch self {
        case .name: return L.personal.nameSaved
        case .habits: return L.personal.habitsSaved
        }
    }
}
extension APIClient {
    func personalName() async throws -> PersonalName {
        try Self.decode(PersonalName.self, try await perform(try makeRequest(method: "GET", path: "/api/settings/call-name", body: nil)))
    }
    func personalHabits() async throws -> PersonalHabits {
        try Self.decode(PersonalHabits.self, try await perform(try makeRequest(method: "GET", path: "/api/settings/habits", body: nil)))
    }
    @discardableResult
    func savePersonal(habits: Bool, value: String, base: String, reset: Bool = false) async throws -> PersonalSaveResult {
        var fields: [String: Any] = [habits ? "text" : "callName": value]
        if habits { if reset { fields["reset"] = true } else { fields["base"] = base } }
        let body = try JSONSerialization.data(withJSONObject: fields)
        let data = try await perform(try makeRequest(method: "PUT", path: habits ? "/api/settings/habits" : "/api/settings/call-name", body: body))
        return habits ? .habits(try Self.decode(PersonalHabits.self, data)) : .name(try Self.decode(PersonalName.self, data))
    }
}
