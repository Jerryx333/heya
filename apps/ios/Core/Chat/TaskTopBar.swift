import Foundation

/// Value-only scroll reducer. Offsets are measured from the top inset; positive means reading down.
struct TaskTopBar {
    var hidden = false
    private var previous: Double?
    private var anchor: Double?
    private var direction = 0
    private var size: [Double] = []
    private var bouncing = false

    /// scrolling includes dragging and deceleration, but excludes programmatic scrolling.
    /// No view or clock dependency: callers can replay an offset sequence in tests.
    func next(offset: Double, barHeight: Double, contentHeight: Double, visibleHeight: Double,
              scrolling: Bool = true, forcedVisible: Bool = false) -> TaskTopBar {
        var next = self
        let dimensions = [contentHeight, visibleHeight, barHeight]
        let maximum = max(0, contentHeight - visibleHeight)
        let outside = offset < 0 || offset > maximum
        next.previous = offset
        next.size = dimensions
        if forcedVisible || offset < 2 * barHeight || maximum == 0 { next.hidden = false }
        if forcedVisible || offset < 2 * barHeight || !scrolling || size != dimensions || outside || bouncing {
            next.anchor = offset
            next.direction = 0
            next.bouncing = outside
            return next
        }
        guard let previous, previous >= 2 * barHeight else {
            next.anchor = offset
            next.direction = 0
            return next
        }
        let delta = offset - previous
        guard delta != 0 else { return next }
        let direction = delta > 0 ? 1 : -1
        if next.direction != direction { next.anchor = previous; next.direction = direction }
        if abs(offset - (next.anchor ?? offset)) > 6, offset >= 2 * barHeight {
            // Releasing the top padding increases the viewport by barHeight.
            // Keep a visible bar near the bottom so this cannot force a bounce.
            if direction < 0 || maximum - offset >= barHeight {
                next.hidden = direction > 0
            }
            next.anchor = offset
        }
        return next
    }
}
