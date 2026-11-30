import Foundation

/// The acceptance steps a task reported when it started: done of total for the list, every step
/// on the task page (also returned in the list). Steps the owner called off are `dropped` and out of the total; `earlier` is the
/// rounds reported before this one, oldest first.
struct TaskPlan: Equatable, Decodable {
    let done: Int
    let total: Int
    let dropped: Int
    let steps: [PlanStep]
    let earlier: [Round]

    struct Acceptance: Equatable, Decodable {
        let kind: String
        var command: String? = nil
        var output: String? = nil
        var path: String? = nil
        var reason: String? = nil
        var detail: String {
            switch kind {
            case "check": return "\(L.task.planChecked): \(command ?? "")\n\(output ?? "")"
            case "evidence": return "\(L.task.planEvidence): \(path ?? "")"
            case "unverified": return "\(L.task.planUnverified): \(reason ?? "")"
            default: return ""
            }
        }
    }

    struct PlanStep: Equatable, Decodable {
        let text: String
        let done: Bool
        let dropped: Bool
        var acceptance: Acceptance? = nil
        var unverified: Bool { acceptance?.kind == "unverified" }
        var checked: Bool { done }
        var displayText: String {
            if dropped { return "\(text) · \(L.task.planDropped)" }
            if unverified { return "\(text) · \(acceptance?.detail ?? "")" }
            return text
        }

        enum CodingKeys: String, CodingKey { case text, done, dropped, acceptance }

        init(text: String, done: Bool, dropped: Bool = false) {
            self.text = text
            self.done = done
            self.dropped = dropped
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            text = try c.decode(String.self, forKey: .text)
            done = try c.decode(Bool.self, forKey: .done)
            dropped = c.lenient(Bool.self, .dropped) ?? false
            acceptance = c.lenient(Acceptance.self, .acceptance)
        }
    }

    struct Round: Equatable, Decodable {
        let done: Int
        let total: Int
        let steps: [PlanStep]

        enum CodingKeys: String, CodingKey { case done, total, steps }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            done = try c.decode(Int.self, forKey: .done)
            total = try c.decode(Int.self, forKey: .total)
            steps = (c.lenient([Lossy<PlanStep>].self, .steps) ?? []).compactMap(\.value)
        }
    }

    enum CodingKeys: String, CodingKey { case done, total, dropped, steps, earlier }

    init(done: Int, total: Int, steps: [PlanStep] = [], dropped: Int = 0) {
        self.done = done
        self.total = total
        self.dropped = dropped
        self.steps = steps
        self.earlier = []
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        done = try c.decode(Int.self, forKey: .done)
        total = try c.decode(Int.self, forKey: .total)
        dropped = c.lenient(Int.self, .dropped) ?? 0
        steps = (c.lenient([Lossy<PlanStep>].self, .steps) ?? []).compactMap(\.value)
        earlier = (c.lenient([Lossy<Round>].self, .earlier) ?? []).compactMap(\.value)
    }

    /// 「2/5」, or Called off when every step left was called off and none was done.
    var fraction: String { total == 0 && dropped > 0 ? L.task.planDropped : "\(done)/\(total)" }
    var finished: Bool { total > 0 && done >= total }
}

/// A schedule that runs once the task is done (「某单做完后」).
struct TaskThen: Equatable, Decodable {
    let id: Int
    let title: String
}

extension TaskSummary {
    /// The row's quiet words after its pill: Pinned, and how far its plan is (「2/5」).
    var rowTag: String? {
        let parts = [pinnedOpen ? L.task.pinnedTag : nil, plan.map { L.task.planSteps($0.fraction) }].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}
