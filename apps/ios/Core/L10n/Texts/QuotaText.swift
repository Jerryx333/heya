import Foundation

protocol QuotaText {
    static var reset: String { get }
    static var week: String { get }
    static var fiveHours: String { get }
    static func short(_ used: Int) -> String
    static func used(_ used: Int) -> String
    static func resetAt(_ time: String) -> String
    static func today(_ time: String) -> String
    static func tomorrow(_ time: String) -> String
    static func weekday(_ day: Int, time: String) -> String
    static func monthDay(_ month: Int, day: Int, time: String) -> String
    static func yesterdayReading(_ time: String) -> String
    static func datedReading(_ month: Int, day: Int, time: String) -> String
    static func reading(_ time: String) -> String
}

enum QuotaZh: QuotaText {
    static let reset = "已重置"
    static let week = "本周"
    static let fiveHours = "5 小时"
    static func short(_ used: Int) -> String { "额度 \(used)%" }
    static func used(_ used: Int) -> String { "已用 \(used)%" }
    static func resetAt(_ time: String) -> String { "\(time) 重置" }
    static func today(_ time: String) -> String { "今天 \(time)" }
    static func tomorrow(_ time: String) -> String { "明天 \(time)" }
    static func weekday(_ day: Int, time: String) -> String { "\(["周日", "周一", "周二", "周三", "周四", "周五", "周六"][day - 1]) \(time)" }
    static func monthDay(_ month: Int, day: Int, time: String) -> String { "\(month)月\(day)日 \(time)" }
    static func yesterdayReading(_ time: String) -> String { "昨天 \(time) 的数" }
    static func datedReading(_ month: Int, day: Int, time: String) -> String { "\(month)月\(day)日 \(time) 的数" }
    static func reading(_ time: String) -> String { "\(time) 的数" }
}

enum QuotaEn: QuotaText {
    static let reset = "Reset"
    static let week = "This week"
    static let fiveHours = "5 hours"
    static func short(_ used: Int) -> String { "Quota \(used)%" }
    static func used(_ used: Int) -> String { "\(used)% used" }
    static func resetAt(_ time: String) -> String { "Resets \(time)" }
    static func today(_ time: String) -> String { "today at \(time)" }
    static func tomorrow(_ time: String) -> String { "tomorrow at \(time)" }
    static func weekday(_ day: Int, time: String) -> String { "\(["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][day - 1]) at \(time)" }
    static func monthDay(_ month: Int, day: Int, time: String) -> String { "\(month)/\(day) at \(time)" }
    static func yesterdayReading(_ time: String) -> String { "Reading from yesterday at \(time)" }
    static func datedReading(_ month: Int, day: Int, time: String) -> String { "Reading from \(month)/\(day) at \(time)" }
    static func reading(_ time: String) -> String { "Reading from \(time)" }
}
