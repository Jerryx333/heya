import QuartzCore
import UIKit

/// Counts what a page does while it is used, for「卡」reports: launch with `-HeyaPerfLog 1` and each second
/// that something happened prints one line, `PERF page=2 text.update=412/36ms … stall=3/184ms` (times a name was hit
/// / the main-thread time inside it; `stall`: frames more than two late / the worst gap). Off, a hit is one branch.
enum PerfLog {
    static let on = UserDefaults.standard.bool(forKey: "HeyaPerfLog")
    nonisolated(unsafe) private static var counts: [String: (n: Int, ms: Double)] = [:]
    nonisolated(unsafe) private static var meter: Meter?

    static func hit(_ name: String) {
        guard on else { return }
        note(name, 0)
    }

    static func time<T>(_ name: String, _ body: () -> T) -> T {
        guard on else { return body() }
        let start = CACurrentMediaTime()
        defer { note(name, (CACurrentMediaTime() - start) * 1000) }
        return body()
    }

    private static func note(_ name: String, _ ms: Double) {
        if meter == nil { meter = Meter() }
        let old = counts[name] ?? (0, 0)
        counts[name] = (old.n + 1, old.ms + ms)
    }

    private static func flush() {
        guard !counts.isEmpty else { return }
        let line = counts.sorted { $0.key < $1.key }
            .map { $0.value.ms >= 0.5 ? "\($0.key)=\($0.value.n)/\(Int($0.value.ms.rounded()))ms" : "\($0.key)=\($0.value.n)" }
            .joined(separator: " ")
        FileHandle.standardError.write(Data(("PERF " + line + "\n").utf8)) // stderr: not held back when piped
        counts = [:]
    }

    /// Watches the display's frames for late ones and prints the second's line.
    private final class Meter: NSObject {
        private var last: CFTimeInterval = 0
        private var printed: CFTimeInterval = 0

        override init() {
            super.init()
            let link = CADisplayLink(target: self, selector: #selector(frame(_:)))
            link.add(to: .main, forMode: .common)
        }

        @objc private func frame(_ link: CADisplayLink) {
            let gap = (link.timestamp - last) * 1000
            if last > 0, gap > link.duration * 1000 * 2.5 {
                let old = PerfLog.counts["stall"] ?? (0, 0)
                PerfLog.counts["stall"] = (old.n + 1, max(old.ms, gap))
            }
            last = link.timestamp
            if link.timestamp - printed >= 1 { printed = link.timestamp; PerfLog.flush() }
        }
    }
}
