import SwiftUI

struct AISourceView: View {
    let chat: ChatModel
    let model: TeamSettingsModel
    let accounts: AIAccountsModel
    let sourceID: String
    /// The credential-table name of the tool account this source belongs to. It is not the catalog's
    /// account id: local sign-ins and free accounts have no credential, and then no account actions show.
    let credential: String?
    /// After a rename or removal the caller's Agent page reads the catalog again.
    var reloadAgents: () async -> Void = {}
    @Environment(\.dismiss) private var dismiss
    private var source: AISource? { model.roster?.sources.first { $0.id == sourceID } }
    private var account: AIAccount? {
        AgentsPresentation.credentialAccount(accounts.list?.accounts ?? [], credential: credential)
    }

    var body: some View {
        List {
            TeamSettingsNotice(model: model)
            AIAccountsNotice(model: accounts)
            if let source {
                Section {
                    ForEach(Array(QuotaFormat.lines([QuotaAccount(name: "", at: source.quotaAt ?? 0, windows: source.quota ?? [])]).enumerated()), id: \.offset) { _, line in
                        LabeledContent(line.title.trimmingCharacters(in: .whitespaces), value: line.used)
                        if !line.reset.isEmpty || !line.age.isEmpty {
                            SettingsFooter(text: [line.reset, line.age].filter { !$0.isEmpty }.joined(separator: " · "))
                        }
                    }
                } footer: {
                    if let account { SettingsFooter(text: account.description) }
                }
                Section {
                    ForEach(source.models) { ai in
                        NavigationLink {
                            AIModelView(chat: chat, model: model, sourceID: source.id, seatID: ai.seat).pushedPage()
                        } label: {
                            HStack {
                                SettingsSummary(title: ai.label, subtitle: SettingsPresentation.model(ai))
                                Spacer()
                                SettingsBadge(text: ai.stateText(sourcePaused: source.paused))
                            }
                        }
                    }
                } header: { Text(L.status.model) }
            } else if let account {
                Section { SettingsFooter(text: account.description) }
                SettingsFooter(text: L.account.savedPending)
            }
            if let account {
                Section {
                    AIAccountActions(account: account, model: accounts) {
                        await model.load(); await chat.seats.load()
                        await reloadAgents()
                        if self.account == nil { dismiss() }
                    }
                } footer: {
                    if let cli = account.terminalLogin { SettingsFooter(text: L.account.terminalLogin(cli)) }
                }
            }
        }
        .teamSettingsStyle(title: account?.label ?? source?.label ?? L.account.source)
    }
}

struct AIAccountsNotice: View {
    let model: AIAccountsModel
    var body: some View {
        if model.busy { ProgressView(L.account.loadingSaving) }
        if let message = model.message {
            Text(message).font(.geist(13)).foregroundStyle(Palette.danger)
            Button(L.common.retry) { Task { await model.load() } }.disabled(model.busy)
        }
    }
}

struct AIModelView: View {
    let chat: ChatModel
    let model: TeamSettingsModel
    let sourceID: String
    let seatID: String
    private var source: AISource? { model.roster?.sources.first { $0.id == sourceID } }
    private func recent(_ ai: AIModel) -> String {
        if let title = ai.recent?.title, !title.isEmpty, let id = ai.recent?.id { return L.account.recentTask(title, id: id) }
        if let dispatch = ai.recent?.dispatch {
            let state = ["running": L.api.working, "done": L.api.done, "error": L.api.error][dispatch.state] ?? L.api.takenOver
            return L.account.recentDispatch(state)
        }
        return L.api.recentNone
    }
    private var ai: AIModel? { source?.models.first { $0.seat == seatID } }

    var body: some View {
        List {
            TeamSettingsNotice(model: model)
            if let source, let ai {
                Section {
                    if let seat = chat.seats.seat(named: ai.seat) {
                        AIModelMenu(seat: seat, seats: chat.seats, client: chat.client) { await model.load() }
                    }
                } footer: {
                    if source.paused { SettingsFooter(text: L.account.sourcePaused) }
                }
                .disabled(model.busy || source.paused)
                Section {
                    LabeledContent(L.account.usedFor, value: SettingsPresentation.uses(ai))
                    LabeledContent(L.home.recent, value: recent(ai))
                }
            }
        }
        .teamSettingsStyle(title: ai?.label ?? L.status.model)
    }
}
