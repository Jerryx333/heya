import Foundation

/// How a time of day is written: 24-hour ("15:04") in both languages — the owner's call, 2026-11-12.
/// Every time of day Heya shows goes through here, so the format is set in one place.
enum ClockFormat {
    /// The time of day as a `DateFormatter` pattern, in the language shown.
    static var pattern: String { "HH:mm" }

    /// `pattern` with its "HH:mm" written the way the language shown writes a time of day.
    static func pattern(_ pattern: String) -> String {
        pattern.replacingOccurrences(of: "HH:mm", with: Self.pattern)
    }

    /// "15:04".
    static func time(_ date: Date, timeZone: TimeZone = .current) -> String {
        stamp(date, "HH:mm", timeZone: timeZone)
    }

    /// "09:05" for an hour and minute already read off a calendar.
    static func time(hour: Int, minute: Int) -> String {
        String(format: "%02d:%02d", hour, minute)
    }

    /// `date` in `pattern` (a `DateFormatter` pattern that writes the time of day as "HH:mm"), with the time
    /// of day in the language shown. Month names are English: a pattern for Chinese spells its own words.
    static func stamp(_ date: Date, _ pattern: String, timeZone: TimeZone = .current, calendar: Calendar? = nil) -> String {
        let formatter = DateFormatter()
        // Not the phone's locale: there the 24-hour switch in iOS Settings rewrites the pattern.
        formatter.locale = Locale(identifier: "en_US_POSIX")
        if let calendar { formatter.calendar = calendar }
        formatter.timeZone = calendar?.timeZone ?? timeZone
        formatter.dateFormat = Self.pattern(pattern)
        return formatter.string(from: date)
    }
}
