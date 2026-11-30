import Foundation

protocol MemoryText {
    static var title: String { get }
    static var archived: String { get }
    static var search: String { get }
    static var empty: String { get }
    static func remainingDays(_ p0: Int) -> String
    static var restore: String { get }
    static var loadFailed: String { get }
    static var gone: String { get }
    static var actionFailed: String { get }
    static var subject: String { get }
    static var content: String { get }
    static var when: String { get }
    static var edit: String { get }
    static var saving: String { get }
    static var invalid: String { get }
    static var isArchived: String { get }
    static var saveFailed: String { get }
}

enum MemoryZh: MemoryText {
    static let title = "记忆"
    static let archived = "已归档"
    static let search = "搜索记忆"
    static let empty = "没有记忆卡片"
    static func remainingDays(_ p0: Int) -> String { "还剩 \(p0) 天" }
    static let restore = "恢复"
    static let loadFailed = "没读到记忆，请重试。"
    static let gone = "这张卡片已经不存在。"
    static let actionFailed = "操作没有完成，请重试。"
    static let subject = "主题"
    static let content = "内容"
    static let when = "想起时机"
    static let edit = "编辑记忆"
    static let saving = "保存中…"
    static let invalid = "内容不合规定：主题和想起时机须为一行、不超过 200 字，内容不超过 2000 字。"
    static let isArchived = "这张卡片已经归档，请先恢复。"
    static let saveFailed = "保存没有完成，请重试。"
}

enum MemoryEn: MemoryText {
    static let title = "Memory"
    static let archived = "Archived"
    static let search = "Search memory"
    static let empty = "No memory cards"
    static func remainingDays(_ p0: Int) -> String { "\(p0) \(p0 == 1 ? "day" : "days") left" }
    static let restore = "Restore"
    static let loadFailed = "Couldn’t load memories. Try again."
    static let gone = "This card no longer exists."
    static let actionFailed = "Couldn’t complete the action. Try again."
    static let subject = "Subject"
    static let content = "Content"
    static let when = "When to recall"
    static let edit = "Edit memory"
    static let saving = "Saving…"
    static let invalid = "Check the content: subject and recall condition must each be one line, up to 200 characters. Content can be up to 2000 characters."
    static let isArchived = "This card is archived. Restore it first."
    static let saveFailed = "Couldn’t save. Try again."
}
