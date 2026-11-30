import Foundation

/// Words for chat in the chat and home models.
protocol ChatText {
    static var copyMessage: String { get }
    static var replyToSelection: String { get }
    static var sending: String { get }
    static var failedHint: String { get }
    static var stopAndEdit: String { get }
    static var unsent: String { get }
    static var copyText: String { get }
    static var deleteMessage: String { get }
    static func commandLine(_ command: String) -> String
    static var sendAfterMacUpgrade: String { get }
    static var sendAfterAppUpgrade: String { get }
    static func sendingSuffix(_ status: String) -> String
    static var showReply: String { get }
    static var showStart: String { get }
    static var collapse: String { get }
    static var expandFull: String { get }
    static func failedStatus(_ reason: String) -> String
    static func failedSuffix(_ reason: String) -> String
    static var mainSeat: String { get }
    static var noEarlier: String { get }
    static var emptyChat: String { get }
    static var connecting: String { get }
    static var messageHeya: String { get }
    static var send: String { get }
    static var toLatest: String { get }
    static func maxLength(_ count: Int) -> String
    static var interrupt: String { get }
    static var imageSaveFailed: String { get }
    static var imageUnsupported: String { get }
    static var imageReadFailed: String { get }
    static func answeredText(_ p1: String) -> String
    static func sendFailed(_ p1: String) -> String
    static var approved: String { get }
    static var rejected: String { get }
    static func continuePlanning(_ p1: String) -> String
    static func attachedImages(_ p1: String, _ p2: String) -> String
    static var agree: String { get }
    static var agreed: String { get }
    static var scheduledTask: String { get }
    static var approval: String { get }
    static var question: String { get }
    static var imageUnavailable: String { get }
    static var sessionRestarted: String { get }
    static var sessionContext: String { get }
    static var sessionIdle: String { get }
    static var sessionStarted: String { get }
    static var sessionChanged: String { get }
    static var rotating: String { get }
    static var held: String { get }
    static var discordDM: String { get }
    static var discordHome: String { get }
    static var refused: String { get }
    static var today: String { get }
    static var yesterday: String { get }
    static func monthDay(_ p1: String, _ p2: String) -> String
    static func yearMonthDay(_ p1: String, _ p2: String, _ p3: String) -> String
    static func schedule(_ p1: String) -> String
    static func taskReportTitle(_ p1: String, _ p2: String) -> String
    static func taskReport(_ p1: String) -> String
    static func lateAnswer(_ p1: String) -> String
    static var turnEnded: String { get }
    static func approvalAbout(_ p1: String) -> String
    static func planAbout(_ p1: String) -> String
    static func questionAbout(_ p1: String) -> String
    static var imageMissing: String { get }
    static var imageUploadFailed: String { get }
    static var invalidContent: String { get }
    static var contentTooLong: String { get }
    static var invalidImage: String { get }
    static var imageTooLarge: String { get }
    static var tryAgain: String { get }
}

enum ChatZh: ChatText {
    static let copyMessage = "复制整条"
    static let replyToSelection = "回复选中的部分"
    static let sending = "发送中…"
    static let failedHint = "复制或删掉这条没发出去的消息"
    static let stopAndEdit = "停止并编辑"
    static let unsent = "这条没发出去"
    static let copyText = "复制文字"
    static let deleteMessage = "删掉"
    static func commandLine(_ command: String) -> String { "命令 \(command)" }
    static let sendAfterMacUpgrade = "等 Mac 升级后发送"
    static let sendAfterAppUpgrade = "等手机上的 Heya 升级后发送"
    static func sendingSuffix(_ status: String) -> String { "· \(status)" }
    static let showReply = "显示这条回复的全文"
    static let showStart = "只显示开头"
    static let collapse = "收起"
    static let expandFull = "展开全文"
    static func failedStatus(_ reason: String) -> String { "发送失败（\(reason)）· 点一下处理" }
    static func failedSuffix(_ reason: String) -> String { "· 没发出去（\(reason)）· 点一下处理" }
    static let mainSeat = "主对话模型"
    static let noEarlier = "没有更早的消息了"
    static let emptyChat = "还没有消息。在这里和 Heya 聊聊。"
    static let connecting = "正在连接…"
    static let messageHeya = "给 Heya 发消息…"
    static let send = "发送"
    static let toLatest = "回到最新消息"
    static func maxLength(_ count: Int) -> String { "最多 \(count) 字" }
    static let interrupt = "中断"
    static let imageSaveFailed = "图片没能存下来，请再试一次。"
    static let imageUnsupported = "这张图没法发送。"
    static let imageReadFailed = "这张图没能读出来，没有发送。"
    static func answeredText(_ p1: String) -> String { "已回答：\(p1)" }
    static func sendFailed(_ p1: String) -> String { "没发出去：\(p1)" }
    static let approved = "已批准"
    static let rejected = "已拒绝"
    static func continuePlanning(_ p1: String) -> String { "已让 Heya 继续规划：\(p1)" }
    static func attachedImages(_ p1: String, _ p2: String) -> String { "\(p1)（附 \(p2) 张图）" }
    static let agree = "同意"
    static let agreed = "已同意"
    static let scheduledTask = "定时任务"
    static let approval = "审批"
    static let question = "提问"
    static let imageUnavailable = "图片 · 这张在 App 里看不到"
    static let sessionRestarted = "Heya 重新开始了（之前在做的事已经记下）"
    static let sessionContext = "聊得太长，Heya 换了个新会话（之前的事已经记下）"
    static let sessionIdle = "Heya 换了个新会话（昨天聊的已经记下）"
    static let sessionStarted = "Heya 开了个新会话"
    static let sessionChanged = "Heya 换了个新会话"
    static let rotating = "Heya 正在换新会话…"
    static let held = "等 Heya 换好再处理"
    static let discordDM = "Discord 私聊"
    static let discordHome = "主频道"
    static let refused = "被拒绝"
    static let today = "今天"
    static let yesterday = "昨天"
    static func monthDay(_ p1: String, _ p2: String) -> String { "\(p1)月\(p2)日" }
    static func yearMonthDay(_ p1: String, _ p2: String, _ p3: String) -> String { "\(p1)年\(p2)月\(p3)日" }
    static func schedule(_ p1: String) -> String { "定时任务 · \(p1)" }
    static func taskReportTitle(_ p1: String, _ p2: String) -> String { "#\(p1) \(p2) · 有新回报" }
    static func taskReport(_ p1: String) -> String { "#\(p1) 有新回报" }
    static func lateAnswer(_ p1: String) -> String { "你补答：\(p1)" }
    static let turnEnded = "这轮已经结束"
    static func approvalAbout(_ p1: String) -> String { "\(p1) 的审批" }
    static func planAbout(_ p1: String) -> String { "\(p1) 的计划" }
    static func questionAbout(_ p1: String) -> String { "\(p1) 的问题" }
    static let imageMissing = "图片找不到了"
    static let imageUploadFailed = "图片没传上去"
    static let invalidContent = "内容不合规定"
    static let contentTooLong = "内容太长"
    static let invalidImage = "图片格式不对"
    static let imageTooLarge = "图片太大"
    static let tryAgain = "请再试一次。"
}

enum ChatEn: ChatText {
    static let copyMessage = "Copy message"
    static let replyToSelection = "Reply to selection"
    static let sending = "Sending…"
    static let failedHint = "Copy or delete this unsent message"
    static let stopAndEdit = "Stop and edit"
    static let unsent = "This message wasn’t sent"
    static let copyText = "Copy text"
    static let deleteMessage = "Delete"
    static func commandLine(_ command: String) -> String { "Command \(command)" }
    static let sendAfterMacUpgrade = "Will send after Heya on your Mac is updated"
    static let sendAfterAppUpgrade = "Will send after Heya on this iPhone is updated"
    static func sendingSuffix(_ status: String) -> String { "· \(status)" }
    static let showReply = "Show the full reply"
    static let showStart = "Show only the beginning"
    static let collapse = "Collapse"
    static let expandFull = "Show full text"
    static func failedStatus(_ reason: String) -> String { "Send failed (\(reason)) · Tap to resolve" }
    static func failedSuffix(_ reason: String) -> String { "· Not sent (\(reason)) · Tap to resolve" }
    static let mainSeat = "Main chat model"
    static let noEarlier = "No earlier messages"
    static let emptyChat = "Nothing yet. This box talks to Heya."
    static let connecting = "Connecting…"
    static let messageHeya = "Message Heya…"
    static let send = "Send"
    static let toLatest = "Back to the latest"
    static func maxLength(_ count: Int) -> String { "Up to \(count) characters" }
    static let interrupt = "Interrupt"
    static let imageSaveFailed = "Couldn’t save the image. Try again."
    static let imageUnsupported = "This image can’t be sent."
    static let imageReadFailed = "Couldn’t read the image. It wasn’t sent."
    static func answeredText(_ p1: String) -> String { "Answered: \(p1)" }
    static func sendFailed(_ p1: String) -> String { "Couldn’t send: \(p1)" }
    static let approved = "Approved"
    static let rejected = "Denied"
    static func continuePlanning(_ p1: String) -> String { "Asked Heya to keep planning: \(p1)" }
    static func attachedImages(_ p1: String, _ p2: String) -> String { p2 == "1" ? "\(p1)(\(p2) image attached)" : "\(p1)(\(p2) images attached)" }
    static let agree = "Agree"
    static let agreed = "Agreed"
    static let scheduledTask = "Scheduled task"
    static let approval = "Approval"
    static let question = "Question"
    static let imageUnavailable = "Image · Unavailable in the app"
    static let sessionRestarted = "Heya restarted (previous work has been saved)"
    static let sessionContext = "The chat got too long. Heya started a new session (previous work has been saved)"
    static let sessionIdle = "Heya started a new session (yesterday’s chat has been saved)"
    static let sessionStarted = "Heya started a new session"
    static let sessionChanged = "Heya switched to a new session"
    static let rotating = "Heya is switching sessions…"
    static let held = "Waiting for Heya to switch sessions"
    static let discordDM = "Discord DM"
    static let discordHome = "Home channel"
    static let refused = "Denied"
    static let today = "Today"
    static let yesterday = "Yesterday"
    static func monthDay(_ p1: String, _ p2: String) -> String { "\(p1)/\(p2)" }
    static func yearMonthDay(_ p1: String, _ p2: String, _ p3: String) -> String { "\(p1)/\(p2)/\(p3)" }
    static func schedule(_ p1: String) -> String { "Scheduled task · \(p1)" }
    static func taskReportTitle(_ p1: String, _ p2: String) -> String { "#\(p1) \(p2) · New report" }
    static func taskReport(_ p1: String) -> String { "#\(p1) has a new report" }
    static func lateAnswer(_ p1: String) -> String { "Your late answer: \(p1)" }
    static let turnEnded = "This turn has ended"
    static func approvalAbout(_ p1: String) -> String { "Approval for \(p1)" }
    static func planAbout(_ p1: String) -> String { "Plan for \(p1)" }
    static func questionAbout(_ p1: String) -> String { "Question for \(p1)" }
    static let imageMissing = "The image is missing"
    static let imageUploadFailed = "The image wasn’t uploaded"
    static let invalidContent = "Content isn’t allowed"
    static let contentTooLong = "Content is too long"
    static let invalidImage = "Unsupported image format"
    static let imageTooLarge = "Image is too large"
    static let tryAgain = "Please try again."
}
