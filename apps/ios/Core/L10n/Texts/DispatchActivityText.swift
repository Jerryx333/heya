import Foundation

protocol DispatchActivityText {
    static func duration(_ minutes: Int, quiet: Bool) -> String
    static func line(_ step: String, duration: String, alongside: Bool) -> String
    static func seatRow(_ seat: String, line: String) -> String
    static func moreSeats(_ n: Int) -> String
    static var steps: String { get }
    static func step(_ text: String, minutes: Int) -> String
}

enum DispatchActivityZh: DispatchActivityText {
    static func duration(_ minutes: Int, quiet: Bool) -> String {
        if quiet { return minutes >= 60 ? "\(minutes / 60) 小时没动静" : "\(minutes) 分钟没动静" }
        if minutes == 0 { return "刚开始" }
        return minutes >= 60 ? "已跑 \(minutes / 60) 小时" : "已跑 \(minutes) 分钟"
    }
    static func line(_ step: String, duration: String, alongside: Bool) -> String {
        alongside ? "派出的单：\(step) · \(duration)" : "正在：\(step) · \(duration)"
    }
    static func seatRow(_ seat: String, line: String) -> String { "\(seat) — \(line)" }
    static func moreSeats(_ n: Int) -> String { "还有 \(n) 个座位在做" }
    static var steps: String { "最近 5 步" }
    static func step(_ text: String, minutes: Int) -> String { minutes <= 0 ? "\(text) · 刚刚" : "\(text) · \(minutes) 分钟前" }
}

enum DispatchActivityEn: DispatchActivityText {
    static func duration(_ minutes: Int, quiet: Bool) -> String {
        if quiet { return minutes >= 60 ? "\(minutes / 60) hr quiet" : "\(minutes) min quiet" }
        if minutes == 0 { return "just started" }
        return minutes >= 60 ? "running \(minutes / 60) hr" : "running \(minutes) min"
    }
    static func line(_ step: String, duration: String, alongside: Bool) -> String {
        alongside ? "Dispatched: \(step) · \(duration)" : "Now: \(step) · \(duration)"
    }
    static func seatRow(_ seat: String, line: String) -> String { "\(seat) — \(line)" }
    static func moreSeats(_ n: Int) -> String { n == 1 ? "1 more seat working" : "\(n) more seats working" }
    static var steps: String { "Last 5 steps" }
    static func step(_ text: String, minutes: Int) -> String { minutes <= 0 ? "\(text) · just now" : "\(text) · \(minutes) min ago" }
}
