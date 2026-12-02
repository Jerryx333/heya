import Foundation

/// Words for task in the chat and home models.
protocol TaskText {
    static var pinnedTag: String { get }
    static var planUnverified: String { get }
    static var planChecked: String { get }
    static var planEvidence: String { get }
    static func planSteps(_ fraction: String) -> String
    static func replyingTo(review: Bool, part: Bool) -> String
    static var aHeyaReply: String { get }
    static var anEarlierReport: String { get }
    static func pinActionFailure(pin: Bool?) -> String
    static var openTaskHint: String { get }
    static var confirmClose: String { get }
    static var closeSessionNote: String { get }
    static var closeRecordNote: String { get }
    static var closeTask: String { get }
    static var subagent: String { get }
    static var service: String { get }
    static var command: String { get }
    static var showBackground: String { get }
    static var foldBackground: String { get }
    static func backgroundCount(_ count: Int) -> String
    static func moreBackground(_ count: Int) -> String
    static func switchModelHint(_ name: String) -> String
    static func meteredSwitch(_ name: String) -> String
    static var unpin: String { get }
    static var pin: String { get }
    static var removeLater: String { get }
    static var saveLater: String { get }
    static var pinFailed: String { get }
    static var laterFailed: String { get }
    static var ordersTitle: String { get }
    static func ordersSummary(_ count: Int) -> String
    static func ordersPassed(_ count: Int) -> String
    static func ordersFailed(_ count: Int) -> String
    static func ordersRunning(_ count: Int) -> String
    static func ordersWaiting(_ count: Int) -> String
    static var orderStatusWaiting: String { get }
    static var orderStatusRunning: String { get }
    static var orderStatusPass: String { get }
    static var orderStatusFail: String { get }
    static var orderReviewPass: String { get }
    static var orderReviewFail: String { get }
    static var handsOffBlocked: String { get }
    static var handsOffOwner: String { get }
    static var handsOffUnavailable: String { get }
    static var handsOffFailed: String { get }
    static var handsOffSelf: String { get }
    static var orderHigh: String { get }
    static var orderMedium: String { get }
    static var orderLow: String { get }
    static var handsOffUnknown: String { get }
    static var handsOffError: String { get }
    static var handsOffProtected: String { get }
    static var handsOffOn: String { get }
    static var handsOffOff: String { get }
    static var plan: String { get }
    static var notDone: String { get }
    static func planProgress(_ done: Int, _ total: Int) -> String
    static var planDropped: String { get }
    static func planEarlier(_ count: Int) -> String
    static func planRound(_ n: Int, _ done: Int, _ total: Int) -> String
    static func thenTask(_ id: Int, _ title: String) -> String
    static var childrenTitle: String { get }
    static func childPlan(_ done: Int, _ total: Int) -> String
    static func childOn(_ machine: String) -> String
    static var childLatest: String { get }
    static var childMore: String { get }
    static var childLess: String { get }
    static var childRecord: String { get }
    static var childLoading: String { get }
    static var childFailed: String { get }
    static func childRecordTitle(_ title: String) -> String
    static var childRecordOnly: String { get }
    static var childrenFold: String { get }
    static var childrenUnfold: String { get }
    static func childrenFoldTitle(_ count: Int) -> String
    static func childrenFoldPart(_ state: String, _ count: Int) -> String
    static func childrenFoldCards(_ count: Int) -> String
    static func childNeed(_ id: Int, _ state: String) -> String
    static var childCard: String { get }
    static var childError: String { get }
    static var childUndelivered: String { get }
    static var childStuck: String { get }
    static var childAsks: String { get }
    static var childReopened: String { get }
    static var childYou: String { get }
    static var childRunning: String { get }
    static var childWaiting: String { get }
    static var childDone: String { get }
    static var childClosed: String { get }
    static var boardChat: String { get }
    static func boardTab(_ count: Int) -> String
    static func boardTabWaiting(_ count: Int) -> String
    static var boardYou: String { get }
    static var boardRunning: String { get }
    static var boardWaiting: String { get }
    static var boardDone: String { get }
    static var boardLegendDone: String { get }
    static func boardGroupCount(_ name: String, _ count: Int) -> String
    static func boardLegend(_ name: String, _ count: Int) -> String
    static func boardDoing(_ step: String) -> String
    static func boardBackground(_ label: String, _ elapsed: String) -> String
    static func boardQuiet(_ minutes: Int) -> String
    static func boardQuietHours(_ hours: Int) -> String
    static func boardStuck(_ minutes: Int) -> String
    static func boardStuckHours(_ hours: Int) -> String
    static func boardWaitingCards(_ count: Int) -> String
    static func boardRowCount(_ done: Int, _ total: Int) -> String
    static var boardOpen: String { get }
    static var boardCollapse: String { get }
    static var boardExpand: String { get }
    //: the line under a task's title, and the plan step being worked on now.
    static var nowLabel: String { get }
    static var nowDone: String { get }
    static func nowWorking(_ step: String) -> String
    static var nowWorkingNoStep: String { get }
    static func nowBackground(_ label: String, _ elapsed: String) -> String
    static func nowChild(_ id: Int, _ state: String) -> String
    static func nowChildNoState(_ id: Int) -> String
    static func nowChildStep(_ step: String) -> String
    static func nowYouCards(_ count: Int) -> String
    static var nowYouDecide: String { get }
    static var nowYouDo: String { get }
    static func nowYouWhy(_ why: String) -> String
    static func nowAction(_ id: String) -> String?
    static var boardHalfwayState: String { get }
    static var nowYou: String { get }
    static func nowQuiet(_ elapsed: String) -> String
    static func nowStopped(_ elapsed: String) -> String
    static func nowStuck(_ elapsed: String) -> String
    static func nowCloseTarget(_ id: Int) -> String
    static func nowElapsedMinutes(_ minutes: Int) -> String
    static func nowCommandStuck(_ elapsed: String) -> String
    static func nowSubtaskWhy(_ id: Int, _ why: String) -> String
    static var nowWaiting: String { get }
    static var planDoing: String { get }
    static var reopen: String { get }
    static var reopenHint: String { get }
    static var nothingYet: String { get }
    static var handedToHeya: String { get }
    static var handToHeya: String { get }
    static var handoffHint: String { get }
    static var followSuggestion: String { get }
    static var showAnsweredReport: String { get }
    static var replyToThis: String { get }
    static var report: String { get }
    static var heyaReview: String { get }
    static var note: String { get }
    static var showInMain: String { get }
    static func duration(_ time: String) -> String
    static func sends(_ words: String) -> String
    static var notSentYet: String { get }
    static var afterTurn: String { get }
    static var wakingTask: String { get }
    static var nextStep: String { get }
    static var sendNow: String { get }
    static var cancelReply: String { get }
    static var hideKeyboard: String { get }
    static var expandEditor: String { get }
    static var collapseEditor: String { get }
    static var locked: String { get }
    static var doSuggested: String { get }
    static var interruptTurn: String { get }
    static var queue: String { get }
    static var dispatchDenied: String { get }
    static var dispatchAllowed: String { get }
    static var clearBoxFirst: String { get }
    static var messageTask: String { get }
    static func queuedCount(_ count: Int) -> String
    static func sendingCount(_ count: Int) -> String
    static func pausedCount(_ count: Int) -> String
    static func imageCount(_ count: Int) -> String
    static func editingMessage(_ time: String) -> String
    static func lockedMakers(_ makers: String) -> String
    static var runningLabel: String { get }
    static var idleLabel: String { get }
    static var unknownLabel: String { get }
    static var stillWorking: String { get }
    static func latest(_ p1: String) -> String
    static var waitingAnswer: String { get }
    static var interrupted: String { get }
    static var stopped: String { get }
    static var done: String { get }
    static var pausedQueue: String { get }
    static var uncertainTurn: String { get }
    static func elapsed(_ p1: String) -> String
    static func took(_ p1: String) -> String
    static func moreRelays(_ p1: String) -> String
    static func seconds(_ p1: String) -> String
    static func minutes(_ p1: String) -> String
    static func hours(_ p1: String) -> String
    static func hoursMinutes(_ p1: String, _ p2: String) -> String
    static func minutesSeconds(_ p1: String, _ p2: String) -> String
    static var updating: String { get }
    static var staleRecord: String { get }
    static var messageLength: String { get }
    static func taskState(_ p1: String) -> String
    static var replyGone: String { get }
    static var handoffGone: String { get }
    static func cannotReopen(_ p1: String) -> String
    static var newConversation: String { get }
    static var switchModel: String { get }
    static var switchKind: String { get }
    static var switchEnded: String { get }
    static var switchLocked: String { get }
    static var switchDisabled: String { get }
    static var switchUnavailable: String { get }
    static var switchThere: String { get }
    static var switchSelectionRefused: String { get }
    static var switchOldBackend: String { get }
    static var withdrawDependent: String { get }
    static var alreadySent: String { get }
    static var taskGone: String { get }
    static var taskLoadFailed: String { get }
    static var suggestReply: String { get }
    static func latestSuffix(_ p1: String) -> String
    static var continueLabel: String { get }
    static var continueText: String { get }
    static var howLabel: String { get }
    static var howText: String { get }
}

enum TaskZh: TaskText {
    static let pinnedTag = "已置顶"
    static var planUnverified: String { "没验" }
    static var planChecked: String { "已验命令" }
    static var planEvidence: String { "证据文件" }

    static func planSteps(_ fraction: String) -> String { "\(fraction) 步" }
    static func replyingTo(review: Bool, part: Bool) -> String { "正在回复\(review ? " Heya 的回复" : "回报")\(part ? "里的一段" : "")" }
    static let aHeyaReply = "Heya 的一条回复"
    static let anEarlierReport = "之前的一条回报"
    static func pinActionFailure(pin: Bool?) -> String { "连不上，或 Mac 上的 Heya 还不支持\(pin.map { $0 ? "置顶" : "稍后看" } ?? "")。稍后再试。" }
    static let openTaskHint = "打开这个任务"
    static let confirmClose = "关闭这个任务？"
    static let closeSessionNote = "会停止会话并清理工作区，下面还开着的子任务也会一起关闭。"
    static let closeRecordNote = "记录会留在「已关闭」里，随时能看。"
    static let closeTask = "关闭任务"
    static let subagent = "子代理"
    static let service = "服务"
    static let command = "命令"
    static let showBackground = "展开后台活动"
    static let foldBackground = "收起后台活动"
    static func backgroundCount(_ count: Int) -> String { "● 后台在跑 \(count) 个" }
    static func moreBackground(_ count: Int) -> String { "还有 \(count) 个" }
    static func switchModelHint(_ name: String) -> String { "模型：\(name)。切换模型" }
    static func meteredSwitch(_ name: String) -> String { "\(name) 按量付费，只对这一单换过去，确定吗？" }
    static let unpin = "取消置顶"
    static let pin = "置顶"
    static let removeLater = "不再稍后看"
    static let saveLater = "留到稍后看"
    static let pinFailed = "没置顶成"
    static let laterFailed = "没改成稍后看"
    static let ordersTitle = "工作单"
    static func ordersSummary(_ count: Int) -> String { "工作单 \(count) 张" }
    static func ordersPassed(_ count: Int) -> String { "\(count) 张验收过" }
    static func ordersFailed(_ count: Int) -> String { "\(count) 张没过" }
    static func ordersRunning(_ count: Int) -> String { "\(count) 张在做" }
    static func ordersWaiting(_ count: Int) -> String { "\(count) 张待派" }
    static let orderStatusWaiting = "待派"
    static let orderStatusRunning = "在做"
    static let orderStatusPass = "验收过"
    static let orderStatusFail = "没过"
    static let orderReviewPass = "评审过"
    static let orderReviewFail = "评审没过"
    static let handsOffBlocked = "已拦下自行改动，等待派单"
    static let handsOffOwner = "自己做：你已同意"
    static let handsOffUnavailable = "自己做：没有可用的别家"
    static let handsOffFailed = "自己做：派单失败且没有替代"
    static let handsOffSelf = "自己做：已记录原因"
    static let orderHigh = "高风险"
    static let orderMedium = "中风险"
    static let orderLow = "低风险"
    static let handsOffUnknown = "已放行：动作未识别"
    static let handsOffError = "已放行：判断出错"
    static let handsOffProtected = "已拦下修改开关或会话标记"
    static let handsOffOn = "主导不动手已打开"
    static let handsOffOff = "主导不动手已关闭"
    static let plan = "计划"
    static let notDone = "未完成"
    static func planProgress(_ done: Int, _ total: Int) -> String { "计划，已完成 \(done)/\(total) 步" }
    static let planDropped = "已叫停"
    static func planEarlier(_ count: Int) -> String { "前面还有 \(count) 轮计划" }
    static func planRound(_ n: Int, _ done: Int, _ total: Int) -> String { "第 \(n) 轮 · \(done)/\(total)" }
    static func thenTask(_ id: Int, _ title: String) -> String { "之后 · 完成后开始 #\(id) \(title)" }
    static let childrenTitle = "子任务"
    static func childPlan(_ done: Int, _ total: Int) -> String { "做到第 \(done)/\(total) 步" }
    static func childOn(_ machine: String) -> String { "在 \(machine) 上" }
    static var childLatest: String { "最新回报" }
    static var childMore: String { "展开" }
    static var childLess: String { "收起" }
    static var childRecord: String { "看全部记录" }
    static var childLoading: String { "正在读取…" }
    static var childFailed: String { "读不到这个子任务的记录，收起再点开试试" }
    static func childRecordTitle(_ title: String) -> String { "子任务「\(title)」的全部记录" }
    static var childRecordOnly: String { "在这里说的话直接发给它，主任务会知道" }
    static var childrenFold: String { "收起子任务" }
    static var childrenUnfold: String { "展开子任务" }
    static func childrenFoldTitle(_ count: Int) -> String { "子任务 \(count)" }
    static func childrenFoldPart(_ state: String, _ count: Int) -> String { "\(state) \(count)" }
    static func childrenFoldCards(_ count: Int) -> String { "\(count) 张待批" }
    static func childNeed(_ id: Int, _ state: String) -> String { "子任务 #\(id)：\(state)" }
    static let childCard = "等你批"
    static let childError = "出错"
    static let childUndelivered = "没送出去"
    static let childStuck = "卡住"
    static let childAsks = "在问主任务"
    static let childReopened = "重新打开了"
    static let childYou = "需要你"
    static let childRunning = "进行中"
    static let childWaiting = "在等别的"
    static let childDone = "做完了"
    static let childClosed = "已关闭"
    //,: the subtasks board on a task's page, its four fixed groups.
    static let boardChat = "对话"
    static func boardTab(_ count: Int) -> String { "子任务 \(count)" }
    static func boardTabWaiting(_ count: Int) -> String { "· \(count)" }
    static let boardYou = "轮到你"
    static let boardRunning = "在做"
    static let boardWaiting = "在等别的"
    static let boardDone = "做完了"
    static let boardLegendDone = "做完"
    static func boardGroupCount(_ name: String, _ count: Int) -> String { "\(name) · \(count)" }
    static func boardLegend(_ name: String, _ count: Int) -> String { "\(name) \(count)" }
    static func boardDoing(_ step: String) -> String { "正在：\(step)" }
    static func boardBackground(_ label: String, _ elapsed: String) -> String { "后台在跑：\(label) · \(elapsed)" }
    static func boardQuiet(_ minutes: Int) -> String { "\(minutes) 分钟没动静" }
    static func boardQuietHours(_ hours: Int) -> String { "\(hours) 小时没动静" }
    static func boardStuck(_ minutes: Int) -> String { "卡住 \(minutes) 分钟" }
    static func boardStuckHours(_ hours: Int) -> String { "卡住 \(hours) 小时" }
    static func boardWaitingCards(_ count: Int) -> String { "\(count) 个等你批" }
    static func boardRowCount(_ done: Int, _ total: Int) -> String { "子任务 \(done)/\(total)" }
    static var boardOpen: String { "打开子任务看板" }
    static var boardCollapse: String { "收起做完了" }
    static var boardExpand: String { "展开做完了" }
    //: the line under a task's title, and the plan step being worked on now.
    static let nowLabel = "现在"
    static let nowDone = "做完了"
    static func nowWorking(_ step: String) -> String { "Heya 在做：\(step)" }
    static let nowWorkingNoStep = "Heya 在做"
    static func nowBackground(_ label: String, _ elapsed: String) -> String { "后台在跑：\(label) · \(elapsed)" }
    static func nowChild(_ id: Int, _ state: String) -> String { "在等 #\(id)（\(state)）" }
    static func nowChildNoState(_ id: Int) -> String { "在等 #\(id)" }
    static func nowChildStep(_ step: String) -> String { "正在：\(step)" }
    static func nowYouCards(_ count: Int) -> String { "轮到你：\(count) 张卡" }
    static let nowYouDecide = "轮到你：要你定"
    static let nowYouDo = "轮到你：要你做"
    static func nowYouWhy(_ why: String) -> String { "轮到你：\(why)" }
    static let boardHalfwayState = "没说清去向"
    static func nowAction(_ id: String) -> String? {
        switch id {
        case "retry": return "重试"
        case "progress": return "问问进度"
        case "interrupt": return "打断"
        case "close": return "关掉"
        case "look": return "看看"
        case "continue": return "继续"
        default: return nil
        }
    }
    static let nowYou = "轮到你"
    static func nowQuiet(_ elapsed: String) -> String { "\(elapsed)没动静" }
    static func nowStopped(_ elapsed: String) -> String { "停下 \(elapsed)" }
    static func nowStuck(_ elapsed: String) -> String { "卡住 \(elapsed)" }
    static func nowCloseTarget(_ id: Int) -> String { "关掉 #\(id)" }
    static func nowElapsedMinutes(_ minutes: Int) -> String { "\(minutes) 分钟" }
    static func nowCommandStuck(_ elapsed: String) -> String { "后台命令卡住 \(elapsed)" }
    static func nowSubtaskWhy(_ id: Int, _ why: String) -> String { "子任务 #\(id) \(why)" }
    static let nowWaiting = "在等别的"
    static let planDoing = "进行中"
    static let reopen = "重新打开"
    static let reopenHint = "重新打开任务，接着做"
    static let nothingYet = "还没有内容"
    static let handedToHeya = "已交给 Heya，在主聊天里看结果"
    static let handToHeya = "交给 Heya"
    static let handoffHint = "发给 Heya 直接执行，不再弹审批"
    static let followSuggestion = "按建议做"
    static let showAnsweredReport = "查看这段话回复的回报"
    static let replyToThis = "回复这条"
    static let report = "回报"
    static let heyaReview = "Heya 对回报的看法"
    static let note = "备注"
    static let showInMain = "在主对话里查看"
    static func duration(_ time: String) -> String { "用时 \(time)" }
    static func sends(_ words: String) -> String { "发送“\(words)”" }
    static let notSentYet = "还没发送"
    static let afterTurn = "这一轮结束后发送"
    static let wakingTask = "正在叫醒任务"
    static let nextStep = "做完这一步就发送"
    static let sendNow = "现在发送"
    static let cancelReply = "取消回复"
    static let hideKeyboard = "收起键盘"
    static let expandEditor = "展开编辑"
    static let collapseEditor = "收起编辑"
    static let locked = "已锁定"
    static let doSuggested = "按建议做"
    static let interruptTurn = "中断这一轮"
    static let queue = "排队"
    static let dispatchDenied = "禁止派单"
    static let dispatchAllowed = "允许派单"
    static let clearBoxFirst = "先发送或清空输入框"
    static let messageTask = "给这个任务发消息…"
    static func queuedCount(_ count: Int) -> String { "排队中 · \(count)" }
    static func sendingCount(_ count: Int) -> String { "发送中 · \(count)" }
    static func pausedCount(_ count: Int) -> String { "已暂停 · \(count)" }
    static func imageCount(_ count: Int) -> String { "[\(count) 张图]" }
    static func editingMessage(_ time: String) -> String { "正在编辑你\(time)的消息 · 这一轮已停止" }
    static func lockedMakers(_ makers: String) -> String { "已锁定：只有 \(makers) 的模型干活" }
    static let runningLabel = "在做"
    static let idleLabel = "待命"
    static let unknownLabel = "未知状态"
    static let stillWorking = "还在做"
    static func latest(_ p1: String) -> String { "最近：\(p1)" }
    static let waitingAnswer = "等你回答"
    static let interrupted = "被新消息打断"
    static let stopped = "已停下"
    static let done = "完成"
    static let pausedQueue = "暂停了，消息还排着"
    static let uncertainTurn = "这一轮没有正常结束"
    static func elapsed(_ p1: String) -> String { "（已 \(p1)）" }
    static func took(_ p1: String) -> String { "，用时 \(p1)" }
    static func moreRelays(_ p1: String) -> String { "…另有 \(p1) 条转告" }
    static func seconds(_ p1: String) -> String { "\(p1) 秒" }
    static func minutes(_ p1: String) -> String { "\(p1) 分" }
    static func hours(_ p1: String) -> String { "\(p1) 小时" }
    static func hoursMinutes(_ p1: String, _ p2: String) -> String { "\(p1) 小时 \(p2) 分" }
    static func minutesSeconds(_ p1: String, _ p2: String) -> String { "\(p1) 分 \(p2) 秒" }
    static let updating = "正在更新…"
    static let staleRecord = "暂时连不上，先显示上次的记录。"
    static let messageLength = "请输入 1–10000 字。"
    static func taskState(_ p1: String) -> String { "任务当前状态：\(p1)" }
    static let replyGone = "回复的那条已经不在了，去掉引用再发。"
    static let handoffGone = "那条回报里已经没有要交给 Heya 的命令了。"
    static func cannotReopen(_ p1: String) -> String { "任务当前状态：\(p1)，还不能重新打开。" }
    static let newConversation = "没能续上原来的对话，已开新对话接着做。"
    static let switchModel = "下一轮起换成新模型，原会话接着做。"
    static let switchKind = "下一轮起换成新模型；换的是另一类模型，会开新会话，Heya 会把任务说明和之前的经过交给它。"
    static let switchEnded = "任务已经结束，不能再换模型。"
    static let switchLocked = "这单锁定了，只能换到锁内厂商的座位。"
    static let switchDisabled = "这个座位停用了，换不过去。"
    static let switchUnavailable = "这个座位不能带任务。"
    static let switchThere = "下一轮起那台用新模型；要换会话的话，Heya 会把任务说明和之前的经过交给它。"
    static let switchSelectionRefused = "那台跑不了这个模型或强度，换一个再试。"
    static let switchOldBackend = "Mac 上的 Heya 后台版本旧，认不得按量确认，没换。先更新那台 Mac 上的 Heya 再换。"
    static let withdrawDependent = "后续消息依赖这条启动消息，请先撤回后续消息。"
    static let alreadySent = "这句已经送进任务了。"
    static let taskGone = "这个任务已经不存在。"
    static let taskLoadFailed = "没读到任务，请重试。"
    static let suggestReply = "按你的建议做"
    static func latestSuffix(_ p1: String) -> String { " · 最近：\(p1)" }
    static let continueLabel = "继续"
    static let continueText = "继续"
    static let howLabel = "怎么样了？"
    static let howText = "怎么样了"
}

enum TaskEn: TaskText {
    static let pinnedTag = "Pinned"
    static var planUnverified: String { "Unverified" }
    static var planChecked: String { "Verified command" }
    static var planEvidence: String { "Evidence file" }

    static func planSteps(_ fraction: String) -> String { "\(fraction) steps" }
    static func replyingTo(review: Bool, part: Bool) -> String { "Replying to \(part ? "part of " : "")\(review ? "Heya’s reply" : "report")" }
    static let aHeyaReply = "A reply of Heya’s"
    static let anEarlierReport = "An earlier report"
    static func pinActionFailure(pin: Bool?) -> String { "Can’t connect, or Heya on your Mac doesn’t support \(pin.map { $0 ? "pinning" : "saving for later" } ?? "this action") yet. Try again later." }
    static let openTaskHint = "Open this task"
    static let confirmClose = "Close this task?"
    static let closeSessionNote = "Its session stops and the workspace is cleaned up. Open subtasks also close."
    static let closeRecordNote = "The record stays under Closed, to read any time."
    static let closeTask = "Close task"
    static let subagent = "Agent"
    static let service = "Service"
    static let command = "Command"
    static let showBackground = "Show background"
    static let foldBackground = "Fold background"
    static func backgroundCount(_ count: Int) -> String { "● \(count) running in the background" }
    static func moreBackground(_ count: Int) -> String { "\(count) more" }
    static func switchModelHint(_ name: String) -> String { "Model: \(name). Switch model" }
    static func meteredSwitch(_ name: String) -> String { "\(name) is billed by use. Switch this task only?" }
    static let unpin = "Unpin"
    static let pin = "Pin to top"
    static let removeLater = "Remove from later"
    static let saveLater = "Save for later"
    static let pinFailed = "Couldn’t pin the task"
    static let laterFailed = "Couldn’t change Later"
    static let ordersTitle = "Work order"
    static func ordersSummary(_ count: Int) -> String { count == 1 ? "\(count) work order" : "\(count) work orders" }
    static func ordersPassed(_ count: Int) -> String { "\(count) passed" }
    static func ordersFailed(_ count: Int) -> String { "\(count) failed" }
    static func ordersRunning(_ count: Int) -> String { "\(count) in progress" }
    static func ordersWaiting(_ count: Int) -> String { "\(count) waiting" }
    static let orderStatusWaiting = "Waiting"
    static let orderStatusRunning = "In progress"
    static let orderStatusPass = "Passed"
    static let orderStatusFail = "Failed"
    static let orderReviewPass = "Reviewed OK"
    static let orderReviewFail = "Review failed"
    static let handsOffBlocked = "Direct edit blocked; delegate the work"
    static let handsOffOwner = "Working directly: you agreed"
    static let handsOffUnavailable = "Working directly: no other maker available"
    static let handsOffFailed = "Working directly: dispatch failed, no alternative"
    static let handsOffSelf = "Working directly: reason recorded"
    static let orderHigh = "High risk"
    static let orderMedium = "Medium risk"
    static let orderLow = "Low risk"
    static let handsOffUnknown = "Allowed: unknown action"
    static let handsOffError = "Allowed: check failed"
    static let handsOffProtected = "Switch or session marker change blocked"
    static let handsOffOn = "Delegation guard enabled"
    static let handsOffOff = "Delegation guard disabled"
    static let plan = "Plan"
    static let notDone = "Not done"
    static func planProgress(_ done: Int, _ total: Int) -> String { "Plan, \(done) of \(total) steps done" }
    static let planDropped = "Called off"
    static func planEarlier(_ count: Int) -> String { count == 1 ? "1 earlier plan" : "\(count) earlier plans" }
    static func planRound(_ n: Int, _ done: Int, _ total: Int) -> String { "Round \(n) · \(done)/\(total)" }
    static func thenTask(_ id: Int, _ title: String) -> String { "Then · #\(id) \(title) runs once this is done" }
    static let childrenTitle = "Subtasks"
    static func childPlan(_ done: Int, _ total: Int) -> String { "Step \(done) of \(total)" }
    static func childOn(_ machine: String) -> String { "On \(machine)" }
    static var childLatest: String { "Latest report" }
    static var childMore: String { "Show all" }
    static var childLess: String { "Show less" }
    static var childRecord: String { "Full record" }
    static var childLoading: String { "Loading…" }
    static var childFailed: String { "Couldn’t load this subtask’s record. Fold the row and open it again." }
    static func childRecordTitle(_ title: String) -> String { "Full record of subtask “\(title)”" }
    static var childRecordOnly: String { "What you say here goes straight to it; the main task is told." }
    static var childrenFold: String { "Fold subtasks" }
    static var childrenUnfold: String { "Show subtasks" }
    static func childrenFoldTitle(_ count: Int) -> String { "Subtasks \(count)" }
    static func childrenFoldPart(_ state: String, _ count: Int) -> String { "\(state) \(count)" }
    static func childrenFoldCards(_ count: Int) -> String { "\(count) awaiting approval" }
    static func childNeed(_ id: Int, _ state: String) -> String { "Subtask #\(id): \(state)" }
    static let childCard = "Needs your approval"
    static let childError = "Error"
    static let childUndelivered = "Not delivered"
    static let childStuck = "Stuck"
    static let childAsks = "Asking its task"
    static let childReopened = "Reopened"
    static let childYou = "Needs you"
    static let childRunning = "Running"
    static let childWaiting = "Waiting"
    static let childDone = "Done"
    static let childClosed = "Closed"
    static let boardChat = "Chat"
    static func boardTab(_ count: Int) -> String { "Subtasks \(count)" }
    static func boardTabWaiting(_ count: Int) -> String { "· \(count)" }
    static let boardYou = "Waiting for you"
    static let boardRunning = "In progress"
    static let boardWaiting = "Waiting on others"
    static let boardDone = "Done"
    static let boardLegendDone = "Done"
    static func boardGroupCount(_ name: String, _ count: Int) -> String { "\(name) · \(count)" }
    static func boardLegend(_ name: String, _ count: Int) -> String { "\(name) \(count)" }
    static func boardDoing(_ step: String) -> String { "Now: \(step)" }
    static func boardBackground(_ label: String, _ elapsed: String) -> String { "In the background: \(label) · \(elapsed)" }
    static func boardQuiet(_ minutes: Int) -> String { "No change for \(minutes) min" }
    static func boardQuietHours(_ hours: Int) -> String { "No change for \(hours) h" }
    static func boardStuck(_ minutes: Int) -> String { "Stuck for \(minutes) min" }
    static func boardStuckHours(_ hours: Int) -> String { "Stuck for \(hours) h" }
    static func boardWaitingCards(_ count: Int) -> String { "\(count) waiting for approval" }
    static func boardRowCount(_ done: Int, _ total: Int) -> String { "Subtasks \(done)/\(total)" }
    static var boardOpen: String { "Open the subtasks board" }
    static var boardCollapse: String { "Fold done" }
    static var boardExpand: String { "Show done" }
    static let nowLabel = "Now"
    static let nowDone = "Done"
    static func nowWorking(_ step: String) -> String { "Heya is working: \(step)" }
    static let nowWorkingNoStep = "Heya is working"
    static func nowBackground(_ label: String, _ elapsed: String) -> String { "In the background: \(label) · \(elapsed)" }
    static func nowChild(_ id: Int, _ state: String) -> String { "Waiting for #\(id) (\(state))" }
    static func nowChildNoState(_ id: Int) -> String { "Waiting for #\(id)" }
    static func nowChildStep(_ step: String) -> String { "Now: \(step)" }
    static func nowYouCards(_ count: Int) -> String { "Your turn: \(count) cards" }
    static let nowYouDecide = "Your turn: a decision"
    static let nowYouDo = "Your turn: do this"
    static func nowYouWhy(_ why: String) -> String { "Your turn: \(why)" }
    static let boardHalfwayState = "No clear outcome"
    static func nowAction(_ id: String) -> String? {
        switch id {
        case "retry": return "Retry"
        case "progress": return "Ask for progress"
        case "interrupt": return "Interrupt"
        case "close": return "Close"
        case "look": return "View"
        case "continue": return "Continue"
        default: return nil
        }
    }
    static let nowYou = "Your turn"
    static func nowQuiet(_ elapsed: String) -> String { "No change for \(elapsed)" }
    static func nowStopped(_ elapsed: String) -> String { "Stopped for \(elapsed)" }
    static func nowStuck(_ elapsed: String) -> String { "Stuck for \(elapsed)" }
    static func nowCloseTarget(_ id: Int) -> String { "Close #\(id)" }
    static func nowElapsedMinutes(_ minutes: Int) -> String { "\(minutes) \(minutes == 1 ? "minute" : "minutes")" }
    static func nowCommandStuck(_ elapsed: String) -> String { "Background command stuck for \(elapsed)" }
    static func nowSubtaskWhy(_ id: Int, _ why: String) -> String { "Subtask #\(id): \(why)" }
    static let nowWaiting = "Waiting on others"
    static let planDoing = "In progress"
    static let reopen = "Reopen"
    static let reopenHint = "Opens this task again so you can carry on"
    static let nothingYet = "Nothing yet"
    static let handedToHeya = "Sent to Heya. Check the main chat for the result"
    static let handToHeya = "Send to Heya"
    static let handoffHint = "Send to Heya to run directly without another approval"
    static let followSuggestion = "Do as suggested"
    static let showAnsweredReport = "Shows the report these words answer"
    static let replyToThis = "Reply to this"
    static let report = "Report"
    static let heyaReview = "Heya on the report"
    static let note = "Note"
    static let showInMain = "Show it in the main chat"
    static func duration(_ time: String) -> String { "Took \(time)" }
    static func sends(_ words: String) -> String { "Sends “\(words)”" }
    static let notSentYet = "Not sent yet"
    static let afterTurn = "goes in after this turn"
    static let wakingTask = "waking the task up"
    static let nextStep = "goes in at its next step"
    static let sendNow = "Send now"
    static let cancelReply = "Cancel reply"
    static let hideKeyboard = "Hide keyboard"
    static let expandEditor = "Expand editor"
    static let collapseEditor = "Collapse editor"
    static let locked = "Locked"
    static let doSuggested = "Do as suggested"
    static let interruptTurn = "Interrupt this turn"
    static let queue = "Queue"
    static let dispatchDenied = "Handoffs disabled"
    static let dispatchAllowed = "Handoffs allowed"
    static let clearBoxFirst = "Send or clear the box first"
    static let messageTask = "Message this task…"
    static func queuedCount(_ count: Int) -> String { "Queued · \(count)" }
    static func sendingCount(_ count: Int) -> String { "Sending · \(count)" }
    static func pausedCount(_ count: Int) -> String { "Paused · \(count)" }
    static func imageCount(_ count: Int) -> String { "[\(count) \(count == 1 ? "image" : "images")]" }
    static func editingMessage(_ time: String) -> String { "Editing your \(time) message · this turn is stopped" }
    static func lockedMakers(_ makers: String) -> String { "Locked: only models from \(makers) can work on this task" }
    static let runningLabel = "Working"
    static let idleLabel = "Standing by"
    static let unknownLabel = "Unknown status"
    static let stillWorking = "Still working"
    static func latest(_ p1: String) -> String { "Latest: \(p1)" }
    static let waitingAnswer = "Waiting for your answer"
    static let interrupted = "Interrupted by a new message"
    static let stopped = "Stopped"
    static let done = "Done"
    static let pausedQueue = "Paused, with messages still queued"
    static let uncertainTurn = "This turn didn’t finish normally"
    static func elapsed(_ p1: String) -> String { " (so far: \(p1))" }
    static func took(_ p1: String) -> String { ", took \(p1)" }
    static func moreRelays(_ p1: String) -> String { p1 == "1" ? "…\(p1) more relay" : "…\(p1) more relays" }
    static func seconds(_ p1: String) -> String { "\(p1) sec" }
    static func minutes(_ p1: String) -> String { "\(p1) min" }
    static func hours(_ p1: String) -> String { "\(p1) hr" }
    static func hoursMinutes(_ p1: String, _ p2: String) -> String { "\(p1) hr \(p2) min" }
    static func minutesSeconds(_ p1: String, _ p2: String) -> String { "\(p1) min \(p2) sec" }
    static let updating = "Updating…"
    static let staleRecord = "Can’t connect right now. Showing the last record."
    static let messageLength = "Enter 1–10000 characters."
    static func taskState(_ p1: String) -> String { "Current task status: \(p1)" }
    static let replyGone = "That reply is no longer available. Remove the quote and send again."
    static let handoffGone = "That report no longer has a command to hand to Heya."
    static func cannotReopen(_ p1: String) -> String { "Current task status: \(p1). It can’t be reopened yet." }
    static let newConversation = "Couldn’t resume the original conversation. Started a new one to continue."
    static let switchModel = "The new model will take over next turn in the same session."
    static let switchKind = "The new model will take over next turn in a new session. Heya will pass along the task and its history."
    static let switchEnded = "This task has ended. Its model can’t be changed."
    static let switchLocked = "This task is locked. Choose a source from an allowed provider."
    static let switchDisabled = "This source is disabled and can’t be selected."
    static let switchUnavailable = "This source can’t lead tasks."
    static let switchThere = "That Mac will use the new model from its next turn; if that needs a new session, Heya passes the task and its history along."
    static let switchSelectionRefused = "That Mac can’t run this model or tier. Pick another."
    static let switchOldBackend = "Heya on your Mac is too old to take a yes to billing by use, so nothing changed. Update Heya on that Mac first."
    static let withdrawDependent = "Later messages depend on this start message. Withdraw them first."
    static let alreadySent = "This message has already been sent to the task."
    static let taskGone = "This task no longer exists."
    static let taskLoadFailed = "Couldn’t load the task. Try again."
    static let suggestReply = "Do as you suggested"
    static func latestSuffix(_ p1: String) -> String { " · Latest: \(p1)" }
    static let continueLabel = "Continue"
    static let continueText = "Continue"
    static let howLabel = "How’s it going?"
    static let howText = "How’s it going?"
}
