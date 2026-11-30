import Foundation
protocol PersonalText {
    static var title: String { get }
    static var name: String { get }
    static var nameHint: String { get }
    static var habits: String { get }
    static var safety: String { get }
    static var saveName: String { get }
    static var saveHabits: String { get }
    static var loadFailed: String { get }
    static var saveFailed: String { get }
    static var nameSaved: String { get }
    static var habitsSaved: String { get }
    static var reset: String { get }
    static var changed: String { get }
    static var invalid: String { get }
    static var managed: String { get }
    static var nameLong: String { get }
    static var nameInvalid: String { get }
    static var nameReserved: String { get }
    static var busy: String { get }
    static var tooLong: String { get }
    static func count(_ n: Int) -> String
}
enum PersonalZh: PersonalText {
    static let title = "关于你"
    static let name = "怎么称呼你"
    static let nameHint = "留空使用默认称呼"
    static let habits = "我的做事习惯"
    static let safety = "保存在当前连接的 Mac 上；补充习惯不能放宽审批和安全规则。"
    static let saveName = "保存称呼"
    static let saveHabits = "保存习惯"
    static let loadFailed = "读取失败，请重试"
    static let saveFailed = "保存失败，请检查称呼和字数后重试"
    static let nameSaved = "称呼已保存"
    static let habitsSaved = "习惯已保存"
    static let reset = "清空重写"
    static let changed = "习惯刚被改过，草稿已保留，请核对后再保存"
    static let invalid = "习惯文件有问题，可以清空重写；旧文件会保留备份"
    static let managed = "这台电脑的称呼在私有配置里设"
    static let nameLong = "称呼最多 40 个字"
    static let nameInvalid = "称呼不能含括号、空格或特殊控制字符"
    static let nameReserved = "这个称呼是保留词，请换一个"
    static let busy = "正在保存另一项习惯，请稍后再试"
    static let tooLong = "习惯超过 4000 字，请删短后再保存"
    static func count(_ n: Int) -> String { "\(n) / 4000 字" }
}
enum PersonalEn: PersonalText {
    static let title = "About you"
    static let name = "What should I call you?"
    static let nameHint = "Leave blank for the default name"
    static let habits = "How I like things done"
    static let safety = "Saved on the connected Mac. Habits cannot relax approval or safety rules."
    static let saveName = "Save name"
    static let saveHabits = "Save habits"
    static let loadFailed = "Could not load. Please retry."
    static let saveFailed = "Could not save. Check the name and character limit, then retry."
    static let nameSaved = "Name saved"
    static let habitsSaved = "Habits saved"
    static let reset = "Clear and start again"
    static let changed = "Habits just changed. Your draft is kept; review it before saving again."
    static let invalid = "The habits file has a problem. Clear it to start again; the old file will be backed up."
    static let managed = "The name on this computer is set in its private configuration."
    static let nameLong = "The name can have at most 40 characters."
    static let nameInvalid = "The name cannot contain brackets, spaces, or special control characters."
    static let nameReserved = "This name is reserved. Please choose another."
    static let busy = "Another habit is being saved. Please try again shortly."
    static let tooLong = "Habits exceed 4000 characters. Shorten them before saving."
    static func count(_ n: Int) -> String { "\(n) / 4000 characters" }
}
