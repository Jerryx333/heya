import Foundation

protocol WidgetText {
    static func runningTasksCount(_ count: Int) -> String
    static func reportsCount(_ count: Int) -> String
    static func needsCount(_ count: Int) -> String
    static var notConnected: String { get }
    static var connectHint: String { get }
    static var unreachable: String { get }
    static var needsYou: String { get }
    static var allClear: String { get }
    static var nothingWaiting: String { get }
    static var stale: String { get }
    static var needYouCount: String { get }
    static var newCount: String { get }
    static var runningCount: String { get }
    static var newReport: String { get }
    static var running: String { get }
    static func summary(_ running: Int, _ reports: Int) -> String
    static var description: String { get }
}

enum WidgetZh: WidgetText {
    static func runningTasksCount(_ count: Int) -> String { "\(count) 个任务进行中" }
    static func reportsCount(_ count: Int) -> String { "\(count) 个新回报" }
    static func needsCount(_ count: Int) -> String { "\(count) 件等你" }
    static let notConnected = "还没连上 Mac"
    static let connectHint = "打开 Heya 登录账号、连上你的 Mac，这里会显示等你处理的事。"
    static let unreachable = "暂时连不上"
    static let needsYou = "需要你"
    static let allClear = "都处理完了"
    static let nothingWaiting = "现在没有等你的事。"
    static let stale = "连不上，显示的是上次的"
    static let needYouCount = "需要你"
    static let newCount = "新回报"
    static let runningCount = "进行中"
    static let newReport = "新回报"
    static let running = "进行中"
    static func summary(_ running: Int, _ reports: Int) -> String { "\(running) 个进行中 · \(reports) 个新回报" }
    static let description = "等你处理的事、新回报和在跑的任务。"
}

enum WidgetEn: WidgetText {
    static func runningTasksCount(_ count: Int) -> String { "\(count) running \(count == 1 ? "task" : "tasks")" }
    static func reportsCount(_ count: Int) -> String { "\(count) new \(count == 1 ? "report" : "reports")" }
    static func needsCount(_ count: Int) -> String { "\(count) \(count == 1 ? "item needs" : "items need") you" }
    static let notConnected = "Not connected to Mac"
    static let connectHint = "Open Heya, sign in, and connect to your Mac to see what needs you here."
    static let unreachable = "Can’t connect right now"
    static let needsYou = "Needs you"
    static let allClear = "All clear"
    static let nothingWaiting = "Nothing needs you right now."
    static let stale = "Can’t connect. Showing the last update"
    static let needYouCount = "need you"
    static let newCount = "new"
    static let runningCount = "running"
    static let newReport = "New report"
    static let running = "Running"
    static func summary(_ running: Int, _ reports: Int) -> String { "\(running) running · \(reports) new" }
    static let description = "What needs you, new reports, and running tasks."
}
