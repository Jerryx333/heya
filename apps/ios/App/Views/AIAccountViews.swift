import SwiftUI

struct AIAccountActions: View {
    let account: AIAccount
    let model: AIAccountsModel
    let changed: () async -> Void
    @State private var renaming = false
    @State private var label = ""
    @State private var removal = AccountRemovalPrompt()

    var body: some View {
        Button(L.account.rename) { label = account.label; renaming = true }
            .accessibilityLabel(L.account.renameSource(account.label))
            .alert(L.account.sourceName, isPresented: $renaming) {
                TextField(L.account.sourceName, text: $label)
                Button(L.common.save) {
                    Task {
                        if await model.change(.rename(name: account.name, label: label.trimmingCharacters(in: .whitespacesAndNewlines))) {
                            await changed()
                        }
                    }
                }.disabled(label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Button(L.common.cancel, role: .cancel) {}
            }
            .disabled(model.busy)
        Button(L.common.delete, role: .destructive) { removal.request(account) }
            .foregroundStyle(Palette.danger)
            .accessibilityLabel(L.account.deleteSource(account.label)).disabled(model.busy)
            .alert(L.account.cannotDelete, isPresented: Binding(get: { removal.reason != nil }, set: { if !$0 { removal.dismiss() } })) {
                Button(L.account.gotIt, role: .cancel) {}
            } message: { Text(removal.reason ?? "") }
            .confirmationDialog(L.account.deleteSourceTitle, isPresented: $removal.confirming, titleVisibility: .visible) {
                Button(L.common.delete, role: .destructive) {
                    Task { if await model.change(.remove(name: account.name)) { await changed() } }
                }
                Button(L.common.cancel, role: .cancel) {}
            } message: { Text(L.account.deleteNote) }
    }
}

struct AIAccountAdd: View {
    let model: AIAccountsModel
    let client: APIClient
    let changed: () async -> Void
    @State private var refusedCLI: LocalAICommand?
    private var refusal: String? { refusedCLI?.status }
    var body: some View {
        Section {
            if let list = model.list {
                if list.restarting { SettingsFooter(text: L.account.savedPending) }
                ForEach(list.local.filter(\.found)) { cli in
                    Button {
                        if cli.ready {
                            Task { if await model.change(.addLocal(kind: cli.kind)) { await changed() } }
                        } else { refusedCLI = cli }
                    } label: {
                        HStack {
                            SettingsSummary(title: L.account.addCLI(cli.cli), subtitle: L.account.localCLI(cli.version ?? L.account.versionUnverified))
                            Spacer()
                            if cli.added { SettingsBadge(text: L.account.added) }
                        }
                    }.disabled(model.busy)
                }
            }
            NavigationLink(L.account.addAPI) {
                AIAddAPIView(client: client, changed: changed).pushedPage()
            }
            SettingsFooter(text: L.account.subscriptionLogin)
        } header: { Text(L.account.addSource) }
        .alert(L.account.localCLITitle, isPresented: Binding(get: { refusal != nil }, set: { if !$0 { refusedCLI = nil } })) {
            Button(L.account.gotIt, role: .cancel) {}
        } message: { Text(refusal ?? "") }
    }
}

struct AIModelMenu: View {
    let seat: Seat
    let seats: SeatsModel
    let client: APIClient
    let changed: () async -> Void
    @State private var saving = false
    @State private var messageText: DeferredText?
    private var message: String? { messageText?.value }
    private var options: [ModelOption] { seats.models?.seats[seat.name] ?? [] }

    var body: some View {
        Menu {
            Section(L.status.model) {
                ForEach(options, id: \.id) { option in
                    Button {
                        let effort = option.efforts.contains(seat.effort ?? "") ? seat.effort! : option.defaultEffort.flatMap { option.efforts.contains($0) ? $0 : nil } ?? option.efforts.first ?? ""
                        set(option.id, effort)
                    } label: {
                        if option.id == seat.model { Label(option.label, systemImage: "checkmark") } else { Text(option.label) }
                    }
                }
                if options.isEmpty { Text(L.account.noModels) }
                else if options.count == 1 { Text(L.account.onlyModel) }
            }
            if let current = options.first(where: { $0.id == seat.model }), !current.efforts.isEmpty {
                Section(L.account.effort) {
                    ForEach(current.efforts, id: \.self) { effort in
                        Button { set(current.id, effort) } label: {
                            if effort == seat.effort { Label(effortLabel(effort), systemImage: "checkmark") }
                            else { Text(effortLabel(effort)) }
                        }
                    }
                }
            }
        } label: {
            LabeledContent(L.account.modelAndEffort) {
                HStack(spacing: 6) {
                    Text([options.first(where: { $0.id == seat.model })?.label ?? seat.model ?? L.account.chooseModel, seat.effort.map(effortLabel)]
                        .compactMap { $0 }.joined(separator: " · "))
                        .font(.geist(13)).foregroundStyle(Palette.ink2)
                    Image(systemName: "chevron.up.chevron.down").font(.geist(11)).accessibilityHidden(true)
                }
            }.frame(minHeight: 44)

        }
        .accessibilityLabel(L.account.modelAndEffort).disabled(saving)
        if saving { ProgressView(L.account.saving) }
        if let message { Text(message).foregroundStyle(Palette.danger) }
    }
    private func effortLabel(_ value: String) -> String { value == "ultra" ? L.account.ultra : SeatEffort.label(value) }
    private func set(_ model: String, _ effort: String) {
        guard !saving else { return }
        saving = true
        messageText = nil
        Task {
            defer { saving = false }
            do { try await client.setAIModel(name: seat.name, model: model, effort: effort); await seats.load(); await changed() }
            catch { messageText = DeferredText((error as? APIError)?.userMessage ?? L.account.saveFailed) }
        }
    }
}
