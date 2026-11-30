import SwiftUI

struct AgentsView: View {
    let chat: ChatModel
    @State private var model: AgentsModel
    @State private var team: TeamSettingsModel
    @State private var accounts: AIAccountsModel
    @State private var expanded: Set<String> = []

    init(chat: ChatModel) {
        self.chat = chat
        _model = State(initialValue: AgentsModel(client: chat.client))
        _team = State(initialValue: TeamSettingsModel(client: chat.client))
        _accounts = State(initialValue: AIAccountsModel(client: chat.client))
    }
    private var lanes: [(String, String, String)] {
        [("main", L.agents.main, L.agents.mainNote), ("change", L.agents.change, L.agents.changeNote),
         ("check", L.agents.check, L.agents.checkNote), ("research", L.agents.research, L.agents.researchNote)]
    }
    var body: some View {
        List {
            if model.busy { ProgressView(model.saving ? L.team.saving : L.team.loading) }
            if model.conflict { SettingsFooter(text: L.agents.conflict) }
            if let message = model.message { Text(message).foregroundStyle(Palette.danger) }
            if model.oldBackend {
                SettingsFooter(text: L.agents.oldBackend)
            } else if let page = model.page {
                Section {
                    ForEach(lanes, id: \.0) { lane, title, note in
                        assignment(page, lane: lane, title: title, note: note)
                    }
                } header: { Text(L.agents.division).textCase(nil) }
                footer: { SettingsFooter(text: L.agents.divisionNote) }
                .listRowBackground(Palette.card)
                Section {
                    if page.agents.isEmpty { SettingsFooter(text: L.agents.empty) }
                    ForEach(page.agents) { agent in
                        HStack(spacing: 8) {
                            NavigationLink {
                                AgentAccountsView(chat: chat, model: model, team: team, accounts: accounts, agentID: agent.id).pushedPage()
                            } label: {
                                SettingsSummary(title: agent.label, subtitle: AgentsPresentation.status(agent))
                            }
                            Toggle("", isOn: Binding(get: { agent.on }, set: { on in save(page.toolPause(agent: agent.id, paused: !on)) }))
                                .labelsHidden()
                                .accessibilityLabel(L.agents.toolToggle(agent.label))
                                .disabled(model.busy)
                        }
                    }
                } header: { Text(L.settings.agents).textCase(nil) }
                .listRowBackground(Palette.card)
            }
            Section {
                NavigationLink {
                    AgentDispatchView(chat: chat).pushedPage()
                } label: {
                    SettingsSummary(title: L.agents.dispatchRules,
                                    subtitle: AgentsPresentation.dispatchSubtitle(policy: team.policy, loadError: team.loadError))
                }
                if team.loadError != nil {
                    Button(L.common.retry) { Task { await team.load() } }.disabled(team.busy)
                }
            }.listRowBackground(Palette.card)
            AIAccountAdd(model: accounts, client: chat.client) { await reload() }
            if model.message != nil || model.oldBackend {
                Section {
                    Button(L.common.retry) { Task { await reload() } }.disabled(model.busy)
                }.listRowBackground(Palette.card)
            }
        }
        .teamSettingsStyle(title: L.settings.agents)
        .task { await reload() }
        .refreshable { await reload() }
    }

    private func reload() async {
        await model.load()
        await team.load()
        await accounts.load()
    }
    private func assignment(_ page: AgentsPage, lane: String, title: String, note: String) -> some View {
        let current = lane == "main" ? page.team.main : page.team.hand[lane]?.primary.pick
        return VStack(alignment: .leading, spacing: 8) {
            Menu {
                if lane != "main" {
                    Section {
                        choice(L.agents.selfChoice, selected: current == nil) { save(page.selecting(nil, for: lane)) }
                    } footer: { Text(L.agents.selfNote) }
                }
                ForEach(page.choices) { pick in
                    choice(page.label(pick), selected: current == pick) { save(page.selecting(pick, for: lane)) }
                }
            } label: {
                // A Menu label centres wrapped lines unless told otherwise ( shot: 「都归它。」 centred).
                VStack(alignment: .leading, spacing: 5) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(title).font(.geist(13)).foregroundStyle(Palette.ink2)
                        Spacer(minLength: 8)
                        Image(systemName: "chevron.up.chevron.down").font(.geist(12)).accessibilityHidden(true)
                    }
                    Text(current.map(page.label) ?? L.agents.selfChoice).font(.geist(16, .medium)).foregroundStyle(Palette.ink)
                    Text(note).font(.geist(13)).foregroundStyle(Palette.ink2)
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .accessibilityLabel(L.agents.choose(title))
            .accessibilityValue(current.map(page.label) ?? L.agents.selfChoice)
            .disabled(model.busy)
            if lane != "main", let plan = page.team.hand[lane], plan.primary.kind != "self" {
                backups(page, plan: plan, lane: lane, title: title)
            }
        }.padding(.vertical, 4)
    }
    private func choice(_ label: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Toggle(label, isOn: Binding(get: { selected }, set: { _ in action() }))
    }
    private func backups(_ page: AgentsPage, plan: AgentLane, lane: String, title: String) -> some View {
        DisclosureGroup(isExpanded: Binding(get: { expanded.contains(lane) }, set: { open in
            if open { expanded.insert(lane) } else { expanded.remove(lane) }
        })) {
            ForEach(Array(plan.backups.enumerated()), id: \.element.id) { index, pick in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(index + 1, format: .number).font(.geistMono(13)).foregroundStyle(Palette.ink2)
                    Text(page.label(pick)).font(.geist(14)).frame(maxWidth: .infinity, alignment: .leading)
                    Menu {
                        Button(L.agents.up, systemImage: "arrow.up") { move(page, plan, lane, index, -1) }.disabled(index == 0)
                        Button(L.agents.down, systemImage: "arrow.down") { move(page, plan, lane, index, 1) }.disabled(index == plan.backups.count - 1)
                        Button(L.common.delete, systemImage: "minus.circle") {
                            var next = plan
                            next.backups.remove(at: index)
                            save(page.changing(next, for: lane))
                        }
                    } label: {
                        Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .accessibilityLabel(L.agents.backupAction(title, index + 1))
                    .disabled(model.busy)
                }
            }
            Menu {
                ForEach(page.choices.filter { $0 != plan.primary.pick && !plan.backups.contains($0) }) { pick in
                    Button(page.label(pick)) {
                        var next = plan
                        next.backups.append(pick)
                        save(page.changing(next, for: lane))
                    }
                }
            } label: {
                Label(L.agents.addBackup, systemImage: "plus").frame(minHeight: 44)
            }.disabled(model.busy)
        } label: {
            Text(plan.backups.isEmpty ? L.agents.addBackup : L.agents.backups(plan.backups.count))
                .font(.geist(13)).foregroundStyle(Palette.ink2).frame(minHeight: 44)
        }
    }
    private func move(_ page: AgentsPage, _ plan: AgentLane, _ lane: String, _ index: Int, _ delta: Int) {
        var next = plan
        next.backups.swapAt(index, index + delta)
        save(page.changing(next, for: lane))
    }
    private func save(_ change: AgentsChange?) {
        guard let change else { return }
        Task { await model.change(change) }
    }
}

/// One row per model (its tiers together), with the switches that configure this tool here.
struct AgentAccountsView: View {
    let chat: ChatModel
    let model: AgentsModel
    let team: TeamSettingsModel
    let accounts: AIAccountsModel
    let agentID: String
    private var page: AgentsPage? { model.page }
    private var agent: AgentRow? { page?.agents.first { $0.id == agentID } }
    private var busy: Bool { model.busy }

    var body: some View {
        List {
            TeamSettingsNotice(model: team)
            AIAccountsNotice(model: accounts)
            if let page, let agent {
                Section {
                    Toggle(L.agents.toolToggle(agent.label), isOn: Binding(get: { agent.on },
                        set: { on in save(page.toolPause(agent: agent.id, paused: !on)) }))
                        .disabled(busy)
                } footer: { SettingsFooter(text: AgentsPresentation.status(agent)) }
                .listRowBackground(Palette.card)
                ForEach(agent.accounts) { account in
                    Section {
                        HStack(spacing: 8) {
                            Text(account.label).font(.geist(15, .medium)).foregroundStyle(AgentsEnablement.details(agent, account) ? Palette.ink : Palette.ink3)
                            Spacer(minLength: 8)
                            Toggle("", isOn: Binding(get: { account.on },
                                set: { on in save(page.accountPause(agent: agent.id, account: account.id, paused: !on)) }))
                                .labelsHidden()
                                .accessibilityLabel(L.agents.accountToggle(account.label))
                                .disabled(busy || !AgentsEnablement.account(agent))
                        }
                        SettingsFooter(text: AgentsPresentation.account(account))
                        if let source = source(agent: agent, account: account) {
                            NavigationLink(L.account.sourceSettings) {
                                AISourceView(chat: chat, model: team, accounts: accounts, sourceID: source.id,
                                             credential: account.credential, reloadAgents: { await model.load() }).pushedPage()
                            }
                        }
                        ForEach(account.models) { item in
                            modelRow(page, agent: agent, account: account, item: item)
                        }
                    }
                    .listRowBackground(Palette.card)
                }
            }
        }
        .teamSettingsStyle(title: agent?.label ?? "")
        .task { await team.load(); await accounts.load() }
        .refreshable { await model.load(); await team.load(); await accounts.load() }
    }

    /// The old account view's source settings, now reached from the tool's account page. Quota and
    /// credits keep following the catalog's `agent/account` id, never the credential name.
    private func source(agent: AgentRow, account: AgentAccount) -> AISource? {
        AgentsPresentation.source(team.roster?.sources ?? [], agent: agent.id, account: account.id)
    }

    private func modelRow(_ page: AgentsPage, agent: AgentRow, account: AgentAccount, item: AgentModel) -> some View {
        let enabled = AgentsEnablement.details(agent, account)
        let base = AgentPick(agent: agent.id, account: account.id, model: item.id)
        let isDefault = account.default.split(separator: "@", maxSplits: 1).first.map(String.init) == base.modelKey
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Text(isDefault ? L.agents.defaultModel(item.label) : item.label)
                    .font(.geist(15))
                    .foregroundStyle(enabled && item.on ? Palette.ink : Palette.ink3)
                Spacer(minLength: 8)
                Toggle("", isOn: Binding(get: { enabled && item.on },
                    set: { on in save(page.modelPause(agent: agent.id, account: account.id, model: item, on: on)) }))
                    .labelsHidden()
                    .accessibilityLabel(L.agents.modelToggle(item.label))
                    .disabled(busy || !enabled)
            }
            if !item.effortLevels.isEmpty {
                HStack(spacing: 6) {
                    ForEach(item.effortLevels, id: \.self) { effort in
                        Text(SeatEffort.label(effort))
                            .font(.geist(12))
                            .foregroundStyle(enabled && item.on && !item.tierPaused(effort, agent: agent.id, account: account.id) ? Palette.ink2 : Palette.ink3)
                    }
                }
            }
        }
    }

    private func save(_ change: AgentsChange) {
        Task { await model.change(change) }
    }
}
