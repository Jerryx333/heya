import Foundation

struct TaskOrder: Decodable, Equatable, Identifiable {
    let id: Int
    let version: Int
    let doing: String
    let risk: String
    let body: String?
    //: short state for the folded line. Older daemons omit these; an
    // empty field just leaves that part of the row out.
    let seat: String?
    let status: String?
    let review: String?
    let runs: [TaskOrderRun]?

    var riskLabel: String {
        switch risk {
        case "high": return L.task.orderHigh
        case "medium": return L.task.orderMedium
        case "low": return L.task.orderLow
        default: return risk
        }
    }

    var statusLabel: String {
        switch status {
        case "running": return L.task.orderStatusRunning
        case "pass": return L.task.orderStatusPass
        case "fail": return L.task.orderStatusFail
        default: return L.task.orderStatusWaiting
        }
    }

    var reviewLabel: String? {
        guard let review, !review.isEmpty else { return nil }
        return review == "fail" ? L.task.orderReviewFail : L.task.orderReviewPass
    }
}

struct TaskOrderRun: Decodable, Equatable, Identifiable {
    let id: Int
    let version: Int
    let seat: String
    let review: Int
    let result: String?
    let artifactVersion: String?
    let artifactReason: String?

    var line: String? {
        guard let artifactVersion, !artifactVersion.isEmpty else { return nil }
        let status: String
        switch (review != 0, result) {
        case (_, nil): status = L.task.orderStatusRunning
        case (true, "pass"): status = L.task.orderReviewPass
        case (true, "fail"): status = L.task.orderReviewFail
        case (false, "pass"): status = L.task.orderStatusPass
        default: status = L.task.orderStatusFail
        }
        return ["v\(version)", seat, status, artifactReason == nil ? artifactVersion : L.common.unverified].joined(separator: " · ")
    }
}

struct HandsOffEvent: Decodable, Equatable {
    let at: Int64
    let reason: String
    let detail: String

    var label: String {
        switch reason {
        case "blocked": return L.task.handsOffBlocked
        case "owner": return L.task.handsOffOwner
        case "no-other": return L.task.handsOffUnavailable
        case "dispatch-failed": return L.task.handsOffFailed
        case "unknown": return L.task.handsOffUnknown
        case "error": return L.task.handsOffError
        case "protected": return L.task.handsOffProtected
        case "switch-on": return L.task.handsOffOn
        case "switch-off": return L.task.handsOffOff
        default: return L.task.handsOffSelf
        }
    }

    /// unknown/error are internal judgements and never reach the task page.
    var isInternal: Bool { reason == "unknown" || reason == "error" }

    /// Not shown on the task page: internal judgements, and switch-off, the
    /// default state that is not worth a line.
    var isHidden: Bool { isInternal || reason == "switch-off" }
}
