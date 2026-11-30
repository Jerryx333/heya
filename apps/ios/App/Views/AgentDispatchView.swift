import SwiftUI

struct AgentDispatchView: View {
    let chat: ChatModel
    @State private var model: TeamSettingsModel
    @State private var deleting: TeamChange?
    @State private var deleteTitleText: DeferredText?
    private var deleteTitle: String { deleteTitleText?.value ?? "" }
    @State private var deleteNoteText: DeferredText?
    private var deleteNote: String { deleteNoteText?.value ?? "" }
    @State private var askingSpan = false
    @State private var editor: TeamRuleEditor?

    init(chat: ChatModel) {
        self.chat = chat
        _model = State(initialValue: TeamSettingsModel(client: chat.client))
    }

    var body: some View {
        List {
            TeamSettingsNotice(model: model)
            if let error = chat.seats.switchError { Text(error).foregroundStyle(Palette.danger) }
            if chat.seats.statusFailed { Text(L.team.statusFailed).foregroundStyle(Palette.danger) }
            if let policy = model.policy {
                Section {
                    Toggle(L.team.allowHandoff, isOn: Binding(get: { chat.seats.dispatch?.off == false }, set: { on in
                        if on { Task { await chat.seats.setDispatch(off: false) } } else { askingSpan = true }
                    }))
                    .disabled(chat.seats.dispatch == nil || chat.seats.switchingDispatch)
                    if chat.seats.switchingDispatch { ProgressView(L.team.saving) }
                    if let dispatch = chat.seats.dispatch, dispatch.off {
                        Picker(L.team.offDuration, selection: Binding(get: { DispatchSpan.of(dispatch.until) }, set: { span in
                            Task { await chat.seats.setDispatch(off: true, span: span) }
                        })) {
                            ForEach(DispatchSpan.allCases) { span in Text(span.label).tag(span) }
                        }.disabled(chat.seats.switchingDispatch)
                    }
                } header: { Text(L.team.handoffTitle) } footer: {
                    SettingsFooter(text: chat.seats.dispatch?.off == true ? L.team.handoffOff : L.team.pausedNoWork)
                }
                Section {
                    guardrail(policy, key: "cross-vendor-review", title: L.team.crossVendor,
                              note: L.team.crossVendorNote)
                } header: { Text(L.team.guardrails) } footer: {
                    SettingsFooter(text: L.team.guardrailsFooter)
                }
                .disabled(model.busy)
                // Without the small model there is no way to add a rule here: no entry, and no empty section.
                if policy.canDraft || !policy.rules.isEmpty {
                Section {
                    if policy.rules.isEmpty {
                        SettingsFooter(text: L.team.noRules)
                    }
                    ForEach(policy.rules) { rule in
                        Button { editor = TeamRuleEditor(rule: rule, rules: policy.rules) } label: {
                            HStack {
                                SettingsSummary(title: rule.kind, subtitle: SettingsPresentation.rule(rule, label: model.aiLabel))
                                Spacer()
                                Image(systemName: "chevron.right").font(.geist(12)).foregroundStyle(Palette.ink2)
                                    .accessibilityHidden(true)
                            }
                        }.disabled(model.busy)
                        .accessibilityLabel(L.team.editRule(rule.kind))
                        .swipeActions(allowsFullSwipe: false) {
                            Button(L.common.delete, role: .destructive) {
                                deleting = .removeRule(rule)
                                deleteTitleText = DeferredText(L.team.deleteRule)
                                deleteNoteText = DeferredText(L.team.removeRulePrompt(rule.kind))
                            }.disabled(model.busy)
                        }
                    }
                    if policy.canDraft {
                        Button(L.team.addRule) { editor = TeamRuleEditor(rule: nil, rules: policy.rules) }
                            .foregroundStyle(Palette.accentInk).disabled(model.busy)
                    }
                } header: { Text(L.team.myRules) }
                }
                let unusual = SettingsPresentation.unusual(policy.recent)
                if !unusual.isEmpty {
                    Section {
                        ForEach(Array(unusual.prefix(3))) { recent in
                            TeamRecentRow(recent: recent, model: model)
                        }
                        if unusual.count > 3 {
                            NavigationLink(L.team.viewAll) { TeamRecentView(model: model).pushedPage() }
                        }
                    } header: { Text(L.team.unusualTitle).textCase(nil) } footer: { SettingsFooter(text: L.team.unusualFooter) }
                }
            }
        }
        .teamSettingsStyle(title: L.agents.dispatchRules)
        .task { await reload() }.refreshable { await reload() }
        .sheet(isPresented: Binding(get: { editor != nil }, set: { if !$0 { editor = nil } })) {
            if let editor { TeamRuleSheet(client: chat.client, model: model, editor: editor) }
        }
        .confirmationDialog(deleteTitle, isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible) {
            if let deleting { Button(L.common.delete, role: .destructive) { change(deleting) } }
            Button(L.common.cancel, role: .cancel) {}
        } message: { Text(deleteNote) }
        .confirmationDialog(L.team.handoffPrompt, isPresented: $askingSpan, titleVisibility: .visible) {
            ForEach(DispatchSpan.allCases) { span in
                Button(span.label) { Task { await chat.seats.setDispatch(off: true, span: span) } }
            }
        } message: { Text(L.team.handoffOff) }
    }

    private func reload() async {
        await model.load()
        await chat.seats.load()
        await chat.seats.loadStatus()
    }
    private func change(_ change: TeamChange) { Task { await model.change(change); await chat.seats.load(); await chat.seats.loadStatus() } }
    private func guardrail(_ policy: TeamPolicy, key: String, title: String, note: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Toggle(title, isOn: Binding(get: { policy.guards[key] == true }, set: { enabled in
                change(.guardrail(key, enabled: enabled, updatedAt: policy.updatedAt))
            }))
            Text(note).font(.geist(13)).foregroundStyle(Palette.ink2)
        }
    }
}

struct TeamRecentRow: View {
    let recent: TeamRecent
    let model: TeamSettingsModel
    var body: some View {
        NavigationLink {
            List {
                ForEach([("write", L.settings.recentWrite), ("review", L.api.reviewDispatch), ("draft", L.api.draftShort)], id: \.0) { key, title in
                    if let lane = recent.pick.lanes[key], let seat = lane.seat {
                        Section(title) {
                            Text(model.aiLabel(seat))
                            SettingsFooter(text: lane.reason)
                        }
                    }
                }
            }.teamSettingsStyle(title: recent.title).pushedPage()
        } label: {
            SettingsSummary(title: recent.title, subtitle: SettingsPresentation.recent(recent, label: model.aiLabel))
        }
    }
}

struct TeamRecentView: View {
    let model: TeamSettingsModel
    var body: some View {
        List { ForEach(SettingsPresentation.unusual(model.policy?.recent ?? [])) { TeamRecentRow(recent: $0, model: model) } }
            .teamSettingsStyle(title: L.team.recentRoles)
    }
}

struct TeamSettingsNotice: View {
    let model: TeamSettingsModel
    var body: some View {
        if model.busy { ProgressView(model.saving ? L.team.saving : L.team.loading) }
        if let message = model.message { Text(message).foregroundStyle(Palette.danger) }
        if let error = model.loadError {
            Text(error).foregroundStyle(Palette.danger)
            Button(L.common.retry) { Task { await model.load() } }.disabled(model.busy)
        }
    }
}

extension View {
    func teamSettingsStyle(title: String) -> some View {
        self.font(.geist(16)).foregroundStyle(Palette.ink).tint(Palette.accentInk)
            .scrollContentBackground(.hidden).background(Palette.ground)
            .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
    }
}
