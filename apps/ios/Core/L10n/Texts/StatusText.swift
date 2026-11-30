import Foundation

/// Words for status in the chat and home models.
protocol StatusText {
    static var loading: String { get }
    static var unsupported: String { get }
    static var fetchFailed: String { get }
    static func contextUsed(_ p0: Int) -> String
    static func loadedAt(_ p0: String) -> String
    static var state: String { get }
    static var active: String { get }
    static var starting: String { get }
    static var model: String { get }
    static func agentDefault(_ p1: String) -> String
    static var effort: String { get }
    static var startedAt: String { get }
    static var lastTurnAt: String { get }
    static var pendingAction: String { get }
    static var newSession: String { get }
    static var restartSettings: String { get }
    static var session: String { get }
    static var noSession: String { get }
    static var turn: String { get }
    static func inFlight(_ p1: String) -> String
    static var idle: String { get }
    static var queued: String { get }
    static func messages(_ p1: String) -> String
    static var approvals: String { get }
    static func items(_ p1: String) -> String
    static var questions: String { get }
    static var taskSessions: String { get }
    static var none: String { get }
    static var running: String { get }
    static var standingBy: String { get }
    static var total: String { get }
    static var context: String { get }
    static var notCounted: String { get }
    static func approxTokens(_ p1: String) -> String
    static func contextUsage(_ p1: String, _ p2: String, _ p3: String) -> String
    static func contextThreshold(_ p1: String) -> String
    static var kind: String { get }
    static var updatedAt: String { get }
    static var endedAt: String { get }
    static var contextWindow: String { get }
    static var contextRatio: String { get }
    static var runningMessages: String { get }
    static var defaults: String { get }
    static var rotate: String { get }
    static var identifier: String { get }
    static var title: String { get }
    static var directory: String { get }
    static var outlet: String { get }
    static var phase: String { get }
    static var counts: String { get }
    static var finished: String { get }
    static var closed: String { get }
    static var stoppedStatus: String { get }
    static var restart: String { get }
    static var needsYou: String { get }
    static var paused: String { get }
    static var uncertain: String { get }
    static var yes: String { get }
    static var no: String { get }
    static var empty: String { get }
    static var dateFormat: String { get }
}

enum StatusZh: StatusText {
    static let loading = "正在读取…"
    static let unsupported = "Mac 上的 Heya 版本太旧，还没有状态接口。"
    static let fetchFailed = "没读到状态，请再试一次。"
    static func contextUsed(_ p0: Int) -> String { "上下文用了 \(p0)%" }
    static func loadedAt(_ p0: String) -> String { "读取于 \(p0)，下拉刷新" }
    static let state = "状态"
    static let active = "运行中"
    static let starting = "启动中"
    static let model = "模型"
    static func agentDefault(_ p1: String) -> String { "\(p1) 默认" }
    static let effort = "思考档位"
    static let startedAt = "开始于"
    static let lastTurnAt = "上一轮结束于"
    static let pendingAction = "等着执行"
    static let newSession = "换新会话"
    static let restartSettings = "重启 Heya（换模型或档位）"
    static let session = "会话"
    static let noSession = "还没有，发一条消息就会开一个"
    static let turn = "这一轮"
    static func inFlight(_ p1: String) -> String { "在跑（\(p1) 条消息）" }
    static let idle = "空闲"
    static let queued = "排队"
    static func messages(_ p1: String) -> String { "\(p1) 条" }
    static let approvals = "待批审批"
    static func items(_ p1: String) -> String { "\(p1) 个" }
    static let questions = "待答提问"
    static let taskSessions = "任务会话"
    static let none = "没有"
    static let running = "在做"
    static let standingBy = "待命"
    static let total = "一共"
    static let context = "上下文"
    static let notCounted = "还没统计"
    static func approxTokens(_ p1: String) -> String { "约 \(p1)k" }
    static func contextUsage(_ p1: String, _ p2: String, _ p3: String) -> String { "约 \(p1)k / \(p2)k（\(p3)%）" }
    static func contextThreshold(_ p1: String) -> String { "超过 \(p1)% 会在下一条消息前换新会话" }
    static let kind = "类型"
    static let updatedAt = "更新于"
    static let endedAt = "结束于"
    static let contextWindow = "上下文窗口"
    static let contextRatio = "换会话阈值"
    static let runningMessages = "在跑的消息"
    static let defaults = "默认设置"
    static let rotate = "换会话"
    static let identifier = "编号"
    static let title = "标题"
    static let directory = "目录"
    static let outlet = "出口"
    static let phase = "阶段"
    static let counts = "计数"
    static let finished = "做完了"
    static let closed = "已关掉"
    static let stoppedStatus = "已停止"
    static let restart = "重启 Heya"
    static let needsYou = "需要你"
    static let paused = "暂停"
    static let uncertain = "没有正常结束"
    static let yes = "是"
    static let no = "否"
    static let empty = "无"
    static let dateFormat = "M月d日 HH:mm"
}

enum StatusEn: StatusText {
    static let loading = "Loading…"
    static let unsupported = "Heya on your Mac is too old to show status. Update it first."
    static let fetchFailed = "Couldn’t load status. Try again."
    static func contextUsed(_ p0: Int) -> String { "Context used: \(p0)%" }
    static func loadedAt(_ p0: String) -> String { "Loaded at \(p0). Pull to refresh" }
    static let state = "Status"
    static let active = "Running"
    static let starting = "Starting"
    static let model = "Model"
    static func agentDefault(_ p1: String) -> String { "\(p1) default" }
    static let effort = "Thinking effort"
    static let startedAt = "Started"
    static let lastTurnAt = "Last turn ended"
    static let pendingAction = "Pending action"
    static let newSession = "New session"
    static let restartSettings = "Restart Heya (change model or effort)"
    static let session = "Session"
    static let noSession = "No session yet. Send a message to start one"
    static let turn = "This turn"
    static func inFlight(_ p1: String) -> String { p1 == "1" ? "Running (\(p1) message)" : "Running (\(p1) messages)" }
    static let idle = "Idle"
    static let queued = "Queued"
    static func messages(_ p1: String) -> String { p1 == "1" ? "\(p1) message" : "\(p1) messages" }
    static let approvals = "Pending approvals"
    static func items(_ p1: String) -> String { "\(p1)" }
    static let questions = "Unanswered questions"
    static let taskSessions = "Task sessions"
    static let none = "None"
    static let running = "Working"
    static let standingBy = "Standing by"
    static let total = "Total"
    static let context = "Context"
    static let notCounted = "Not counted yet"
    static func approxTokens(_ p1: String) -> String { "About \(p1)k" }
    static func contextUsage(_ p1: String, _ p2: String, _ p3: String) -> String { "About \(p1)k / \(p2)k (\(p3)%)" }
    static func contextThreshold(_ p1: String) -> String { "Above \(p1)%, a new session starts before the next message" }
    static let kind = "Type"
    static let updatedAt = "Updated"
    static let endedAt = "Ended"
    static let contextWindow = "Context window"
    static let contextRatio = "Session switch threshold"
    static let runningMessages = "Messages in progress"
    static let defaults = "Defaults"
    static let rotate = "Switch session"
    static let identifier = "ID"
    static let title = "Title"
    static let directory = "Folder"
    static let outlet = "Destination"
    static let phase = "Phase"
    static let counts = "Counts"
    static let finished = "Done"
    static let closed = "Closed"
    static let stoppedStatus = "Stopped"
    static let restart = "Restart Heya"
    static let needsYou = "Needs you"
    static let paused = "Paused"
    static let uncertain = "Did not finish properly"
    static let yes = "Yes"
    static let no = "No"
    static let empty = "None"
    static let dateFormat = "MMM d HH:mm"
}
