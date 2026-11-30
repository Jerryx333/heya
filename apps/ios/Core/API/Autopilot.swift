import Foundation

struct AutopilotGrant: Decodable, Equatable, Identifiable {
    let id: Int
    let taskId: Int?
    let at: Int64
    let kind: String
    let summary: String
}

struct TaskAutopilot: Decodable, Equatable {
    let enabled: Bool
    let editable: Bool
    let grants: [AutopilotGrant]
}

struct AutopilotReport: Decodable {
    struct Item: Decodable {
        let taskId: Int
        let title: String
        let why: String?
        let evidence: String?
    }

    let date: String
    let done: [Item]
    let granted: [AutopilotGrant]
    let held: [Item]
    let failed: [Item]
}

struct AutopilotCloseResult: Decodable, Identifiable {
    let id: Int
    let why: String?
}

extension APIClient {
    func setTaskAutopilot(id: Int, enabled: Bool) async throws {
        let body = try Self.encode(["enabled": enabled])
        _ = try await perform(try makeRequest(method: "PUT", path: "/api/tasks/\(id)/autopilot", body: body))
    }

    func autopilotReport() async throws -> AutopilotReport? {
        struct Response: Decodable { let report: AutopilotReport? }
        return try Self.decode(Response.self, try await perform(try makeRequest(method: "GET", path: "/api/autopilot/report", body: nil))).report
    }

    func closeAutopilotTasks(date: String, ids: [Int]) async throws -> [AutopilotCloseResult] {
        struct Request: Encodable { let date: String; let ids: [Int] }
        struct Response: Decodable { let results: [AutopilotCloseResult] }
        let body = try Self.encode(Request(date: date, ids: ids))
        return try Self.decode(Response.self, try await perform(try makeRequest(method: "POST", path: "/api/autopilot/report", body: body))).results
    }
}
