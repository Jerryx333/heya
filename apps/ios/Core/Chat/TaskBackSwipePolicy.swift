/// Navigation depth is independent of the task top bar's visibility.
struct TaskBackSwipePolicy {
    static func canBegin(viewControllerCount: Int) -> Bool { viewControllerCount > 1 }
}
