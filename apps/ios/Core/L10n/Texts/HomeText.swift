import Foundation

/// Words for home in the chat and home models.
protocol HomeText {
    static var tabTitle: String { get }
    static var openWaiting: String { get }
    static func newNeeds(_ count: Int) -> String
    static var newReports: String { get }
    static var tasks: String { get }
    static var noTasks: String { get }
    static var later: String { get }
    static var reviewSection: String { get }
    static var todo: String { get }
    static var research: String { get }
    static var requestedReports: String { get }
    static var toolkit: String { get }
    static var toolVersions: String { get }
    static var closedDetail: String { get }
    static var apps: String { get }
    static var signatureRetry: String { get }
    static var reconnecting: String { get }
    static var sortBy: String { get }
    static var sortTasks: String { get }
    static func openTodos(_ count: Int) -> String
    static func pendingCount(_ count: Int) -> String
    static func digestCount(_ count: Int) -> String
    static func onlineMac(_ name: String) -> String
    static var openList: String { get }
    static var allAnswered: String { get }
    static func waitingReplies(_ count: Int) -> String
    static func practiceQuiet(_ p1: String) -> String
    static func practiceNews(_ p1: String, _ p2: String, _ p3: String) -> String
    static var nothingWaiting: String { get }
    static func needsCount(_ p1: String) -> String
    static var noFolder: String { get }
    static var waitingFolder: String { get }
    static var backgroundRunning: String { get }
    static func quietElapsed(_ p1: String) -> String
    static func waitingAt(_ when: String, _ title: String) -> String
    static func waitingAfter(_ id: Int, _ title: String) -> String
    static func waitingToday(_ clock: String) -> String
    static func waitingTomorrow(_ clock: String) -> String
    static var stillWorking: String { get }
    static var error: String { get }
    static var needsYou: String { get }
    static var newReport: String { get }
    static var unknown: String { get }
    static var disabled: String { get }
    static func workingCount(_ p1: String) -> String
    static var working: String { get }
    static var idle: String { get }
    static func errorDetail(_ p1: String) -> String
    static var dispatchPaused: String { get }
    static func pausedUntil(_ p1: String) -> String
    static func stillHasWork(_ p1: String) -> String
    static var holdToEnable: String { get }
    static var manualResume: String { get }
    static func resumeAt(_ p1: String) -> String
    static func previousError(_ p1: String) -> String
    static func tomorrow(_ p1: String) -> String
    static func dayTime(_ p1: String, _ p2: String, _ p3: String) -> String
    static var untilEnabled: String { get }
    static var untilMidnight: String { get }
    static func untilTime(_ p1: String) -> String
    static func backgroundItems(_ p1: String, _ p2: String) -> String
    static func seconds(_ p1: String) -> String
    static func minutes(_ p1: String) -> String
    static func hours(_ p1: String) -> String
    static func hoursMinutes(_ p1: String, _ p2: String) -> String
    static func taskTitle(_ p1: String, _ p2: String) -> String
    static func taskNumber(_ p1: String) -> String
    static var heyaApproval: String { get }
    static var heyaPlan: String { get }
    static var heyaQuestion: String { get }
    static var errorStatus: String { get }
    static var needsYouStatus: String { get }
    static var runningStatus: String { get }
    static var doneStatus: String { get }
    static var closingStatus: String { get }
    static var stoppingStatus: String { get }
    static var closedStatus: String { get }
    static var stoppedWord: String { get }
    static var waitingStatus: String { get }
    static var waitingGroup: String { get }
    static var doneGroup: String { get }
    static var waitApproval: String { get }
    static var waitQuestion: String { get }
    static var waitDo: String { get }
    static func waitAuth(_ machine: String) -> String
    static var waitExternal: String { get }
    static func waitStale(_ reason: String) -> String
    static var needsApproval: String { get }
    static var stuckStatus: String { get }
    static var decideStatus: String { get }
    static var doStatus: String { get }
    static var halfwayStatus: String { get }
    static var askingWhereStopped: String { get }
    static func childWaiting(_ p1: String) -> String
    static func childRunning(_ p1: String) -> String
    static func childRunningStep(_ p1: String, _ p2: String) -> String
    static var unreadDot: String { get }
    static var unknownStatus: String { get }
    static var recent: String { get }
    static var created: String { get }
    static var recentActivity: String { get }
    static var dateCreated: String { get }
    static var highlights: String { get }
    static func heyaAsks(_ p1: String) -> String
    static var waitingForYou: String { get }
    static var hasQuestion: String { get }
    static var reportDecision: String { get }
    static var now: String { get }
    static func minutesAgo(_ p1: String) -> String
    static func hoursAgo(_ p1: String) -> String
    static func daysAgo(_ p1: String) -> String
}

enum HomeZh: HomeText {
    static let tabTitle = "首页"
    static let openWaiting = "打开等你处理的事"
    static func newNeeds(_ count: Int) -> String { "\(count) 件新的事等你定" }
    static let newReports = "新回报"
    static let tasks = "任务"
    static let noTasks = "没有任务"
    static let later = "稍后看"
    static let reviewSection = "回顾"
    static let todo = "待办"
    static let research = "调研"
    static let requestedReports = "你要的调研报告"
    static let toolkit = "工具箱"
    static let toolVersions = "工具版本"
    static let closedDetail = "点开能重新打开接着聊"
    static let apps = "应用"
    static let signatureRetry = "签名被拒绝 · 正在重试"
    static let reconnecting = "正在重连…"
    static let sortBy = "排序方式"
    static let sortTasks = "任务排序"
    static func openTodos(_ count: Int) -> String { "\(count) 项未完成" }
    static func pendingCount(_ count: Int) -> String { "\(count) 件待处理" }
    static func digestCount(_ count: Int) -> String { "今日简报 \(count) 份" }
    static func onlineMac(_ name: String) -> String { "在线 · \(name)" }
    static let openList = "打开清单"
    static let allAnswered = "都回完了"
    static func waitingReplies(_ count: Int) -> String { "\(count) 件事等你回" }
    static func practiceQuiet(_ p1: String) -> String { "练的这 \(p1) 分钟里：没有新回报，也没有新的事等你定" }
    static func practiceNews(_ p1: String, _ p2: String, _ p3: String) -> String { "练的这 \(p1) 分钟里：\(p2) 个任务有新回报，\(p3) 件等你定" }
    static let nothingWaiting = "现在没有等你的事"
    static func needsCount(_ p1: String) -> String { "有 \(p1) 件等你定" }
    static let noFolder = "目录未提供"
    static let waitingFolder = "等目录"
    static let backgroundRunning = "后台在跑"
    static func quietElapsed(_ p1: String) -> String { "\(p1)没新动作" }
    static func waitingAt(_ when: String, _ title: String) -> String { "\(when) 再看 · \(title)" }
    static func waitingAfter(_ id: Int, _ title: String) -> String { "等 #\(id) 做完 · \(title)" }
    static func waitingToday(_ clock: String) -> String { "今天 \(clock)" }
    static func waitingTomorrow(_ clock: String) -> String { "明天 \(clock)" }
    static let stillWorking = "还在做"
    static let error = "出错"
    static let needsYou = "需要你"
    static let newReport = "新回报"
    static let unknown = "未知"
    static let disabled = "已停用"
    static func workingCount(_ p1: String) -> String { "干活中 · \(p1) 件" }
    static let working = "干活中"
    static let idle = "空闲"
    static func errorDetail(_ p1: String) -> String { "出错 · \(p1)" }
    static let dispatchPaused = "暂停派单"
    static func pausedUntil(_ p1: String) -> String { "暂停至 \(p1)" }
    static func stillHasWork(_ p1: String) -> String { "手上还有 \(p1) 件" }
    static let holdToEnable = "长按可重新启用"
    static let manualResume = "等手动恢复"
    static func resumeAt(_ p1: String) -> String { "恢复 \(p1)" }
    static func previousError(_ p1: String) -> String { "上一单出错 · \(p1)" }
    static func tomorrow(_ p1: String) -> String { "明天 \(p1)" }
    static func dayTime(_ p1: String, _ p2: String, _ p3: String) -> String { "\(p1)月\(p2)日 \(p3)" }
    static let untilEnabled = "直到你打开"
    static let untilMidnight = "到今晚 12 点"
    static func untilTime(_ p1: String) -> String { "到 \(p1)" }
    static func backgroundItems(_ p1: String, _ p2: String) -> String { "后台在跑 \(p1) 个：\(p2)" }
    static func seconds(_ p1: String) -> String { "\(p1) 秒" }
    static func minutes(_ p1: String) -> String { "\(p1) 分" }
    static func hours(_ p1: String) -> String { "\(p1) 小时" }
    static func hoursMinutes(_ p1: String, _ p2: String) -> String { "\(p1) 小时 \(p2) 分" }
    static func taskTitle(_ p1: String, _ p2: String) -> String { "任务 #\(p1) · \(p2)" }
    static func taskNumber(_ p1: String) -> String { "任务 #\(p1)" }
    static let heyaApproval = "Heya 请你批准"
    static let heyaPlan = "Heya 请你确认计划"
    static let heyaQuestion = "Heya 问你"
    static let errorStatus = "出错"
    static let needsYouStatus = "需要你"
    static let runningStatus = "进行中"
    static let doneStatus = "已完成"
    static let closingStatus = "关闭中"
    static let stoppingStatus = "停止中"
    static let closedStatus = "已关闭"
    static let stoppedWord = "已停止"
    static let waitingStatus = "等待中"
    static let waitingGroup = "在等别的"
    static let doneGroup = "做完了"
    static let waitApproval = "要批"
    static let waitQuestion = "要回答"
    static let waitDo = "要你做"
    static func waitAuth(_ machine: String) -> String { "要去 \(machine) 登录" }
    static let waitExternal = "等外部"
    static func waitStale(_ reason: String) -> String { "\(reason) · 状态可能过时" }
    static let needsApproval = "等你审批"
    static let stuckStatus = "卡住"
    static let decideStatus = "要你定"
    static let doStatus = "要你做"
    static let halfwayStatus = "停了没说原因"
    static let askingWhereStopped = "Heya 在问它停在哪"
    static func childWaiting(_ p1: String) -> String { "子任务在等别的 · \(p1)" }
    static func childRunning(_ p1: String) -> String { "子任务在跑 · \(p1)" }
    static func childRunningStep(_ p1: String, _ p2: String) -> String { "子任务在跑 · \(p1) · \(p2)" }
    static let unreadDot = "未读"
    static let unknownStatus = "未知"
    static let recent = "最近"
    static let created = "创建时间"
    static let recentActivity = "最近活动"
    static let dateCreated = "创建日期"
    static let highlights = "要事"
    static func heyaAsks(_ p1: String) -> String { "Heya 问你：\(p1)" }
    static let waitingForYou = "等你处理"
    static let hasQuestion = "有问题问你"
    static let reportDecision = "回报有事要你定"
    static let now = "刚刚"
    static func minutesAgo(_ p1: String) -> String { "\(p1) 分钟前" }
    static func hoursAgo(_ p1: String) -> String { "\(p1) 小时前" }
    static func daysAgo(_ p1: String) -> String { "\(p1) 天前" }
}

enum HomeEn: HomeText {
    static let tabTitle = "Home"
    static let openWaiting = "Opens what waits"
    static func newNeeds(_ count: Int) -> String { "\(count) new \(count == 1 ? "item needs" : "items need") your decision" }
    static let newReports = "New reports"
    static let tasks = "Tasks"
    static let noTasks = "No tasks"
    static let later = "Later"
    static let reviewSection = "Review"
    static let todo = "To-do"
    static let research = "Research"
    static let requestedReports = "Reports you asked for"
    static let toolkit = "Toolkit"
    static let toolVersions = "Tool versions"
    static let closedDetail = "Reopen to pick up where you left off"
    static let apps = "Apps"
    static let signatureRetry = "Signature refused · retrying"
    static let reconnecting = "Reconnecting…"
    static let sortBy = "Sort by"
    static let sortTasks = "Sort tasks"
    static func openTodos(_ count: Int) -> String { "\(count) open" }
    static func pendingCount(_ count: Int) -> String { "\(count) pending" }
    static func digestCount(_ count: Int) -> String { "\(count) \(count == 1 ? "briefing" : "briefings") today" }
    static func onlineMac(_ name: String) -> String { "Online · \(name)" }
    static let openList = "Open list"
    static let allAnswered = "All answered"
    static func waitingReplies(_ count: Int) -> String { "\(count) \(count == 1 ? "item needs" : "items need") your reply" }
    static func practiceQuiet(_ p1: String) -> String { "During your \(p1)-minute practice: no new reports or decisions" }
    static func practiceNews(_ p1: String, _ p2: String, _ p3: String) -> String { "During your \(p1)-minute practice: \(p2) \(p2 == "1" ? "task has" : "tasks have") new reports, \(p3) \(p3 == "1" ? "item needs" : "items need") your decision" }
    static let nothingWaiting = "Nothing needs you right now"
    static func needsCount(_ p1: String) -> String { p1 == "1" ? "\(p1) item need your decision" : "\(p1) items need your decision" }
    static let noFolder = "No folder provided"
    static let waitingFolder = "Waiting for folder"
    static let backgroundRunning = "Running in the background"
    static func quietElapsed(_ p1: String) -> String { "No new activity for \(p1)" }
    static func waitingAt(_ when: String, _ title: String) -> String { "Looks again \(when) · \(title)" }
    static func waitingAfter(_ id: Int, _ title: String) -> String { "After #\(id) is done · \(title)" }
    static func waitingToday(_ clock: String) -> String { "today \(clock)" }
    static func waitingTomorrow(_ clock: String) -> String { "tomorrow \(clock)" }
    static let stillWorking = "Still working"
    static let error = "Error"
    static let needsYou = "Needs you"
    static let newReport = "New report"
    static let unknown = "Unknown"
    static let disabled = "Disabled"
    static func workingCount(_ p1: String) -> String { p1 == "1" ? "Working · \(p1) item" : "Working · \(p1) items" }
    static let working = "Working"
    static let idle = "Idle"
    static func errorDetail(_ p1: String) -> String { "Error · \(p1)" }
    static let dispatchPaused = "Handoffs paused"
    static func pausedUntil(_ p1: String) -> String { "Paused until \(p1)" }
    static func stillHasWork(_ p1: String) -> String { p1 == "1" ? "Still working on \(p1) item" : "Still working on \(p1) items" }
    static let holdToEnable = "Touch and hold to enable"
    static let manualResume = "Waiting for you to resume"
    static func resumeAt(_ p1: String) -> String { "Resumes \(p1)" }
    static func previousError(_ p1: String) -> String { "Previous task failed · \(p1)" }
    static func tomorrow(_ p1: String) -> String { "Tomorrow \(p1)" }
    static func dayTime(_ p1: String, _ p2: String, _ p3: String) -> String { "\(p1)/\(p2) \(p3)" }
    static let untilEnabled = "Until you turn it on"
    static let untilMidnight = "Until midnight tonight"
    static func untilTime(_ p1: String) -> String { "Until \(p1)" }
    static func backgroundItems(_ p1: String, _ p2: String) -> String { "\(p1) running in the background: \(p2)" }
    static func seconds(_ p1: String) -> String { "\(p1) sec" }
    static func minutes(_ p1: String) -> String { "\(p1) min" }
    static func hours(_ p1: String) -> String { "\(p1) hr" }
    static func hoursMinutes(_ p1: String, _ p2: String) -> String { "\(p1) hr \(p2) min" }
    static func taskTitle(_ p1: String, _ p2: String) -> String { "Task #\(p1) · \(p2)" }
    static func taskNumber(_ p1: String) -> String { "Task #\(p1)" }
    static let heyaApproval = "Heya asks for approval"
    static let heyaPlan = "Heya asks you to confirm the plan"
    static let heyaQuestion = "Heya asks"
    static let errorStatus = "Error"
    static let needsYouStatus = "Needs you"
    static let runningStatus = "Running"
    static let doneStatus = "Done"
    static let closingStatus = "Closing"
    static let stoppingStatus = "Stopping"
    static let closedStatus = "Closed"
    static let stoppedWord = "Stopped"
    static let waitingStatus = "Waiting"
    static let waitingGroup = "Waiting"
    static let doneGroup = "Done"
    static let waitApproval = "Approval needed"
    static let waitQuestion = "Answer needed"
    static let waitDo = "Action needed"
    static func waitAuth(_ machine: String) -> String { "Sign in on \(machine)" }
    static let waitExternal = "Waiting on something external"
    static func waitStale(_ reason: String) -> String { "\(reason) · Status may be out of date" }
    static let needsApproval = "Needs your approval"
    static let stuckStatus = "Stuck"
    static let decideStatus = "Decide"
    static let doStatus = "Do this"
    static let halfwayStatus = "Stopped without saying why"
    static let askingWhereStopped = "Heya is asking where it stopped"
    static func childWaiting(_ p1: String) -> String { "Subtask waiting · \(p1)" }
    static func childRunning(_ p1: String) -> String { "Subtask running · \(p1)" }
    static func childRunningStep(_ p1: String, _ p2: String) -> String { "Subtask running · \(p1) · \(p2)" }
    static let unreadDot = "Unread"
    static let unknownStatus = "Unknown"
    static let recent = "Recent"
    static let created = "Created"
    static let recentActivity = "Recent activity"
    static let dateCreated = "Date created"
    static let highlights = "Highlights"
    static func heyaAsks(_ p1: String) -> String { "Heya asks: \(p1)" }
    static let waitingForYou = "Waiting for you"
    static let hasQuestion = "Has a question for you"
    static let reportDecision = "Report asks you to decide"
    static let now = "now"
    static func minutesAgo(_ p1: String) -> String { "\(p1)m ago" }
    static func hoursAgo(_ p1: String) -> String { "\(p1)h ago" }
    static func daysAgo(_ p1: String) -> String { "\(p1)d ago" }
}
