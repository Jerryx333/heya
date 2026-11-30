import SwiftUI

struct TeamRuleSheet: View {
    let client: APIClient
    let model: TeamSettingsModel
    @State var editor: TeamRuleEditor
    @Environment(\.dismiss) private var dismiss

    /// The first AI in the rule that cannot take this kind of work.
    private var blocked: String? {
        let all = (model.roster?.sources ?? []).flatMap(\.models)
        guard model.roster != nil else { return nil }
        return editor.seats.first { name in all.first { $0.seat == name }.map { !$0.takesWork(lane: editor.lane) } ?? true }
    }
    var body: some View {
        NavigationStack {
            List {
                if editor.busy || model.saving { ProgressView(L.team.saving) }
                if !editor.ready {
                    Text(L.team.ruleHelp)
                    TextField(L.team.rulePlaceholder, text: $editor.text, axis: .vertical).accessibilityLabel(L.team.oneLineRule)
                    Button(L.team.generateDraft) { Task { await editor.draft(client: client) } }
                        .disabled(editor.busy || editor.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                } else {
                    TextField(L.team.kindPlaceholder, text: $editor.kind).accessibilityLabel(L.team.kindName)
                    Picker(L.team.roles, selection: $editor.lane) {
                        Text(L.team.writeKind).tag("write")
                        Text(L.api.reviewDispatch).tag("review")
                        Text(L.api.draftShort).tag("draft")
                    }
                    Text(model.orderText(editor.seats)).foregroundStyle(Palette.ink2)
                    ForEach(Array(editor.seats.enumerated()), id: \.element) { index, name in
                        VStack(alignment: .leading) {
                            Text(model.aiLabel(name))
                            HStack {
                                Button(L.team.moveUp) { editor.seats.swapAt(index - 1, index) }
                                    .disabled(index == 0).frame(minWidth: 44, minHeight: 44)
                                    .accessibilityLabel(L.team.moveBackupUp(index))
                                Button(L.common.remove) { editor.seats.remove(at: index) }
                                    .frame(minWidth: 44, minHeight: 44).accessibilityLabel(L.team.removeBackup(name))
                            }.buttonStyle(.borderless)
                        }
                    }
                    Menu(L.team.addBackup) {
                        ForEach(model.roster?.sources ?? []) { source in
                            ForEach(source.models.filter { !editor.seats.contains($0.seat) }) { ai in
                                Button(ai.takesWork(lane: editor.lane) ? ai.label : L.team.unavailableModel(ai.label)) { editor.seats.append(ai.seat) }
                                    .disabled(source.paused || ai.paused || !ai.takesWork(lane: editor.lane))
                            }
                        }
                    }.accessibilityLabel(L.team.backupOrder)
                    if let name = blocked { Text(L.team.blockedModel(model.aiLabel(name))).foregroundStyle(Palette.danger) }
                    Text(L.team.saveHelp).foregroundStyle(Palette.ink2)
                    Button(L.team.confirmSave) {
                        Task {
                            await model.change(editor.change)
                            if model.message == nil || model.changeConflict { dismiss() }
                        }
                    }
                    .disabled(model.busy || editor.kind.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || editor.seats.isEmpty || blocked != nil)
                }
                if let message = editor.message ?? model.message { Text(message).foregroundStyle(Palette.danger) }
            }
            .disabled(editor.busy || model.saving)
            .teamSettingsStyle(title: L.team.confirmRule)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L.common.cancel) { dismiss() }.disabled(editor.busy || model.saving) } }
            .interactiveDismissDisabled(editor.busy || model.saving)
        }
    }
}
