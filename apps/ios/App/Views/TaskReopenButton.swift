import SwiftUI

/// Reopen on a closed or stopped task's page: no confirmation, as it ends nothing. The task goes
/// on in its old conversation when heya can; otherwise in a new one, which the line over the box says.
struct TaskReopenButton: View {
    let model: TaskPanelModel

    var body: some View {
        Button(L.task.reopen) { Task { await model.reopen() } }
            .foregroundStyle(Palette.ink)
            .disabled(model.busy)
            .accessibilityHint(L.task.reopenHint)
    }
}
