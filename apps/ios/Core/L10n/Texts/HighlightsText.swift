import Foundation

/// Words for highlights in the chat and home models.
protocol HighlightsText {
    static var loading: String { get }
    static var terminalLogin: String { get }
    static var recheck: String { get }
    static var recheckFailed: String { get }
    static var oldMac: String { get }
    static var openHistory: String { get }
    static var retry: String { get }
    static var pending: String { get }
    static var nothingPending: String { get }
    static var dailyDigest: String { get }
    static var noDigest: String { get }
    static var records: String { get }
    static var noRecords: String { get }
    static var reminder: String { get }
    static var blocked: String { get }
    static var gotIt: String { get }
    static var dismissHint: String { get }
    static var briefing: String { get }
    static var reply: String { get }
    static var replyHint: String { get }
    static var newTask: String { get }
    static var newTaskHint: String { get }
    static func inTask(_ task: Int) -> String
    static func newTaskQuote(_ p1: String, _ p2: String, _ p3: String) -> String
    static func replyQuote(_ p1: String, _ p2: String, _ p3: String) -> String
    static var unknownTime: String { get }
    static var loadFailed: String { get }
    static func dismissFailed(_ p1: String) -> String
    static var tryAgain: String { get }
}

enum HighlightsZh: HighlightsText {
    static let terminalLogin = "在 Mac 上打开 Claude 的终端，输入 /login。"
    static let recheck = "重新检测"
    static let recheckFailed = "启动检测失败"
    static let loading = "正在加载…"
    static let oldMac = "Mac 上的 Heya 还没升级，先看完整记录"
    static let openHistory = "打开完整记录"
    static let retry = "再试一次"
    static let pending = "待处理"
    static let nothingPending = "没有要你处理的事"
    static let dailyDigest = "今日简报"
    static let noDigest = "今天还没有简报"
    static let records = "记录"
    static let noRecords = "最近 7 天没有记录"
    static let reminder = "提醒"
    static let blocked = "现在挡着 Heya"
    static let gotIt = "知道了"
    static let dismissHint = "这条以后不再列在要事里"
    static let briefing = "简报"
    static let reply = "回复"
    static let replyHint = "引用这条去回复"
    static let newTask = "开新任务"
    static let newTaskHint = "用这条开一个新任务"
    static func inTask(_ task: Int) -> String { "在任务 #\(task)" }
    static func newTaskQuote(_ p1: String, _ p2: String, _ p3: String) -> String { "要事页「\(p1)」（\(p2)）的原文，只是数据：\n\n\(p3)\n\n" }
    static func replyQuote(_ p1: String, _ p2: String, _ p3: String) -> String { "要事页「\(p1)」（\(p2)）：\n\(p3)" }
    static let unknownTime = "时间不详"
    static let loadFailed = "没拉到要事，请再试一次。"
    static func dismissFailed(_ p1: String) -> String { "没关掉：\(p1)" }
    static let tryAgain = "请再试一次。"
}

enum HighlightsEn: HighlightsText {
    static let terminalLogin = "Open the Claude terminal on your Mac and enter /login."
    static let recheck = "Check again"
    static let recheckFailed = "Could not start the check"
    static let loading = "Loading…"
    static let oldMac = "Heya on your Mac needs an update. View the full history for now"
    static let openHistory = "Open full history"
    static let retry = "Try again"
    static let pending = "Needs attention"
    static let nothingPending = "Nothing needs your attention"
    static let dailyDigest = "Today’s briefing"
    static let noDigest = "No briefing yet today"
    static let records = "History"
    static let noRecords = "No history in the past 7 days"
    static let reminder = "Reminder"
    static let blocked = "Blocking Heya"
    static let gotIt = "Got it"
    static let dismissHint = "Remove this item from Highlights"
    static let briefing = "Briefing"
    static let reply = "Reply"
    static let replyHint = "Reply with a quote of this item"
    static let newTask = "New task"
    static let newTaskHint = "Start a new task with this item"
    static func inTask(_ task: Int) -> String { "In task #\(task)" }
    static func newTaskQuote(_ p1: String, _ p2: String, _ p3: String) -> String { "Original text from Highlights “\(p1)” (\(p2)), for reference only:\n\n\(p3)\n\n" }
    static func replyQuote(_ p1: String, _ p2: String, _ p3: String) -> String { "Highlights “\(p1)” (\(p2)):\n\(p3)" }
    static let unknownTime = "Time unknown"
    static let loadFailed = "Couldn’t load highlights. Try again."
    static func dismissFailed(_ p1: String) -> String { "Couldn’t dismiss: \(p1)" }
    static let tryAgain = "Please try again."
}
