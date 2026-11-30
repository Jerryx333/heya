import Foundation

protocol SeatsText {
    static var paid: String { get }
    static var mainAI: String { get }
    static var effort: String { get }
    static var effortAfterSwitch: String { get }
    static func switchAI(_ p0: String) -> String
    static func switchEffort(_ p0: String) -> String
    static var newSession: String { get }
    static var keepSession: String { get }
    static var tasksOnly: String { get }
    static var noPrivate: String { get }
    static var current: String { get }
    static var loaded: String { get }
    static var notLoaded: String { get }
    static var unreachable: String { get }
    static var checking: String { get }
    static func useSeat(_ p0: String) -> String
    static var orderFooter: String { get }
    static func disabledLabel(_ p0: String) -> String
    static var thisAI: String { get }
    static func roleSelection(_ role: String, name: String) -> String
    static var loadFailed: String { get }
    static var retry: String { get }
    static var missing: String { get }
    static var notSwitchable: String { get }
    static var configFailed: String { get }
    static var stateFailed: String { get }
    static var summary: String { get }
    static var dispatchOff: String { get }
    static var dispatchOn: String { get }
    static var createFailed: String { get }
    static var invalidTitle: String { get }
    static var invalidPrompt: String { get }
    static var missingDirectory: String { get }
    static var privateDirectory: String { get }
    static var cannotLead: String { get }
    static var disabled: String { get }
    static var invalidAllow: String { get }
    static var kindConflict: String { get }
    static var invalidLock: String { get }
    static var lockNoLead: String { get }
    static var lockOwner: String { get }
    static var noSeat: String { get }
    static var off: String { get }
    static var none: String { get }
    static var defaultValue: String { get }
    static var dispatchOffNone: String { get }
    static func changeFailed(_ reason: String) -> String
    static func switchFailed(_ label: String, disabled: Bool, reason: String) -> String
    static func dispatchFailed(off: Bool, reason: String) -> String
    static func retryCode(_ code: String) -> String
    static func createError(_ code: String) -> String
    static func rolePlace(_ role: String, position n: Int) -> String
    static func disabledCount(_ n: Int) -> String
    static func offValue(_ name: String) -> String
    static func defaultName(_ name: String) -> String
    static func followsSeats(_ name: String) -> String
}

enum SeatsZh: SeatsText {
    static let paid = "付费"
    static let mainAI = "主聊天用哪个 Agent"
    static let effort = "思考强度"
    static let effortAfterSwitch = "换 Agent 后用它默认的思考强度，换好后可以再改"
    static func switchAI(_ p0: String) -> String { "换到 \(p0)" }
    static func switchEffort(_ p0: String) -> String { "换成 \(p0)" }
    static let newSession = "会开新会话，带上交接摘要"
    static let keepSession = "等这一轮说完再换，聊过的内容都还在"
    static let tasksOnly = "只能被派单"
    static let noPrivate = "不能收私密内容"
    static let current = "当前"
    static let loaded = "已加载"
    static let notLoaded = "没加载"
    static let unreachable = "连不上"
    static let checking = "查询中…"
    static func useSeat(_ p0: String) -> String { "使用 \(p0)" }
    static let orderFooter = "改完立即生效，下一次外派就按新顺序；停用的座位会跳过"
    static func disabledLabel(_ p0: String) -> String { "\(p0) · 已停用" }
    static let thisAI = "这个 Agent"
    static func roleSelection(_ role: String, name: String) -> String { "\(role) \(name)" }
    static let loadFailed = "没读到座位，请重试。"
    static let retry = "请重试。"
    static let missing = "没有这个座位"
    static let notSwitchable = "这个座位不归派单管，开关不了"
    static let configFailed = "Mac 上的派单配置读写不了，请在 Mac 上看看"
    static let stateFailed = "Mac 上 aiw 的状态目录写不进去，请在 Mac 上看看"
    static let summary = "派单开关、座位开关和派单顺序"
    static let dispatchOff = "派单关着"
    static let dispatchOn = "派单开着"
    static let createFailed = "没开成，请重试。"
    static let invalidTitle = "标题不能为空或太长"
    static let invalidPrompt = "要做什么不能为空或太长"
    static let missingDirectory = "目录不存在"
    static let privateDirectory = "不能放在 Heya 的私有目录里"
    static let cannotLead = "这个座位不能主导任务"
    static let disabled = "选的座位已停用"
    static let invalidAllow = "派单座位不对"
    static let kindConflict = "座位和类型不能同时选"
    static let invalidLock = "锁定的模型不对"
    static let lockNoLead = "锁定的模型里没有能主导任务的座位"
    static let lockOwner = "只有你能开锁定的任务"
    static let noSeat = "没有可用的 Agent"
    static let off = "已关闭"
    static let none = "不用"
    static let defaultValue = "默认"
    static let dispatchOffNone = "不用 · 转活已关闭"
    static func changeFailed(_ reason: String) -> String { "没改成：\(reason)" }
    static func switchFailed(_ label: String, disabled: Bool, reason: String) -> String { "\(label) 没\(disabled ? "停" : "开")成：\(reason)" }
    static func dispatchFailed(off: Bool, reason: String) -> String { "派单没\(off ? "关" : "开")成：\(reason)" }
    static func retryCode(_ code: String) -> String { "请重试（\(code)）" }
    static func createError(_ code: String) -> String { "没开成：\(code)" }
    static func rolePlace(_ role: String, position n: Int) -> String { "\(role)第 \(n)" }
    static func disabledCount(_ n: Int) -> String { "\(n) 个座位停用" }
    static func offValue(_ name: String) -> String { "\(name) · 已关闭" }
    static func defaultName(_ name: String) -> String { "默认 · \(name)" }
    static func followsSeats(_ name: String) -> String { "沿用分工 · \(name)" }
}

enum SeatsEn: SeatsText {
    static let paid = "Paid"
    static let mainAI = "Agent for main chat"
    static let effort = "Thinking effort"
    static let effortAfterSwitch = "Switching agents uses the new agent’s default thinking effort. You can change it afterward."
    static func switchAI(_ p0: String) -> String { "Switch to \(p0)" }
    static func switchEffort(_ p0: String) -> String { "Use \(p0)" }
    static let newSession = "Starts a new session with a handover summary"
    static let keepSession = "Changes after this turn finishes. Your conversation stays."
    static let tasksOnly = "Only available for assigned tasks"
    static let noPrivate = "Can’t receive private data"
    static let current = "Current"
    static let loaded = "Loaded"
    static let notLoaded = "Not loaded"
    static let unreachable = "Unreachable"
    static let checking = "Checking…"
    static func useSeat(_ p0: String) -> String { "Use \(p0)" }
    static let orderFooter = "Changes take effect immediately. Future handoffs use this order and skip disabled agents."
    static func disabledLabel(_ p0: String) -> String { "\(p0) · Disabled" }
    static let thisAI = "This agent"
    static func roleSelection(_ role: String, name: String) -> String { "\(role) \(name)" }
    static let loadFailed = "Couldn’t load agent options. Try again."
    static let retry = "Please try again."
    static let missing = "This agent option doesn’t exist"
    static let notSwitchable = "This agent isn’t managed by handoffs and can’t be switched here"
    static let configFailed = "Can’t read or save handoff settings. Check your Mac"
    static let stateFailed = "Can’t write to aiw’s state folder. Check your Mac"
    static let summary = "Handoff settings, agent availability, and order"
    static let dispatchOff = "Handoffs are off"
    static let dispatchOn = "Handoffs are on"
    static let createFailed = "Couldn’t create the task. Try again."
    static let invalidTitle = "The title can’t be empty or too long"
    static let invalidPrompt = "The task description can’t be empty or too long"
    static let missingDirectory = "The folder doesn’t exist"
    static let privateDirectory = "You can’t use Heya’s private folder"
    static let cannotLead = "This agent can’t lead a task"
    static let disabled = "The selected agent is disabled"
    static let invalidAllow = "The handoff agent selection is invalid"
    static let kindConflict = "You can’t choose both an agent and a type"
    static let invalidLock = "The locked model selection is invalid"
    static let lockNoLead = "None of the locked models can lead this task"
    static let lockOwner = "Only you can create locked tasks"
    static let noSeat = "No agent available"
    static let off = "Off"
    static let none = "None"
    static let defaultValue = "Default"
    static let dispatchOffNone = "None · handoffs are off"
    static func changeFailed(_ reason: String) -> String { "Couldn’t change it: \(reason)" }
    static func switchFailed(_ label: String, disabled: Bool, reason: String) -> String { "Couldn’t turn \(label) \(disabled ? "off" : "on"): \(reason)" }
    static func dispatchFailed(off: Bool, reason: String) -> String { "Couldn’t turn handoffs \(off ? "off" : "on"): \(reason)" }
    static func retryCode(_ code: String) -> String { "Please try again (\(code))" }
    static func createError(_ code: String) -> String { "Couldn’t create the task: \(code)" }
    static func rolePlace(_ role: String, position n: Int) -> String { "\(role) #\(n)" }
    static func disabledCount(_ n: Int) -> String { "\(n) agent \(n == 1 ? "option" : "options") disabled" }
    static func offValue(_ name: String) -> String { "\(name) · Off" }
    static func defaultName(_ name: String) -> String { "Default · \(name)" }
    static func followsSeats(_ name: String) -> String { "Follows roles · \(name)" }
}
