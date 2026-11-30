protocol AutopilotText {
    static var mode: String { get }
    static var report: String { get }
    static var done: String { get }
    static var granted: String { get }
    static var held: String { get }
    static var failed: String { get }
    static var empty: String { get }
    static var closeSelected: String { get }
    static var closed: String { get }
    static var accepted: String { get }
    static var dailyHold: String { get }
}

enum AutopilotZh: AutopilotText {
    static let mode = "自动驾驶"
    static let report = "自动驾驶日报"
    static let done = "做完的"
    static let granted = "自动放行"
    static let held = "卡住"
    static let failed = "失败"
    static let empty = "暂时没有自动驾驶日报"
    static let closeSelected = "关闭所选"
    static let closed = "已关闭"
    static let accepted = "已自动验收"
    static let dailyHold = "留给日报"
}

enum AutopilotEn: AutopilotText {
    static let mode = "Autopilot"
    static let report = "Autopilot report"
    static let done = "Completed"
    static let granted = "Automatically approved"
    static let held = "Waiting for help"
    static let failed = "Failed"
    static let empty = "No autopilot report yet"
    static let closeSelected = "Close selected"
    static let closed = "Closed"
    static let accepted = "Automatically accepted"
    static let dailyHold = "Held for report"
}
