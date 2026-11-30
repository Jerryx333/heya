import SwiftUI

/// A task row's long press: Pin to Top / Unpin while it is open, and
/// Save for Later / Remove from Later, open or closed. heya keeps both, so the
/// Mac lists the same ones, and the tasks frame that follows moves the row.
struct TaskPinMenu: ViewModifier {
    let task: TaskSummary
    let client: APIClient
    private enum Action { case pin, later }
    @State private var failed: Action?

    func body(content: Content) -> some View {
        content
            .contextMenu {
                if task.isOpen {
                    Button {
                        let id = task.id, pin = !task.pinned
                        Task { @MainActor in
                            do { try await client.pinTask(id: id, pinned: pin) } catch { failed = .pin }
                        }
                    } label: {
                        Label(task.pinned ? L.task.unpin : L.task.pin, systemImage: task.pinned ? "pin.slash" : "pin")
                    }
                }
                Button {
                    let id = task.id, later = !task.later
                    Task { @MainActor in
                        do { try await client.laterTask(id: id, later: later) } catch { failed = .later }
                    }
                } label: {
                    Label(task.later ? L.task.removeLater : L.task.saveLater, systemImage: task.later ? "bookmark.slash" : "bookmark")
                }
            }
            .alert(failed == .pin ? L.task.pinFailed : L.task.laterFailed, isPresented: Binding(get: { failed != nil }, set: { if !$0 { failed = nil } })) {
                Button(L.common.ok, role: .cancel) {}
            } message: {
                Text(L.task.pinActionFailure(pin: failed.map { $0 == .pin }))
            }
    }
}

extension View {
    func taskPinMenu(_ task: TaskSummary, client: APIClient) -> some View {
        modifier(TaskPinMenu(task: task, client: client))
    }
}
