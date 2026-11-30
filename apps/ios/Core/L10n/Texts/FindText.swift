import Foundation

/// Words for find in the chat and home models.
protocol FindText {
    static var searchConversation: String { get }
    static var allHint: String { get }
    static var conversation: String { get }
    static var searching: String { get }
    static var nothingFound: String { get }
    static var fallback: String { get }
    static var olderHint: String { get }
    static var searchAll: String { get }
    static var thisConversation: String { get }
    static var all: String { get }
    static var searchTasksChat: String { get }
    static var searchHint: String { get }
    static func wordsIn(_ place: String) -> String
    static func newest(_ count: Int) -> String
    static var fullHistory: String { get }
    static func taskTitle(_ p1: String, _ p2: String) -> String
    static func taskNumber(_ p1: String) -> String
    static var you: String { get }
    static var closedTask: String { get }
    static var task: String { get }
    static var report: String { get }
    static var review: String { get }
}

enum FindZh: FindText {
    static let searchConversation = "搜索这个会话"
    static let allHint = "任务标题、编号和已加载的主对话。"
    static let conversation = "这个会话"
    static let searching = "正在搜索…"
    static let nothingFound = "没找到。"
    static let fallback = "这个会话里没找到，以下是全部范围的结果："
    static let olderHint = "更早的主对话消息加载后才能搜索：在聊天里上滑来加载。"
    static let searchAll = "搜索任务、目录和主对话"
    static let thisConversation = "当前会话"
    static let all = "全部"
    static let searchTasksChat = "搜索任务和聊天"
    static let searchHint = "搜索任务标题和主对话"
    static func wordsIn(_ place: String) -> String { "搜索\(place)里的文字。" }
    static func newest(_ count: Int) -> String { "显示最新 \(count) 条，增加关键词可以缩小范围。" }
    static let fullHistory = "完整记录"
    static func taskTitle(_ p1: String, _ p2: String) -> String { "任务 #\(p1) · \(p2)" }
    static func taskNumber(_ p1: String) -> String { "任务 #\(p1)" }
    static let you = "你"
    static let closedTask = "已关闭的任务"
    static let task = "任务"
    static let report = "回报"
    static let review = "检查"
}

enum FindEn: FindText {
    static let searchConversation = "Search this conversation"
    static let allHint = "Task titles and numbers, and the main chat as loaded."
    static let conversation = "this conversation"
    static let searching = "Searching…"
    static let nothingFound = "Nothing found."
    static let fallback = "Nothing in this conversation. Matches in All:"
    static let olderHint = "Older main chat messages are not searched until loaded: scroll up in the chat to bring them in."
    static let searchAll = "Search tasks, folders and the main chat"
    static let thisConversation = "This conversation"
    static let all = "All"
    static let searchTasksChat = "Search tasks and chat"
    static let searchHint = "Search task titles and the main chat"
    static func wordsIn(_ place: String) -> String { "Words in \(place)." }
    static func newest(_ count: Int) -> String { "Showing the newest \(count). Add a word to narrow it." }
    static let fullHistory = "Full history"
    static func taskTitle(_ p1: String, _ p2: String) -> String { "Task #\(p1) · \(p2)" }
    static func taskNumber(_ p1: String) -> String { "Task #\(p1)" }
    static let you = "You"
    static let closedTask = "Closed task"
    static let task = "Task"
    static let report = "Report"
    static let review = "Review"
}
