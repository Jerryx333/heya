import Foundation

protocol ApiText {
    static var cantReachMac: String { get }
    static func macSaid(_ code: String) -> String
    static var somethingWrong: String { get }
    static var featureDown: String { get }
    static var featureTimeout: String { get }
    static var featureMissing: String { get }
    static var offline: String { get }
    static var timedOut: String { get }
    static var macUnreachable: String { get }
    static var badResponse: String { get }
    static var badRequest: String { get }
    static var needsUpdate: String { get }
    static var backendTooOld: String { get }
    static var appTooOld: String { get }
    static var invalidRequest: String { get }
    static var signatureRejected: String { get }
    static var revoked: String { get }
    static var tooLong: String { get }
    static var starting: String { get }
    static var busy: String { get }
    static var switched: String { get }
    static var backgroundRunning: String { get }
    static var taskWorking: String { get }
    static var taskIdle: String { get }
    static var taskClosing: String { get }
    static var taskStopping: String { get }
    static var taskClosed: String { get }
    static var taskStopped: String { get }
    static var unknownState: String { get }
    static var noteRelay: String { get }
    static var noteAllow: String { get }
    static var preference: String { get }
    static var fact: String { get }
    static var event: String { get }
    static var unknownKind: String { get }
    static var terminalReplaced: String { get }
    static var sessionEnded: String { get }
    static var heyaClosed: String { get }
    static var terminalEnded: String { get }
    static var workingOnThis: String { get }
    static var interrupted: String { get }
    static var queued: String { get }
    static var coding: String { get }
    static var reviewRole: String { get }
    static var draftRole: String { get }
    static var reviewShort: String { get }
    static var draftShort: String { get }
    static var low: String { get }
    static var medium: String { get }
    static var high: String { get }
    static var xhigh: String { get }
    static var max: String { get }
    static var defaultValue: String { get }
    static var untilMidnight: String { get }
    static var twoHours: String { get }
    static var untilEnabled: String { get }
    static var writeDispatch: String { get }
    static var reviewDispatch: String { get }
    static var draftDispatch: String { get }
    static var dispatch: String { get }
    static var task: String { get }
    static var unknown: String { get }
    static var unrecordedTokens: String { get }
    static var unknownTokens: String { get }
    static var costNote: String { get }
    static var costSeatNote: String { get }
    static var defaultSeat: String { get }
    static var recentNone: String { get }
    static var free: String { get }
    static var subscriptionQuota: String { get }
    static var credits: String { get }
    static var metered: String { get }
    static var unverified: String { get }
    static var paused: String { get }
    static var idle: String { get }
    static var working: String { get }
    static var done: String { get }
    static var error: String { get }
    static var unavailable: String { get }
    static var takenOver: String { get }
    static func httpError(_ status: Int) -> String
    static func noteLine(_ lead: String, text: String) -> String
    static func monthDayTime(_ month: Int, day: Int, time: String) -> String
    static func causeLine(_ when: String) -> String
    static func runCount(_ n: Int) -> String
    static func sessionCount(_ n: Int) -> String
    static func tokenDetail(_ input: String, output: String, read: String, write: String) -> String
    static func unknownParts(_ n: Int) -> String
    static func contextShort(_ count: String) -> String
    static func contextLine(_ count: String) -> String
    static func totalTokens(_ count: String) -> String
    static func runtime(_ time: String) -> String
    static func usageSeconds(_ n: Int) -> String
    static func usageMinutes(_ n: Int) -> String
    static func usageHours(_ hours: Int, minutes: String) -> String
    static func moreUnknown(_ n: Int) -> String
    static func costEstimate(_ amount: String) -> String
    static func unpricedTokens(_ count: String) -> String
    static func recentTask(_ title: String, id: Int) -> String
    static func recentDispatch(_ state: String) -> String
}

enum ApiZh: ApiText {
    static let needsUpdate = "需要升级"
    static let backendTooOld = "Mac 上的 Heya 版本太旧，请在 Mac 上升级 Heya 后再连接。"
    static let appTooOld = "Mac 上的 Heya 比这个 App 新，请升级这台手机上的 Heya App。"
    static let cantReachMac = "连不上 Mac。"
    static func macSaid(_ code: String) -> String { "Mac 返回：\(code)。" }
    static let somethingWrong = "出了点问题。"
    static let featureDown = "它在 Mac 上的服务没在运行。"
    static let featureTimeout = "它在 Mac 上的服务迟迟没有回应。"
    static let featureMissing = "Mac 上的 Heya 还没配置这个功能。"
    static let offline = "网络断了，连上后会自动重试。"
    static let timedOut = "连接超时了。"
    static let macUnreachable = "连不上你的 Mac，看看 Mac 上的 Heya 开着没有。"
    static let badResponse = "Mac 上的 Heya 的回应看不懂，可能版本不配套。"
    static let badRequest = "App 内部错误，请求没有发出。"
    static let invalidRequest = "请求不合规定。"
    static let signatureRejected = "签名被拒绝，请检查手机时间是否准确。"
    static let revoked = "这台手机已被你的 Mac 移除。重新登录 Heya 账号就能再用。"
    static let tooLong = "内容太长。"
    static let starting = "Heya 刚启动，一分钟后再试。"
    static let busy = "Heya 正忙，稍后再试。"
    static let switched = "（被安全机制换的）"
    static let backgroundRunning = "后台在跑"
    static let taskWorking = "在做"
    static let taskIdle = "待命"
    static let taskClosing = "关闭中"
    static let taskStopping = "停止中"
    static let taskClosed = "已关闭"
    static let taskStopped = "已停止"
    static let unknownState = "未知状态"
    static let noteRelay = "Heya 补充"
    static let noteAllow = "Heya 改了派单名单"
    static let preference = "偏好"
    static let fact = "事实"
    static let event = "事项"
    static let unknownKind = "未知类型"
    static let terminalReplaced = "在别处打开了终端"
    static let sessionEnded = "这个会话已经结束"
    static let heyaClosed = "Heya 关闭了"
    static let terminalEnded = "终端连接已结束"
    static let workingOnThis = "正在处理这条"
    static let interrupted = "已中断"
    static let queued = "排队中"
    static let coding = "写代码"
    static let reviewRole = "查仓库 · 评审"
    static let draftRole = "起草 · 改写"
    static let reviewShort = "评审"
    static let draftShort = "起草"
    static let low = "低"
    static let medium = "中"
    static let high = "高"
    static let xhigh = "很高"
    static let max = "最高"
    static let defaultValue = "默认"
    static let untilMidnight = "到今晚 12 点"
    static let twoHours = "2 小时"
    static let untilEnabled = "直到我再打开"
    static let writeDispatch = "写代码"
    static let reviewDispatch = "检查"
    static let draftDispatch = "起草"
    static let dispatch = "派单"
    static let task = "任务"
    static let unknown = "未知"
    static let unrecordedTokens = "跑的地方没记 token"
    static let unknownTokens = "token 未知"
    static let costNote = "金额是按各家官方接口价算的，包月订阅实际没多付这么多。"
    static let costSeatNote = "只记了「默认」模型的派单，按座位配置的模型算。"
    static let defaultSeat = "默认"
    static let recentNone = "最近还没做过活"
    static let free = "免费"
    static let subscriptionQuota = "订阅额度"
    static let credits = "积分"
    static let metered = "按量"
    static let unverified = "未核实"
    static let paused = "已暂停"
    static let idle = "空闲"
    static let working = "在干活"
    static let done = "已完成"
    static let error = "出错"
    static let unavailable = "暂时不可用"
    static let takenOver = "已接手"
    static func httpError(_ status: Int) -> String { "Heya 返回了错误（\(status)）。" }
    static func noteLine(_ lead: String, text: String) -> String { "\(lead)：\(text)" }
    static func monthDayTime(_ month: Int, day: Int, time: String) -> String { "\(month)月\(day)日 \(time)" }
    static func causeLine(_ when: String) -> String { "你在聊天 \(when) 说的" }
    static func runCount(_ n: Int) -> String { "（\(n) 次）" }
    static func sessionCount(_ n: Int) -> String { "（\(n) 个会话）" }
    static func tokenDetail(_ input: String, output: String, read: String, write: String) -> String { "输入 \(input) · 输出 \(output) · 读缓存 \(read) · 写缓存 \(write)" }
    static func unknownParts(_ n: Int) -> String { " · \(n) 处未知" }
    static func contextShort(_ count: String) -> String { "上下文 \(count)" }
    static func contextLine(_ count: String) -> String { "当前上下文 \(count)" }
    static func totalTokens(_ count: String) -> String { "累计 \(count) token" }
    static func runtime(_ time: String) -> String { " · 运行 \(time)" }
    static func usageSeconds(_ n: Int) -> String { "\(n)秒" }
    static func usageMinutes(_ n: Int) -> String { "\(n)分" }
    static func usageHours(_ hours: Int, minutes: String) -> String { "\(hours)小时 \(minutes)分" }
    static func moreUnknown(_ n: Int) -> String { " · 另有 \(n) 处未知" }
    static func costEstimate(_ amount: String) -> String { "按官方接口价折算约 \(amount)" }
    static func unpricedTokens(_ count: String) -> String { " · 另有 \(count) token 没法折算" }
    static func recentTask(_ title: String, id: Int) -> String { "最近：\(title)（#\(id)）" }
    static func recentDispatch(_ state: String) -> String { "最近：交来的活 · \(state)" }
}

enum ApiEn: ApiText {
    static let needsUpdate = "Update needed"
    static let backendTooOld = "Heya on your Mac is too old. Update Heya on your Mac, then reconnect."
    static let appTooOld = "Heya on your Mac is newer than this app. Update the Heya app on this iPhone."
    static let cantReachMac = "Can’t reach the Mac."
    static func macSaid(_ code: String) -> String { "The Mac said \(code)." }
    static let somethingWrong = "Something went wrong."
    static let featureDown = "Its service on the Mac isn’t running."
    static let featureTimeout = "Its service on the Mac took too long to answer."
    static let featureMissing = "Heya on the Mac doesn’t have this one set up."
    static let offline = "You’re offline. We’ll retry when you’re connected."
    static let timedOut = "The connection timed out."
    static let macUnreachable = "Can’t connect to your Mac. Check that Heya is open on it."
    static let badResponse = "Can’t read the response from Heya on your Mac. The versions may be incompatible."
    static let badRequest = "An app error prevented the request from being sent."
    static let invalidRequest = "The request is invalid."
    static let signatureRejected = "The signature was rejected. Check your phone’s date and time."
    static let revoked = "Your Mac removed this phone. Sign in to your Heya account again to reconnect."
    static let tooLong = "The content is too long."
    static let starting = "Heya just started. Try again in a minute."
    static let busy = "Heya is busy. Try again later."
    static let switched = " (switched by safeguards)"
    static let backgroundRunning = "Running in the background"
    static let taskWorking = "Working"
    static let taskIdle = "Standing by"
    static let taskClosing = "Closing"
    static let taskStopping = "Stopping"
    static let taskClosed = "Closed"
    static let taskStopped = "Stopped"
    static let unknownState = "Unknown status"
    static let noteRelay = "Heya added"
    static let noteAllow = "Heya changed the handoff list"
    static let preference = "Preference"
    static let fact = "Fact"
    static let event = "Event"
    static let unknownKind = "Unknown type"
    static let terminalReplaced = "The terminal was opened elsewhere"
    static let sessionEnded = "This session has ended"
    static let heyaClosed = "Heya closed"
    static let terminalEnded = "The terminal connection has ended"
    static let workingOnThis = "Working on this"
    static let interrupted = "Interrupted"
    static let queued = "Queued"
    static let coding = "Coding"
    static let reviewRole = "Explore repository · Review"
    static let draftRole = "Drafting · Rewriting"
    static let reviewShort = "Review"
    static let draftShort = "Drafting"
    static let low = "Low"
    static let medium = "Medium"
    static let high = "High"
    static let xhigh = "Extra high"
    static let max = "Maximum"
    static let defaultValue = "Default"
    static let untilMidnight = "Until midnight"
    static let twoHours = "2 Hours"
    static let untilEnabled = "Until I turn it back on"
    static let writeDispatch = "Coding"
    static let reviewDispatch = "Review"
    static let draftDispatch = "Drafting"
    static let dispatch = "Handoffs"
    static let task = "Task"
    static let unknown = "Unknown"
    static let unrecordedTokens = "Tokens weren’t recorded where this ran."
    static let unknownTokens = "Tokens unknown"
    static let costNote = "Amounts use each provider’s API list prices. Monthly subscriptions don’t incur these extra charges."
    static let costSeatNote = " Runs recorded with the “default” model use the configured model’s price."
    static let defaultSeat = "Default"
    static let recentNone = "No recent work"
    static let free = "Free"
    static let subscriptionQuota = "Subscription quota"
    static let credits = "Credits"
    static let metered = "Metered"
    static let unverified = "Unverified"
    static let paused = "Paused"
    static let idle = "Idle"
    static let working = "Working"
    static let done = "Done"
    static let error = "Error"
    static let unavailable = "Temporarily unavailable"
    static let takenOver = "Taken over"
    static func httpError(_ status: Int) -> String { "Heya returned an error (\(status))." }
    static func noteLine(_ lead: String, text: String) -> String { "\(lead): \(text)" }
    static func monthDayTime(_ month: Int, day: Int, time: String) -> String { "\(month)/\(day) \(time)" }
    static func causeLine(_ when: String) -> String { "You said this in chat at \(when)" }
    static func runCount(_ n: Int) -> String { " (\(n) \(n == 1 ? "run" : "runs"))" }
    static func sessionCount(_ n: Int) -> String { " (\(n) \(n == 1 ? "session" : "sessions"))" }
    static func tokenDetail(_ input: String, output: String, read: String, write: String) -> String { "Input \(input) · Output \(output) · Cache read \(read) · Cache write \(write)" }
    static func unknownParts(_ n: Int) -> String { " · \(n) unknown" }
    static func contextShort(_ count: String) -> String { "Context \(count)" }
    static func contextLine(_ count: String) -> String { "Current context \(count)" }
    static func totalTokens(_ count: String) -> String { "Total \(count) tokens" }
    static func runtime(_ time: String) -> String { " · Runtime \(time)" }
    static func usageSeconds(_ n: Int) -> String { "\(n)s" }
    static func usageMinutes(_ n: Int) -> String { "\(n)m" }
    static func usageHours(_ hours: Int, minutes: String) -> String { "\(hours)h \(minutes)m" }
    static func moreUnknown(_ n: Int) -> String { " · \(n) more unknown" }
    static func costEstimate(_ amount: String) -> String { "About \(amount) at API list prices" }
    static func unpricedTokens(_ count: String) -> String { " · \(count) more tokens couldn’t be priced" }
    static func recentTask(_ title: String, id: Int) -> String { "Recent: \(title) (#\(id))" }
    static func recentDispatch(_ state: String) -> String { "Recent: Handed-off work · \(state)" }
}
